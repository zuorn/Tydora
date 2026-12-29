// 子文件夹卡（对齐 quiet-md folder_card）：5:6 cell 内含 tab 的玻璃文件夹。
// 背板 + 3 张扇形纸（前纸不倾斜、承载首个子笔记的真实微缩预览或照片打印）
// + 49%/54% 阶梯斜切的磨砂玻璃前脸；名称与计数压在玻璃内侧左下。
// hover：纸张依次弹起、前脸微仰（CSS 近似 quiet 的弹簧动效）。

import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import type { GalleryEntry } from "./types";

export function FolderCard({
  entry,
  onOpen,
  onContextMenu,
  onQuickNew,
  onQuickMenu,
}: {
  entry: GalleryEntry;
  onOpen: (path: string) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  /** hover「+」：在该文件夹内新建 Markdown 文档 */
  onQuickNew?: () => void;
  /** hover「⋮」：在按钮位置打开右键菜单 */
  onQuickMenu?: (pos: { x: number; y: number }) => void;
}) {
  const { t } = useTranslation();
  const preview = entry.childPreview;
  const photoSrc = preview?.firstImage ?? entry.folderFirstImage;
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => setImgFailed(false), [photoSrc]);
  const photo = photoSrc && !imgFailed ? convertFileSrc(photoSrc) : null;
  const frontTitle = preview?.name ?? entry.childNotes?.[0] ?? "";

  return (
    <div
      role="button"
      tabIndex={0}
      className="folder-card"
      onClick={() => onOpen(entry.path)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(entry.path);
        }
      }}
      onContextMenu={onContextMenu}
      title={entry.path}
    >
      <div className="folder-card-cell">
        <div className="folder-card-plate" />

        <div className="folder-card-papers">
          {/* 后两张：素描画线，扇形错落 */}
          <div className="folder-paper paper-back-2">
            <span className="paper-line" />
            <span className="paper-line" />
            <span className="paper-line short" />
          </div>
          <div className="folder-paper paper-back-1">
            <span className="paper-line" />
            <span className="paper-line short" />
            <span className="paper-line" />
          </div>
          {/* 前纸：永不倾斜，真实内容 */}
          <div className="folder-paper paper-front">
            {photo ? (
              <img
                className="paper-photo"
                src={photo}
                alt=""
                loading="lazy"
                onError={() => setImgFailed(true)}
              />
            ) : (
              <>
                {frontTitle && <div className="paper-front-title">{frontTitle}</div>}
                {preview?.excerpt ? (
                  <p className="paper-front-excerpt">{preview.excerpt}</p>
                ) : (
                  <>
                    <span className="paper-line" />
                    <span className="paper-line" />
                    <span className="paper-line short" />
                  </>
                )}
              </>
            )}
          </div>
        </div>

        <div className="folder-card-glass">
          <div className="folder-card-label">
            <span className="folder-card-name">{entry.name}</span>
            <span className="folder-card-count">
              {t("folderView.items", { count: entry.childCount ?? 0 })}
            </span>
          </div>
          {(onQuickNew || onQuickMenu) && (
            <div className="folder-card-actions">
              {onQuickNew && (
                <button
                  type="button"
                  className="folder-card-action"
                  title={t("sidebar.contextMenu.newFile")}
                  aria-label={t("sidebar.contextMenu.newFile")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onQuickNew();
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </button>
              )}
              {onQuickMenu && (
                <button
                  type="button"
                  className="folder-card-action"
                  title={t("sidebar.contextMenu.more", { defaultValue: "更多操作" })}
                  aria-label={t("sidebar.contextMenu.more", { defaultValue: "更多操作" })}
                  onClick={(e) => {
                    e.stopPropagation();
                    const r = e.currentTarget.getBoundingClientRect();
                    onQuickMenu({ x: r.right, y: r.bottom });
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="none">
                    <circle cx="12" cy="5" r="1.8" />
                    <circle cx="12" cy="12" r="1.8" />
                    <circle cx="12" cy="19" r="1.8" />
                  </svg>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}