// 文档卡（对齐 quiet-md doc_card）：5:6 竖版"纸张"，标题在卡内顶部，
// 正文微缩摘要或封面图在其下，底部渐隐叠修改时间；暗色顶光渐变纸面。

import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { FileTreeIcon } from "../SidebarFileIcons";
import { MarkdownMini } from "./MarkdownMini";
import type { GalleryEntry } from "./types";

const MD_RE = /\.(md|markdown|mdx)$/i;

/** "9月14日 22:38" / "Sep 14, 22:38"：月日 + 时分，随界面语言 */
function formatTime(ms: number | null, lang: string): string {
  if (!ms) return "";
  try {
    return new Intl.DateTimeFormat(lang, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ms));
  } catch {
    return "";
  }
}

export function NoteCard({
  entry,
  onOpen,
  onContextMenu,
}: {
  entry: GalleryEntry;
  onOpen: (path: string) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  const { i18n } = useTranslation();
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => setImgFailed(false), [entry.firstImage]);

  const isMd = MD_RE.test(entry.name);
  const title = isMd ? entry.name.replace(MD_RE, "") : entry.name;
  const cover =
    isMd && entry.firstImage && !imgFailed ? convertFileSrc(entry.firstImage) : null;
  const mini = isMd && entry.previewMarkdown ? entry.previewMarkdown : null;
  const hasFoot = !!cover || !!mini || (isMd && !!entry.excerpt);

  return (
    <button
      type="button"
      className="note-card"
      onClick={() => onOpen(entry.path)}
      onContextMenu={onContextMenu}
      title={entry.path}
    >
      <div className="note-card-face">
        <div className="note-card-title">{title}</div>
        {mini ? (
          <div className="note-card-md">
            <div className="note-card-md-page">
              <MarkdownMini source={mini} docPath={entry.path} />
            </div>
          </div>
        ) : cover ? (
          <div className="note-card-cover">
            <img src={cover} alt="" loading="lazy" onError={() => setImgFailed(true)} />
          </div>
        ) : isMd && entry.excerpt ? (
          <p className="note-card-excerpt">{entry.excerpt}</p>
        ) : (
          <div className="note-card-fileicon">
            <FileTreeIcon name={entry.name} isDirectory={false} />
          </div>
        )}
        {hasFoot && (
          <>
            <div className="note-card-foot" />
            <span className="note-card-time">{formatTime(entry.mtime, i18n.language)}</span>
          </>
        )}
      </div>
    </button>
  );
}