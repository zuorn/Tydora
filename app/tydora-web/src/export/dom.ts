// 导出相关的 DOM / CSS 工具函数
import { readFile } from "@tauri-apps/plugin-fs";
import { invoke } from "@tauri-apps/api/core";
import appIconUrl from "../assets/icon.png?inline";
import { DEFAULT_CODE_FONT_STACK, DEFAULT_EDITOR_FONT_STACK } from "../utils/systemFonts";

/** IR 模式当前生效的字体/排版与主题变量，作为导出预览和所有导出文件的唯一字体来源 */
export interface ExportTypography {
  editorFont: string;
  editorFontSize: string;
  editorLineHeight: string;
  /** IR 顶层块之间的实际间距（flex gap 计算值，如 "9px"） */
  paragraphSpacing: string;
  codeFont: string;
  codeFontSize: string;
  codeLineHeight: string;
  /** documentElement 上生效的自定义属性（含用户设置与自定义主题覆盖） */
  rootVars: Record<string, string>;
  /** 当前已加载的跨域网页字体链接，需随导出 HTML/预览一起加载 */
  webFontLinks: string[];
}

/** 采集 IR 模式实际显示的字体/排版参数与根 CSS 变量 */
export function collectExportTypography(): ExportTypography {
  const rootStyle = getComputedStyle(document.documentElement);
  const irEditor = document.querySelector(".tiptap-editor .tiptap") as HTMLElement | null;
  const editorStyle = irEditor ? getComputedStyle(irEditor) : null;
  const irPre = irEditor?.querySelector("pre") as HTMLElement | null;
  const preStyle = irPre ? getComputedStyle(irPre) : null;
  const rootVar = (name: string) => rootStyle.getPropertyValue(name).trim();

  const rootVars: Record<string, string> = {};
  for (const prop of Array.from(rootStyle)) {
    if (!prop.startsWith("--")) continue;
    const value = rootStyle.getPropertyValue(prop).trim();
    if (value) rootVars[prop] = value;
  }

  const webFontLinks = Array.from(
    document.querySelectorAll<HTMLLinkElement>(
      'link[rel="stylesheet"][id="lxgw-wenkai-font"], link[rel="stylesheet"][id="lxgw-xinxihei-font"]',
    ),
  )
    .map((link) => link.href)
    .filter(Boolean);

  return {
    editorFont: editorStyle?.fontFamily || rootVar("--editor-font") || DEFAULT_EDITOR_FONT_STACK,
    editorFontSize: editorStyle?.fontSize || rootVar("--editor-font-size") || "16px",
    editorLineHeight: editorStyle?.lineHeight || rootVar("--editor-line-height") || "1.6",
    paragraphSpacing:
      (editorStyle?.rowGap && editorStyle.rowGap !== "normal" ? editorStyle.rowGap : "") ||
      rootVar("--editor-paragraph-spacing") ||
      "0.5em",
    codeFont: rootVar("--font-mono") || preStyle?.fontFamily || DEFAULT_CODE_FONT_STACK,
    codeFontSize: rootVar("--font-mono-size") || preStyle?.fontSize || "14px",
    codeLineHeight: rootVar("--code-line-height") || preStyle?.lineHeight || "1.5",
    rootVars,
    webFontLinks,
  };
}

/** 生成导出 HTML/预览共用的根变量声明（含固化后的 IR 字体变量） */
export function buildExportRootCss(typography: ExportTypography): string {
  const lines = Object.entries(typography.rootVars).map(([k, v]) => `  ${k}: ${v};`);
  lines.push(
    `  --export-editor-font: ${typography.editorFont};`,
    `  --export-editor-font-size: ${typography.editorFontSize};`,
    `  --export-editor-line-height: ${typography.editorLineHeight};`,
    `  --export-editor-paragraph-spacing: ${typography.paragraphSpacing};`,
    `  --export-code-font: ${typography.codeFont};`,
    `  --export-code-font-size: ${typography.codeFontSize};`,
    `  --export-code-line-height: ${typography.codeLineHeight};`,
  );
  return `:root {\n${lines.join("\n")}\n}`;
}

/** 收集当前页面所有同源 <style> 的 CSS 文本（用于自包含 HTML 导出） */
export function collectDocumentCSS(): string {
  let css = "";
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = sheet.cssRules;
      if (!rules) continue;
      for (const rule of Array.from(rules)) {
        css += rule.cssText + "\n";
      }
    } catch {
      // 跨域样式表无法读取，跳过
    }
  }
  return css;
}

/** 把 Uint8Array 转为 base64 字符串（浏览器环境，分块避免栈溢出） */
function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...Array.from(bytes.subarray(i, i + chunk)));
  }
  return btoa(binary);
}

function mimeFromPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() || "";
  const map: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    bmp: "image/bmp",
    svg: "image/svg+xml",
    ico: "image/x-icon",
    avif: "image/avif",
  };
  return map[ext] || "application/octet-stream";
}

/** 根据文件头魔数识别图片 MIME，避免扩展名未知/缺失时 data URL 无法被浏览器解码为图片 */
function detectImageMime(bytes: Uint8Array, fallbackPath: string): string {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return "image/gif";
  }
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return "image/webp";
  }
  if (bytes.length >= 4 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "image/bmp";
  }
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) {
    return "image/x-icon";
  }
  // SVG 是文本格式，检测 <svg 声明
  if (bytes.length >= 4) {
    const head = new TextDecoder().decode(bytes.subarray(0, 512)).replace(/^\uFEFF/, "").trimStart();
    if (head.startsWith("<svg") || head.startsWith("<?xml") || head.startsWith("<!--")) {
      if (head.toLowerCase().includes("<svg")) return "image/svg+xml";
    }
  }
  return mimeFromPath(fallbackPath);
}

/**
 * 本地图片文件 → data URL 缓存。
 * 导出内容每次变化都会触发重新构建，若每次都重新读文件 + base64 编码，大图会显著拖慢速度；
 * 同一路径的图片在 TTL 内复用缓存，避免重复导出时反复读文件（图片文件变更后可调用 clearInlineImageCache 立即清除）。
 */
const localImageDataUrlCache = new Map<string, { dataUrl: string; ts: number }>();
const LOCAL_IMAGE_CACHE_TTL = 60_000;

/** 清空本地图片 data URL 缓存（图片文件变更后可调用） */
export function clearInlineImageCache(): void {
  localImageDataUrlCache.clear();
}

/** 读取本地图片文件并转为 data: URI（带短时缓存，避免重复导出时反复读文件） */
async function readLocalImageAsDataUrl(path: string): Promise<string> {
  const cached = localImageDataUrlCache.get(path);
  if (cached && Date.now() - cached.ts < LOCAL_IMAGE_CACHE_TTL) return cached.dataUrl;
  const data = await readFile(path);
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
  const dataUrl = `data:${detectImageMime(bytes, path)};base64,${uint8ToBase64(bytes)}`;
  localImageDataUrlCache.set(path, { dataUrl, ts: Date.now() });
  return dataUrl;
}

/** 等待单个 <img> 加载完成（load/error），超时兜底，避免图片未就绪导致测量/渲染异常 */
function waitForImageLoad(img: HTMLImageElement, timeoutMs = 10000): Promise<void> {
  return new Promise((resolve) => {
    if (img.complete) {
      resolve();
      return;
    }
    const timer = window.setTimeout(done, timeoutMs);
    function done() {
      window.clearTimeout(timer);
      img.removeEventListener("load", done);
      img.removeEventListener("error", done);
      resolve();
    }
    img.addEventListener("load", done);
    img.addEventListener("error", done);
  });
}

/** 解析 Tauri asset:// 协议 URL，得到本地绝对路径 */
function decodeAssetUrl(url: string): string {
  return decodeURIComponent(url.replace(/^asset:\/\/localhost\//, "").replace(/^asset:\/\//, ""));
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/**
 * 将导出内容中的所有本地/远程图片内联为 data: URI，使其自包含。
 * - 带 data-abs-path 的本地图片：直接读文件
 * - asset:// 图片：解码路径后读文件
 * - http(s) 远程图片：经 Rust 代理下载为 data URL
 * - 其他非 data: 图片（如相对路径、Vite 资源路径等）：通过 fetch 转换为 data URI
 */
export async function inlineImages(root: HTMLElement): Promise<void> {
  const imgs = Array.from(root.querySelectorAll("img"));
  // 并行处理所有图片：文件读取、远程下载、图片解码可以同时进行，多图时显著提速
  await Promise.all(
    imgs.map(async (img) => {
      const abs = img.getAttribute("data-abs-path");
      const src = img.getAttribute("src") || "";
      try {
        if (abs) {
          img.src = await readLocalImageAsDataUrl(abs);
        } else if (src.startsWith("asset://")) {
          img.src = await readLocalImageAsDataUrl(decodeAssetUrl(src));
        } else if (src.startsWith("http://") || src.startsWith("https://")) {
          if (/^https?:\/\/asset\.localhost\//.test(src)) {
            // protocol-asset 下 convertFileSrc 返回的 http://asset.localhost/... 格式：解析为本地路径
            img.src = await readLocalImageAsDataUrl(decodeAssetUrl(src.replace(/^https?:\/\/asset\.localhost\//, "asset://")));
          } else {
            // src 可能为已编码或空格/竖线形式，由 Rust 端 encode_url_safe 统一处理
            const tryFetch = async (refresh: boolean) => {
              const dataUrl = await invoke<string>("fetch_remote_image", { url: src, refresh });
              img.src = dataUrl;
              await waitForImageLoad(img);
            };
            try {
              await tryFetch(false);
            } catch {
              await tryFetch(true);
            }
          }
        } else if (!src.startsWith("data:")) {
          // 处理相对路径、Vite 资源路径等本地资源，通过 fetch 转为 data URI
          const response = await fetch(src);
          if (response.ok) {
            const blob = await response.blob();
            img.src = await blobToDataUrl(blob);
          }
        }
        // 设置 data URL 后等待图片真正加载完成，确保后续分页测量 / 渲染时图片已就绪（高度非 0）
        await waitForImageLoad(img);
      } catch (e) {
        console.warn("[export] 内联图片失败:", { src, abs }, e);
      }
    }),
  );
}

/**
 * 把 mermaid 的 <svg> 栅格化为 PNG <img>，供 Word(.docx) 导出使用
 * （html-to-docx 对原始 svg 支持不佳，转成图片更稳妥）。
 */
export async function rasterizeMermaidSvgsForDocx(root: HTMLElement): Promise<void> {
  const nodes = Array.from(
    root.querySelectorAll("[data-type='mermaid'], .mermaid-node"),
  ) as HTMLElement[];
  for (const node of nodes) {
    const svg = node.querySelector(".mermaid-preview svg") as SVGSVGElement | null;
    if (!svg) continue;
    try {
      const { dataUrl, width, height } = await svgToPngDataUrl(svg);
      // 将整个 mermaid-node 内容替换为一张居中的 <img>
      // 同时设置 data: src 保证后续 imageBlock 能正确读取
      node.innerHTML = "";
      const img = document.createElement("img");
      img.src = dataUrl;
      img.alt = "diagram";
      // 将 SVG 原始逻辑尺寸写入属性，docx 转换器据此计算比例
      img.setAttribute("width", String(width));
      img.setAttribute("height", String(height));
      img.style.maxWidth = "100%";
      img.style.height = "auto";
      img.style.display = "block";
      img.style.margin = "0 auto";
      // 保留 data-type 属性让 docx 转换器识别
      node.setAttribute("data-type", "mermaid");
      node.style.textAlign = "center";
      node.style.padding = "12px 0";
      node.appendChild(img);
    } catch (e) {
      console.warn("[export] mermaid svg 栅格化失败:", e);
    }
  }
}

function svgToPngDataUrl(svg: SVGSVGElement): Promise<{ dataUrl: string; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const xml = new XMLSerializer().serializeToString(svg);
    const svg64 = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
    const img = new Image();
    img.onload = () => {
      const scale = 2;
      let w = 0;
      let h = 0;

      // 1. Mermaid SVG 通常没有显式 width/height，但 viewBox 最准确地描述内容边界
      const vb = svg.viewBox.baseVal;
      if (vb && vb.width && vb.height) {
        w = vb.width;
        h = vb.height;
      }

      // 2. 兜底：用 getBBox 获取内容实际包围盒
      if ((!w || !h) && svg.getBBox) {
        try {
          const bbox = svg.getBBox();
          if (bbox.width && bbox.height) {
            w = bbox.width;
            h = bbox.height;
          }
        } catch {
          // ignore
        }
      }

      // 3. 再用 width/height 属性或渲染尺寸兜底
      if (!w) w = svg.width.baseVal.value || svg.clientWidth || img.naturalWidth || 600;
      if (!h) h = svg.height.baseVal.value || svg.clientHeight || img.naturalHeight || 400;

      if (!w || !h) {
        const rect = svg.getBoundingClientRect();
        w = rect.width || w || 600;
        h = rect.height || h || 400;
      }

      // 限制最大宽度，避免生成超大 PNG（viewBox 可能非常大）
      const MAX_PNG_WIDTH = 2400;
      if (w > MAX_PNG_WIDTH) {
        h = Math.round((h * MAX_PNG_WIDTH) / w);
        w = MAX_PNG_WIDTH;
      }

      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(w * scale);
      canvas.height = Math.ceil(h * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) return reject(new Error("无法创建 canvas 上下文"));
      ctx.scale(scale, scale);
      // 先填充白底：Mermaid SVG 背景通常透明，Word/PDF 中需要明确白色背景
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      resolve({
        dataUrl: canvas.toDataURL("image/png"),
        width: Math.ceil(w),
        height: Math.ceil(h),
      });
    };
    img.onerror = () => reject(new Error("SVG 加载失败"));
    img.src = svg64;
  });
}

/**
 * 创建导出文件顶部的 header：左侧文件名，右侧「创作于 Tydora」品牌角标
 */
function createExportHeader(title?: string): HTMLElement {
  const header = document.createElement("div");
  header.className = "export-app-header";
  Object.assign(header.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "16px",
    paddingBottom: "12px",
    marginBottom: "18px",
    borderBottom: "1px solid var(--border, #e5e7eb)",
  } as CSSStyleDeclaration);

  if (title) {
    const name = document.createElement("span");
    name.className = "export-header-title";
    name.textContent = title;
    // 文件名过长时省略号截断，避免挤压右侧品牌标识
    Object.assign(name.style, {
      flex: "1",
      minWidth: "0",
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
      fontSize: "14px",
      fontWeight: "500",
      color: "var(--text-primary, #1f2330)",
    } as CSSStyleDeclaration);
    header.appendChild(name);
  }

  const brand = document.createElement("span");
  brand.style.cssText =
    "display:flex;align-items:center;gap:6px;flex-shrink:0;";
  brand.innerHTML = `
    <img src="${appIconUrl}" alt="Tydora" style="width:18px;height:18px;flex-shrink:0;border-radius:4px;" />
    <span style="font-size:14px;font-weight:400;color:var(--text-secondary, #8a8f9c);letter-spacing:0.5px;">创作于 Tydora</span>
  `;
  header.appendChild(brand);
  return header;
}

/**
 * 把从编辑器克隆来的内容元素清理后挂到屏幕外容器，保证布局正常（供栅格化/截图）。
 * 返回容器与清理函数。
 */
export function prepareExportElement(
  raw: HTMLElement,
  themeName: string,
  forceLightTheme = false,
  title?: string,
  typography?: ExportTypography,
): { container: HTMLElement; cleanup: () => void } {
  // 清理编辑器专属 DOM
  raw.removeAttribute("contenteditable");
  raw.classList.add("tiptap-export-content");
  // 固化 IR 实测块间距，避免预览与导出文件受根变量缺失影响
  if (typography) raw.style.rowGap = typography.paragraphSpacing;
  // 移除工具栏、源码区和图片编辑 UI（缩放手柄/预览源码按钮），避免它们出现在导出内容中
  raw
    .querySelectorAll(
      ".mermaid-toolbar, .mermaid-source, .code-block-toolbar, .bullet-list-mindmap-icon, " +
        ".image-resize-handle, .image-hover-toolbar, .image-source-editor, " +
        ".column-resize-handle",
    )
    .forEach((el) => el.remove());
  raw
    .querySelectorAll(".ProseMirror-selectednode, .has-focus, .cm-editor, .selectedCell")
    .forEach((el) => el.classList.remove("ProseMirror-selectednode", "has-focus", "selectedCell"));
  // 清理思维导图编辑器专属类
  raw
    .querySelectorAll(".bullet-list-mindmap-heading, .bullet-list-mindmap-list-container")
    .forEach((el) => el.classList.remove("bullet-list-mindmap-heading", "bullet-list-mindmap-list-container"));
  // Wiki-Link / Tag 等节点视图通常渲染为纯文本 span，保留即可

  const container = document.createElement("div");
  container.className = "tiptap-export-container";
  const exportTheme = forceLightTheme ? "white" : themeName;
  Object.assign(container.style, {
    position: "absolute",
    left: "-9999px",
    top: "0",
    width: "820px",
    padding: "16px 48px 48px 48px",
    boxSizing: "border-box",
    background: forceLightTheme ? "#ffffff" : "var(--bg-primary, #ffffff)",
    color: forceLightTheme ? "#1e293b" : "var(--text-primary, #1f2330)",
    fontFamily: typography?.editorFont ?? "var(--editor-font, sans-serif)",
    fontSize: typography?.editorFontSize ?? "",
    lineHeight: typography?.editorLineHeight ?? "",
  } as CSSStyleDeclaration);
  container.setAttribute("data-theme", exportTheme);

  // 在内容顶部插入导出 header（文件名 + 品牌标识）
  const header = createExportHeader(title);
  raw.insertBefore(header, raw.firstChild);

  container.appendChild(raw);
  document.body.appendChild(container);

  const cleanup = () => {
    container.remove();
  };
  return { container, cleanup };
}

/** 取导出容器/内容的背景色（用于截图白底） */
export function getExportBackgroundColor(el: HTMLElement): string {
  const bg = getComputedStyle(el).backgroundColor;
  return bg && bg !== "rgba(0, 0, 0, 0)" ? bg : "#ffffff";
}

/** 圆角空白复选框 SVG */
function uncheckedCheckboxSvg(): string {
  return `<svg width="18" height="18" viewBox="0 0 18 18" style="display:inline-block;vertical-align:middle;flex-shrink:0;">
    <circle cx="9" cy="9" r="8" fill="none" stroke="#c0c0c0" stroke-width="2"/>
  </svg>`;
}

/** 圆角选中复选框 SVG（绿色背景 + 白色勾号） */
function checkedCheckboxSvg(): string {
  return `<svg width="18" height="18" viewBox="0 0 18 18" style="display:inline-block;vertical-align:middle;flex-shrink:0;">
    <circle cx="9" cy="9" r="9" fill="#5b8c5a" stroke="#5b8c5a" stroke-width="2"/>
    <polyline points="5,9 8,12 13,6" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

/**
 * 将任务列表中所有 <input type="checkbox"> 替换为 SVG 图标。
 * html2canvas 无法正确渲染 appearance:none 的自定义复选框，用 SVG 代替。
 * 返回替换个数（用于日志/调试）。
 */
export function replaceTaskCheckboxesWithSvg(root: HTMLElement): number {
  const checkboxes = root.querySelectorAll<HTMLInputElement>(
    "ul[data-type='taskList'] li > label input[type='checkbox']",
  );
  let count = 0;
  checkboxes.forEach((cb) => {
    const isChecked = cb.checked;
    const label = cb.parentElement;
    const wrapper = document.createElement("span");
    wrapper.style.cssText = "display:inline-flex;align-items:center;line-height:1;";
    wrapper.className = "export-checkbox-svg";
    wrapper.innerHTML = isChecked ? checkedCheckboxSvg() : uncheckedCheckboxSvg();
    cb.replaceWith(wrapper);
    // 移除 TipTap 的 checkboxStyler 空 span，避免 CSS 误隐藏
    if (label) {
      label.querySelectorAll(":scope > span:not(.export-checkbox-svg)").forEach((s) => {
        if (!s.textContent?.trim() && !s.querySelector("*")) s.remove();
      });
    }
    count++;
  });
  return count;
}
