use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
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

    pub const VK_LBUTTON: i32 = 0x01;
    pub const VK_RBUTTON: i32 = 0x02;
    pub const SM_CXSCREEN: i32 = 0;
    pub const SM_CYSCREEN: i32 = 1;
    pub const MONITOR_DEFAULTTONEAREST: u32 = 2;

    #[link(name = "user32")]
    extern "system" {
        pub fn GetCursorPos(lp_point: *mut Point) -> i32;
        pub fn GetAsyncKeyState(v_key: i32) -> i16;
        pub fn GetSystemMetrics(n_index: i32) -> i32;
        pub fn MonitorFromPoint(pt: Point, dw_flags: u32) -> isize;
        pub fn GetMonitorInfoW(h_monitor: isize, lpmi: *mut MonitorInfo) -> i32;
    }

    pub fn sample_cursor_and_buttons() -> Option<(f32, f32, bool, bool)> {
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
            let l_down = (GetAsyncKeyState(VK_LBUTTON) as u16 & 0x8000) != 0;
            let r_down = (GetAsyncKeyState(VK_RBUTTON) as u16 & 0x8000) != 0;
            Some((nx, ny, l_down, r_down))
        }
    }
}

/// 启动指定录制会话的指针与点击采集
pub fn start(session_id: String, out_path: std::path::PathBuf) -> AppResult<bool> {
    stop_and_save(None);

    #[cfg(target_os = "windows")]
    {
        let stop_flag = Arc::new(AtomicBool::new(false));
        let events: Arc<Mutex<Vec<PointerEventRecord>>> =
            Arc::new(Mutex::new(Vec::with_capacity(512)));
        let flag_clone = Arc::clone(&stop_flag);
        let events_clone = Arc::clone(&events);
        let start_time = Instant::now();

        let join_handle = std::thread::spawn(move || {
            let mut prev_l = false;
            let mut prev_r = false;
            let mut last_move_ms: u64 = 0;
            let mut last_x: f32 = -1.0;
            let mut last_y: f32 = -1.0;

            while !flag_clone.load(Ordering::Relaxed) {
                let elapsed_ms = start_time.elapsed().as_millis() as u64;
                if let Some((nx, ny, l_down, r_down)) = win_pointer::sample_cursor_and_buttons() {
                    if let Ok(mut list) = events_clone.lock() {
                        // 上升沿触发点击记录
                        if l_down && !prev_l {
                            list.push(PointerEventRecord {
                                time_ms: elapsed_ms,
                                x: nx,
                                y: ny,
                                kind: "leftClick".to_string(),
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

    #[cfg(not(target_os = "windows"))]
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
