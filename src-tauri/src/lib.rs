mod agent_bridge;
mod ai_chat_engine;
mod ai_media_tools;
mod asr_engine;
mod audio_engine;
mod chapter_cover;
mod cue_engine;
mod deps_manager;
mod error;
mod export_cache;
mod faceswap_engine;
mod gcp_auth;
mod job_manager;
mod keyboard_hints;
mod models;
mod pointer_tracker;
mod ppt_engine;
mod project_store;
mod record_engine;
mod render_engine;
mod tts_engine;

use tauri::{AppHandle, State};

use cue_engine::CueManager;
use error::AppResult;
use models::{
    AppUpdateInfo, Asset, CloudApiConfig, CueSessionState, DepsStatus, ExportRequest,
    FaceSwapConfig, FaceSwapHardwareReport, FinalizeRecordingRequest, FinalizeRecordingResult,
    GcloudStatus, OfflineFaceSwapRequest, PackageBundleResult, PptImportResult, Project,
    ProjectTemplate, ProjectTemplateSummary, RecordHotkeyStatus, RecordSessionInfo, SilenceRegion,
    SlidesTtsRequest, SlidesTtsResult, SubtitleItem, TranscribeRequest, TranscribeResult,
    TtsEnvStatus, TtsPreviewRequest,
};

/**
 * LouisFlow Tauri 后端命令入口
 * 注册前端可调用的全部 IPC 命令并挂载对话框、文件系统插件。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

/// 检测本机 FFmpeg / FFprobe / PowerPoint 与硬件编码器状态
#[tauri::command]
async fn cmd_check_deps() -> AppResult<DepsStatus> {
    tokio::task::spawn_blocking(deps_manager::check_deps_status)
        .await
        .map_err(|e| error::AppError::Dependency(format!("依赖检测线程异常：{e}")))?
}

/// 一键下载并解压便携版 FFmpeg
#[tauri::command]
async fn cmd_download_ffmpeg(app: AppHandle) -> AppResult<DepsStatus> {
    deps_manager::download_ffmpeg(app).await
}

/// 手动指定 FFmpeg 可执行文件路径
#[tauri::command]
async fn cmd_set_ffmpeg_path(path: String) -> AppResult<DepsStatus> {
    tokio::task::spawn_blocking(move || deps_manager::set_custom_ffmpeg_path(path))
        .await
        .map_err(|e| error::AppError::Dependency(format!("保存路径异常：{e}")))?
}

/// 一键下载 whisper.cpp Windows 运行时
#[tauri::command]
async fn cmd_download_whisper_cli(app: AppHandle) -> AppResult<DepsStatus> {
    deps_manager::download_whisper_cli(app).await
}

/// 手动指定 whisper-cli.exe 路径
#[tauri::command]
async fn cmd_set_whisper_cli_path(path: String) -> AppResult<DepsStatus> {
    tokio::task::spawn_blocking(move || deps_manager::set_custom_whisper_cli_path(path))
        .await
        .map_err(|e| error::AppError::Dependency(format!("保存路径异常：{e}")))?
}

/// 一键下载指定的内置 Whisper 模型（支持自动切换 hf-mirror 国内镜像）
#[tauri::command]
async fn cmd_download_whisper_model(
    app: AppHandle,
    model_id: String,
    mirror: Option<String>,
) -> AppResult<DepsStatus> {
    deps_manager::download_whisper_model(app, model_id, mirror).await
}

/// 打开本机 Whisper 模型存放目录
#[tauri::command]
async fn cmd_open_models_dir() -> AppResult<String> {
    deps_manager::open_models_dir()
}

/// 切换默认激活的 Whisper 模型或指定自定义模型文件
#[tauri::command]
async fn cmd_set_active_whisper_model(
    model_id: String,
    custom_path: Option<String>,
) -> AppResult<DepsStatus> {
    tokio::task::spawn_blocking(move || {
        deps_manager::set_active_whisper_model(model_id, custom_path)
    })
    .await
    .map_err(|e| error::AppError::Dependency(format!("更新模型配置异常：{e}")))?
}

/// 保存可选云端 API 配置
#[tauri::command]
async fn cmd_save_cloud_api_config(cloud_api: CloudApiConfig) -> AppResult<DepsStatus> {
    tokio::task::spawn_blocking(move || deps_manager::save_cloud_api_config(cloud_api))
        .await
        .map_err(|e| error::AppError::Dependency(format!("保存云端配置异常：{e}")))?
}

/// 检测本机 gcloud CLI 与 OAuth ADC 凭证状态（绝不返回明文 Token）
#[tauri::command]
async fn cmd_check_gcloud() -> AppResult<GcloudStatus> {
    tokio::task::spawn_blocking(gcp_auth::check_gcloud_status)
        .await
        .map_err(|e| error::AppError::Dependency(format!("检测 gcloud 异常：{e}")))
}

/// 测试可选云端 API Key / OAuth（含 Google Cloud Vertex AI / Gemini）连通性
#[tauri::command]
async fn cmd_test_cloud_api(cloud_api: CloudApiConfig) -> AppResult<String> {
    asr_engine::test_cloud_api_connection(cloud_api).await
}

/// 导入包含原生动画的 PPT，逐页导出独立 MP4 片段
#[tauri::command]
async fn cmd_import_animated_ppt(
    app: AppHandle,
    source_path: String,
    target_height: u32,
    fps: u32,
) -> AppResult<PptImportResult> {
    ppt_engine::import_animated_presentation(app, source_path, target_height, fps).await
}

/// 启动听音按空格卡点录制会话（打开受管 PowerPoint 放映窗口）
#[tauri::command]
async fn cmd_start_cue_session(
    state: State<'_, CueManager>,
    ppt_path: String,
) -> AppResult<CueSessionState> {
    cue_engine::start_cue_session(&state, ppt_path)
}

/// 向 PowerPoint 放映窗口发送下一步动画/翻页或上一步指令
#[tauri::command]
async fn cmd_cue_action(
    state: State<'_, CueManager>,
    action: String,
    client_time_ms: u64,
) -> AppResult<CueSessionState> {
    cue_engine::send_cue_action(&state, &action, client_time_ms)
}

/// 结束听音卡点会话并关闭放映窗口
#[tauri::command]
async fn cmd_finish_cue_session(state: State<'_, CueManager>) -> AppResult<CueSessionState> {
    cue_engine::finish_cue_session(&state)
}

/// 使用 whisper.cpp 识别字幕并估算 PPT 翻页对齐点
#[tauri::command]
async fn cmd_transcribe_and_align(
    app: AppHandle,
    request: TranscribeRequest,
) -> AppResult<TranscribeResult> {
    asr_engine::transcribe_and_align(app, request).await
}

/// 导入 PPT / PPTX / PDF 演示文稿，输出每页高清 PNG 与提取文本
#[tauri::command]
async fn cmd_import_ppt(
    app: AppHandle,
    source_path: String,
    target_width: u32,
    target_height: u32,
) -> AppResult<PptImportResult> {
    ppt_engine::import_presentation(app, source_path, target_width, target_height).await
}

/// 批量导入图片文件（封面图、幻灯片图片或 Logo 水印）
#[tauri::command]
async fn cmd_import_images(paths: Vec<String>) -> AppResult<Vec<Asset>> {
    tokio::task::spawn_blocking(move || project_store::import_image_files(paths))
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 批量导入外部视频文件（插播或画中画覆盖轨）
#[tauri::command]
async fn cmd_import_videos(paths: Vec<String>) -> AppResult<Vec<Asset>> {
    tokio::task::spawn_blocking(move || project_store::import_video_files(paths))
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 批量导入音频文件并提取时长与波形峰值
#[tauri::command]
async fn cmd_import_audio(paths: Vec<String>) -> AppResult<Vec<Asset>> {
    audio_engine::import_audio_files(paths).await
}

/// 将前端剪贴板截图或生成的章节标题卡 Data URL 落盘为本地图片素材
#[tauri::command]
async fn cmd_import_image_data_url(data_url: String, label: Option<String>) -> AppResult<Asset> {
    use base64::Engine as _;
    tokio::task::spawn_blocking(move || {
        let (meta, b64) = data_url
            .split_once(',')
            .ok_or_else(|| error::AppError::Io(std::io::Error::other("无效的图片 Data URL")))?;
        let ext = if meta.contains("jpeg") || meta.contains("jpg") {
            "jpg"
        } else if meta.contains("webp") {
            "webp"
        } else {
            "png"
        };
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|e| {
                error::AppError::Io(std::io::Error::other(format!("图片 Base64 解码失败：{e}")))
            })?;
        let dir = dirs::data_local_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("LouisFlow")
            .join("generated_assets");
        std::fs::create_dir_all(&dir)?;
        let id = uuid::Uuid::new_v4().simple().to_string();
        let safe_name = label
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("截图素材")
            .to_string();
        let file_path = dir.join(format!("asset_{id}.{ext}"));
        std::fs::write(&file_path, &bytes)?;
        Ok(Asset {
            id: format!("img_{id}"),
            name: format!("{safe_name}.{ext}"),
            kind: models::AssetKind::Image,
            path: file_path.to_string_lossy().to_string(),
            duration_ms: None,
            width: None,
            height: None,
            waveform: None,
            slide_index: None,
            slide_text: None,
            slide_notes: None,
            source_deck_id: None,
            html_meta: None,
        })
    })
    .await
    .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 将前端生成的 Data URL（如独立封面 PNG）原生另存为本地文件
#[tauri::command]
async fn cmd_save_data_url_file(data_url: String, target_path: String) -> AppResult<String> {
    use base64::Engine as _;
    tokio::task::spawn_blocking(move || {
        let (_, b64) = data_url
            .split_once(',')
            .ok_or_else(|| error::AppError::Io(std::io::Error::other("无效的数据 URL")))?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|e| error::AppError::Io(std::io::Error::other(format!("Base64 解码失败：{e}"))))?;
        let out = std::path::PathBuf::from(&target_path);
        if let Some(parent) = out.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        std::fs::write(&out, &bytes)?;
        Ok(out.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 将 Canvas2D 逐帧 PNG 序列通过 FFmpeg 编码为本地 MP4 动态视频素材（用于动态 HTML 卡片）
#[tauri::command]
async fn cmd_encode_png_frames_to_mp4(
    frames: Vec<String>,
    fps: u32,
    label: Option<String>,
) -> AppResult<Asset> {
    use base64::Engine as _;
    tokio::task::spawn_blocking(move || {
        if frames.is_empty() {
            return Err(error::AppError::InvalidInput("动画帧序列为空".to_string()));
        }
        let safe_fps = fps.clamp(12, 60);
        let temp_dir = tempfile::tempdir()?;
        for (idx, data_url) in frames.iter().enumerate() {
            let (_, b64) = data_url
                .split_once(',')
                .ok_or_else(|| error::AppError::InvalidInput(format!("第 {idx} 帧 Data URL 无效")))?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(b64.trim())
                .map_err(|e| error::AppError::InvalidInput(format!("帧解码失败：{e}")))?;
            let frame_path = temp_dir.path().join(format!("f_{idx:05}.png"));
            std::fs::write(&frame_path, &bytes)?;
        }

        let dir = dirs::data_local_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("LouisFlow")
            .join("generated_assets");
        std::fs::create_dir_all(&dir)?;
        let id = uuid::Uuid::new_v4().simple().to_string();
        let out_path = dir.join(format!("motion_{id}.mp4"));
        let ffmpeg = deps_manager::resolve_ffmpeg()?;
        let pattern = temp_dir.path().join("f_%05d.png");

        let status = std::process::Command::new(&ffmpeg)
            .args([
                "-y",
                "-v",
                "error",
                "-framerate",
                &safe_fps.to_string(),
                "-i",
                &pattern.to_string_lossy(),
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-vf",
                "scale=trunc(iw/2)*2:trunc(ih/2)*2",
                "-movflags",
                "+faststart",
                &out_path.to_string_lossy(),
            ])
            .status()
            .map_err(|e| error::AppError::Io(std::io::Error::other(format!("调用 FFmpeg 失败：{e}"))))?;

        if !status.success() {
            return Err(error::AppError::Io(std::io::Error::other("FFmpeg 编码动态卡片 MP4 失败")));
        }

        let dur_ms = ((frames.len() as f64 / safe_fps as f64) * 1000.0).round() as u64;
        let safe_name = label
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("动态卡片")
            .to_string();

        Ok(Asset {
            id: format!("vid_{id}"),
            name: format!("{safe_name}.mp4"),
            kind: models::AssetKind::Video,
            path: out_path.to_string_lossy().to_string(),
            duration_ms: Some(dur_ms.max(400)),
            width: None,
            height: None,
            waveform: None,
            slide_index: None,
            slide_text: None,
            slide_notes: None,
            source_deck_id: None,
            html_meta: None,
        })
    })
    .await
    .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 生成内置离线轻音效 WAV 素材（whoosh / flip / ding / pop）
#[tauri::command]
async fn cmd_generate_sfx_asset(sfx_kind: String) -> AppResult<Asset> {
    audio_engine::generate_sfx_asset(sfx_kind).await
}

fn builtin_videos_user_dir() -> std::path::PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("LouisFlow")
        .join("builtin_videos")
}

fn collect_builtin_video_paths() -> Vec<String> {
    let mut dirs_to_scan = vec![builtin_videos_user_dir()];
    if let Ok(cwd) = std::env::current_dir() {
        dirs_to_scan.push(cwd.join("public").join("builtin_media").join("videos"));
        if let Some(parent) = cwd.parent() {
            dirs_to_scan.push(parent.join("public").join("builtin_media").join("videos"));
        }
    }
    let mut seen = std::collections::HashSet::new();
    let mut paths = Vec::new();
    for dir in dirs_to_scan {
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_file() {
                    continue;
                }
                let ext = p
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                if !matches!(ext.as_str(), "mp4" | "mov" | "webm" | "mkv") {
                    continue;
                }
                let fname = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                if seen.insert(fname) {
                    paths.push(p.to_string_lossy().to_string());
                }
            }
        }
    }
    paths.sort();
    paths
}

/// 列出常驻内置动态片头/片尾视频素材（扫描应用数据目录与 public/builtin_media/videos）
#[tauri::command]
async fn cmd_list_builtin_videos() -> AppResult<Vec<Asset>> {
    tokio::task::spawn_blocking(|| {
        let paths = collect_builtin_video_paths();
        if paths.is_empty() {
            return Ok(Vec::new());
        }
        project_store::import_video_files(paths)
    })
    .await
    .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 将用户选择的 MP4 片头/片尾视频复制到常驻内置素材库目录并返回刷新后的列表
#[tauri::command]
async fn cmd_add_builtin_videos(paths: Vec<String>) -> AppResult<Vec<Asset>> {
    tokio::task::spawn_blocking(move || {
        let dest_dir = builtin_videos_user_dir();
        std::fs::create_dir_all(&dest_dir)?;
        for src in paths {
            let src_path = std::path::Path::new(&src);
            if !src_path.is_file() {
                continue;
            }
            if let Some(fname) = src_path.file_name() {
                let dst = dest_dir.join(fname);
                if src_path != dst {
                    let _ = std::fs::copy(src_path, &dst);
                }
            }
        }
        let all_paths = collect_builtin_video_paths();
        if all_paths.is_empty() {
            return Ok(Vec::new());
        }
        project_store::import_video_files(all_paths)
    })
    .await
    .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

fn personal_library_dir() -> AppResult<std::path::PathBuf> {
    let dir = deps_manager::app_data_dir()?.join("library");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn collect_personal_library_paths(dir: &std::path::Path) -> (Vec<String>, Vec<String>, Vec<String>) {
    let mut imgs = Vec::new();
    let mut vids = Vec::new();
    let mut auds = Vec::new();
    let mut entries: Vec<std::path::PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file())
        .collect();
    entries.sort();
    for p in entries {
        let ext = p
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        let path_str = p.to_string_lossy().to_string();
        if matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "bmp") {
            imgs.push(path_str);
        } else if matches!(ext.as_str(), "mp4" | "mov" | "mkv" | "webm" | "avi") {
            vids.push(path_str);
        } else if matches!(ext.as_str(), "mp3" | "wav" | "m4a" | "aac" | "flac" | "ogg") {
            auds.push(path_str);
        }
    }
    (imgs, vids, auds)
}

/// 返回并确保个人素材库目录（<app_data_dir>/library）存在
#[tauri::command]
async fn cmd_get_personal_library_dir() -> AppResult<String> {
    let dir = personal_library_dir()?;
    Ok(dir.to_string_lossy().to_string())
}

/// 扫描个人素材库目录中的图片、视频与音频素材
#[tauri::command]
async fn cmd_list_personal_library() -> AppResult<Vec<Asset>> {
    let dir = personal_library_dir()?;
    let (imgs, vids, auds) = collect_personal_library_paths(&dir);
    let mut all = tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        if !imgs.is_empty() {
            if let Ok(list) = project_store::import_image_files(imgs) {
                out.extend(list);
            }
        }
        if !vids.is_empty() {
            if let Ok(list) = project_store::import_video_files(vids) {
                out.extend(list);
            }
        }
        out
    })
    .await
    .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?;
    if !auds.is_empty() {
        if let Ok(list) = audio_engine::import_audio_files(auds).await {
            all.extend(list);
        }
    }
    all.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(all)
}

/// 将用户选择的常用文件复制到个人素材库目录（跨工程复用）并返回刷新后的列表
#[tauri::command]
async fn cmd_add_to_personal_library(paths: Vec<String>) -> AppResult<Vec<Asset>> {
    let dest_dir = personal_library_dir()?;
    tokio::task::spawn_blocking(move || {
        for src in paths {
            let src_path = std::path::Path::new(&src);
            if !src_path.is_file() {
                continue;
            }
            if let Some(fname) = src_path.file_name() {
                let dst = dest_dir.join(fname);
                if src_path != dst {
                    let _ = std::fs::copy(src_path, &dst);
                }
            }
        }
    })
    .await
    .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?;
    cmd_list_personal_library().await
}


/// 保存工程到 .lflow JSON 文件
#[tauri::command]
async fn cmd_save_project(project: Project, path: String) -> AppResult<String> {
    project_store::save_project(project, path)
}

/// 加载 .lflow 工程文件
#[tauri::command]
async fn cmd_load_project(path: String) -> AppResult<Project> {
    project_store::load_project(path)
}

/// 创建多路同步录制会话目录
#[tauri::command]
async fn cmd_record_start_session() -> AppResult<RecordSessionInfo> {
    tokio::task::spawn_blocking(record_engine::start_recording_session)
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 追加写入录制分片（screen / cam / mic）
#[tauri::command]
async fn cmd_record_append_chunk(
    session_id: String,
    stream: String,
    data: Vec<u8>,
) -> AppResult<u64> {
    tokio::task::spawn_blocking(move || {
        record_engine::append_recording_chunk(&session_id, &stream, &data)
    })
    .await
    .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 取消并清理录制会话临时文件
#[tauri::command]
async fn cmd_record_discard_session(session_id: String) -> AppResult<()> {
    tokio::task::spawn_blocking(move || record_engine::discard_recording_session(&session_id))
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 停止录制并执行 FFmpeg CFR 转码，返回可直接铺轨的标准素材
#[tauri::command]
async fn cmd_record_finalize(
    app: AppHandle,
    request: FinalizeRecordingRequest,
) -> AppResult<FinalizeRecordingResult> {
    record_engine::finalize_recording_session(app, request).await
}

/// 启用或注销录制全局快捷键（Alt+Shift+P 暂停/继续，Alt+Shift+S 停止录制）
#[tauri::command]
async fn cmd_record_set_hotkeys(app: AppHandle, enabled: bool) -> AppResult<RecordHotkeyStatus> {
    tokio::task::spawn_blocking(move || record_engine::set_recording_hotkeys(app, enabled))
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 启停录制期间的 Windows 指针与点击事件采集（用于 AutoZoom 智能聚焦缩放）
#[tauri::command]
async fn cmd_record_pointer_control(session_id: String, start: bool) -> AppResult<bool> {
    tokio::task::spawn_blocking(move || {
        if start {
            record_engine::start_pointer_tracking(&session_id)
        } else {
            record_engine::stop_pointer_tracking(Some(&session_id));
            Ok(true)
        }
    })
    .await
    .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 启停隐私安全的 Windows 快捷键提示采集（仅组合快捷键，不含普通打字字符）
#[tauri::command]
async fn cmd_record_key_hints_control(session_id: String, start: bool) -> AppResult<bool> {
    tokio::task::spawn_blocking(move || {
        if start {
            record_engine::start_key_hints(&session_id)
        } else {
            record_engine::stop_key_hints(Some(&session_id));
            Ok(true)
        }
    })
    .await
    .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 获取导出片段级指纹缓存占用统计
#[tauri::command]
async fn cmd_get_export_cache_stats() -> AppResult<export_cache::ExportCacheStats> {
    tokio::task::spawn_blocking(export_cache::get_cache_stats)
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 清空所有导出片段缓存并返回释放字节数
#[tauri::command]
async fn cmd_clear_export_cache() -> AppResult<u64> {
    tokio::task::spawn_blocking(export_cache::clear_export_cache)
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 查询本地 MCP / AI Agent HTTP 桥接服务状态
#[tauri::command]
async fn cmd_agent_bridge_status() -> AppResult<agent_bridge::AgentBridgeStatus> {
    Ok(agent_bridge::get_status())
}

/// 启停本地 MCP / AI Agent HTTP 桥接服务（仅监听 127.0.0.1）
#[tauri::command]
async fn cmd_agent_bridge_toggle(
    app: AppHandle,
    enabled: bool,
    port: Option<u16>,
) -> AppResult<agent_bridge::AgentBridgeStatus> {
    if enabled {
        agent_bridge::start(app, port.unwrap_or(agent_bridge::DEFAULT_BRIDGE_PORT))
            .map_err(|e| error::AppError::Dependency(e))
    } else {
        Ok(agent_bridge::stop())
    }
}

/// 前端命令总线执行完成后回传真实结果给本地 MCP 桥接请求
#[tauri::command]
async fn cmd_agent_bridge_reply(request_id: String, result: serde_json::Value) -> AppResult<bool> {
    Ok(agent_bridge::resolve_command_result(&request_id, result))
}

/// 探测本机已安装的官方本地智能体 CLI（Antigravity / Claude Code / Codex / Gemini CLI）
#[tauri::command]
async fn cmd_detect_local_agents() -> AppResult<Vec<ai_chat_engine::LocalAgentInfo>> {
    tokio::task::spawn_blocking(ai_chat_engine::detect_local_agents)
        .await
        .map_err(|e| error::AppError::Dependency(format!("检测本地智能体异常：{e}")))
}

/// 本地 CLI 环境一键体检（带 --version 超时保护，返回版本、延迟与安装/登录指引）
#[tauri::command]
async fn cmd_agent_health_check() -> AppResult<Vec<ai_chat_engine::AgentHealthItem>> {
    tokio::task::spawn_blocking(ai_chat_engine::check_local_agents_health)
        .await
        .map_err(|e| error::AppError::Dependency(format!("CLI 环境体检异常：{e}")))
}

/// 调用本机官方智能体 CLI 完成一轮流式对话（绝不提取 OAuth 凭证）
#[tauri::command]
async fn cmd_ai_local_agent_send(
    app: AppHandle,
    request: ai_chat_engine::LocalAgentSendRequest,
) -> AppResult<ai_chat_engine::LocalAgentTurnResult> {
    Ok(ai_chat_engine::send_local_agent_turn(app, request).await)
}

/// 手动停止当前进行中的本地智能体回复进程
#[tauri::command]
async fn cmd_ai_local_agent_cancel(request_id: String) -> AppResult<bool> {
    Ok(ai_chat_engine::cancel_local_agent_turn(&request_id))
}

/// 通过 Rust 后端调用 OpenAI 兼容大模型 API（避免跨域并支持原生 Function Calling）
#[tauri::command]
async fn cmd_ai_llm_chat(
    request: ai_chat_engine::LlmChatRequest,
) -> AppResult<ai_chat_engine::LlmChatResponse> {
    ai_chat_engine::send_llm_api_chat(request)
        .await
        .map_err(error::AppError::Dependency)
}

/// AI 口播分析：纯 Rust 静音检测 + whisper.cpp 词级时间戳 + 填充词/重录候选
#[tauri::command]
async fn cmd_ai_analyze_timeline_speech(
    app: AppHandle,
    request: ai_media_tools::SpeechAnalysisRequest,
) -> AppResult<ai_media_tools::SpeechAnalysisReport> {
    ai_media_tools::analyze_timeline_speech(app, request).await
}

/// AI 画面审阅：按需抽取指定时间点（最多 9 帧）的紧凑 JPEG Base64 供多模态模型查看
#[tauri::command]
async fn cmd_ai_extract_review_frames(
    request: ai_media_tools::ExtractFramesRequest,
) -> AppResult<Vec<ai_media_tools::ReviewFrame>> {
    ai_media_tools::extract_review_frames(request).await
}

/// 自动章节：基于字幕文本话题断层 + 停顿加权切分章节并生成标题
#[tauri::command]
async fn cmd_ai_generate_chapters(
    request: chapter_cover::ChapterRequest,
) -> AppResult<chapter_cover::ChapterResult> {
    tokio::task::spawn_blocking(move || chapter_cover::generate_chapters(request))
        .await
        .map_err(|e| error::AppError::Dependency(format!("章节生成线程异常：{e}")))?
}

/// 智能封面：在主轨视频中采样并按清晰度/对比度/曝光评分挑选候选封面帧
#[tauri::command]
async fn cmd_ai_pick_cover_frames(
    request: chapter_cover::CoverPickRequest,
) -> AppResult<Vec<chapter_cover::CoverCandidate>> {
    chapter_cover::pick_cover_frames(request).await
}

/// 将选中的封面帧以原始分辨率导出为 PNG
#[tauri::command]
async fn cmd_ai_save_cover_frame(
    request: chapter_cover::SaveCoverFrameRequest,
) -> AppResult<chapter_cover::SavedCoverFrame> {
    chapter_cover::save_cover_frame(request).await
}

/// 导出内置本地 Skill Markdown 到本机应用数据目录，供外部 AI Agent / MCP 使用
#[tauri::command]
async fn cmd_ai_export_builtin_skills() -> AppResult<String> {
    tokio::task::spawn_blocking(ai_media_tools::export_builtin_skills)
        .await
        .map_err(|e| error::AppError::Dependency(format!("导出内置 Skill 线程异常：{e}")))?
}

/// 检测本机 GPU / 显存 / CPU 算力档位并返回换脸推荐配置
#[tauri::command]
async fn cmd_detect_faceswap_hardware() -> AppResult<FaceSwapHardwareReport> {
    tokio::task::spawn_blocking(faceswap_engine::detect_faceswap_hardware)
        .await
        .map_err(|e| error::AppError::Dependency(format!("硬件检测线程异常：{e}")))?
}

/// 读取换脸引擎配置
#[tauri::command]
async fn cmd_get_faceswap_config() -> AppResult<FaceSwapConfig> {
    tokio::task::spawn_blocking(faceswap_engine::load_faceswap_config)
        .await
        .map_err(|e| error::AppError::Dependency(format!("读取配置失败：{e}")))?
}

/// 保存换脸引擎配置
#[tauri::command]
async fn cmd_save_faceswap_config(config: FaceSwapConfig) -> AppResult<FaceSwapConfig> {
    tokio::task::spawn_blocking(move || faceswap_engine::save_faceswap_config(config))
        .await
        .map_err(|e| error::AppError::Dependency(format!("保存配置失败：{e}")))?
}

/// 执行离线照片换脸并返回替换后的视频素材
#[tauri::command]
async fn cmd_run_offline_face_swap(
    app: AppHandle,
    request: OfflineFaceSwapRequest,
) -> AppResult<Asset> {
    faceswap_engine::run_offline_face_swap(app, request).await
}

/// 一键托管初始化离线换脸虚拟环境与模型下载
#[tauri::command]
async fn cmd_install_offline_faceswap_env(
    app: AppHandle,
    mirror: Option<String>,
) -> AppResult<FaceSwapHardwareReport> {
    faceswap_engine::install_offline_faceswap_env(app, mirror).await
}

/// 纯 Rust 检测音频静音气口区间（用于一键剪气口）
#[tauri::command]
async fn cmd_detect_audio_silences(
    path: String,
    threshold_db: f32,
    min_duration_ms: u64,
    padding_ms: u64,
) -> AppResult<Vec<SilenceRegion>> {
    tokio::task::spawn_blocking(move || {
        audio_engine::detect_audio_silences(
            std::path::Path::new(&path),
            threshold_db,
            min_duration_ms,
            padding_ms,
        )
    })
    .await
    .map_err(|e| error::AppError::Audio(format!("静音检测线程异常：{e}")))?
}

/// 导入外部 SRT 字幕文件（支持双语两行）
#[tauri::command]
async fn cmd_import_srt(path: String) -> AppResult<Vec<SubtitleItem>> {
    tokio::task::spawn_blocking(move || asr_engine::import_srt_file(path))
        .await
        .map_err(|e| error::AppError::Audio(format!("导入 SRT 线程异常：{e}")))?
}

/// 导出字幕轨为标准 UTF-8 SRT 文件
#[tauri::command]
async fn cmd_export_srt(path: String, subtitles: Vec<SubtitleItem>) -> AppResult<String> {
    tokio::task::spawn_blocking(move || asr_engine::export_srt_file(path, subtitles))
        .await
        .map_err(|e| error::AppError::Audio(format!("导出 SRT 线程异常：{e}")))?
}

/// 离线打包工程及其全部引用素材至目标目录
#[tauri::command]
async fn cmd_package_project_bundle(
    project: Project,
    target_dir: String,
) -> AppResult<PackageBundleResult> {
    tokio::task::spawn_blocking(move || project_store::package_project_bundle(project, target_dir))
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 扫描素材路径，返回已丢失（文件不存在）的路径列表
#[tauri::command]
async fn cmd_scan_missing_assets(paths: Vec<String>) -> AppResult<Vec<String>> {
    tokio::task::spawn_blocking(move || project_store::scan_missing_assets(paths))
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))
}

/// 在指定目录下按文件名重新定位丢失素材
#[tauri::command]
async fn cmd_relink_missing_assets(
    missing: Vec<String>,
    search_dir: String,
) -> AppResult<Vec<models::RelinkPair>> {
    tokio::task::spawn_blocking(move || project_store::relink_missing_assets(missing, search_dir))
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))
}

/// 在系统文件管理器中定位指定文件或目录
#[tauri::command]
async fn cmd_reveal_path(path: String) -> AppResult<String> {
    tokio::task::spawn_blocking(move || deps_manager::reveal_path(path))
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 写入自动保存快照（应用数据目录 JSON）
#[tauri::command]
async fn cmd_save_autosave(project: Project, project_path: Option<String>) -> AppResult<String> {
    tokio::task::spawn_blocking(move || project_store::save_autosave(project, project_path))
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 读取自动保存快照
#[tauri::command]
async fn cmd_load_autosave() -> AppResult<Option<models::AutosaveSnapshot>> {
    tokio::task::spawn_blocking(project_store::load_autosave)
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 删除自动保存快照
#[tauri::command]
async fn cmd_clear_autosave() -> AppResult<()> {
    tokio::task::spawn_blocking(project_store::clear_autosave)
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 检查本地托管 TTS 神经语音环境与离线模型状态
#[tauri::command]
async fn cmd_check_tts_env() -> AppResult<TtsEnvStatus> {
    tokio::task::spawn_blocking(tts_engine::check_tts_env)
        .await
        .map_err(|e| error::AppError::Audio(format!("检测 TTS 环境线程异常：{e}")))?
}

/// 一键托管安装 Sherpa-ONNX 离线神经模型或 Edge-TTS 运行环境
#[tauri::command]
async fn cmd_install_tts_runtime(
    app: AppHandle,
    target: String,
    mirror: String,
    job_id: Option<String>,
) -> AppResult<TtsEnvStatus> {
    tts_engine::install_tts_runtime(app, target, mirror, job_id).await
}

/// 单句 TTS 试听，返回临时音频路径供前端试听
#[tauri::command]
async fn cmd_preview_tts_line(app: AppHandle, request: TtsPreviewRequest) -> AppResult<String> {
    tts_engine::preview_tts_line(app, request).await
}

/// 批量将 PPT 页面备注合成配音（Sherpa-ONNX / Edge-TTS / 本地克隆 API / Windows SAPI）
#[tauri::command]
async fn cmd_synthesize_slides_tts(
    app: AppHandle,
    request: SlidesTtsRequest,
) -> AppResult<SlidesTtsResult> {
    tts_engine::synthesize_slides_tts(app, request).await
}

/// 将当前工程样式存为可复用模板
#[tauri::command]
async fn cmd_save_project_template(
    name: String,
    project: Project,
) -> AppResult<ProjectTemplateSummary> {
    tokio::task::spawn_blocking(move || project_store::save_project_template(name, project))
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 列出所有已保存的系列视频工程模板
#[tauri::command]
async fn cmd_list_project_templates() -> AppResult<Vec<ProjectTemplateSummary>> {
    tokio::task::spawn_blocking(project_store::list_project_templates)
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 读取指定 ID 的完整工程模板
#[tauri::command]
async fn cmd_load_project_template(id: String) -> AppResult<ProjectTemplate> {
    tokio::task::spawn_blocking(move || project_store::load_project_template(id))
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 删除指定 ID 的工程模板
#[tauri::command]
async fn cmd_delete_project_template(id: String) -> AppResult<()> {
    tokio::task::spawn_blocking(move || project_store::delete_project_template(id))
        .await
        .map_err(|e| error::AppError::Io(std::io::Error::other(e.to_string())))?
}

/// 检查 GitHub Releases 最新版本（传入 owner/repo 或使用编译期默认值）
#[tauri::command]
async fn cmd_check_app_update(repo: Option<String>) -> AppResult<AppUpdateInfo> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let slug = repo
        .map(|s| s.trim().trim_matches('/').to_string())
        .filter(|s| s.contains('/'))
        .or_else(|| option_env!("LOUISFLOW_UPDATE_REPO").map(|s| s.to_string()));

    let Some(repo_slug) = slug else {
        return Ok(AppUpdateInfo {
            current_version: current.clone(),
            latest_version: Some(current),
            has_update: false,
            release_url: None,
            notes: None,
            message: "当前已为本地构建版本；如需在线检查 GitHub Release，请填入 owner/repo。"
                .to_string(),
        });
    };

    let api_url = format!("https://api.github.com/repos/{repo_slug}/releases/latest");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent("LouisFlow-Updater/0.1")
        .build()
        .map_err(|e| error::AppError::Dependency(format!("初始化更新客户端失败：{e}")))?;

    let resp = match client.get(&api_url).send().await {
        Ok(r) => r,
        Err(e) => {
            return Ok(AppUpdateInfo {
                current_version: current,
                latest_version: None,
                has_update: false,
                release_url: None,
                notes: None,
                message: format!("无法连接更新服务器（可能处于离线状态）：{e}"),
            });
        }
    };

    if !resp.status().is_success() {
        return Ok(AppUpdateInfo {
            current_version: current,
            latest_version: None,
            has_update: false,
            release_url: None,
            notes: None,
            message: format!("未找到已发布的 Release（HTTP {}）", resp.status().as_u16()),
        });
    }

    let json: serde_json::Value = resp.json().await.unwrap_or_default();
    let tag = json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim_start_matches('v')
        .to_string();
    let html_url = json
        .get("html_url")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let body = json
        .get("body")
        .and_then(|v| v.as_str())
        .map(|s| s.chars().take(600).collect::<String>());

    let has_update = !tag.is_empty() && tag != current;
    let message = if has_update {
        format!("发现新版本 v{tag}（当前 v{current}）")
    } else {
        format!("当前已是最新版本 v{current}")
    };

    Ok(AppUpdateInfo {
        current_version: current,
        latest_version: if tag.is_empty() { None } else { Some(tag) },
        has_update,
        release_url: html_url,
        notes: body,
        message,
    })
}

/// 执行时间轴到 MP4 视频的离线渲染导出
#[tauri::command]
async fn cmd_export_video(app: AppHandle, request: ExportRequest) -> AppResult<String> {
    render_engine::export_project_video(app, request).await
}

/// 编辑间隙后台低优先级预渲染耗时片段（复用 export_cache）
#[tauri::command]
async fn cmd_prerender_heavy_segments(
    project: Project,
) -> AppResult<render_engine::PrerenderStatus> {
    render_engine::prerender_heavy_segments(project).await
}

/// 快速查询当前工程耗时片段缓存就绪进度（不启动 FFmpeg）
#[tauri::command]
async fn cmd_get_prerender_readiness(
    project: Project,
) -> AppResult<render_engine::PrerenderStatus> {
    tokio::task::spawn_blocking(move || render_engine::get_prerender_readiness(&project))
        .await
        .map_err(|e| error::AppError::Render(format!("查询缓存就绪状态异常：{e}")))
}

/// 取消当前正在进行的后台预渲染批次
#[tauri::command]
fn cmd_cancel_prerender() {
    render_engine::cancel_prerender();
}

/// 获取当前平台指针/按键追踪限制提示（如 Linux Wayland 会话）
#[tauri::command]
fn cmd_get_capture_warning() -> Option<String> {
    pointer_tracker::capture_warning()
}

/// 取消一个进行中的后台长任务（视频导出 / 离线语音识别 / TTS 合成 / 离线换脸）
#[tauri::command]
async fn cmd_cancel_job(job_id: String) -> AppResult<bool> {
    Ok(job_manager::cancel(&job_id))
}

/// 构建并运行 Tauri 桌面应用
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(CueManager::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .on_window_event(|_window, event| {
            // 窗口销毁时兜底注销录制全局热键、指针/快捷键采集线程与本地 MCP 桥接服务
            if matches!(event, tauri::WindowEvent::Destroyed) {
                record_engine::disable_recording_hotkeys();
                record_engine::stop_pointer_tracking(None);
                record_engine::stop_key_hints(None);
                ai_chat_engine::cancel_all_turns();
                let _ = agent_bridge::stop();
            }
        })
        .invoke_handler(tauri::generate_handler![
            cmd_check_deps,
            cmd_download_ffmpeg,
            cmd_set_ffmpeg_path,
            cmd_download_whisper_cli,
            cmd_set_whisper_cli_path,
            cmd_download_whisper_model,
            cmd_open_models_dir,
            cmd_set_active_whisper_model,
            cmd_save_cloud_api_config,
            cmd_check_gcloud,
            cmd_test_cloud_api,
            cmd_transcribe_and_align,
            cmd_import_ppt,
            cmd_import_animated_ppt,
            cmd_start_cue_session,
            cmd_cue_action,
            cmd_finish_cue_session,
            cmd_import_images,
            cmd_import_videos,
            cmd_import_audio,
            cmd_import_image_data_url,
            cmd_save_data_url_file,
            cmd_encode_png_frames_to_mp4,
            cmd_generate_sfx_asset,
            cmd_list_builtin_videos,
            cmd_add_builtin_videos,
            cmd_get_personal_library_dir,
            cmd_list_personal_library,
            cmd_add_to_personal_library,
            cmd_save_project,
            cmd_load_project,
            cmd_record_start_session,
            cmd_record_append_chunk,
            cmd_record_discard_session,
            cmd_record_finalize,
            cmd_record_set_hotkeys,
            cmd_record_pointer_control,
            cmd_record_key_hints_control,
            cmd_get_export_cache_stats,
            cmd_clear_export_cache,
            cmd_agent_bridge_status,
            cmd_agent_bridge_toggle,
            cmd_agent_bridge_reply,
            cmd_detect_local_agents,
            cmd_agent_health_check,
            cmd_ai_local_agent_send,
            cmd_ai_local_agent_cancel,
            cmd_ai_llm_chat,
            cmd_ai_analyze_timeline_speech,
            cmd_ai_extract_review_frames,
            cmd_ai_generate_chapters,
            cmd_ai_pick_cover_frames,
            cmd_ai_save_cover_frame,
            cmd_ai_export_builtin_skills,
            cmd_detect_faceswap_hardware,
            cmd_get_faceswap_config,
            cmd_save_faceswap_config,
            cmd_run_offline_face_swap,
            cmd_install_offline_faceswap_env,
            cmd_detect_audio_silences,
            cmd_import_srt,
            cmd_export_srt,
            cmd_package_project_bundle,
            cmd_scan_missing_assets,
            cmd_relink_missing_assets,
            cmd_reveal_path,
            cmd_save_autosave,
            cmd_load_autosave,
            cmd_clear_autosave,
            cmd_check_tts_env,
            cmd_install_tts_runtime,
            cmd_preview_tts_line,
            cmd_synthesize_slides_tts,
            cmd_save_project_template,
            cmd_list_project_templates,
            cmd_load_project_template,
            cmd_delete_project_template,
            cmd_check_app_update,
            cmd_export_video,
            cmd_prerender_heavy_segments,
            cmd_get_prerender_readiness,
            cmd_cancel_prerender,
            cmd_get_capture_warning,
            cmd_cancel_job,
        ])
        .run(tauri::generate_context!())
        .expect("启动 LouisFlow 桌面应用失败");
}
