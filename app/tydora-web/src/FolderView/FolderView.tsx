// 文件夹画廊视图：文件树选中文件夹时在主编辑区显示该层级的
// 子文件夹堆叠卡与文档卡（对齐 quiet-md 的文件夹页）。
// 全区域覆盖视图，与图谱 / 文件预览 / 白板互斥；不触碰编辑器缓冲。

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog, UpdateLinkDialog, FolderPicker } from "../components";
import {
  ContextMenu,
  getFileMenuItems,
  getFolderMenuItems,
  joinPath,
  renameDocFile,
  type ContextMenuItem,
} from "../Sidebar";
import { useFolderGallery } from "./useFolderGallery";
import { FolderCard } from "./FolderCard";
import { NoteCard } from "./NoteCard";
import {
  buildCardActions,
  computeLinkImpact,
  applyLinkUpdate,
  deleteEntry,
  type CardActionDeps,
  type LinkUpdateRequest,
} from "./cardActions";
import type { GalleryEntry } from "./types";
import type { FileSortSettings, SortBy, SortOrder } from "../utils/fileSort";
import "./folder-view.css";

const PAGE_SIZE = 120;

const SORT_OPTIONS: { key: string; sortBy: SortBy; sortOrder: SortOrder }[] = [
  { key: "nameAsc", sortBy: "name", sortOrder: "asc" },
  { key: "nameDesc", sortBy: "name", sortOrder: "desc" },
  { key: "modifiedDesc", sortBy: "modified", sortOrder: "desc" },
  { key: "modifiedAsc", sortBy: "modified", sortOrder: "asc" },
  { key: "createdDesc", sortBy: "created", sortOrder: "desc" },
  { key: "createdAsc", sortBy: "created", sortOrder: "asc" },
];

interface FolderViewProps {
  dirPath: string;
  vaultPath: string | null;
  onOpenFile: (path: string) => void;
  onOpenFolder: (path: string) => void;
  onClose: () => void;
  onNewWindow: (path: string) => void;
  onBookmark: (path: string, isDir: boolean) => void;
  onOpenInNewPanel: (path: string) => void;
  canOpenInNewPanel: boolean;
  /** 卡片操作后刷新文件树，保持两边同步 */
  onTreeRefresh: () => void;
}

interface Crumb {
  name: string;
  path: string;
}

export default function FolderView({
  dirPath,
  vaultPath,
  onOpenFile,
  onOpenFolder,
  onClose,
  onNewWindow,
  onBookmark,
  onOpenInNewPanel,
  canOpenInNewPanel,
  onTreeRefresh,
}: FolderViewProps) {
  const { t } = useTranslation();
  const { entries, loading, gone, sortSettings, changeSort, reload } = useFolderGallery(dirPath, vaultPath);
  const [sortOpen, setSortOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const sortRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  // ── 卡片右键菜单与操作对话框（与文件树同款） ──
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; entry: GalleryEntry } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<GalleryEntry | null>(null);
  const [moveSource, setMoveSource] = useState<GalleryEntry | null>(null);
  const [linkReq, setLinkReq] = useState<LinkUpdateRequest | null>(null);
  const alwaysUpdateLinksRef = useRef(false);

  const reloadAll = useCallback(() => {
    reload();
    onTreeRefresh();
  }, [reload, onTreeRefresh]);

  const deps: CardActionDeps = {
    rootPath: vaultPath ?? dirPath,
    reload: reloadAll,
    openFile: onOpenFile,
    openFolder: onOpenFolder,
    onNewWindow,
    onBookmark,
    onOpenInNewPanel,
    requestDelete: setDeleteTarget,
    requestMove: setMoveSource,
    requestLinkUpdate: setLinkReq,
    shouldAutoUpdateLinks: () => alwaysUpdateLinksRef.current,
  };
  const actionsFor = (entry: GalleryEntry) => buildCardActions(entry, deps);

  const openMenu = useCallback((e: React.MouseEvent, entry: GalleryEntry) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ x: e.clientX, y: e.clientY, entry });
  }, []);

  const handleDeleteConfirm = useCallback(async () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) return;
    try {
      await deleteEntry(target);
      reloadAll();
    } catch (err) {
      console.error(t("sidebar.error.deleteFailed"), err);
    }
  }, [deleteTarget, reloadAll, t]);

  const handleLinkUpdate = useCallback(
    async (mode: "always" | "once" | "skip") => {
      const req = linkReq;
      setLinkReq(null);
      if (!req) return;
      if (mode === "always") alwaysUpdateLinksRef.current = true;
      try {
        await applyLinkUpdate(req, vaultPath ?? dirPath, mode !== "skip");
        reloadAll();
      } catch (err) {
        console.error("移动失败:", err);
      }
    },
    [linkReq, vaultPath, dirPath, reloadAll],
  );

  const handleFolderSelect = useCallback(
    async (targetFolder: string) => {
      const src = moveSource;
      setMoveSource(null);
      if (!src) return;
      const targetPath = joinPath(targetFolder, src.name);
      if (targetPath === src.path) return;
      try {
        const impact = await computeLinkImpact(src.path, targetPath, src.isDirectory, vaultPath ?? dirPath);
        if (impact && !alwaysUpdateLinksRef.current) {
          setLinkReq(impact);
          return;
        }
        if (impact) await applyLinkUpdate(impact, vaultPath ?? dirPath, true);
        else await renameDocFile(src.path, targetPath, vaultPath ?? dirPath);
        reloadAll();
      } catch (err) {
        console.error("移动失败:", err);
      }
    },
    [moveSource, vaultPath, dirPath, reloadAll],
  );

  const menuItems: ContextMenuItem[] = ctxMenu
    ? ctxMenu.entry.isDirectory
      ? getFolderMenuItems(actionsFor(ctxMenu.entry), t)
      : getFileMenuItems(actionsFor(ctxMenu.entry), t, {
          canOpenInNewPanel,
          targetIsMarkdown: /\.(md|markdown)$/i.test(ctxMenu.entry.name),
        })
    : [];

  // 面包屑：vault 根 + 相对路径各段（可点击跳转任意祖先级）
  const crumbs = useMemo<{ root: Crumb | null; items: Crumb[] }>(() => {
    const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
    const sep = dirPath.includes("\\") ? "\\" : "/";
    const dir = norm(dirPath);
    const root = vaultPath ? norm(vaultPath) : null;
    if (root && dir.toLowerCase().startsWith(root.toLowerCase() + "/")) {
      const rootName = root.split("/").filter(Boolean).pop() || root;
      const segs = dir.slice(root.length + 1).split("/").filter(Boolean);
      let acc = vaultPath!.replace(/[\\/]+$/, "");
      const items = segs.map((s) => {
        acc = `${acc}${sep}${s}`;
        return { name: s, path: acc };
      });
      return { root: { name: rootName, path: vaultPath! }, items };
    }
    // 不在仓库内（兜底）：只显示当前目录名
    const base = dir.split("/").filter(Boolean).pop() || dir;
    return { root: null, items: [{ name: base, path: dirPath }] };
  }, [dirPath, vaultPath]);

  const dirCount = entries.filter((e) => e.isDirectory).length;
  const fileCount = entries.length - dirCount;

  // ── 网格（对齐 quiet page_grid）：卡宽目标 200–240，含文件夹时间距 24 否则 16 ──
  const hasFolders = dirCount > 0;
  const gap = hasFolders ? 24 : 16;
  const showGrid = loading || entries.length > 0;
  const [cols, setCols] = useState(4);
  const gridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const compute = () => {
      const avail = Math.max(el.clientWidth - 48, 1);
      const wide = Math.floor((avail + gap) / (200 + gap));
      const n =
        wide >= 4
          ? Math.max(4, Math.floor((avail + gap) / (240 + gap)))
          : Math.min(3, Math.max(1, Math.floor((avail + gap) / (160 + gap))));
      setCols(n);
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(el);
    return () => ro.disconnect();
  }, [gap, showGrid]);

  const gridStyle: CSSProperties = {
    gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
    gap,
  };

  // 目录切换：重置分页与滚动位置
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [dirPath]);

  // 排序菜单：点击外部关闭
  useEffect(() => {
    if (!sortOpen) return;
    const onDown = (e: MouseEvent) => {
      if (sortRef.current && !sortRef.current.contains(e.target as Node)) setSortOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [sortOpen]);

  // 大目录分批渲染：哨兵进入视口时追加一页
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const ob = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) setVisibleCount((c) => c + PAGE_SIZE);
      },
      { rootMargin: "400px" },
    );
    ob.observe(el);
    return () => ob.disconnect();
  }, [entries.length, visibleCount]);

  const currentSortKey =
    SORT_OPTIONS.find(
      (o) => o.sortBy === sortSettings.sortBy && o.sortOrder === sortSettings.sortOrder,
    )?.key ?? "nameAsc";

  const handleSortPick = (opt: { sortBy: SortBy; sortOrder: SortOrder }) => {
    const next: FileSortSettings = { sortBy: opt.sortBy, sortOrder: opt.sortOrder };
    changeSort(next);
    setSortOpen(false);
  };

  const parentDir = useMemo(() => {
    const clean = dirPath.replace(/[\\/]+$/, "");
    const idx = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
    return idx > 0 ? clean.slice(0, idx) : clean;
  }, [dirPath]);

  // 文件夹被删除 / 重命名
  if (gone) {
    return (
      <div className="folder-view folder-view-state">
        <div className="folder-view-state-box">
          <div className="folder-view-state-text">{t("folderView.gone")}</div>
          <div className="folder-view-state-actions">
            {parentDir !== dirPath && (
              <button type="button" className="folder-view-btn" onClick={() => onOpenFolder(parentDir)}>
                {t("folderView.backToParent")}
              </button>
            )}
            <button type="button" className="folder-view-btn" onClick={onClose}>
              {t("folderView.close")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="folder-view" ref={scrollRef}>
      <div className="folder-view-header">
        <nav className="folder-view-crumbs" aria-label="breadcrumb">
          {crumbs.root && (
            <>
              <button
                type="button"
                className="folder-view-crumb"
                onClick={() => onOpenFolder(crumbs.root!.path)}
                title={crumbs.root.path}
              >
                {crumbs.root.name}
              </button>
              {crumbs.items.length > 0 && <span className="folder-view-crumb-sep">/</span>}
            </>
          )}
          {crumbs.items.map((c, i) => {
            const last = i === crumbs.items.length - 1;
            return (
              <span key={c.path} className="folder-view-crumb-group">
                {last ? (
                  <span className="folder-view-crumb current" title={c.path}>{c.name}</span>
                ) : (
                  <button
                    type="button"
                    className="folder-view-crumb"
                    onClick={() => onOpenFolder(c.path)}
                    title={c.path}
                  >
                    {c.name}
                  </button>
                )}
                {!last && <span className="folder-view-crumb-sep">/</span>}
              </span>
            );
          })}
        </nav>

        <div className="folder-view-actions">
          <span className="folder-view-count">
            {t("folderView.subfolders", { count: dirCount })}
            {" · "}
            {t("folderView.documents", { count: fileCount })}
          </span>

          <div className="folder-view-sort" ref={sortRef}>
            <button
              type="button"
              className={`folder-view-icon-btn${sortOpen ? " active" : ""}`}
              title={t("folderView.sortTooltip")}
              onClick={() => setSortOpen((v) => !v)}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 6h13" />
                <path d="M3 12h9" />
                <path d="M3 18h5" />
                <path d="m17 8 4-4 4 4" transform="translate(-3 0)" />
                <path d="M18 4v16" />
              </svg>
            </button>
            {sortOpen && (
              <div className="folder-view-sort-menu" role="menu">
                {SORT_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    role="menuitem"
                    className={`folder-view-sort-item${opt.key === currentSortKey ? " active" : ""}`}
                    onClick={() => handleSortPick(opt)}
                  >
                    {t(`sidebar.sort.${opt.key}`)}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            className="folder-view-icon-btn"
            title={t("folderView.close")}
            onClick={onClose}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>

      {loading && entries.length === 0 ? (
        <div className="folder-view-grid" ref={gridRef} style={gridStyle}>
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="folder-view-skeleton">
              <div className="skeleton-visual" />
            </div>
          ))}
        </div>
      ) : entries.length === 0 ? (
        <div className="folder-view-state-box folder-view-empty">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          </svg>
          <div className="folder-view-state-text">{t("folderView.empty")}</div>
          <div className="folder-view-state-hint">{t("folderView.emptyHint")}</div>
        </div>
      ) : (
        <div className="folder-view-grid" ref={gridRef} style={gridStyle}>
          {entries.slice(0, visibleCount).map((entry) =>
            entry.isDirectory ? (
              <FolderCard
                key={entry.path}
                entry={entry}
                onOpen={onOpenFolder}
                onContextMenu={(ev) => openMenu(ev, entry)}
                onQuickNew={() => actionsFor(entry).onNewFile()}
                onQuickMenu={(pos) => setCtxMenu({ x: pos.x, y: pos.y, entry })}
              />
            ) : (
              <NoteCard
                key={entry.path}
                entry={entry}
                onOpen={onOpenFile}
                onContextMenu={(ev) => openMenu(ev, entry)}
              />
            ),
          )}
        </div>
      )}

      {visibleCount < entries.length && (
        <div ref={sentinelRef} className="folder-view-sentinel">
          <button
            type="button"
            className="folder-view-btn"
            onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
          >
            {t("folderView.loadMore")}
          </button>
        </div>
      )}

      {/* 右键菜单：与文件树同款组件与菜单项 */}
      {ctxMenu && (
        <ContextMenu x={ctxMenu.x} y={ctxMenu.y} items={menuItems} onClose={() => setCtxMenu(null)} />
      )}

      {/* 删除确认：与文件树同文案 */}
      <ConfirmDialog
        isOpen={deleteTarget !== null}
        title={t("sidebar.dialog.deleteConfirmTitle")}
        message={
          deleteTarget
            ? deleteTarget.isDirectory
              ? t("sidebar.dialog.deleteFolderConfirm", { name: deleteTarget.name })
              : t("sidebar.dialog.deleteFileConfirm", { name: deleteTarget.name })
            : ""
        }
        type="danger"
        onConfirm={() => void handleDeleteConfirm()}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* 重命名/移动的链接更新确认：与文件树同流程 */}
      <UpdateLinkDialog
        isOpen={linkReq !== null}
        filesCount={linkReq?.filesCount ?? 0}
        linksCount={linkReq?.linksCount ?? 0}
        imagePathsCount={linkReq?.imagePathsCount}
        onAlwaysUpdate={() => void handleLinkUpdate("always")}
        onUpdateOnce={() => void handleLinkUpdate("once")}
        onSkip={() => void handleLinkUpdate("skip")}
      />

      {/* 移动到文件夹选择器：与文件树同组件 */}
      <FolderPicker
        isOpen={moveSource !== null}
        vaultPath={vaultPath ?? dirPath}
        onSelect={(p) => void handleFolderSelect(p)}
        onCancel={() => setMoveSource(null)}
      />
    </div>
  );
}