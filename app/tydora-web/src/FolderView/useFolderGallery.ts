// 文件夹画廊数据 hook：一次 IPC 拉取整层数据（Rust get_folder_gallery），
// 模块级缓存 + stale-while-revalidate + 文件监听防抖刷新 + 排序与文件树同步。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import {
  loadSortSettings,
  saveSortSettings,
  sortFileEntries,
  FILE_SORT_CHANGED_EVENT,
  type FileSortSettings,
} from "../utils/fileSort";
import { isWelcomeVaultPath, welcomeVaultVisibleDocs } from "../services/welcomeVault";
import type { GalleryEntry } from "./types";

interface FsEvent {
  kind: string;
  paths: string[];
}

// 模块级缓存：dirPath → 条目。切换文件夹再切回时先显示缓存，后台静默刷新。
const galleryCache = new Map<string, GalleryEntry[]>();

const normKey = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

function joinPath(parent: string, child: string): string {
  const sep = parent.includes("\\") ? "\\" : "/";
  const clean = parent.endsWith("/") || parent.endsWith("\\") ? parent.slice(0, -1) : parent;
  return `${clean}${sep}${child}`;
}

function parentOf(p: string): string {
  const norm = p.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx > 0 ? norm.slice(0, idx) : norm;
}

export function useFolderGallery(dirPath: string, vaultPath: string | null) {
  const { i18n } = useTranslation();
  const [entries, setEntries] = useState<GalleryEntry[]>(
    () => galleryCache.get(normKey(dirPath)) ?? [],
  );
  const [loading, setLoading] = useState(!galleryCache.has(normKey(dirPath)));
  const [gone, setGone] = useState(false);
  const [sortSettings, setSortSettings] = useState<FileSortSettings>(loadSortSettings);
  const genRef = useRef(0);

  const load = useCallback(
    async (background = false) => {
      const gen = ++genRef.current;
      if (!background) setLoading(true);
      try {
        const raw = await invoke<Omit<GalleryEntry, "path">[]>("get_folder_gallery", {
          dirPath,
          excerptChars: 200,
          childPreviewCount: 3,
        });
        if (gen !== genRef.current) return;
        const list: GalleryEntry[] = raw.map((e) => ({ ...e, path: joinPath(dirPath, e.name) }));
        galleryCache.set(normKey(dirPath), list);
        setEntries(list);
        setGone(false);
      } catch {
        if (gen !== genRef.current) return;
        // Rust 侧目录不存在时报错：文件夹被删除 / 重命名
        galleryCache.delete(normKey(dirPath));
        setEntries([]);
        setGone(true);
      } finally {
        if (gen === genRef.current) setLoading(false);
      }
    },
    [dirPath],
  );

  // 目录切换：先用缓存立即显示，再后台刷新
  useEffect(() => {
    const cached = galleryCache.get(normKey(dirPath));
    setEntries(cached ?? []);
    setGone(false);
    setLoading(!cached);
    void load(!!cached);
  }, [dirPath, load]);

  // 文件监听：本目录或直接子项变化时防抖刷新（与 useVaultWatcher 共用 vault://changed 事件）
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unlisten = listen<FsEvent>("vault://changed", (event) => {
      const { paths } = event.payload;
      const key = normKey(dirPath);
      const relevant = paths.some((p) => {
        const np = normKey(p);
        return np === key || parentOf(np) === key;
      });
      if (!relevant) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        galleryCache.delete(normKey(dirPath));
        void load(true);
      }, 400);
    });
    return () => {
      unlisten.then((fn) => fn());
      clearTimeout(timer);
    };
  }, [dirPath, load]);

  // 排序设置跨组件同步（文件树 / 另一侧栏修改时跟随）
  useEffect(() => {
    const onSortChanged = (e: Event) => {
      const settings = (e as CustomEvent<FileSortSettings>).detail;
      if (settings) setSortSettings(settings);
    };
    window.addEventListener(FILE_SORT_CHANGED_EVENT, onSortChanged);
    return () => window.removeEventListener(FILE_SORT_CHANGED_EVENT, onSortChanged);
  }, []);

  const changeSort = useCallback((settings: FileSortSettings) => {
    saveSortSettings(settings); // 持久化 + 派发事件通知文件树
    setSortSettings(settings);
  }, []);

  // 介绍仓库：与文件树同口径，按界面语言过滤文档并强制文档清单顺序
  const sorted = useMemo(() => {
    if (isWelcomeVaultPath(vaultPath)) {
      const visible = welcomeVaultVisibleDocs(i18n.language);
      const dirs = sortFileEntries(entries.filter((e) => e.isDirectory), sortSettings);
      const files = entries
        .filter((e) => !e.isDirectory && visible.includes(e.name))
        .sort((a, b) => visible.indexOf(a.name) - visible.indexOf(b.name));
      return [...dirs, ...files];
    }
    return sortFileEntries(entries, sortSettings);
  }, [entries, sortSettings, vaultPath, i18n.language]);

  return { entries: sorted, loading, gone, sortSettings, changeSort, reload: () => load(true) };
}