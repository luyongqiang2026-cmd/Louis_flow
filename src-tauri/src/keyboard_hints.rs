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
        (0x41, "A"), (0x42, "B"), (0x43, "C"), (0x44, "D"), (0x45, "E"), (0x46, "F"),
        (0x47, "G"), (0x48, "H"), (0x49, "I"), (0x4A, "J"), (0x4B, "K"), (0x4C, "L"),
        (0x4D, "M"), (0x4E, "N"), (0x4F, "O"), (0x50, "P"), (0x51, "Q"), (0x52, "R"),
        (0x53, "S"), (0x54, "T"), (0x55, "U"), (0x56, "V"), (0x57, "W"), (0x58, "X"),
        (0x59, "Y"), (0x5A, "Z"),
        (0x30, "0"), (0x31, "1"), (0x32, "2"), (0x33, "3"), (0x34, "4"),
        (0x35, "5"), (0x36, "6"), (0x37, "7"), (0x38, "8"), (0x39, "9"),
        (0x09, "Tab"), (0x0D, "Enter"), (0x1B, "Esc"), (0x20, "Space"),
        (0x08, "Backspace"), (0x2E, "Delete"),
        (0x25, "←"), (0x26, "↑"), (0x27, "→"), (0x28, "↓"),
        (0x70, "F1"), (0x71, "F2"), (0x72, "F3"), (0x73, "F4"),
        (0x74, "F5"), (0x75, "F6"), (0x76, "F7"), (0x77, "F8"),
        (0x78, "F9"), (0x79, "F10"), (0x7A, "F11"), (0x7B, "F12"),
    ];
}

/// 启动快捷键提示采集（仅当用户显式开启时调用）
pub fn start(session_id: String, out_path: std::path::PathBuf) -> AppResult<bool> {
    stop_and_save(None);

    #[cfg(target_os = "windows")]
    {
        use std::time::Instant;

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
                let ctrl = win_keys::is_down(win_keys::VK_CONTROL);
                let alt = win_keys::is_down(win_keys::VK_MENU);
                let shift = win_keys::is_down(win_keys::VK_SHIFT);
                let win = win_keys::is_down(win_keys::VK_LWIN) || win_keys::is_down(win_keys::VK_RWIN);

                // 仅在按下至少一个主修饰键（Ctrl/Alt/Win）时检查组合键，彻底避免记录普通打字
                if ctrl || alt || win {
                    let mut hit_key: Option<&str> = None;
                    for &(vk, name) in win_keys::WATCH_KEYS {
                        if win_keys::is_down(vk) {
                            hit_key = Some(name);
                            break;
                        }
                    }
                    if let Some(k) = hit_key {
                        let mut parts = Vec::with_capacity(4);
                        if ctrl { parts.push("Ctrl"); }
                        if alt { parts.push("Alt"); }
                        if shift { parts.push("Shift"); }
                        if win { parts.push("Win"); }
                        parts.push(k);
                        let label = parts.join("+");

                        if label != last_label || elapsed_ms.saturating_sub(last_ms) > 650 {
                            if let Ok(mut list) = hints_clone.lock() {
                                if list.len() < 2_000 {
                                    list.push(KeyHintRecord {
                                        time_ms: elapsed_ms,
                                        label: label.clone(),
                                    });
                                }
                            }
                            last_label = label;
                            last_ms = elapsed_ms;
                        }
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

    #[cfg(not(target_os = "windows"))]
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
