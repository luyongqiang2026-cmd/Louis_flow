use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::audio_engine;
use crate::deps_manager::{app_data_dir, hidden_command, resolve_ffmpeg, resolve_ffprobe};
use crate::error::{AppError, AppResult};
use crate::models::{
    Asset, FinalizeRecordingRequest, FinalizeRecordingResult, ProgressEvent, RecordHotkeyStatus,
    RecordSessionInfo,
};
use crate::project_store;

/**
 * 多路同步录制落盘与 FFmpeg 标准转码引擎
 * 接收前端 WebView2 MediaRecorder 按秒分片写入的 WebM 流，
 * 停止录制后通过本地 FFmpeg 转为恒定帧率（CFR）标准 MP4 与 48kHz WAV 音轨，
 * 自动提取时长与波形并直接返回标准 Asset 供时间轴一键铺轨。
 *
 * @author luyongqiang
 * @date 2026-12-20
 */

/// 校验 session_id 防止路径穿越
fn sanitize_session_id(session_id: &str) -> AppResult<&str> {
    if session_id.is_empty()
        || session_id.len() > 80
        || !session_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(AppError::InvalidInput("无效的录制会话标识".to_string()));
    }
    Ok(session_id)
}

/// 校验流名称白名单
fn validate_stream_name(stream: &str) -> AppResult<&str> {
    match stream {
        "screen" | "cam" | "mic" => Ok(stream),
        _ => Err(AppError::InvalidInput(format!("不支持的录制流名称：{stream}"))),
    }
}

/// 获取某个录制会话的落盘目录
fn session_dir_path(session_id: &str) -> AppResult<PathBuf> {
    let sid = sanitize_session_id(session_id)?;
    let dir = app_data_dir()?.join("recordings").join(sid);
    Ok(dir)
}

/// 创建新的录制会话目录
pub fn start_recording_session() -> AppResult<RecordSessionInfo> {
    let ts = chrono::Local::now().format("%Y%m%d_%H%M%S");
    let short_id = &Uuid::new_v4().to_string()[..8];
    let session_id = format!("rec_{ts}_{short_id}");
    let dir = session_dir_path(&session_id)?;
    fs::create_dir_all(&dir)?;
    Ok(RecordSessionInfo {
        session_id,
        session_dir: dir.to_string_lossy().to_string(),
    })
}

/// 追加写入单个录制流的分片数据（按秒落盘，避免长录制占用大量内存）
pub fn append_recording_chunk(session_id: &str, stream: &str, data: &[u8]) -> AppResult<u64> {
    let dir = session_dir_path(session_id)?;
    let stream_name = validate_stream_name(stream)?;
    if !dir.exists() {
        fs::create_dir_all(&dir)?;
    }
    let raw_path = dir.join(format!("{stream_name}_raw.webm"));
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&raw_path)?;
    file.write_all(data)?;
    let meta = file.metadata()?;
    Ok(meta.len())
}

/// 启动指定会话的 Windows 指针与点击采集（用于 AutoZoom）
pub fn start_pointer_tracking(session_id: &str) -> AppResult<bool> {
    let dir = session_dir_path(session_id)?;
    if !dir.exists() {
        fs::create_dir_all(&dir)?;
    }
    let out_path = dir.join("pointer_events.json");
    crate::pointer_tracker::start(session_id.to_string(), out_path)
}

/// 停止指定会话的指针采集
pub fn stop_pointer_tracking(session_id: Option<&str>) {
    let _ = crate::pointer_tracker::stop_and_save(session_id);
}

/// 启动指定会话的隐私安全快捷键提示采集（仅组合快捷键，默认关闭）
pub fn start_key_hints(session_id: &str) -> AppResult<bool> {
    let dir = session_dir_path(session_id)?;
    if !dir.exists() {
        fs::create_dir_all(&dir)?;
    }
    let out_path = dir.join("key_hints.json");
    crate::keyboard_hints::start(session_id.to_string(), out_path)
}

/// 停止指定会话的快捷键提示采集
pub fn stop_key_hints(session_id: Option<&str>) {
    let _ = crate::keyboard_hints::stop_and_save(session_id);
}

/// 取消或丢弃录制会话并清理临时目录
pub fn discard_recording_session(session_id: &str) -> AppResult<()> {
    stop_pointer_tracking(Some(session_id));
    stop_key_hints(Some(session_id));
    let dir = session_dir_path(session_id)?;
    if dir.exists() {
        let _ = fs::remove_dir_all(&dir);
    }
    Ok(())
}

/// 探测视频文件的像素宽高
fn probe_video_wh(path: &Path) -> Option<(u32, u32)> {
    let ffprobe = resolve_ffprobe()?;
    let output = hidden_command(ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height",
            "-of",
            "csv=s=x:p=0",
        ])
        .arg(path)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let line = text.lines().next()?.trim();
    let mut parts = line.split('x');
    let w = parts.next()?.trim().parse::<u32>().ok()?;
    let h = parts.next()?.trim().parse::<u32>().ok()?;
    (w > 0 && h > 0).then_some((w, h))
}

/// 将 WebM 变帧率视频转为标准恒定帧率 MP4（含偶数宽高对齐与 faststart）
fn transcode_webm_to_mp4(ffmpeg: &Path, input: &Path, output: &Path, fps: u32) -> AppResult<()> {
    let safe_fps = fps.clamp(15, 60);
    let vf = format!("fps={safe_fps},scale=trunc(iw/2)*2:trunc(ih/2)*2");
    let out = hidden_command(ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-fflags",
            "+genpts",
            "-i",
        ])
        .arg(input)
        .args([
            "-an",
            "-vf",
            &vf,
            "-r",
            &safe_fps.to_string(),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
        ])
        .arg(output)
        .output()?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(AppError::Render(format!(
            "录屏/摄像头转码 MP4 失败：{}",
            err.lines().rev().take(6).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ")
        )));
    }
    Ok(())
}

/// 将 WebM 麦克风音频转为标准 48kHz 立体声 WAV（便于波形提取与 Whisper 字幕识别）
fn transcode_webm_to_wav(ffmpeg: &Path, input: &Path, output: &Path) -> AppResult<()> {
    let out = hidden_command(ffmpeg)
        .args(["-y", "-hide_banner", "-i"])
        .arg(input)
        .args([
            "-vn",
            "-acodec",
            "pcm_s16le",
            "-ar",
            "48000",
            "-ac",
            "2",
        ])
        .arg(output)
        .output()?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(AppError::Audio(format!(
            "麦克风音频转码 WAV 失败：{}",
            err.lines().rev().take(6).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ")
        )));
    }
    Ok(())
}

/// 停止录制并执行 FFmpeg 转码，输出标准素材集合
pub async fn finalize_recording_session(
    app: AppHandle,
    req: FinalizeRecordingRequest,
) -> AppResult<FinalizeRecordingResult> {
    let dir = session_dir_path(&req.session_id)?;
    if !dir.exists() {
        return Err(AppError::InvalidInput("未找到对应的录制会话目录".to_string()));
    }
    let ffmpeg = resolve_ffmpeg()?;
    let ts_tag = chrono::Local::now().format("%H%M%S").to_string();

    let emit = |percent: f32, message: &str, done: bool| {
        let _ = app.emit(
            "record-progress",
            ProgressEvent {
                task: "record".to_string(),
                percent,
                message: message.to_string(),
                done,
            },
        );
    };

    emit(10.0, "正在准备 FFmpeg 转码录制素材...", false);

    let screen_raw = dir.join("screen_raw.webm");
    let cam_raw = dir.join("cam_raw.webm");
    let mic_raw = dir.join("mic_raw.webm");

    let screen_mp4 = dir.join(format!("录屏_{ts_tag}.mp4"));
    let cam_mp4 = dir.join(format!("摄像头_{ts_tag}.mp4"));
    let mic_wav = dir.join(format!("麦克风_{ts_tag}.wav"));

    let mut screen_asset: Option<Asset> = None;
    let mut camera_asset: Option<Asset> = None;
    let mut mic_asset: Option<Asset> = None;

    // 1. 转码录屏流
    if req.has_screen && screen_raw.is_file() && fs::metadata(&screen_raw)?.len() > 0 {
        emit(25.0, "正在将录屏转为标准 CFR MP4...", false);
        let ff = ffmpeg.clone();
        let src = screen_raw.clone();
        let dst = screen_mp4.clone();
        let fps = req.fps;
        tokio::task::spawn_blocking(move || transcode_webm_to_mp4(&ff, &src, &dst, fps))
            .await
            .map_err(|e| AppError::Render(format!("录屏转码线程异常：{e}")))??;

        let dst_str = screen_mp4.to_string_lossy().to_string();
        let mut imported = tokio::task::spawn_blocking(move || {
            project_store::import_video_files(vec![dst_str])
        })
        .await
        .map_err(|e| AppError::Render(format!("导入录屏素材失败：{e}")))??;
        if let Some(mut a) = imported.pop() {
            if let Some((w, h)) = probe_video_wh(&screen_mp4) {
                a.width = Some(w);
                a.height = Some(h);
            }
            screen_asset = Some(a);
        }
        let _ = fs::remove_file(&screen_raw);
    }

    // 2. 转码摄像头流
    if req.has_camera && cam_raw.is_file() && fs::metadata(&cam_raw)?.len() > 0 {
        emit(55.0, "正在将摄像头画面转为标准 MP4...", false);
        let ff = ffmpeg.clone();
        let src = cam_raw.clone();
        let dst = cam_mp4.clone();
        let fps = req.fps;
        tokio::task::spawn_blocking(move || transcode_webm_to_mp4(&ff, &src, &dst, fps))
            .await
            .map_err(|e| AppError::Render(format!("摄像头转码线程异常：{e}")))??;

        let dst_str = cam_mp4.to_string_lossy().to_string();
        let mut imported = tokio::task::spawn_blocking(move || {
            project_store::import_video_files(vec![dst_str])
        })
        .await
        .map_err(|e| AppError::Render(format!("导入摄像头素材失败：{e}")))??;
        if let Some(mut a) = imported.pop() {
            if let Some((w, h)) = probe_video_wh(&cam_mp4) {
                a.width = Some(w);
                a.height = Some(h);
            }
            camera_asset = Some(a);
        }
        let _ = fs::remove_file(&cam_raw);
    }

    // 3. 转码麦克风音频并提取波形
    if req.has_mic && mic_raw.is_file() && fs::metadata(&mic_raw)?.len() > 0 {
        emit(82.0, "正在转码人声音轨并提取波形...", false);
        let ff = ffmpeg.clone();
        let src = mic_raw.clone();
        let dst = mic_wav.clone();
        tokio::task::spawn_blocking(move || transcode_webm_to_wav(&ff, &src, &dst))
            .await
            .map_err(|e| AppError::Audio(format!("麦克风转码线程异常：{e}")))??;

        let dst_str = mic_wav.to_string_lossy().to_string();
        let mut imported = audio_engine::import_audio_files(vec![dst_str]).await?;
        mic_asset = imported.pop();
        let _ = fs::remove_file(&mic_raw);
    }

    if screen_asset.is_none() && camera_asset.is_none() && mic_asset.is_none() {
        return Err(AppError::InvalidInput(
            "未检测到有效录制数据，请检查屏幕/摄像头/麦克风权限后重试".to_string(),
        ));
    }

    // 4. 停止并读取指针轨迹与点击事件（若启用了录屏）
    let mut pointer_events = crate::pointer_tracker::stop_and_save(Some(&req.session_id));
    if pointer_events.is_empty() {
        pointer_events = crate::pointer_tracker::load_pointer_events(&dir.join("pointer_events.json"));
    }

    // 5. 停止并读取快捷键提示（仅当用户显式开启时才会有记录）
    let mut key_hints = crate::keyboard_hints::stop_and_save(Some(&req.session_id));
    if key_hints.is_empty() {
        key_hints = crate::keyboard_hints::load_key_hints(&dir.join("key_hints.json"));
    }

    emit(100.0, "转码完成，正在铺上时间轴轨道...", true);

    Ok(FinalizeRecordingResult {
        screen_asset,
        camera_asset,
        mic_asset,
        mode: req.mode,
        camera_shape: req.camera_shape,
        pointer_events,
        key_hints,
    })
}

/// 暂停/继续录制全局快捷键文案
const PAUSE_SHORTCUT_LABEL: &str = "Alt+Shift+P";
/// 停止录制全局快捷键文案
const STOP_SHORTCUT_LABEL: &str = "Alt+Shift+S";

#[cfg(target_os = "windows")]
pub(crate) mod win_hotkey {
    use std::sync::{mpsc, Mutex, OnceLock};
    use std::thread::{self, JoinHandle};

    use tauri::{AppHandle, Emitter};

    const MOD_ALT: u32 = 0x0001;
    const MOD_SHIFT: u32 = 0x0004;
    const MOD_NOREPEAT: u32 = 0x4000;
    const VK_P: u32 = 0x50;
    const VK_S: u32 = 0x53;
    const HOTKEY_ID_PAUSE: i32 = 1001;
    const HOTKEY_ID_STOP: i32 = 1002;
    const WM_HOTKEY: u32 = 0x0312;
    const WM_QUIT: u32 = 0x0012;
    const PM_NOREMOVE: u32 = 0x0000;

    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }

    // Windows 原生 MSG 结构（含 l_private 字段），供指针钩子与热键模块共用，避免重复 extern 声明冲突
    #[repr(C)]
    pub struct Msg {
        hwnd: isize,
        message: u32,
        w_param: usize,
        l_param: isize,
        time: u32,
        pt: Point,
        l_private: u32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn RegisterHotKey(hwnd: isize, id: i32, fs_modifiers: u32, vk: u32) -> i32;
        fn UnregisterHotKey(hwnd: isize, id: i32) -> i32;
        fn PeekMessageW(
            lp_msg: *mut Msg,
            hwnd: isize,
            w_msg_filter_min: u32,
            w_msg_filter_max: u32,
            w_remove_msg: u32,
        ) -> i32;
        fn GetMessageW(
            lp_msg: *mut Msg,
            hwnd: isize,
            w_msg_filter_min: u32,
            w_msg_filter_max: u32,
        ) -> i32;
        fn PostThreadMessageW(
            id_thread: u32,
            msg: u32,
            w_param: usize,
            l_param: isize,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentThreadId() -> u32;
    }

    struct HotkeyHandle {
        thread_id: u32,
        join_handle: JoinHandle<()>,
    }

    fn state() -> &'static Mutex<Option<HotkeyHandle>> {
        static HOTKEY_STATE: OnceLock<Mutex<Option<HotkeyHandle>>> = OnceLock::new();
        HOTKEY_STATE.get_or_init(|| Mutex::new(None))
    }

    /// 停止现有热键监听线程并等待注销完成
    pub fn stop() {
        let existing = state().lock().ok().and_then(|mut guard| guard.take());
        if let Some(handle) = existing {
            unsafe {
                PostThreadMessageW(handle.thread_id, WM_QUIT, 0, 0);
            }
            let _ = handle.join_handle.join();
        }
    }

    /// 启动专用 Windows 消息循环线程并注册录制全局热键
    pub fn start(app: AppHandle) -> (bool, bool) {
        stop();
        let (tx, rx) = mpsc::sync_channel::<(u32, bool, bool)>(1);
        let join_handle = thread::spawn(move || unsafe {
            let tid = GetCurrentThreadId();
            let mut msg = Msg {
                hwnd: 0,
                message: 0,
                w_param: 0,
                l_param: 0,
                time: 0,
                pt: Point { x: 0, y: 0 },
                l_private: 0,
            };
            // 先调用 PeekMessageW 强制初始化本线程消息队列，确保外部 WM_QUIT 能可靠投递
            PeekMessageW(&mut msg, 0, 0, 0, PM_NOREMOVE);

            let mods = MOD_ALT | MOD_SHIFT | MOD_NOREPEAT;
            let pause_ok = RegisterHotKey(0, HOTKEY_ID_PAUSE, mods, VK_P) != 0;
            let stop_ok = RegisterHotKey(0, HOTKEY_ID_STOP, mods, VK_S) != 0;
            let _ = tx.send((tid, pause_ok, stop_ok));

            if !pause_ok && !stop_ok {
                return;
            }

            while GetMessageW(&mut msg, 0, 0, 0) > 0 {
                if msg.message == WM_HOTKEY {
                    match msg.w_param as i32 {
                        HOTKEY_ID_PAUSE => {
                            let _ = app.emit("record-hotkey", "toggle-pause");
                        }
                        HOTKEY_ID_STOP => {
                            let _ = app.emit("record-hotkey", "stop");
                        }
                        _ => {}
                    }
                }
            }

            // 在同一线程释放已注册的全局热键
            if pause_ok {
                UnregisterHotKey(0, HOTKEY_ID_PAUSE);
            }
            if stop_ok {
                UnregisterHotKey(0, HOTKEY_ID_STOP);
            }
        });

        match rx.recv() {
            Ok((tid, pause_ok, stop_ok)) => {
                if pause_ok || stop_ok {
                    if let Ok(mut guard) = state().lock() {
                        *guard = Some(HotkeyHandle {
                            thread_id: tid,
                            join_handle,
                        });
                    }
                } else {
                    let _ = join_handle.join();
                }
                (pause_ok, stop_ok)
            }
            Err(_) => {
                let _ = join_handle.join();
                (false, false)
            }
        }
    }
}

/// 启用或注销录制期间的全局快捷键（Windows 下支持窗口最小化时响应）
pub fn set_recording_hotkeys(app: AppHandle, enabled: bool) -> AppResult<RecordHotkeyStatus> {
    #[cfg(target_os = "windows")]
    {
        if enabled {
            let (pause_registered, stop_registered) = win_hotkey::start(app);
            return Ok(RecordHotkeyStatus {
                pause_registered,
                stop_registered,
                pause_shortcut: PAUSE_SHORTCUT_LABEL.to_string(),
                stop_shortcut: STOP_SHORTCUT_LABEL.to_string(),
            });
        }
        win_hotkey::stop();
        return Ok(RecordHotkeyStatus {
            pause_registered: false,
            stop_registered: false,
            pause_shortcut: PAUSE_SHORTCUT_LABEL.to_string(),
            stop_shortcut: STOP_SHORTCUT_LABEL.to_string(),
        });
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, enabled);
        Ok(RecordHotkeyStatus {
            pause_registered: false,
            stop_registered: false,
            pause_shortcut: PAUSE_SHORTCUT_LABEL.to_string(),
            stop_shortcut: STOP_SHORTCUT_LABEL.to_string(),
        })
    }
}

/// 窗口销毁时安全注销录制全局快捷键
pub fn disable_recording_hotkeys() {
    #[cfg(target_os = "windows")]
    win_hotkey::stop();
}
