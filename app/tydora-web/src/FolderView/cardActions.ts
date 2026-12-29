import { writeTextFile, mkdir, remove } from "@tauri-apps/plugin-fs";
import { invoke } from "@tauri-apps/api/core";
import i18n from "../i18n";
import { LinkIndexService } from "../wikilink";
import {
  type FileActions,
  renameDocFile,
  uniqueFilePath,
  uniqueDirPath,
  parentPath,
  joinPath,
  toVaultRelativePath,
  showToast,
  getAffectedLinkCountForFolder,
  countImagePathsAffected,
  rewriteWikiLinksForFolder,
  updateImagePathsForFolder,
} from "../Sidebar";
import type { GalleryEntry } from "./types";

/** 重命名/移动触发的链接更新请求（与文件树 UpdateLinkDialog 同口径） */
export interface LinkUpdateRequest {
  srcPath: string;
  targetPath: string;
  filesCount: number;
  linksCount: number;
  imagePathsCount?: number;
  isDirectory?: boolean;
}

export interface CardActionDeps {
  rootPath: string;
  /** 刷新画廊 + 文件树 */
  reload: () => void;
  openFile: (path: string) => void;
  openFolder: (path: string) => void;
  onNewWindow: (path: string) => void;
  onBookmark: (path: string, isDir: boolean) => void;
  onOpenInNewPanel: (path: string) => void;
  requestDelete: (entry: GalleryEntry) => void;
  requestMove: (entry: GalleryEntry) => void;
  requestLinkUpdate: (req: LinkUpdateRequest) => void;
  /** 会话内「总是更新链接」开关（与文件树行为一致） */
  shouldAutoUpdateLinks: () => boolean;
}

/** 计算重命名/移动的 wiki 链接与图片路径影响面（与文件树 handleFinishEdit 同口径） */
export async function computeLinkImpact(
  srcPath: string,
  targetPath: string,
  isDirectory: boolean,
  rootPath: string,
): Promise<LinkUpdateRequest | null> {
  if (isDirectory) {
    const [wiki, img] = await Promise.all([
      !LinkIndexService.isEmpty()
        ? getAffectedLinkCountForFolder(srcPath, targetPath, rootPath)
        : Promise.resolve({ filesCount: 0, linksCount: 0 }),
      countImagePathsAffected(srcPath, targetPath, rootPath),
    ]);
    if (wiki.filesCount > 0 || img.pathsCount > 0) {
      return {
        srcPath,
        targetPath,
        filesCount: wiki.filesCount,
        linksCount: wiki.linksCount,
        imagePathsCount: img.pathsCount,
        isDirectory: true,
      };
    }
    return null;
  }
  if (srcPath.endsWith(".md") && !LinkIndexService.isEmpty()) {
    const { filesCount, linksCount } = LinkIndexService.getAffectedLinkCount(srcPath, targetPath, rootPath);
    if (filesCount > 0) return { srcPath, targetPath, filesCount, linksCount };
  }
  return null;
}

/** 执行链接重写（可选）+ 重命名/移动 + 图片目录迁移（与文件树对话框确认逻辑一致） */
export async function applyLinkUpdate(
  req: LinkUpdateRequest,
  rootPath: string,
  updateLinks: boolean,
): Promise<void> {
  if (updateLinks) {
    if (req.isDirectory) {
      const tasks: Promise<unknown>[] = [];
      if (req.linksCount > 0) tasks.push(rewriteWikiLinksForFolder(req.srcPath, req.targetPath, rootPath));
      if (req.imagePathsCount != null && req.imagePathsCount > 0) {
        tasks.push(updateImagePathsForFolder(req.srcPath, req.targetPath, rootPath));
      }
      if (tasks.length > 0) await Promise.all(tasks);
    } else {
      await LinkIndexService.rewriteWikiLinks(req.srcPath, req.targetPath, rootPath);
    }
  }
  await renameDocFile(req.srcPath, req.targetPath, rootPath);
}

/** 删除条目（递归，与文件树删除一致；确认弹窗由调用方负责） */
export async function deleteEntry(entry: GalleryEntry): Promise<void> {
  await remove(entry.path, { recursive: true });
}

/**
 * 为画廊卡片构造与文件树完全同款的右键菜单回调集。
 * 菜单项本身复用 Sidebar 导出的 getFileMenuItems / getFolderMenuItems。
 */
export function buildCardActions(entry: GalleryEntry, deps: CardActionDeps): FileActions {
  const t = i18n.t;
  const targetDir = entry.isDirectory ? entry.path : parentPath(entry.path);

  const createFile = async (ext: string, content: string) => {
    try {
      const filePath = await uniqueFilePath(targetDir, "untitled", ext);
      await writeTextFile(filePath, content);
      deps.reload();
      deps.openFile(filePath);
    } catch (err) {
      console.error(t("sidebar.error.newFileFailed"), err);
    }
  };

  const renameOrMove = async (targetPath: string) => {
    if (targetPath === entry.path) return;
    try {
      const impact = await computeLinkImpact(entry.path, targetPath, entry.isDirectory, deps.rootPath);
      if (impact && !deps.shouldAutoUpdateLinks()) {
        deps.requestLinkUpdate(impact);
        return;
      }
      if (impact) await applyLinkUpdate(impact, deps.rootPath, true);
      else await renameDocFile(entry.path, targetPath, deps.rootPath);
      deps.reload();
    } catch (err) {
      console.error("重命名失败:", err);
    }
  };

  return {
    onOpen: () => (entry.isDirectory ? deps.openFolder(entry.path) : deps.openFile(entry.path)),
    onNewFile: () => {
      void createFile(".md", "");
    },
    onNewFolder: async () => {
      try {
        const dirPath = await uniqueDirPath(targetDir, "新建文件夹");
        await mkdir(dirPath);
        deps.reload();
      } catch (err) {
        console.error(t("sidebar.error.newFolderFailed"), err);
      }
    },
    onNewWhiteboard: () => {
      void createFile(".canvas", '{"nodes":[],"edges":[]}');
    },
    onSearch: () => {},
    onRename: async () => {
      const input = window.prompt(t("dialog.renamePrompt"), entry.name);
      if (input === null) return;
      const newName = input.trim();
      if (!newName || newName === entry.name) return;
      await renameOrMove(joinPath(parentPath(entry.path), newName));
    },
    onDuplicate: async () => {
      try {
        await invoke("duplicate_file", { path: entry.path });
        showToast(t("sidebar.toast.duplicated"));
        deps.reload();
      } catch (err) {
        console.error(t("sidebar.error.duplicateFailed"), err);
        showToast(t("sidebar.error.duplicateFailed"));
      }
    },
    onDuplicateAndCopy: async () => {
      try {
        await invoke("duplicate_file", { path: entry.path });
        await invoke("copy_file_to_clipboard", { path: entry.path });
        showToast(t("sidebar.toast.duplicatedAndCopied"));
        deps.reload();
      } catch (err) {
        console.error(t("sidebar.error.duplicateAndCopyFailed"), err);
        showToast(t("sidebar.error.duplicateAndCopyFailed"));
      }
    },
    onCopyFile: async () => {
      try {
        await invoke("copy_file_to_clipboard", { path: entry.path });
        showToast(t("sidebar.toast.fileCopiedToClipboard"));
      } catch (err) {
        console.error(t("sidebar.error.copyToClipboardFailed"), err);
        showToast(t("sidebar.error.copyToClipboardFailed"));
      }
    },
    onDelete: () => deps.requestDelete(entry),
    onCopyPath: () => {
      navigator.clipboard
        .writeText(entry.path)
        .then(() => showToast(t("sidebar.toast.pathCopied")))
        .catch(() => {
          window.prompt(t("sidebar.file.filePath"), entry.path);
        });
    },
    onCopyRelativePath: () => {
      const relativePath = toVaultRelativePath(entry.path, deps.rootPath);
      navigator.clipboard
        .writeText(relativePath)
        .then(() => showToast(t("sidebar.toast.pathCopied")))
        .catch(() => {
          window.prompt(t("sidebar.file.filePath"), relativePath);
        });
    },
    onOpenLocation: async () => {
      try {
        await invoke("open_file_location", { filePath: entry.path });
      } catch (err) {
        console.error(t("sidebar.error.openLocationFailed"), err);
      }
    },
    onOpenTerminal: async () => {
      try {
        await invoke("open_in_terminal", { path: entry.path });
      } catch (err) {
        console.error(t("sidebar.error.openTerminalFailed"), err);
      }
    },
    onNewWindow: () => deps.onNewWindow(entry.path),
    onBookmark: () => deps.onBookmark(entry.path, entry.isDirectory),
    onMoveTo: () => deps.requestMove(entry),
    onOpenInNewPanel: () => deps.onOpenInNewPanel(entry.path),
  };
}