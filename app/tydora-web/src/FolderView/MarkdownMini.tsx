// 卡片微缩 Markdown 渲染：markdown-it 静态渲染（html:false，原始 HTML 转义，
// 不引入脚本注入面），双链/任务列表/wiki 嵌入做轻量预处理，图片相对路径
// 解析为 asset URL。整页由外层 CSS 等比缩放成"迷你文档页"。

import { useMemo } from "react";
import MarkdownIt from "markdown-it";
import { convertFileSrc } from "@tauri-apps/api/core";
import { resolveRelativePath } from "../services/ImageManager";
import { applyOutsideCodeSpans } from "../wikilink/codeSpanGuard";
import { parentPath } from "../Sidebar";

const md = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: false,
  breaks: true,
});

// 图片：相对路径按笔记所在目录解析为 asset URL（与封面首图同口径）
// markdown-it 默认渲染器必含 image 规则
const defaultImageRule = md.renderer.rules.image!;

md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const src = token.attrGet("src") || "";
  const baseDir = (env as { baseDir?: string } | undefined)?.baseDir;
  if (src && baseDir && !/^(https?:|data:|blob:|asset:)/i.test(src)) {
    try {
      const resolved = resolveRelativePath(baseDir, decodeURIComponent(src));
      token.attrSet("src", convertFileSrc(resolved));
    } catch {
      // 非法百分号编码等：保留原 src
    }
  }
  token.attrSet("loading", "lazy");
  return defaultImageRule(tokens, idx, options, env, self);
};

const htmlCache = new Map<string, string>();
const CACHE_MAX = 300;

function renderMini(source: string, baseDir: string): string {
  const cacheKey = [baseDir, source].join("\n");
  const cached = htmlCache.get(cacheKey);
  if (cached) return cached;

  // 双链与 wiki 嵌入预处理（跳过行内代码，与 WikiLinkPreview 同口径）
  let text = applyOutsideCodeSpans(source, (s) =>
    s
      .replace(/!\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g, (_m, target: string, alt: string) => {
        const label = (alt || "").replace(/[\[\]]/g, "");
        return "![" + label + "](<" + target + ">)";
      })
      .replace(/\[\[([^\]|]+?)(?:#([^\]|]+?))?(?:\|([^\]]+?))?\]\]/g, (_m, note: string, _h: string, display: string) => {
        const label = (display || note).replace(/[\[\]]/g, "");
        return "[" + label + "](#)";
      }),
  );
  // 任务列表：复选框字形（微缩尺寸下比原生 input 更清晰）
  text = text.replace(
    /^(\s*[-*+]) \[([ xX])\] /gm,
    (_m, bullet: string, checked: string) => bullet + " " + (checked === " " ? "☐" : "☑") + " ",
  );

  const html = md.render(text, { baseDir });
  if (htmlCache.size >= CACHE_MAX) {
    const first = htmlCache.keys().next().value;
    if (first !== undefined) htmlCache.delete(first);
  }
  htmlCache.set(cacheKey, html);
  return html;
}

/** 迷你文档页内容：外层 .note-card-md-page 负责等比缩放 */
export function MarkdownMini({ source, docPath }: { source: string; docPath: string }) {
  const baseDir = parentPath(docPath);
  const html = useMemo(() => renderMini(source, baseDir), [source, baseDir]);
  return <div className="md-mini" dangerouslySetInnerHTML={{ __html: html }} />;
}