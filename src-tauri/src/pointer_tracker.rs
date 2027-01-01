use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
use std::time::Instant;

use crate::error::AppResult;
use crate::models::PointerEventRecord;

/**
 * Windows 屏幕录制指针轨迹与点击事件采集器
 * 在录制期间以 ~60Hz 轮询鼠标位置与左右键按下边沿（零额外依赖，仅调用 user32）：
 * - 通过 MonitorFromPoint + GetMonitorInfoW 获取指针所在显示器的真实边界矩形，
 *   完整兼容多显示器（含负坐标副屏）与高 DPI 缩放；
 * - 落盘为 pointer_events.json，供停止录制后由前端 AutoZoom 规划器生成平滑聚焦缩放关键帧；
 * - 仅记录坐标与点击时刻，绝不记录任何键盘输入字符（隐私安全）。
 */

struct TrackerHandle {
    stop_flag: Arc<AtomicBool>,
    join_handle: JoinHandle<()>,
    session_id: String,
    events: Arc<Mutex<Vec<PointerEventRecord>>>,
}

fn tracker_state() -> &'static Mutex<Option<TrackerHandle>> {
    static STATE: OnceLock<Mutex<Option<TrackerHandle>>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(None))
}

#[cfg(target_os = "windows")]
mod win_pointer {
    use std::sync::atomic::{AtomicBool, Ordering};

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct Point {
        pub x: i32,
        pub y: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct Rect {
        pub left: i32,
        pub top: i32,
        pub right: i32,
        pub bottom: i32,
    }

    #[repr(C)]
    pub struct MonitorInfo {
        pub cb_size: u32,
        pub rc_monitor: Rect,
        pub rc_work: Rect,
        pub dw_flags: u32,
    }

    #[repr(C)]
    pub struct CursorInfo {
        pub cb_size: u32,
        pub flags: u32,
        pub h_cursor: isize,
        pub pt_screen_pos: Point,
    }

    pub const VK_LBUTTON: i32 = 0x01;
    pub const VK_RBUTTON: i32 = 0x02;
    pub const SM_CXSCREEN: i32 = 0;
    pub const SM_CYSCREEN: i32 = 1;
    pub const MONITOR_DEFAULTTONEAREST: u32 = 2;
    const CURSOR_SHOWING: u32 = 0x0000_0001;
    const IDC_IBEAM: usize = 32513;
    const IDC_CROSS: usize = 32515;
    const IDC_HAND: usize = 32649;
    const WH_MOUSE_LL: i32 = 14;
    const WM_LBUTTONDOWN: usize = 0x0201;
    const WM_RBUTTONDOWN: usize = 0x0204;
    const WM_QUIT: u32 = 0x0012;

    static PENDING_LCLICK: AtomicBool = AtomicBool::new(false);
    static PENDING_RCLICK: AtomicBool = AtomicBool::new(false);

    // 与热键模块共用同一个 Msg 类型与 GetMessageW 签名，避免 clashing_extern_declarations 与布局偏差
    use crate::record_engine::win_hotkey::Msg;

    #[link(name = "user32")]
    extern "system" {
        pub fn GetCursorPos(lp_point: *mut Point) -> i32;
        pub fn GetCursorInfo(pci: *mut CursorInfo) -> i32;
        pub fn LoadCursorW(h_instance: isize, lp_cursor_name: *const u16) -> isize;
        pub fn GetAsyncKeyState(v_key: i32) -> i16;
        pub fn GetSystemMetrics(n_index: i32) -> i32;
        pub fn MonitorFromPoint(pt: Point, dw_flags: u32) -> isize;
        pub fn GetMonitorInfoW(h_monitor: isize, lpmi: *mut MonitorInfo) -> i32;
        fn SetWindowsHookExW(
            id_hook: i32,
            lpfn: extern "system" fn(i32, usize, isize) -> isize,
            hmod: isize,
            dw_thread_id: u32,
        ) -> isize;
        fn CallNextHookEx(hhk: isize, n_code: i32, w_param: usize, l_param: isize) -> isize;
        fn UnhookWindowsHookEx(hhk: isize) -> i32;
        fn GetMessageW(lp_msg: *mut Msg, hwnd: isize, min: u32, max: u32) -> i32;
        fn PostThreadMessageW(id_thread: u32, msg: u32, w_param: usize, l_param: isize) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentThreadId() -> u32;
    }

    extern "system" fn low_level_mouse_proc(n_code: i32, w_param: usize, l_param: isize) -> isize {
        if n_code >= 0 {
            if w_param == WM_LBUTTONDOWN {
                PENDING_LCLICK.store(true, Ordering::Release);
            } else if w_param == WM_RBUTTONDOWN {
                PENDING_RCLICK.store(true, Ordering::Release);
            }
        }
        unsafe { CallNextHookEx(0, n_code, w_param, l_param) }
    }

    /// 启动独立 WH_MOUSE_LL 消息泵线程，返回用于停止钩子的线程 ID
    pub fn spawn_click_hook() -> Option<(u32, std::thread::JoinHandle<()>)> {
        PENDING_LCLICK.store(false, Ordering::Release);
        PENDING_RCLICK.store(false, Ordering::Release);
        let (tx, rx) = std::sync::mpsc::channel::<Option<u32>>();
        let handle = std::thread::spawn(move || unsafe {
            let tid = GetCurrentThreadId();
            let hook = SetWindowsHookExW(WH_MOUSE_LL, low_level_mouse_proc, 0, 0);
            if hook == 0 {
                let _ = tx.send(None);
                return;
            }
            let _ = tx.send(Some(tid));
            let mut msg = std::mem::zeroed::<Msg>();
            while GetMessageW(&mut msg, 0, 0, 0) > 0 {}
            let _ = UnhookWindowsHookEx(hook);
        });
        match rx.recv() {
            Ok(Some(tid)) => Some((tid, handle)),
            _ => {
                let _ = handle.join();
                None
            }
        }
    }

    pub fn stop_click_hook(hook_handle: Option<(u32, std::thread::JoinHandle<()>)>) {
        if let Some((tid, jh)) = hook_handle {
            unsafe {
                let _ = PostThreadMessageW(tid, WM_QUIT, 0, 0);
            }
            let _ = jh.join();
        }
    }

    unsafe fn detect_cursor_shape() -> Option<String> {
        let mut ci = CursorInfo {
            cb_size: std::mem::size_of::<CursorInfo>() as u32,
            flags: 0,
            h_cursor: 0,
            pt_screen_pos: Point { x: 0, y: 0 },
        };
        if GetCursorInfo(&mut ci) == 0 || (ci.flags & CURSOR_SHOWING) == 0 || ci.h_cursor == 0 {
            return None;
        }
        let hand = LoadCursorW(0, IDC_HAND as *const u16);
        let ibeam = LoadCursorW(0, IDC_IBEAM as *const u16);
        let cross = LoadCursorW(0, IDC_CROSS as *const u16);
        if ci.h_cursor == hand && hand != 0 {
            Some("pointer".to_string())
        } else if ci.h_cursor == ibeam && ibeam != 0 {
            Some("ibeam".to_string())
        } else if ci.h_cursor == cross && cross != 0 {
            Some("crosshair".to_string())
        } else {
            Some("default".to_string())
        }
    }

    pub fn sample_cursor_and_buttons() -> Option<(f32, f32, bool, bool, Option<String>)> {
        unsafe {
            let mut pt = Point { x: 0, y: 0 };
            if GetCursorPos(&mut pt) == 0 {
                return None;
            }
            // 优先使用光标当前所在显示器的真实边界（兼容多显示器、负坐标副屏与高 DPI）
            let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
            let (origin_x, origin_y, sw, sh) = if hmon != 0 {
                let mut info = MonitorInfo {
                    cb_size: std::mem::size_of::<MonitorInfo>() as u32,
                    rc_monitor: Rect {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    },
                    rc_work: Rect {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    },
                    dw_flags: 0,
                };
                if GetMonitorInfoW(hmon, &mut info) != 0 {
                    let mw = (info.rc_monitor.right - info.rc_monitor.left).max(1) as f32;
                    let mh = (info.rc_monitor.bottom - info.rc_monitor.top).max(1) as f32;
                    (
                        info.rc_monitor.left as f32,
                        info.rc_monitor.top as f32,
                        mw,
                        mh,
                    )
                } else {
                    (
                        0.0,
                        0.0,
                        GetSystemMetrics(SM_CXSCREEN).max(1) as f32,
                        GetSystemMetrics(SM_CYSCREEN).max(1) as f32,
                    )
                }
            } else {
                (
                    0.0,
                    0.0,
                    GetSystemMetrics(SM_CXSCREEN).max(1) as f32,
                    GetSystemMetrics(SM_CYSCREEN).max(1) as f32,
                )
            };

            let nx = ((pt.x as f32 - origin_x) / sw).clamp(0.0, 1.0);
            let ny = ((pt.y as f32 - origin_y) / sh).clamp(0.0, 1.0);
            let l_poll = (GetAsyncKeyState(VK_LBUTTON) as u16 & 0x8000) != 0;
            let r_poll = (GetAsyncKeyState(VK_RBUTTON) as u16 & 0x8000) != 0;
            // 合并 WH_MOUSE_LL 边沿锁存，确保两帧之间完成的高速连击不丢失
            let l_hook = PENDING_LCLICK.swap(false, Ordering::AcqRel);
            let r_hook = PENDING_RCLICK.swap(false, Ordering::AcqRel);
            let shape = detect_cursor_shape();
            Some((nx, ny, l_poll || l_hook, r_poll || r_hook, shape))
        }
    }
}

#[cfg(target_os = "macos")]
mod mac_pointer {
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }

    const K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION: i32 = 0;
    const K_CG_MOUSE_BUTTON_LEFT: u32 = 0;
    const K_CG_MOUSE_BUTTON_RIGHT: u32 = 1;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventCreate(source: *const c_void) -> *const c_void;
        fn CGEventGetLocation(event: *const c_void) -> CGPoint;
        fn CGEventSourceButtonState(state_id: i32, button: u32) -> bool;
        fn CGMainDisplayID() -> u32;
        fn CGGetDisplaysWithPoint(
            point: CGPoint,
            max_displays: u32,
            displays: *mut u32,
            matching_display_count: *mut u32,
        ) -> i32;
        fn CGDisplayBounds(display: u32) -> CGRect;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: *const c_void);
    }

    /// 采样 macOS 光标在当前所在显示器内的归一化坐标（支持多屏与 Retina）与左右键状态
    pub fn sample_cursor_and_buttons() -> Option<(f32, f32, bool, bool)> {
        unsafe {
            let ev = CGEventCreate(std::ptr::null());
            if ev.is_null() {
                return None;
            }
            let pt = CGEventGetLocation(ev);
            CFRelease(ev);

            let mut disp: u32 = 0;
            let mut count: u32 = 0;
            let display_id =
                if CGGetDisplaysWithPoint(pt, 1, &mut disp, &mut count) == 0 && count > 0 {
                    disp
                } else {
                    CGMainDisplayID()
                };

            let bounds = CGDisplayBounds(display_id);
            let sw = bounds.size.width.max(1.0);
            let sh = bounds.size.height.max(1.0);
            let nx = ((pt.x - bounds.origin.x) / sw).clamp(0.0, 1.0) as f32;
            let ny = ((pt.y - bounds.origin.y) / sh).clamp(0.0, 1.0) as f32;

            let l_down = CGEventSourceButtonState(
                K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION,
                K_CG_MOUSE_BUTTON_LEFT,
            );
            let r_down = CGEventSourceButtonState(
                K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION,
                K_CG_MOUSE_BUTTON_RIGHT,
            );
            Some((nx, ny, l_down, r_down))
        }
    }
}

#[cfg(target_os = "linux")]
mod linux_pointer {
    use std::ffi::{c_char, c_int, c_uint, c_void, CString};

    const RTLD_LAZY: c_int = 1;
    const BUTTON1_MASK: c_uint = 1 << 8;
    const BUTTON3_MASK: c_uint = 1 << 10;

    extern "C" {
        fn dlopen(filename: *const c_char, flags: c_int) -> *mut c_void;
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
        fn dlclose(handle: *mut c_void) -> c_int;
    }

    type XOpenDisplayFn = unsafe extern "C" fn(*const c_char) -> *mut c_void;
    type XCloseDisplayFn = unsafe extern "C" fn(*mut c_void) -> c_int;
    type XDefaultScreenFn = unsafe extern "C" fn(*mut c_void) -> c_int;
    type XDefaultRootWindowFn = unsafe extern "C" fn(*mut c_void) -> usize;
    type XDisplayWidthFn = unsafe extern "C" fn(*mut c_void, c_int) -> c_int;
    type XDisplayHeightFn = unsafe extern "C" fn(*mut c_void, c_int) -> c_int;
    type XQueryPointerFn = unsafe extern "C" fn(
        *mut c_void,
        usize,
        *mut usize,
        *mut usize,
        *mut c_int,
        *mut c_int,
        *mut c_int,
        *mut c_int,
        *mut c_uint,
    ) -> c_int;

    /// 轻量级 X11 会话句柄（仅在录制期间打开一次连接，Wayland 或无 DISPLAY 时自动回退为 None）
    pub struct X11Session {
        lib: *mut c_void,
        display: *mut c_void,
        root: usize,
        width: f32,
        height: f32,
        close_fn: XCloseDisplayFn,
        query_fn: XQueryPointerFn,
    }

    unsafe impl Send for X11Session {}

    impl X11Session {
        pub fn open() -> Option<Self> {
            // Wayland 下 XQueryPointer 仅对 XWayland 窗口有效且经常拿不到全局指针，若检测到纯 Wayland 仍允许尝试 XWayland
            if std::env::var_os("DISPLAY").is_none() {
                return None;
            }
            unsafe {
                let lib_name = CString::new("libX11.so.6").ok()?;
                let lib = dlopen(lib_name.as_ptr(), RTLD_LAZY);
                if lib.is_null() {
                    return None;
                }
                let sym = |name: &str| -> *mut c_void {
                    CString::new(name)
                        .ok()
                        .map(|c| dlsym(lib, c.as_ptr()))
                        .unwrap_or(std::ptr::null_mut())
                };
                let open_p = sym("XOpenDisplay");
                let close_p = sym("XCloseDisplay");
                let def_screen_p = sym("XDefaultScreen");
                let root_p = sym("XDefaultRootWindow");
                let w_p = sym("XDisplayWidth");
                let h_p = sym("XDisplayHeight");
                let q_p = sym("XQueryPointer");
                if [open_p, close_p, def_screen_p, root_p, w_p, h_p, q_p]
                    .iter()
                    .any(|p| p.is_null())
                {
                    dlclose(lib);
                    return None;
                }
                let open_fn: XOpenDisplayFn = std::mem::transmute(open_p);
                let close_fn: XCloseDisplayFn = std::mem::transmute(close_p);
                let def_screen_fn: XDefaultScreenFn = std::mem::transmute(def_screen_p);
                let root_fn: XDefaultRootWindowFn = std::mem::transmute(root_p);
                let w_fn: XDisplayWidthFn = std::mem::transmute(w_p);
                let h_fn: XDisplayHeightFn = std::mem::transmute(h_p);
                let query_fn: XQueryPointerFn = std::mem::transmute(q_p);

                let display = open_fn(std::ptr::null());
                if display.is_null() {
                    dlclose(lib);
                    return None;
                }
                let screen = def_screen_fn(display);
                let root = root_fn(display);
                let width = w_fn(display, screen).max(1) as f32;
                let height = h_fn(display, screen).max(1) as f32;
                Some(Self {
                    lib,
                    display,
                    root,
                    width,
                    height,
                    close_fn,
                    query_fn,
                })
            }
        }

        pub fn sample(&self) -> Option<(f32, f32, bool, bool)> {
            unsafe {
                let mut root_ret = 0usize;
                let mut child_ret = 0usize;
                let mut rx = 0i32;
                let mut ry = 0i32;
                let mut wx = 0i32;
                let mut wy = 0i32;
                let mut mask = 0u32;
                let ok = (self.query_fn)(
                    self.display,
                    self.root,
                    &mut root_ret,
                    &mut child_ret,
                    &mut rx,
                    &mut ry,
                    &mut wx,
                    &mut wy,
                    &mut mask,
                );
                if ok == 0 {
                    return None;
                }
                let nx = (rx as f32 / self.width).clamp(0.0, 1.0);
                let ny = (ry as f32 / self.height).clamp(0.0, 1.0);
                Some((nx, ny, (mask & BUTTON1_MASK) != 0, (mask & BUTTON3_MASK) != 0))
            }
        }
    }

    impl Drop for X11Session {
        fn drop(&mut self) {
            unsafe {
                (self.close_fn)(self.display);
                dlclose(self.lib);
            }
        }
    }
}

/// 返回当前平台指针与按键追踪环境限制提示（例如 Linux Wayland 或缺少 DISPLAY）
pub fn capture_warning() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        let is_wayland = std::env::var("XDG_SESSION_TYPE")
            .map(|v| v.eq_ignore_ascii_case("wayland"))
            .unwrap_or(false)
            || std::env::var_os("WAYLAND_DISPLAY").is_some();
        let has_display = std::env::var_os("DISPLAY").is_some();
        if is_wayland && !has_display {
            return Some(
                "检测到 Wayland 会话且无 X11 DISPLAY，指针与按键追踪不可用（建议切换到 X11 会话录制以启用自动缩放与按键提示）。"
                    .to_string(),
            );
        }
        if is_wayland {
            return Some(
                "检测到 Wayland 会话：XWayland 仅能追踪 X11 兼容窗口内的光标与按键，原生 Wayland 窗口可能无法采集。"
                    .to_string(),
            );
        }
        if !has_display {
            return Some(
                "未检测到 X11 DISPLAY，无法开启全局指针与按键追踪。"
                    .to_string(),
            );
        }
        None
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

/// 启动指定录制会话的指针与点击采集（支持 Windows Win32+WH_MOUSE_LL、macOS CoreGraphics 与 Linux X11）
pub fn start(session_id: String, out_path: std::path::PathBuf) -> AppResult<bool> {
    stop_and_save(None);

    #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
    {
        #[cfg(target_os = "linux")]
        let x11_session = match linux_pointer::X11Session::open() {
            Some(s) => s,
            None => return Ok(false),
        };

        let stop_flag = Arc::new(AtomicBool::new(false));
        let events: Arc<Mutex<Vec<PointerEventRecord>>> =
            Arc::new(Mutex::new(Vec::with_capacity(512)));
        let flag_clone = Arc::clone(&stop_flag);
        let events_clone = Arc::clone(&events);
        let start_time = Instant::now();

        let join_handle = std::thread::spawn(move || {
            #[cfg(target_os = "windows")]
            let click_hook = win_pointer::spawn_click_hook();

            let mut prev_l = false;
            let mut prev_r = false;
            let mut last_move_ms: u64 = 0;
            let mut last_x: f32 = -1.0;
            let mut last_y: f32 = -1.0;

            while !flag_clone.load(Ordering::Relaxed) {
                let elapsed_ms = start_time.elapsed().as_millis() as u64;
                let sample = {
                    #[cfg(target_os = "windows")]
                    {
                        win_pointer::sample_cursor_and_buttons()
                    }
                    #[cfg(target_os = "macos")]
                    {
                        mac_pointer::sample_cursor_and_buttons()
                            .map(|(x, y, l, r)| (x, y, l, r, None))
                    }
                    #[cfg(target_os = "linux")]
                    {
                        x11_session.sample().map(|(x, y, l, r)| (x, y, l, r, None))
                    }
                };
                if let Some((nx, ny, l_down, r_down, cursor_shape)) = sample {
                    if let Ok(mut list) = events_clone.lock() {
                        // 上升沿触发点击记录
                        if l_down && !prev_l {
                            list.push(PointerEventRecord {
                                time_ms: elapsed_ms,
                                x: nx,
                                y: ny,
                                kind: "leftClick".to_string(),
                                cursor_shape: cursor_shape.clone(),
                            });
                            last_move_ms = elapsed_ms;
                            last_x = nx;
                            last_y = ny;
                        }
                        if r_down && !prev_r {
                            list.push(PointerEventRecord {
                                time_ms: elapsed_ms,
                                x: nx,
                                y: ny,
                                kind: "rightClick".to_string(),
                                cursor_shape: cursor_shape.clone(),
                            });
                            last_move_ms = elapsed_ms;
                            last_x = nx;
                            last_y = ny;
                        }
                        // 对移动事件节流（距离超过 1.2% 且间隔 >= 90ms），保持文件体积小巧
                        let moved = (nx - last_x).abs() > 0.012 || (ny - last_y).abs() > 0.012;
                        if moved
                            && elapsed_ms.saturating_sub(last_move_ms) >= 90
                            && list.len() < 12_000
                        {
                            list.push(PointerEventRecord {
                                time_ms: elapsed_ms,
                                x: nx,
                                y: ny,
                                kind: "move".to_string(),
                                cursor_shape,
                            });
                            last_move_ms = elapsed_ms;
                            last_x = nx;
                            last_y = ny;
                        }
                    }
                    prev_l = l_down;
                    prev_r = r_down;
                }
                std::thread::sleep(std::time::Duration::from_millis(16));
            }

            #[cfg(target_os = "windows")]
            win_pointer::stop_click_hook(click_hook);

            if let Ok(list) = events_clone.lock() {
                if let Ok(json) = serde_json::to_string(&*list) {
                    let _ = fs::write(&out_path, json);
                }
            }
        });

        if let Ok(mut guard) = tracker_state().lock() {
            *guard = Some(TrackerHandle {
                stop_flag,
                join_handle,
                session_id,
                events,
            });
        }
        Ok(true)
    }

    #[cfg(all(
        not(target_os = "windows"),
        not(target_os = "macos"),
        not(target_os = "linux")
    ))]
    {
        let _ = (session_id, out_path);
        Ok(false)
    }
}

/// 停止当前指针采集线程（可选校验 session_id），并返回已采集事件快照
pub fn stop_and_save(expected_session_id: Option<&str>) -> Vec<PointerEventRecord> {
    let handle = tracker_state().lock().ok().and_then(|mut guard| {
        if let Some(target) = expected_session_id {
            if let Some(h) = guard.as_ref() {
                if h.session_id != target {
                    return None;
                }
            }
        }
        guard.take()
    });

    if let Some(h) = handle {
        h.stop_flag.store(true, Ordering::Relaxed);
        let _ = h.join_handle.join();
        return h.events.lock().map(|v| v.clone()).unwrap_or_default();
    }
    Vec::new()
}

/// 从录制会话目录读取 pointer_events.json
pub fn load_pointer_events(path: &Path) -> Vec<PointerEventRecord> {
    if !path.is_file() {
        return Vec::new();
    }
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<PointerEventRecord>>(&s).ok())
        .unwrap_or_default()
}
