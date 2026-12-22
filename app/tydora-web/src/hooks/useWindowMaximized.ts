import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * 窗口最大化状态（issue #83），主窗口与图谱/白板/脑图等子窗口共用：
 * - 启动时查询一次 isMaximized（覆盖 window-state 插件恢复最大化的场景）
 * - 监听 onResized 实时同步（点按钮、双击标题栏、拖拽还原、Win+↑/↓ 均触发）
 * - 同步 <html> 的 data-maximized 属性，global.css 据此去掉 #root 圆角，
 *   最大化时内容占满屏幕
 * - 返回值供最大化按钮切换「还原」图标与提示
 */
export function useWindowMaximized(): boolean {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!(window as any).__TAURI_INTERNALS__) return;
    const win = getCurrentWindow();
    let cancelled = false;

    const sync = async () => {
      try {
        const max = await win.isMaximized();
        if (cancelled) return;
        setMaximized(max);
        document.documentElement.toggleAttribute("data-maximized", max);
      } catch {
        // 忽略查询失败
      }
    };
    void sync();

    const unlisten = win.onResized(() => void sync());
    return () => {
      cancelled = true;
      unlisten.then((fn) => fn()).catch(() => {});
      document.documentElement.removeAttribute("data-maximized");
    };
  }, []);

  return maximized;
}