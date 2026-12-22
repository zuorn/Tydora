import { useEffect, useState, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { readFile, stat } from "@tauri-apps/plugin-fs";
import { convertFileSrc } from "@tauri-apps/api/core";

type FileType = "image" | "video" | "audio" | "pdf" | "unsupported";

function getFileType(fileName: string): FileType {
  const ext = fileName.split(".").pop()?.toLowerCase() || "";

  const imageExts = ["jpg", "jpeg", "png", "gif", "webp", "bmp", "ico", "svg", "avif", "heic", "heif"];
  const videoExts = ["mp4", "webm", "ogg", "mov", "avi", "mkv", "wmv", "flv", "m4v"];
  const audioExts = ["mp3", "wav", "ogg", "flac", "aac", "m4a", "wma"];
  const pdfExts = ["pdf"];

  if (imageExts.includes(ext)) return "image";
  if (videoExts.includes(ext)) return "video";
  if (audioExts.includes(ext)) return "audio";
  if (pdfExts.includes(ext)) return "pdf";
  return "unsupported";
}

function getMimeType(fileName: string): string {
  const ext = fileName.split(".").pop()?.toLowerCase() || "";
  const mimeMap: Record<string, string> = {
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "png": "image/png",
    "gif": "image/gif",
    "webp": "image/webp",
    "bmp": "image/bmp",
    "ico": "image/x-icon",
    "svg": "image/svg+xml",
    "avif": "image/avif",
    "heic": "image/heic",
    "heif": "image/heif",
    "mp4": "video/mp4",
    "webm": "video/webm",
    "ogg": "video/ogg",
    "mov": "video/quicktime",
    "avi": "video/x-msvideo",
    "mkv": "video/x-matroska",
    "wmv": "video/x-ms-wmv",
    "flv": "video/x-flv",
    "m4v": "video/x-m4v",
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
    "flac": "audio/flac",
    "aac": "audio/aac",
    "m4a": "audio/mp4",
    "wma": "audio/x-ms-wma",
    "pdf": "application/pdf",
  };
  return mimeMap[ext] || "application/octet-stream";
}

// 兜底全量读取的大小上限：超过则不再读入内存，避免大文件 OOM（issue #84）
const MAX_FALLBACK_SIZE = 100 * 1024 * 1024; // 100MB

interface FilePreviewProps {
  filePath: string;
  onBack: () => void;
}

export default function FilePreview({ filePath, onBack }: FilePreviewProps) {
  const { t } = useTranslation();
  const [fileSrc, setFileSrc] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [scale, setScale] = useState(1);
  // 兜底 Blob URL 需要在切换文件/卸载时释放，避免内存泄漏
  const blobUrlRef = useRef<string | null>(null);
  // 兜底只尝试一次：blob 也失败时直接报错，不再循环
  const fallbackTriedRef = useRef(false);

  const fileName = filePath.split(/[/\\]/).pop() || filePath;
  const fileType = getFileType(fileName);
  const mimeType = getMimeType(fileName);
  const canZoom = fileType === "image";

  const revokeBlob = useCallback(() => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
  }, []);

  // 兜底加载：asset 协议失败（仓库外路径、特殊字符等）时，
  // 读取文件转 Blob URL（不做 base64 字符串拷贝），并限制文件大小
  const loadFallback = useCallback(async () => {
    if (fallbackTriedRef.current) return;
    fallbackTriedRef.current = true;
    try {
      setLoading(true);
      setError(null);
      const info = await stat(filePath);
      if (info.size > MAX_FALLBACK_SIZE) {
        setError(t("filePreview.fileTooLarge"));
        return;
      }
      const bytes = await readFile(filePath);
      revokeBlob();
      const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
      blobUrlRef.current = url;
      setFileSrc(url);
    } catch (e) {
      setError(t("filePreview.fileLoadFailed") + (e as Error).message);
      console.error("加载文件失败:", e);
    } finally {
      setLoading(false);
    }
  }, [filePath, mimeType, t, revokeBlob]);

  // 主路径：asset 协议流式加载（零读取、零拷贝，支持 Range 请求，
  // 视频/音频可拖动进度条，大 PDF 渐进加载），不再把文件读进内存转 data URL
  useEffect(() => {
    fallbackTriedRef.current = false;
    setError(null);
    setLoading(false);
    setScale(1);
    revokeBlob();

    // unsupported 类型完全不读文件，直接显示占位
    if (fileType === "unsupported") {
      setFileSrc("");
      return;
    }

    const assetUrl = convertFileSrc(filePath);
    setFileSrc(assetUrl);

    // PDF 的 iframe onError 不可靠：主动探测 asset URL 可用性。
    // Range 只取 1 字节并立即取消响应体，即使协议不支持 Range 也不会下载整个文件
    if (fileType !== "pdf") return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(assetUrl, { headers: { Range: "bytes=0-0" } });
        void res.body?.cancel().catch(() => {});
        if (!cancelled && !res.ok) void loadFallback();
      } catch {
        if (!cancelled) void loadFallback();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [filePath, fileType, loadFallback, revokeBlob]);

  // 卸载时释放 Blob URL
  useEffect(() => revokeBlob, [revokeBlob]);

  // 媒体元素加载失败：先尝试一次兜底，兜底也失败才报错
  const handleMediaError = useCallback((failedKey: string) => {
    if (!fallbackTriedRef.current) {
      void loadFallback();
    } else {
      setError(t(failedKey));
    }
  }, [loadFallback, t]);

  // 滚轮缩放处理
  const handleWheel = useCallback((e: React.WheelEvent) => {
    if (!canZoom) return;
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.1 : 0.1;
    setScale((prev) => Math.min(Math.max(prev + delta, 0.1), 5));
  }, [canZoom]);

  // 重置缩放
  const handleResetScale = useCallback(() => {
    setScale(1);
  }, []);

  const renderPreview = () => {
    if (loading) {
      return (
        <div className="preview-loading">
          <span className="preview-loading-spinner">⏳</span>
          <span className="preview-loading-text">{t("filePreview.loading")}</span>
        </div>
      );
    }

    if (error) {
      return (
        <div className="preview-error">
          <span className="preview-error-icon"><svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg></span>
          <span className="preview-error-text">{error}</span>
        </div>
      );
    }

    switch (fileType) {
      case "image":
        return (
          <div
            className="preview-image-container"
            onWheel={handleWheel}
          >
            <img
              src={fileSrc}
              alt={fileName}
              className="preview-image"
              style={{ transform: `scale(${scale})` }}
              onError={() => handleMediaError("filePreview.imageLoadFailed")}
            />
          </div>
        );

      case "video":
        return (
          <div className="preview-video-container">
            <video
              src={fileSrc}
              className="preview-video"
              controls
              autoPlay={false}
              onError={() => handleMediaError("filePreview.videoLoadFailed")}
            />
          </div>
        );

      case "audio":
        return (
          <div className="preview-audio-container">
            <div className="preview-audio-icon"><svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>
            <div className="preview-audio-name">{fileName}</div>
            <audio
              src={fileSrc}
              className="preview-audio"
              controls
              onError={() => handleMediaError("filePreview.audioLoadFailed")}
            />
          </div>
        );

      case "pdf":
        return (
          <div className="preview-pdf-container">
            <iframe
              src={fileSrc}
              className="preview-pdf"
              title={fileName}
              onError={() => handleMediaError("filePreview.pdfLoadFailed")}
            />
          </div>
        );

      default:
        return (
          <div className="preview-unsupported">
            <span className="preview-unsupported-icon"><svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg></span>
            <span className="preview-unsupported-text">
              {t("filePreview.unsupportedType")}
            </span>
            <span className="preview-unsupported-hint">
              {t("filePreview.unsupportedHint")}
            </span>
          </div>
        );
    }
  };

  return (
    <div className="file-preview">
      <div className="preview-header">
        <button className="preview-back-btn" onClick={onBack} title={t("filePreview.back")}>
          {t("filePreview.back")}
        </button>
        <div className="preview-file-info">
          <span className="preview-file-name" title={fileName}>
            {fileName}
          </span>
        </div>
        {canZoom && (
          <div className="preview-zoom-controls">
            <span className="preview-zoom-level">{Math.round(scale * 100)}%</span>
            <button
              className="preview-zoom-reset"
              onClick={handleResetScale}
              title={t("filePreview.resetZoom")}
              style={{ opacity: scale !== 1 ? 1 : 0.5 }}
            >
              ⟲
            </button>
          </div>
        )}
      </div>
      <div className="preview-content">{renderPreview()}</div>
    </div>
  );
}