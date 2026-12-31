use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;

use crate::error::AppResult;
use crate::models::KeyHintRecord;

/**
 * 隐私安全的 Windows 快捷键提示采集器（参考 DogSC KeyboardHints 设计）
 *
 * 安全与反误报设计原则：
 * 1. 不安装 WH_KEYBOARD_LL 全局键盘钩子（避免触发杀毒软件键盘记录器误报）；
 * 2. 仅在用户主动开启且录制进行期间，通过 GetAsyncKeyState 轮询组合快捷键（Ctrl/Alt/Win + 按键）；
 * 3. 绝不记录普通打字字符、密码或输入内容，仅记录组合键标签（如 "Ctrl+C"）与时间戳；
 * 4. 默认关闭（opt-in）。
 */

struct KeyHintHandle {
    stop_flag: Arc<AtomicBool>,
    join_handle: JoinHandle<()>,
    session_id: String,
    hints: Arc<Mutex<Vec<KeyHintRecord>>>,
}

fn state() -> &'static Mutex<Option<KeyHintHandle>> {
    static STATE: OnceLock<Mutex<Option<KeyHintHandle>>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(None))
}

#[cfg(target_os = "windows")]
mod win_keys {
    pub const VK_CONTROL: i32 = 0x11;
    pub const VK_MENU: i32 = 0x12; // Alt
    pub const VK_SHIFT: i32 = 0x10;
    pub const VK_LWIN: i32 = 0x5B;
    pub const VK_RWIN: i32 = 0x5C;

    #[link(name = "user32")]
    extern "system" {
        pub fn GetAsyncKeyState(v_key: i32) -> i16;
    }

    pub fn is_down(vk: i32) -> bool {
        unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 }
    }

    /// 常见可展示快捷键白名单（不包含普通字母单独输入）
    pub const WATCH_KEYS: &[(i32, &str)] = &[
        (0x41, "A"),
        (0x42, "B"),
        (0x43, "C"),
        (0x44, "D"),
        (0x45, "E"),
        (0x46, "F"),
        (0x47, "G"),
        (0x48, "H"),
        (0x49, "I"),
        (0x4A, "J"),
        (0x4B, "K"),
        (0x4C, "L"),
        (0x4D, "M"),
        (0x4E, "N"),
        (0x4F, "O"),
        (0x50, "P"),
        (0x51, "Q"),
        (0x52, "R"),
        (0x53, "S"),
        (0x54, "T"),
        (0x55, "U"),
        (0x56, "V"),
        (0x57, "W"),
        (0x58, "X"),
        (0x59, "Y"),
        (0x5A, "Z"),
        (0x30, "0"),
        (0x31, "1"),
        (0x32, "2"),
        (0x33, "3"),
        (0x34, "4"),
        (0x35, "5"),
        (0x36, "6"),
        (0x37, "7"),
        (0x38, "8"),
        (0x39, "9"),
        (0x09, "Tab"),
        (0x0D, "Enter"),
        (0x1B, "Esc"),
        (0x20, "Space"),
        (0x08, "Backspace"),
        (0x2E, "Delete"),
        (0x25, "←"),
        (0x26, "↑"),
        (0x27, "→"),
        (0x28, "↓"),
        (0x70, "F1"),
        (0x71, "F2"),
        (0x72, "F3"),
        (0x73, "F4"),
        (0x74, "F5"),
        (0x75, "F6"),
        (0x76, "F7"),
        (0x77, "F8"),
        (0x78, "F9"),
        (0x79, "F10"),
        (0x7A, "F11"),
        (0x7B, "F12"),
    ];

    pub fn sample_shortcut() -> Option<String> {
        let ctrl = is_down(VK_CONTROL);
        let alt = is_down(VK_MENU);
        let shift = is_down(VK_SHIFT);
        let win = is_down(VK_LWIN) || is_down(VK_RWIN);
        if !(ctrl || alt || win) {
            return None;
        }
        let hit_key = WATCH_KEYS
            .iter()
            .find(|&&(vk, _)| is_down(vk))
            .map(|&(_, n)| n)?;
        let mut parts = Vec::with_capacity(5);
        if ctrl {
            parts.push("Ctrl");
        }
        if alt {
            parts.push("Alt");
        }
        if shift {
            parts.push("Shift");
        }
        if win {
            parts.push("Win");
        }
        parts.push(hit_key);
        Some(parts.join("+"))
    }
}

#[cfg(target_os = "macos")]
mod mac_keys {
    const K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION: i32 = 0;
    const FLAG_SHIFT: u64 = 0x0002_0000;
    const FLAG_CONTROL: u64 = 0x0004_0000;
    const FLAG_OPTION: u64 = 0x0008_0000;
    const FLAG_COMMAND: u64 = 0x0010_0000;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceFlagsState(state_id: i32) -> u64;
        fn CGEventSourceKeyState(state_id: i32, key: u16) -> bool;
    }

    const WATCH_KEYS: &[(u16, &str)] = &[
        (0, "A"),
        (11, "B"),
        (8, "C"),
        (2, "D"),
        (14, "E"),
        (3, "F"),
        (5, "G"),
        (4, "H"),
        (34, "I"),
        (38, "J"),
        (40, "K"),
        (37, "L"),
        (46, "M"),
        (45, "N"),
        (31, "O"),
        (35, "P"),
        (12, "Q"),
        (15, "R"),
        (1, "S"),
        (17, "T"),
        (32, "U"),
        (9, "V"),
        (13, "W"),
        (7, "X"),
        (16, "Y"),
        (6, "Z"),
        (29, "0"),
        (18, "1"),
        (19, "2"),
        (20, "3"),
        (21, "4"),
        (23, "5"),
        (22, "6"),
        (26, "7"),
        (28, "8"),
        (25, "9"),
        (48, "Tab"),
        (36, "Return"),
        (53, "Esc"),
        (49, "Space"),
        (51, "Delete"),
        (123, "←"),
        (124, "→"),
        (125, "↓"),
        (126, "↑"),
        (122, "F1"),
        (120, "F2"),
        (99, "F3"),
        (118, "F4"),
        (96, "F5"),
        (97, "F6"),
        (98, "F7"),
        (100, "F8"),
        (101, "F9"),
        (109, "F10"),
        (103, "F11"),
        (111, "F12"),
    ];

    pub fn sample_shortcut() -> Option<String> {
        unsafe {
            let flags = CGEventSourceFlagsState(K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION);
            let cmd = (flags & FLAG_COMMAND) != 0;
            let ctrl = (flags & FLAG_CONTROL) != 0;
            let opt = (flags & FLAG_OPTION) != 0;
            let shift = (flags & FLAG_SHIFT) != 0;
            if !(cmd || ctrl || opt) {
                return None;
            }
            let hit_key = WATCH_KEYS
                .iter()
                .find(|&&(kc, _)| {
                    CGEventSourceKeyState(K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION, kc)
                })
                .map(|&(_, n)| n)?;
            let mut parts = Vec::with_capacity(5);
            if cmd {
                parts.push("⌘");
            }
            if ctrl {
                parts.push("⌃");
            }
            if opt {
                parts.push("⌥");
            }
            if shift {
                parts.push("⇧");
            }
            parts.push(hit_key);
            Some(parts.join("+"))
        }
    }
}

#[cfg(target_os = "linux")]
mod linux_keys {
    use std::ffi::{c_char, c_int, c_ulong, c_void, CString};

    const RTLD_LAZY: c_int = 1;
    const XK_CONTROL_L: c_ulong = 0xffe3;
    const XK_CONTROL_R: c_ulong = 0xffe4;
    const XK_SHIFT_L: c_ulong = 0xffe1;
    const XK_SHIFT_R: c_ulong = 0xffe2;
    const XK_ALT_L: c_ulong = 0xffe9;
    const XK_ALT_R: c_ulong = 0xffea;

    extern "C" {
        fn dlopen(filename: *const c_char, flags: c_int) -> *mut c_void;
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
        fn dlclose(handle: *mut c_void) -> c_int;
    }

    type XOpenDisplayFn = unsafe extern "C" fn(*const c_char) -> *mut c_void;
    type XCloseDisplayFn = unsafe extern "C" fn(*mut c_void) -> c_int;
    type XQueryKeymapFn = unsafe extern "C" fn(*mut c_void, *mut u8) -> c_int;
    type XKeysymToKeycodeFn = unsafe extern "C" fn(*mut c_void, c_ulong) -> u8;

    pub struct X11KeySession {
        lib: *mut c_void,
        display: *mut c_void,
        close_fn: XCloseDisplayFn,
        keymap_fn: XQueryKeymapFn,
        keysym_fn: XKeysymToKeycodeFn,
        ctrl_codes: [u8; 2],
        alt_codes: [u8; 2],
        shift_codes: [u8; 2],
        action_codes: Vec<(u8, &'static str)>,
    }

    unsafe impl Send for X11KeySession {}

    impl X11KeySession {
        pub fn open() -> Option<Self> {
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
                let km_p = sym("XQueryKeymap");
                let ks_p = sym("XKeysymToKeycode");
                if [open_p, close_p, km_p, ks_p].iter().any(|p| p.is_null()) {
                    dlclose(lib);
                    return None;
                }
                let open_fn: XOpenDisplayFn = std::mem::transmute(open_p);
                let close_fn: XCloseDisplayFn = std::mem::transmute(close_p);
                let keymap_fn: XQueryKeymapFn = std::mem::transmute(km_p);
                let keysym_fn: XKeysymToKeycodeFn = std::mem::transmute(ks_p);

                let display = open_fn(std::ptr::null());
                if display.is_null() {
                    dlclose(lib);
                    return None;
                }

                // 仅监听修饰键与白名单快捷操作键（A-Z、Space、Return、Tab、Escape、F1-F12）
                let mut action_codes: Vec<(u8, &'static str)> = Vec::new();
                for (ks, label) in [
                    (0x0061, "A"), (0x0062, "B"), (0x0063, "C"), (0x0064, "D"), (0x0065, "E"),
                    (0x0066, "F"), (0x0067, "G"), (0x0068, "H"), (0x0069, "I"), (0x006a, "J"),
                    (0x006b, "K"), (0x006c, "L"), (0x006d, "M"), (0x006e, "N"), (0x006f, "O"),
                    (0x0070, "P"), (0x0071, "Q"), (0x0072, "R"), (0x0073, "S"), (0x0074, "T"),
                    (0x0075, "U"), (0x0076, "V"), (0x0077, "W"), (0x0078, "X"), (0x0079, "Y"),
                    (0x007a, "Z"), (0x0020, "Space"), (0xff0d, "Enter"), (0xff09, "Tab"),
                    (0xff1b, "Esc"), (0xffbe, "F1"), (0xffbf, "F2"), (0xffc0, "F3"),
                    (0xffc1, "F4"), (0xffc2, "F5"),
                ] {
                    let kc = keysym_fn(display, ks);
                    if kc != 0 {
                        action_codes.push((kc, label));
                    }
                }

                Some(Self {
                    lib,
                    display,
                    close_fn,
                    keymap_fn,
                    keysym_fn,
                    ctrl_codes: [keysym_fn(display, XK_CONTROL_L), keysym_fn(display, XK_CONTROL_R)],
                    alt_codes: [keysym_fn(display, XK_ALT_L), keysym_fn(display, XK_ALT_R)],
                    shift_codes: [keysym_fn(display, XK_SHIFT_L), keysym_fn(display, XK_SHIFT_R)],
                    action_codes,
                })
            }
        }

        pub fn sample(&self) -> Option<String> {
            let mut keys = [0u8; 32];
            unsafe {
                (self.keymap_fn)(self.display, keys.as_mut_ptr());
            }
            let _ = self.keysym_fn;
            let down = |kc: u8| kc != 0 && (keys[(kc / 8) as usize] & (1 << (kc % 8))) != 0;
            let ctrl = self.ctrl_codes.iter().any(|&c| down(c));
            let alt = self.alt_codes.iter().any(|&c| down(c));
            let shift = self.shift_codes.iter().any(|&c| down(c));
            if !ctrl && !alt {
                return None;
            }
            let hit = self.action_codes.iter().find(|(kc, _)| down(*kc)).map(|(_, l)| *l)?;
            let mut parts: Vec<&str> = Vec::with_capacity(4);
            if ctrl {
                parts.push("Ctrl");
            }
            if alt {
                parts.push("Alt");
            }
            if shift {
                parts.push("Shift");
            }
            parts.push(hit);
            Some(parts.join("+"))
        }
    }

    impl Drop for X11KeySession {
        fn drop(&mut self) {
            unsafe {
                (self.close_fn)(self.display);
                dlclose(self.lib);
            }
        }
    }
}

/// 启动快捷键提示采集（仅当用户显式开启时调用，支持 Windows、macOS 与 Linux X11）
pub fn start(session_id: String, out_path: std::path::PathBuf) -> AppResult<bool> {
    stop_and_save(None);

    #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
    {
        use std::time::Instant;

        #[cfg(target_os = "linux")]
        let x11_keys = match linux_keys::X11KeySession::open() {
            Some(s) => s,
            None => return Ok(false),
        };

        let stop_flag = Arc::new(AtomicBool::new(false));
        let hints: Arc<Mutex<Vec<KeyHintRecord>>> = Arc::new(Mutex::new(Vec::with_capacity(128)));
        let flag_clone = Arc::clone(&stop_flag);
        let hints_clone = Arc::clone(&hints);
        let start_time = Instant::now();

        let join_handle = std::thread::spawn(move || {
            let mut last_label = String::new();
            let mut last_ms: u64 = 0;

            while !flag_clone.load(Ordering::Relaxed) {
                let elapsed_ms = start_time.elapsed().as_millis() as u64;
                let sample = {
                    #[cfg(target_os = "windows")]
                    {
                        win_keys::sample_shortcut()
                    }
                    #[cfg(target_os = "macos")]
                    {
                        mac_keys::sample_shortcut()
                    }
                    #[cfg(target_os = "linux")]
                    {
                        x11_keys.sample()
                    }
                };
                if let Some(label) = sample {
                    if label != last_label || elapsed_ms.saturating_sub(last_ms) > 650 {
                        if let Ok(mut list) = hints_clone.lock() {
                            if list.len() < 2_000 {
                                list.push(KeyHintRecord {
                                    time_ms: elapsed_ms,
                                    label: label.clone(),
                                    duration_ms: None,
                                });
                            }
                        }
                        last_label = label;
                        last_ms = elapsed_ms;
                    }
                } else {
                    last_label.clear();
                }

                std::thread::sleep(std::time::Duration::from_millis(28));
            }

            if let Ok(list) = hints_clone.lock() {
                if let Ok(json) = serde_json::to_string(&*list) {
                    let _ = fs::write(&out_path, json);
                }
            }
        });

        if let Ok(mut guard) = state().lock() {
            *guard = Some(KeyHintHandle {
                stop_flag,
                join_handle,
                session_id,
                hints,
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

/// 停止快捷键采集并返回已采集列表
pub fn stop_and_save(expected_session_id: Option<&str>) -> Vec<KeyHintRecord> {
    let handle = state().lock().ok().and_then(|mut guard| {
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
        return h.hints.lock().map(|v| v.clone()).unwrap_or_default();
    }
    Vec::new()
}

/// 从会话目录读取 key_hints.json
pub fn load_key_hints(path: &Path) -> Vec<KeyHintRecord> {
    if !path.is_file() {
        return Vec::new();
    }
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<KeyHintRecord>>(&s).ok())
        .unwrap_or_default()
}
