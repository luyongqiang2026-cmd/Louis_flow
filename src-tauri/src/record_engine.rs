use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::audio_engine;
use crate::deps_manager::{app_data_dir, hidden_command, resolve_ffmpeg, resolve_ffprobe};
use crate::error::{AppError, AppResult};
use crate::models::{
    Asset, FinalizeRecordingRequest, FinalizeRecordingResult, ProgressEvent, RecordSessionInfo,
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

/// 取消或丢弃录制会话并清理临时目录
pub fn discard_recording_session(session_id: &str) -> AppResult<()> {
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

    emit(100.0, "转码完成，正在铺上时间轴轨道...", true);

    Ok(FinalizeRecordingResult {
        screen_asset,
        camera_asset,
        mic_asset,
        mode: req.mode,
        camera_shape: req.camera_shape,
    })
}
