//! Windows 窗口视觉收尾：消除无边框透明窗口的 DWM 边线，并让客户区铺满整窗。
//!
//! 两个独立问题，都在这里修：
//!
//! 1. 四角 DWM 边线"毛刺"（历史问题）
//!    tao 对 `decorations(false) + shadow(true)` 的窗口会在 `WM_NCCALCSIZE`
//!    里把客户区向内缩进一圈（Win11 顶边 1 逻辑像素、左右下为系统边框厚度），
//!    给 DWM 留出绘制窗口阴影和 1px 窗口边线的空间。这条 DWM 边线沿窗口四边
//!    各画一圈：贴着直边时与白色内容相邻，几乎看不出来；但在四角，前端 CSS
//!    `clip-path: inset(0 round 12px)` 把白色内容裁成圆角，边线便露出在圆角
//!    弧线之外，形成四角的"毛刺"。
//!    修复：`DWMWA_BORDER_COLOR = DWMWA_COLOR_NONE` 隐藏 DWM 边线（不影响
//!    系统阴影），`DWMWA_WINDOW_CORNER_PREFERENCE = DWMWCP_ROUND` 让 DWM 对
//!    窗口本体做抗锯齿圆角。
//!
//! 2. 顶部 1px 深色"黑线"（本模块的核心改动）
//!    上面那条缩进带中，顶部是 `round(dpi / 96)` 物理像素（100% 缩放 1px、
//!    150% 缩放 2px）。这块区域不属于 WebView 客户区，CSS 无法覆盖；窗口又是
//!    `transparent`，DWM 用系统窗口边框色（深色模式下约 #202020）填上，于是
//!    窗口最顶端出现一条贯穿整窗的深色细线。
//!    修复：子类化窗口过程，接管 `WM_NCCALCSIZE`，不再让客户区缩进
//!    （非最大化时客户区 = 窗口矩形；最大化时 = 显示器工作区），WebView 因此
//!    铺满整窗，黑线连同左右下各 8px 的透明缝隙一起消失。系统阴影由 DWM 在
//!    窗口矩形外侧绘制，不受客户区大小影响，`shadow(true)` 效果完整保留。

use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::{Mutex, OnceLock};
use tauri::WebviewWindow;

const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
const DWMWA_BORDER_COLOR: u32 = 34;
const DWMWCP_ROUND: u32 = 2;
const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;

const GWLP_WNDPROC: i32 = -4;
const WM_NCCALCSIZE: u32 = 0x0083;
const WM_NCHITTEST: u32 = 0x0084;
const SW_SHOWMAXIMIZED: u32 = 3;

const HTLEFT: isize = 10;
const HTRIGHT: isize = 11;
const HTBOTTOM: isize = 15;
const HTBOTTOMLEFT: isize = 16;
const HTBOTTOMRIGHT: isize = 17;
const MONITOR_DEFAULTTONEAREST: u32 = 2;
const SWP_NOSIZE: u32 = 0x0001;
const SWP_NOMOVE: u32 = 0x0002;
const SWP_NOZORDER: u32 = 0x0004;
const SWP_NOACTIVATE: u32 = 0x0010;
const SWP_FRAMECHANGED: u32 = 0x0020;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Point {
    x: i32,
    y: i32,
}

#[repr(C)]
#[allow(dead_code)]
struct WindowPlacement {
    length: u32,
    flags: u32,
    show_cmd: u32,
    pt_min_position: Point,
    pt_max_position: Point,
    rc_normal_position: Rect,
}

/// WM_NCCALCSIZE 的 lParam（wParam 为 TRUE 时）。
#[repr(C)]
struct NcCalcSizeParams {
    rgrc: [Rect; 3],
    _lppos: *mut c_void,
}

#[repr(C)]
#[allow(dead_code)]
struct MonitorInfo {
    cb_size: u32,
    rc_monitor: Rect,
    rc_work: Rect,
    dw_flags: u32,
}

#[link(name = "dwmapi")]
extern "system" {
    fn DwmSetWindowAttribute(
        hwnd: isize,
        attr: u32,
        value: *const c_void,
        size: u32,
    ) -> i32;
}

#[link(name = "user32")]
extern "system" {
    fn CallWindowProcW(
        prev: isize,
        hwnd: isize,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> isize;
    fn GetWindowPlacement(hwnd: isize, placement: *mut WindowPlacement) -> i32;
    fn GetWindowRect(hwnd: isize, rect: *mut Rect) -> i32;
    fn GetDpiForWindow(hwnd: isize) -> u32;
    fn MonitorFromWindow(hwnd: isize, flags: u32) -> isize;
    fn GetMonitorInfoW(monitor: isize, info: *mut MonitorInfo) -> i32;
    fn SetWindowPos(
        hwnd: isize,
        insert_after: isize,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> i32;
}

#[cfg(target_pointer_width = "64")]
#[link(name = "user32")]
extern "system" {
    fn SetWindowLongPtrW(hwnd: isize, index: i32, new_value: isize) -> isize;
}

#[cfg(target_pointer_width = "32")]
#[link(name = "user32")]
extern "system" {
    fn SetWindowLongW(hwnd: isize, index: i32, new_value: isize) -> isize;
}

/// 每个窗口的原窗口过程（hwnd → WNDPROC），子类化后用于转发其它消息。
/// 不能用 GWLP_USERDATA 存：tao 自己用该槽位保存 WindowFlags。
static PREV_WNDPROC: OnceLock<Mutex<HashMap<isize, isize>>> = OnceLock::new();

/// 子类化窗口过程：取消客户区缩进，其余消息交还原过程。
unsafe extern "system" fn subclass_proc(
    hwnd: isize,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    if msg == WM_NCCALCSIZE && wparam != 0 {
        // 不修改 rgrc[0] → 客户区 = 窗口矩形（铺满整窗）。
        // 最大化时必须显式改成显示器工作区，否则窗口外扩的 8px 会把内容顶出屏幕。
        if window_is_maximized(hwnd) {
            if let Some(work) = monitor_work_area(hwnd) {
                (*(lparam as *mut NcCalcSizeParams)).rgrc[0] = work;
            }
        }
        return 0;
    }

    // 客户区铺满后，左右下三边原本由 tao 留出的 8px 非客户区没了，
    // Windows 不再自动提供拖拽缩放热区，这里按窗口边缘自行判定。
    // 顶部不参与：留给顶栏的拖动区域（与 tao 原来只缩进顶部 1px 的行为一致）。
    if msg == WM_NCHITTEST {
        let hit = resize_hit_test(hwnd, lparam);
        if hit != 0 {
            return hit;
        }
    }

    let prev = PREV_WNDPROC
        .get()
        .and_then(|map| map.lock().ok().and_then(|guard| guard.get(&hwnd).copied()))
        .unwrap_or(0);

    if prev == 0 {
        return 0;
    }
    CallWindowProcW(prev, hwnd, msg, wparam, lparam)
}

unsafe fn set_window_proc(hwnd: isize, proc_addr: isize) -> isize {
    #[cfg(target_pointer_width = "64")]
    {
        SetWindowLongPtrW(hwnd, GWLP_WNDPROC, proc_addr)
    }
    #[cfg(target_pointer_width = "32")]
    {
        SetWindowLongW(hwnd, GWLP_WNDPROC, proc_addr)
    }
}

/// 返回窗口边缘的缩放热区（HT* 常量），0 表示不在边缘、交还原过程。
unsafe fn resize_hit_test(hwnd: isize, lparam: isize) -> isize {
    if window_is_maximized(hwnd) {
        return 0;
    }

    let mut rect: Rect = std::mem::zeroed();
    if GetWindowRect(hwnd, &mut rect) == 0 {
        return 0;
    }

    // lParam 是屏幕坐标：低 16 位 x、高 16 位 y（有符号，兼容多显示器负坐标）
    let x = (lparam & 0xFFFF) as u16 as i16 as i32;
    let y = ((lparam >> 16) & 0xFFFF) as u16 as i16 as i32;

    // 与 tao 的 resize 边框同宽：SM_CXSIZEFRAME + SM_CXPADDEDBORDER ≈ 8 逻辑像素
    let dpi = GetDpiForWindow(hwnd);
    let border = ((8.0 * dpi as f32) / 96.0).round() as i32;
    if border <= 0 {
        return 0;
    }

    let left = x >= rect.left && x < rect.left + border;
    let right = x < rect.right && x >= rect.right - border;
    let bottom = y < rect.bottom && y >= rect.bottom - border;

    match (left, right, bottom) {
        (true, _, true) => HTBOTTOMLEFT,
        (_, true, true) => HTBOTTOMRIGHT,
        (true, _, _) => HTLEFT,
        (_, true, _) => HTRIGHT,
        (_, _, true) => HTBOTTOM,
        _ => 0,
    }
}

unsafe fn window_is_maximized(hwnd: isize) -> bool {
    let mut placement: WindowPlacement = std::mem::zeroed();
    placement.length = std::mem::size_of::<WindowPlacement>() as u32;
    if GetWindowPlacement(hwnd, &mut placement) == 0 {
        return false;
    }
    placement.show_cmd == SW_SHOWMAXIMIZED
}

unsafe fn monitor_work_area(hwnd: isize) -> Option<Rect> {
    let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
    if monitor == 0 {
        return None;
    }
    let mut info: MonitorInfo = std::mem::zeroed();
    info.cb_size = std::mem::size_of::<MonitorInfo>() as u32;
    if GetMonitorInfoW(monitor, &mut info) == 0 {
        return None;
    }
    Some(info.rc_work)
}

unsafe fn subclass_nc_calc(hwnd: isize) {
    let map = PREV_WNDPROC.get_or_init(|| Mutex::new(HashMap::new()));
    let Ok(mut guard) = map.lock() else {
        return;
    };
    // 已子类化过（finish 被重复调用）直接返回，避免把我们的过程存成"原过程"
    if guard.contains_key(&hwnd) {
        return;
    }
    let prev = set_window_proc(hwnd, subclass_proc as *const () as isize);
    if prev != 0 {
        guard.insert(hwnd, prev);
    }
}

unsafe fn apply_chrome(hwnd: isize) {
    let border_none: u32 = DWMWA_COLOR_NONE;
    let _ = DwmSetWindowAttribute(
        hwnd,
        DWMWA_BORDER_COLOR,
        &border_none as *const u32 as *const c_void,
        std::mem::size_of::<u32>() as u32,
    );

    let corner_pref: u32 = DWMWCP_ROUND;
    let _ = DwmSetWindowAttribute(
        hwnd,
        DWMWA_WINDOW_CORNER_PREFERENCE,
        &corner_pref as *const u32 as *const c_void,
        std::mem::size_of::<u32>() as u32,
    );

    subclass_nc_calc(hwnd);

    // 让新窗口过程立即重算客户区，否则要等下一次 resize 才生效。
    let _ = SetWindowPos(
        hwnd,
        0,
        0,
        0,
        0,
        0,
        SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
    );
}

/// 窗口收尾（可在任意线程调用）：投递到主线程执行，保证窗口过程替换发生在
/// 窗口所属线程。
pub fn finish_windows_window(window: &WebviewWindow) {
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd.0 as isize;
    let window = window.clone();
    let _ = window.run_on_main_thread(move || unsafe { apply_chrome(hwnd) });
}

/// 窗口收尾（必须已在主线程调用）：主窗口在 setup 里使用，保证 show() 之前
/// 客户区就已经铺满，首帧不会闪出顶部黑线。
pub fn finish_windows_window_sync(window: &WebviewWindow) {
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    unsafe { apply_chrome(hwnd.0 as isize) };
}
