// 文件夹画廊视图数据类型（与 Rust get_folder_gallery 的 GalleryEntry 对应）

export interface ChildPreview {
  /** 笔记名（不含扩展名） */
  name: string;
  excerpt: string | null;
  firstImage: string | null;
}

export interface GalleryEntry {
  name: string;
  isDirectory: boolean;
  isFile: boolean;
  mtime: number | null;
  ctime: number | null;
  size: number | null;
  /** Markdown 文档正文摘要（已剥离 frontmatter 与语法标记） */
  excerpt: string | null;
  /** Markdown 文档正文开头原文（保留语法，卡片微缩渲染用） */
  previewMarkdown: string | null;
  /** Markdown 文档首个本地图片的绝对路径（封面） */
  firstImage: string | null;
  /** 子目录非隐藏子项数量 */
  childCount: number | null;
  /** 子目录前 N 个 Markdown 笔记名（不含扩展名） */
  childNotes: string[] | null;
  /** 子目录首个 Markdown 子笔记的微缩预览（文件夹卡前纸） */
  childPreview: ChildPreview | null;
  /** 子目录子项中首个图片文件的绝对路径 */
  folderFirstImage: string | null;
  /** 绝对路径（前端拼接） */
  path: string;
}