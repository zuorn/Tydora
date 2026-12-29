// ── 文件排序共享模块 ─────────────────────────────────────────────────
// 文件树（Sidebar）与文件夹画廊视图（FolderView）共用同一份排序设置与
// 比较器，保证两处顺序始终一致（对齐 quiet-md #479 的一致性约束）。

export type SortBy = "name" | "created" | "modified";
export type SortOrder = "asc" | "desc";

export interface FileSortSettings {
  sortBy: SortBy;
  sortOrder: SortOrder;
}

export const DEFAULT_SORT: FileSortSettings = { sortBy: "name", sortOrder: "asc" };
export const SORT_KEY = "zmd-file-sort-settings";

/** 排序设置变更事件：saveSortSettings 时派发，文件树 / 画廊视图各自监听刷新 */
export const FILE_SORT_CHANGED_EVENT = "zmd-file-sort-changed";

export function loadSortSettings(): FileSortSettings {
  try {
    const raw = localStorage.getItem(SORT_KEY);
    return raw ? { ...DEFAULT_SORT, ...JSON.parse(raw) } : DEFAULT_SORT;
  } catch {
    return DEFAULT_SORT;
  }
}

export function saveSortSettings(settings: FileSortSettings): void {
  try {
    localStorage.setItem(SORT_KEY, JSON.stringify(settings));
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent<FileSortSettings>(FILE_SORT_CHANGED_EVENT, { detail: settings }));
  } catch {}
}

/** 可排序条目的最小结构（TreeNode / GalleryEntry 均满足） */
export interface SortableEntry {
  name: string;
  isDirectory: boolean;
  mtime?: number | null;
  ctime?: number | null;
}

/** 目录优先；再按名称 / 创建时间 / 修改时间排序，相等时回落名称 */
export function sortFileEntries<T extends SortableEntry>(nodes: T[], settings: FileSortSettings): T[] {
  const { sortBy, sortOrder } = settings;
  const dir = sortOrder === "asc" ? 1 : -1;
  return [...nodes].sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    switch (sortBy) {
      case "created": {
        const cmp = (a.ctime ?? 0) - (b.ctime ?? 0);
        return cmp === 0 ? a.name.localeCompare(b.name) : cmp * dir;
      }
      case "modified": {
        const cmp = (a.mtime ?? 0) - (b.mtime ?? 0);
        return cmp === 0 ? a.name.localeCompare(b.name) : cmp * dir;
      }
      default:
        return a.name.localeCompare(b.name) * dir;
    }
  });
}