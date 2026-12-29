use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryWithMeta {
    pub name: String,
    pub is_directory: bool,
    pub is_file: bool,
    pub mtime: Option<f64>,
    pub ctime: Option<f64>,
}

#[tauri::command]
pub fn list_dir_with_meta(dir_path: String) -> Result<Vec<DirEntryWithMeta>, String> {
    let path = std::path::Path::new(&dir_path);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(path).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let file_type = entry.file_type().map_err(|e| e.to_string())?;
        let metadata = std::fs::metadata(entry.path()).ok();
        let mtime = metadata
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as f64);
        let ctime = metadata
            .as_ref()
            .and_then(|m| m.created().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as f64);
        entries.push(DirEntryWithMeta {
            name: entry.file_name().to_string_lossy().to_string(),
            is_directory: file_type.is_dir(),
            is_file: file_type.is_file(),
            mtime,
            ctime,
        });
    }
    Ok(entries)
}

// ── 文件夹画廊视图（FolderView）批量数据 ─────────────────────────────
// 一次 IPC 返回整个目录的画廊数据：条目元信息 + Markdown 摘要/首图 +
// 子目录计数与前 N 个笔记名，避免前端对每个子项再发 N+1 次请求。

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildPreview {
    /// 笔记名（不含扩展名）
    pub name: String,
    pub excerpt: Option<String>,
    pub first_image: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryEntry {
    pub name: String,
    pub is_directory: bool,
    pub is_file: bool,
    pub mtime: Option<f64>,
    pub ctime: Option<f64>,
    pub size: Option<u64>,
    /// Markdown 文档：剥离 frontmatter 与语法标记后的正文摘要
    pub excerpt: Option<String>,
    /// Markdown 文档：正文开头原文（保留语法，供卡片微缩渲染预览）
    pub preview_markdown: Option<String>,
    /// Markdown 文档：首个本地图片的绝对路径（卡片封面）
    pub first_image: Option<String>,
    /// 子目录：非隐藏子项数量
    pub child_count: Option<usize>,
    /// 子目录：按名称排序的前 N 个 Markdown 笔记名（不含扩展名）
    pub child_notes: Option<Vec<String>>,
    /// 子目录：首个 Markdown 子笔记的微缩预览（文件夹卡前纸的真实内容）
    pub child_preview: Option<ChildPreview>,
    /// 子目录：子项中首个图片文件的绝对路径（照片打印）
    pub folder_first_image: Option<String>,
}

/// 读取文件头部（至多 16KB），用于摘要与首图提取；非 UTF-8 容错。
fn read_head(path: &std::path::Path, limit: u64) -> Option<String> {
    use std::io::Read;
    let file = std::fs::File::open(path).ok()?;
    let mut buf = Vec::new();
    file.take(limit).read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

/// 剥离文件开头的 YAML frontmatter（简化处理，与前端 extractFrontmatter 的
/// 预览用途对齐：只识别 `---` 开头、`---`/`...` 结束的块）。
fn strip_frontmatter(text: &str) -> &str {
    let trimmed = text.trim_start_matches('\u{feff}');
    if !trimmed.starts_with("---") {
        return trimmed;
    }
    // split_inclusive 保留换行符的精确字节长度，CRLF / LF 均正确
    let mut pos = 0usize;
    let mut first = true;
    for line in trimmed.split_inclusive('\n') {
        let content = line.trim_end_matches(['\n', '\r']);
        if first {
            if content.trim() != "---" {
                return trimmed;
            }
            first = false;
        } else {
            let t = content.trim();
            if t == "---" || t == "..." {
                let end = pos + line.len();
                return trimmed.get(end..).map(|s| s.trim_start()).unwrap_or("");
            }
        }
        pos += line.len();
    }
    // 头部没找到结束标记：视为纯 frontmatter，不做摘要
    ""
}

const IMAGE_EXTS: [&str; 11] = [
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif", "ico", "heic", "heif",
];

fn is_image_path(p: &str) -> bool {
    let ext = p.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    IMAGE_EXTS.contains(&ext.as_str())
}

/// 提取 Markdown 中首个本地图片引用，解析为绝对路径（不存在则返回 None）。
/// 支持 `![alt](path)` 与 `![[path]]`；跳过远程 URL 与 data URI。
fn first_local_image(text: &str, note_dir: &std::path::Path) -> Option<String> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i + 1 < bytes.len() {
        if bytes[i] == b'!' && bytes[i + 1] == b'[' {
            // wiki 嵌入 ![[path]]
            if text[i..].starts_with("![[") {
                if let Some(end) = text[i + 3..].find("]]") {
                    let raw = &text[i + 3..i + 3 + end];
                    let target = raw.split('|').next().unwrap_or("").trim();
                    if let Some(resolved) = resolve_local_image(target, note_dir) {
                        return Some(resolved);
                    }
                    i += 3 + end + 2;
                    continue;
                }
            }
            // 标准图片 ![alt](path)
            if let Some(close) = text[i + 2..].find("](") {
                let url_start = i + 2 + close + 2;
                if let Some(paren) = text[url_start..].find(')') {
                    let raw = text[url_start..url_start + paren].trim();
                    // 去掉可能的 title：path "title"
                    let target = raw.split_whitespace().next().unwrap_or("");
                    if let Some(resolved) = resolve_local_image(target, note_dir) {
                        return Some(resolved);
                    }
                    i = url_start + paren + 1;
                    continue;
                }
            }
        }
        i += 1;
    }
    None
}

fn resolve_local_image(target: &str, note_dir: &std::path::Path) -> Option<String> {
    if target.is_empty()
        || target.starts_with("http://")
        || target.starts_with("https://")
        || target.starts_with("data:")
    {
        return None;
    }
    let decoded = target.replace("%20", " ");
    if !is_image_path(&decoded) {
        return None;
    }
    let p = std::path::Path::new(&decoded);
    let full = if p.is_absolute() {
        p.to_path_buf()
    } else {
        note_dir.join(p)
    };
    if full.is_file() {
        Some(full.to_string_lossy().into_owned())
    } else {
        None
    }
}

/// 生成纯文本摘要：跳过代码块，去掉标题/列表/引用等行级标记与常见行内标记。
fn markdown_excerpt(text: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut in_code = false;
    'lines: for line in text.lines() {
        let t = line.trim();
        if t.starts_with("```") || t.starts_with("~~~") {
            in_code = !in_code;
            continue;
        }
        if in_code || t.is_empty() {
            continue;
        }
        // 水平分割线
        if t.chars().all(|c| c == '-' || c == '*' || c == '_') && t.len() >= 3 {
            continue;
        }
        let mut s = t;
        // 行级标记：标题 / 引用 / 列表 / 任务
        s = s.trim_start_matches('#').trim_start();
        while s.starts_with('>') {
            s = s[1..].trim_start();
        }
        for marker in ["- [ ] ", "- [x] ", "- [X] ", "* [ ] ", "* [x] ", "* [X] "] {
            if let Some(rest) = s.strip_prefix(marker) {
                s = rest;
                break;
            }
        }
        if let Some(rest) = s.strip_prefix("- ").or_else(|| s.strip_prefix("* ")).or_else(|| s.strip_prefix("+ ")) {
            s = rest;
        } else {
            // 有序列表 1. / 1)
            let digits: usize = s.chars().take_while(|c| c.is_ascii_digit()).count();
            if digits > 0 {
                let rest = &s[digits..];
                if let Some(r) = rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")) {
                    s = r;
                }
            }
        }
        // 行内：图片整体移除、链接/双链取文本、强调与代码标记去除
        let mut cleaned = String::new();
        let mut rest = s;
        while let Some(pos) = rest.find('[') {
            cleaned.push_str(&rest[..pos]);
            let after = &rest[pos..];
            if after.starts_with("![") {
                // 图片：跳到 ) 之后
                if let Some(p) = after.find("](") {
                    if let Some(q) = after[p + 2..].find(')') {
                        rest = &after[p + 2 + q + 1..];
                        continue;
                    }
                }
                if let Some(p) = after.find("]]") {
                    rest = &after[p + 2..];
                    continue;
                }
                cleaned.push('[');
                rest = &after[1..];
                continue;
            }
            if after.starts_with("[[") {
                if let Some(p) = after.find("]]") {
                    let inner = &after[2..p];
                    cleaned.push_str(inner.split('|').last().unwrap_or(inner));
                    rest = &after[p + 2..];
                    continue;
                }
            } else if let Some(p) = after.find("](") {
                if let Some(q) = after[p..].find(')') {
                    cleaned.push_str(&after[1..p]);
                    rest = &after[p + q + 1..];
                    continue;
                }
            }
            cleaned.push('[');
            rest = &after[1..];
        }
        cleaned.push_str(rest);
        for token in ["**", "__", "~~", "==", "`", "*"] {
            cleaned = cleaned.replace(token, "");
        }
        let cleaned = cleaned.trim();
        if cleaned.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        for ch in cleaned.chars() {
            if out.chars().count() >= max_chars {
                break 'lines;
            }
            out.push(ch);
        }
    }
    out
}

fn is_markdown_name(name: &str) -> bool {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    matches!(ext.as_str(), "md" | "markdown" | "mdx")
}

/// 微缩渲染预览：按字符预算截取正文开头原文（保留 Markdown 语法，
/// 前端用 markdown-it 渲染成迷你文档页）。
fn markdown_preview(text: &str, max_chars: usize) -> String {
    text.trim_start().chars().take(max_chars).collect()
}

#[tauri::command]
pub async fn get_folder_gallery(
    dir_path: String,
    excerpt_chars: Option<usize>,
    child_preview_count: Option<usize>,
) -> Result<Vec<GalleryEntry>, String> {
    let root = std::path::Path::new(&dir_path);
    if !root.is_dir() {
        return Err(format!("directory not found: {}", dir_path));
    }
    let excerpt_chars = excerpt_chars.unwrap_or(200).clamp(20, 2000);
    let child_preview_count = child_preview_count.unwrap_or(3).clamp(0, 10);

    let mut entries = Vec::new();
    for entry in std::fs::read_dir(root).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        // 与文件树 loadDirectory 的过滤口径一致：跳过隐藏项
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let file_type = entry.file_type().map_err(|e| e.to_string())?;
        let metadata = std::fs::metadata(&path).ok();
        let mtime = metadata
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as f64);
        let ctime = metadata
            .as_ref()
            .and_then(|m| m.created().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as f64);
        let size = metadata.as_ref().map(|m| m.len());

        let mut g = GalleryEntry {
            name: name.clone(),
            is_directory: file_type.is_dir(),
            is_file: file_type.is_file(),
            mtime,
            ctime,
            size,
            excerpt: None,
            preview_markdown: None,
            first_image: None,
            child_count: None,
            child_notes: None,
            child_preview: None,
            folder_first_image: None,
        };

        if file_type.is_dir() {
            // 子目录：非隐藏子项计数 + 前 N 个笔记名（按名称排序）+ 首图
            let mut count = 0usize;
            let mut notes: Vec<(String, String)> = Vec::new(); // (stem, filename)
            let mut first_image: Option<String> = None;
            if let Ok(children) = std::fs::read_dir(&path) {
                for child in children.flatten() {
                    let cname = child.file_name().to_string_lossy().into_owned();
                    if cname.starts_with('.') {
                        continue;
                    }
                    count += 1;
                    if first_image.is_none() && is_image_path(&cname) {
                        let cp = child.path();
                        if cp.is_file() {
                            first_image = Some(cp.to_string_lossy().into_owned());
                        }
                    }
                    if is_markdown_name(&cname) {
                        let stem = cname.rsplit_once('.').map(|(s, _)| s).unwrap_or(&cname);
                        notes.push((stem.to_string(), cname));
                    }
                }
            }
            notes.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
            // 前纸真实内容：首个子笔记的摘要与首图（多读一次 16KB 头部）
            if let Some((stem, filename)) = notes.first() {
                let note_path = path.join(filename);
                let mut cp = ChildPreview {
                    name: stem.clone(),
                    excerpt: None,
                    first_image: None,
                };
                if let Some(head) = read_head(&note_path, 16 * 1024) {
                    let body = strip_frontmatter(&head);
                    if !body.is_empty() {
                        cp.first_image = first_local_image(body, &path);
                        let excerpt = markdown_excerpt(body, 120);
                        if !excerpt.is_empty() {
                            cp.excerpt = Some(excerpt);
                        }
                    }
                }
                g.child_preview = Some(cp);
            }
            g.child_notes = Some(notes.into_iter().take(child_preview_count).map(|(s, _)| s).collect());
            g.child_count = Some(count);
            g.folder_first_image = first_image;
        } else if file_type.is_file() && is_markdown_name(&name) {
            if let Some(head) = read_head(&path, 16 * 1024) {
                let body = strip_frontmatter(&head);
                if !body.is_empty() {
                    g.first_image = first_local_image(body, &path.parent().unwrap_or(root));
                    let excerpt = markdown_excerpt(body, excerpt_chars);
                    if !excerpt.is_empty() {
                        g.excerpt = Some(excerpt);
                    }
                    let preview = markdown_preview(body, 1600);
                    if !preview.is_empty() {
                        g.preview_markdown = Some(preview);
                    }
                }
            }
        }

        entries.push(g);
    }
    Ok(entries)
}

#[cfg(test)]
mod gallery_tests {
    use super::*;

    #[test]
    fn frontmatter_lf_and_crlf() {
        let lf = "---\ntitle: x\n---\n\n# Hello\nbody";
        assert!(strip_frontmatter(lf).starts_with("# Hello"));
        let crlf = "---\r\ntitle: x\r\n---\r\n\r\n# Hello\r\nbody";
        assert!(strip_frontmatter(crlf).starts_with("# Hello"));
        assert_eq!(strip_frontmatter("no frontmatter"), "no frontmatter");
        assert_eq!(strip_frontmatter("---\nonly: meta\n"), "");
    }

    #[test]
    fn excerpt_strips_markers() {
        let md = "# Title\n\n- item **bold** and [link](http://x)\n\n```rust\nfn main() {}\n```\n\n> quote [[Note|alias]]\n\n![img](pic.png)";
        let ex = markdown_excerpt(md, 200);
        assert!(ex.contains("Title"));
        assert!(ex.contains("bold"));
        assert!(!ex.contains("fn main"));
        assert!(!ex.contains("http://x"));
        assert!(ex.contains("alias"));
        assert!(!ex.contains("pic.png"));
    }

    #[test]
    fn excerpt_char_budget() {
        let md = "字".repeat(500);
        assert_eq!(markdown_excerpt(&md, 200).chars().count(), 200);
    }

    #[test]
    fn preview_keeps_syntax_and_budget() {
        let md = "\n# Title\n\n- item **bold**\n";
        let pv = markdown_preview(md, 1600);
        assert!(pv.starts_with("# Title"));
        assert!(pv.contains("**bold**"));
        assert_eq!(markdown_preview(&"字".repeat(500), 200).chars().count(), 200);
    }

    #[test]
    fn first_image_local_and_remote() {
        let dir = std::env::temp_dir().join("tydora_gallery_test");
        std::fs::create_dir_all(&dir).unwrap();
        let img = dir.join("cover.png");
        std::fs::write(&img, b"x").unwrap();
        assert_eq!(
            first_local_image("![a](cover.png)", &dir),
            Some(img.to_string_lossy().into_owned())
        );
        assert_eq!(first_local_image("![a](https://x/y.png)", &dir), None);
        assert_eq!(
            first_local_image("![[cover.png]]", &dir),
            Some(img.to_string_lossy().into_owned())
        );
        assert_eq!(first_local_image("![a](missing.png)", &dir), None);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn gallery_child_preview_and_folder_image() {
        let root = std::env::temp_dir().join("tydora_gallery_dir_test");
        let sub = root.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("b.md"), "---\nt: 1\n---\n# B\nhello world").unwrap();
        std::fs::write(sub.join("a.md"), "# A\nfirst note body").unwrap();
        std::fs::write(sub.join("pic.png"), b"x").unwrap();
        let entries = tauri::async_runtime::block_on(get_folder_gallery(
            root.to_string_lossy().into_owned(),
            Some(200),
            Some(3),
        ))
        .unwrap();
        let dir = entries.iter().find(|e| e.is_directory).unwrap();
        assert_eq!(dir.child_count, Some(3));
        // 按名称排序 a.md 在前，前纸取它的真实内容
        let cp = dir.child_preview.as_ref().unwrap();
        assert_eq!(cp.name, "a");
        assert!(cp.excerpt.as_deref().unwrap().contains("first note body"));
        assert!(dir.folder_first_image.as_deref().unwrap().ends_with("pic.png"));
        assert_eq!(dir.child_notes.as_deref().unwrap(), &["a", "b"]);
        std::fs::remove_dir_all(&root).ok();
    }
}
