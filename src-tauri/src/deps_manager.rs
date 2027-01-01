use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
#[cfg(target_os = "windows")]
use serde_json::Value;
use tauri::{AppHandle, Emitter};

use crate::error::{AppError, AppResult};
use crate::models::{CloudApiConfig, DepsConfig, DepsStatus, ProgressEvent, WhisperModelStatus};

/**
 * 外部依赖与模型管理器
 * 负责检测本机 FFmpeg / FFprobe / PowerPoint / LibreOffice / whisper.cpp 运行时与模型状态，
 * 支持将用户自定义路径与可选云端 API 配置持久化，并提供跨平台 FFmpeg / whisper.cpp 安装引导与模型下载。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

/// 默认 Windows FFmpeg 便携包下载地址（gyan.dev release essentials）
#[cfg(target_os = "windows")]
const FFMPEG_DOWNLOAD_URL: &str =
    "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";

/// whisper.cpp 官方 GitHub Releases 最新版 API
#[cfg(target_os = "windows")]
const WHISPER_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/ggml-org/whisper.cpp/releases/latest";

/// 内置中英混合推荐 Whisper 模型预设元数据
pub struct ModelPreset {
    pub id: &'static str,
    pub name: &'static str,
    pub file_name: &'static str,
    pub size_label: &'static str,
    pub description: &'static str,
    pub recommended: bool,
    pub url: &'static str,
}

pub const WHISPER_MODEL_PRESETS: &[ModelPreset] = &[
    ModelPreset {
        id: "large-v3-turbo-q5_0",
        name: "Large V3 Turbo (Q5_0)",
        file_name: "ggml-large-v3-turbo-q5_0.bin",
        size_label: "~574 MB",
        description: "中英混说高精主力：专业术语/代码词汇准确率最佳，CPU 速度远快于完整 V3",
        recommended: true,
        url:
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
    },
    ModelPreset {
        id: "small-q5_1",
        name: "Small (Q5_1)",
        file_name: "ggml-small-q5_1.bin",
        size_label: "~190 MB",
        description: "极速轻量初剪：下载快、纯 CPU 出字幕最快，适合快速对齐长音频翻页点",
        recommended: false,
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
    },
];

/// 获取 LouisFlow 应用数据根目录（例如 %LOCALAPPDATA%\LouisFlow）
pub fn app_data_dir() -> AppResult<PathBuf> {
    let base = dirs::data_local_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| AppError::Dependency("无法定位本地应用数据目录".to_string()))?;
    let dir = base.join("LouisFlow");
    if !dir.exists() {
        fs::create_dir_all(&dir)?;
    }
    Ok(dir)
}

/// 获取托管二进制工具目录
pub fn managed_bin_dir() -> AppResult<PathBuf> {
    let dir = app_data_dir()?.join("bin");
    if !dir.exists() {
        fs::create_dir_all(&dir)?;
    }
    Ok(dir)
}

/// 获取托管 whisper.cpp 运行时目录
pub fn managed_whisper_dir() -> AppResult<PathBuf> {
    let dir = managed_bin_dir()?.join("whisper");
    if !dir.exists() {
        fs::create_dir_all(&dir)?;
    }
    Ok(dir)
}

/// 获取托管 Whisper 模型目录
pub fn managed_models_dir() -> AppResult<PathBuf> {
    let dir = app_data_dir()?.join("models");
    if !dir.exists() {
        fs::create_dir_all(&dir)?;
    }
    Ok(dir)
}

/// 依赖配置文件路径
fn config_path() -> AppResult<PathBuf> {
    Ok(app_data_dir()?.join("deps_config.json"))
}

/// 读取依赖配置，若不存在则返回默认空配置
pub fn load_deps_config() -> DepsConfig {
    let Ok(path) = config_path() else {
        return DepsConfig::default();
    };
    let Ok(content) = fs::read_to_string(path) else {
        return DepsConfig::default();
    };
    serde_json::from_str(&content).unwrap_or_default()
}

/// 保存依赖配置到本地 JSON 文件
pub fn save_deps_config(config: &DepsConfig) -> AppResult<()> {
    let path = config_path()?;
    let json = serde_json::to_string_pretty(config)?;
    fs::write(path, json)?;
    Ok(())
}

/// Windows 下创建隐藏控制台窗口的命令构建器
pub fn hidden_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW，防止桌面软件调用外部命令行时弹出黑框
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

/// 按优先级解析可用可执行文件路径：自定义配置 -> 托管目录 -> 系统 PATH
fn resolve_binary(custom: &Option<String>, bin_name: &str) -> Option<PathBuf> {
    if let Some(p) = custom {
        let candidate = PathBuf::from(p.trim());
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    if let Ok(managed) = managed_bin_dir() {
        let candidate = managed.join(bin_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    // 检查系统 PATH 中是否可调用
    let which_cmd = if cfg!(target_os = "windows") {
        "where"
    } else {
        "which"
    };
    if let Ok(output) = hidden_command(which_cmd).arg(bin_name).output() {
        if output.status.success() {
            let stdout = String::from_utf8_lossy(&output.stdout);
            if let Some(first_line) = stdout.lines().map(str::trim).find(|l| !l.is_empty()) {
                let path = PathBuf::from(first_line);
                if path.is_file() {
                    return Some(path);
                }
            }
        }
    }

    // macOS GUI .app 与部分 Linux 桌面环境启动时 PATH 不含 Homebrew / 用户目录，补查常见标准路径
    #[cfg(not(target_os = "windows"))]
    {
        let mut extra_dirs = vec![
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/usr/bin"),
        ];
        if let Some(home) = dirs::home_dir() {
            extra_dirs.push(home.join(".local").join("bin"));
        }
        for dir in extra_dirs {
            let candidate = dir.join(bin_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    None
}

/// 解析当前可用的 FFmpeg 路径
pub fn resolve_ffmpeg() -> AppResult<PathBuf> {
    let cfg = load_deps_config();
    let name = if cfg!(target_os = "windows") {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    resolve_binary(&cfg.ffmpeg_path, name).ok_or_else(|| {
        AppError::Dependency(
            "未检测到 FFmpeg。请在右上角“引擎设置”中点击一键下载，或手动指定 ffmpeg.exe 路径。"
                .to_string(),
        )
    })
}

/// 解析当前可用的 FFprobe 路径（预留给 Milestone 3 原生动画视频片段时长探测）
#[allow(dead_code)]
pub fn resolve_ffprobe() -> Option<PathBuf> {
    let cfg = load_deps_config();
    let name = if cfg!(target_os = "windows") {
        "ffprobe.exe"
    } else {
        "ffprobe"
    };
    if let Some(p) = resolve_binary(&cfg.ffprobe_path, name) {
        return Some(p);
    }
    if let Ok(ffmpeg) = resolve_ffmpeg() {
        if let Some(parent) = ffmpeg.parent() {
            let sibling = parent.join(name);
            if sibling.is_file() {
                return Some(sibling);
            }
        }
    }
    None
}

/// 解析当前可用的 whisper-cli 可执行文件路径（兼容老版本 main.exe）
pub fn resolve_whisper_cli() -> Option<PathBuf> {
    let cfg = load_deps_config();
    if let Some(custom) = &cfg.whisper_cli_path {
        let p = PathBuf::from(custom.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(dir) = managed_whisper_dir() {
        for candidate in ["whisper-cli.exe", "whisper-cli", "main.exe", "main"] {
            let p = dir.join(candidate);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    for candidate in ["whisper-cli.exe", "whisper-cli"] {
        if let Some(p) = resolve_binary(&None, candidate) {
            return Some(p);
        }
    }
    None
}

/// 按模型 ID 或当前默认激活配置解析实际 `.bin` 模型路径
pub fn resolve_whisper_model_path(model_id: Option<&str>) -> Option<PathBuf> {
    let cfg = load_deps_config();
    let target_id = model_id
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .or(cfg.active_whisper_model.clone())
        .unwrap_or_else(|| "large-v3-turbo-q5_0".to_string());

    if target_id == "custom" {
        if let Some(p) = &cfg.whisper_model_path {
            let pb = PathBuf::from(p.trim());
            if pb.is_file() {
                return Some(pb);
            }
        }
    }

    if let Ok(dir) = managed_models_dir() {
        if let Some(preset) = WHISPER_MODEL_PRESETS.iter().find(|m| m.id == target_id) {
            let pb = dir.join(preset.file_name);
            if pb.is_file() {
                return Some(pb);
            }
        }
        // 自动兜底：如果指定模型未下载，查找任意一个已下载的预设模型
        for preset in WHISPER_MODEL_PRESETS {
            let pb = dir.join(preset.file_name);
            if pb.is_file() {
                return Some(pb);
            }
        }
    }

    if let Some(p) = &cfg.whisper_model_path {
        let pb = PathBuf::from(p.trim());
        if pb.is_file() {
            return Some(pb);
        }
    }

    None
}

/// 构建内置模型下载状态列表
fn build_whisper_model_statuses() -> Vec<WhisperModelStatus> {
    let models_dir = managed_models_dir().ok();
    WHISPER_MODEL_PRESETS
        .iter()
        .map(|preset| {
            let path = models_dir
                .as_ref()
                .map(|d| d.join(preset.file_name))
                .filter(|p| p.is_file());
            WhisperModelStatus {
                id: preset.id.to_string(),
                name: preset.name.to_string(),
                file_name: preset.file_name.to_string(),
                size_label: preset.size_label.to_string(),
                description: preset.description.to_string(),
                recommended: preset.recommended,
                downloaded: path.is_some(),
                path: path.map(|p| p.to_string_lossy().to_string()),
            }
        })
        .collect()
}

/// 读取 FFmpeg 首行版本信息
fn query_ffmpeg_version(path: &Path) -> Option<String> {
    let output = hidden_command(path).arg("-version").output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    text.lines().next().map(|l| l.trim().to_string())
}

/// 检测 FFmpeg 支持的 H.264 编码器列表
/// 实测指定视频编码器在当前机器上是否真的能初始化编码
/// 仅查 `-encoders` 文本会误报（FFmpeg 编译时全量开启 NVENC/AMF，但无对应显卡/驱动时编码器初始化必败）
pub(crate) fn probe_video_encoder(ffmpeg_path: &Path, encoder: &str) -> bool {
    hidden_command(ffmpeg_path)
        .args([
            "-hide_banner",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=256x256:d=0.1:r=30",
            "-frames:v",
            "1",
            "-c:v",
            encoder,
            "-f",
            "null",
            "-",
        ])
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}

/// 探测本机实际可用的 H.264 编码器列表（供导出弹窗下拉框展示）
/// 修复：此前仅匹配 `-encoders` 文本，导致无 N 卡/A 卡机器也列出 h264_nvenc/h264_amf，用户手选后直接报错；
/// 现在逐个真机编码一帧验证，并始终保留软件编码器 libx264 兜底，结果按 FFmpeg 路径缓存 60 秒避免频繁起子进程
fn detect_h264_encoders(ffmpeg_path: &Path) -> Vec<String> {
    static ENCODER_CACHE: OnceLock<Mutex<HashMap<PathBuf, (Vec<String>, Instant)>>> = OnceLock::new();
    if let Some(cache) = ENCODER_CACHE.get() {
        if let Ok(guard) = cache.lock() {
            if let Some((list, at)) = guard.get(ffmpeg_path) {
                if at.elapsed() < Duration::from_secs(60) {
                    return list.clone();
                }
            }
        }
    }

    let candidates: &[&str] = if cfg!(target_os = "macos") {
        &["h264_videotoolbox"]
    } else {
        &["h264_nvenc", "h264_qsv", "h264_amf"]
    };
    let mut result: Vec<String> = candidates
        .iter()
        .filter(|enc| probe_video_encoder(ffmpeg_path, enc))
        .map(|enc| (*enc).to_string())
        .collect();
    // 软件编码 libx264 始终作为通用兜底项放入列表末尾
    if !result.iter().any(|e| e == "libx264") {
        result.push("libx264".to_string());
    }

    if let Ok(mut guard) = ENCODER_CACHE.get_or_init(|| Mutex::new(HashMap::new())).lock() {
        guard.insert(ffmpeg_path.to_path_buf(), (result.clone(), Instant::now()));
    }
    result
}

/// PowerPoint COM 检测结果缓存（60 秒 TTL）：COM 探测需启动 PowerShell + PowerPoint 实例，
/// 耗时可达数秒，且 check_deps_status 在启动与每次设置保存后都会调用
#[cfg(target_os = "windows")]
static POWERPOINT_CACHE: OnceLock<Mutex<Option<(Option<String>, Instant)>>> = OnceLock::new();

/// 检测本机是否安装 PowerPoint 并可通过 COM 自动化调用（带 60 秒缓存）
#[cfg(target_os = "windows")]
pub fn check_powerpoint_com() -> Option<String> {
    // 命中未过期缓存时直接返回，避免重复启动 PowerShell 探测
    if let Some(cache) = POWERPOINT_CACHE.get() {
        if let Ok(guard) = cache.lock() {
            if let Some((version, at)) = guard.as_ref() {
                if at.elapsed() < Duration::from_secs(60) {
                    return version.clone();
                }
            }
        }
    }

    let result = check_powerpoint_com_uncached();

    if let Some(cache) = POWERPOINT_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            *guard = Some((result.clone(), Instant::now()));
        }
    }
    result
}

/// 实际执行 PowerPoint COM 探测（不读缓存）
#[cfg(target_os = "windows")]
fn check_powerpoint_com_uncached() -> Option<String> {
    let script = r#"
$ErrorActionPreference = 'Stop'
# 仅在本脚本自行启动 PowerPoint 实例时才退出，避免误关用户正在编辑的演示文稿
$wasRunning = @(Get-Process -Name POWERPNT -ErrorAction SilentlyContinue).Count -gt 0
try {
    $pp = New-Object -ComObject PowerPoint.Application
    $ver = $pp.Version
    if (-not $wasRunning) {
        $pp.Quit()
    }
    [System.Runtime.Interopservices.Marshal]::ReleaseComObject($pp) | Out-Null
    Write-Output "OK:$ver"
} catch {
    Write-Output "NO"
}
"#;
    let output = hidden_command("powershell")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            script,
        ])
        .output()
        .ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    for line in stdout.lines() {
        if let Some(ver) = line.trim().strip_prefix("OK:") {
            return Some(ver.trim().to_string());
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
pub fn check_powerpoint_com() -> Option<String> {
    let candidates = [
        "/Applications/LibreOffice.app/Contents/MacOS/soffice",
        "/opt/homebrew/bin/soffice",
        "/usr/local/bin/soffice",
        "/usr/bin/soffice",
        "/usr/bin/libreoffice",
    ];
    for cand in candidates {
        let p = PathBuf::from(cand);
        if p.is_file() {
            let ver = hidden_command(&p)
                .arg("--version")
                .output()
                .ok()
                .filter(|o| o.status.success())
                .and_then(|o| {
                    String::from_utf8_lossy(&o.stdout)
                        .lines()
                        .next()
                        .map(|l| l.trim().to_string())
                })
                .unwrap_or_else(|| "LibreOffice".to_string());
            return Some(ver);
        }
    }
    if resolve_binary(&None, "soffice").is_some() || resolve_binary(&None, "libreoffice").is_some()
    {
        return Some("LibreOffice".to_string());
    }
    None
}

/// 综合检测全部依赖状态（FFmpeg / PowerPoint / Whisper / 云端 API）
pub fn check_deps_status() -> AppResult<DepsStatus> {
    let cfg = load_deps_config();
    let ffmpeg_name = if cfg!(target_os = "windows") {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    let ffprobe_name = if cfg!(target_os = "windows") {
        "ffprobe.exe"
    } else {
        "ffprobe"
    };

    let ffmpeg = resolve_binary(&cfg.ffmpeg_path, ffmpeg_name);
    let ffprobe = resolve_binary(&cfg.ffprobe_path, ffprobe_name).or_else(|| {
        ffmpeg.as_ref().and_then(|f| {
            let sibling = f.parent()?.join(ffprobe_name);
            sibling.is_file().then_some(sibling)
        })
    });

    let ffmpeg_version = ffmpeg.as_deref().and_then(query_ffmpeg_version);
    let available_encoders = ffmpeg
        .as_deref()
        .map(detect_h264_encoders)
        .unwrap_or_else(|| vec!["libx264".to_string()]);
    let powerpoint_version = check_powerpoint_com();
    let whisper_cli = resolve_whisper_cli();

    Ok(DepsStatus {
        ffmpeg_available: ffmpeg.is_some(),
        ffmpeg_path: ffmpeg.map(|p| p.to_string_lossy().to_string()),
        ffmpeg_version,
        ffprobe_available: ffprobe.is_some(),
        ffprobe_path: ffprobe.map(|p| p.to_string_lossy().to_string()),
        powerpoint_available: powerpoint_version.is_some(),
        powerpoint_version,
        whisper_cli_available: whisper_cli.is_some(),
        whisper_cli_path: whisper_cli.map(|p| p.to_string_lossy().to_string()),
        active_whisper_model: cfg
            .active_whisper_model
            .unwrap_or_else(|| "large-v3-turbo-q5_0".to_string()),
        custom_whisper_model_path: cfg.whisper_model_path,
        whisper_models: build_whisper_model_statuses(),
        cloud_api: cfg.cloud_api,
        available_encoders,
        managed_dir: managed_bin_dir()?.to_string_lossy().to_string(),
    })
}

/// 手动设置并校验 FFmpeg / FFprobe 路径
pub fn set_custom_ffmpeg_path(ffmpeg_path: String) -> AppResult<DepsStatus> {
    let trimmed = ffmpeg_path.trim();
    if trimmed.is_empty() {
        let mut cfg = load_deps_config();
        cfg.ffmpeg_path = None;
        cfg.ffprobe_path = None;
        save_deps_config(&cfg)?;
        return check_deps_status();
    }

    let path = PathBuf::from(trimmed);
    if !path.is_file() {
        return Err(AppError::InvalidInput(format!(
            "指定的文件不存在：{trimmed}"
        )));
    }
    if query_ffmpeg_version(&path).is_none() {
        return Err(AppError::InvalidInput(
            "该文件无法作为有效的 FFmpeg 可执行文件运行".to_string(),
        ));
    }

    let mut cfg = load_deps_config();
    cfg.ffmpeg_path = Some(path.to_string_lossy().to_string());
    let probe_name = if cfg!(target_os = "windows") {
        "ffprobe.exe"
    } else {
        "ffprobe"
    };
    if let Some(parent) = path.parent() {
        let sibling = parent.join(probe_name);
        if sibling.is_file() {
            cfg.ffprobe_path = Some(sibling.to_string_lossy().to_string());
        }
    }
    save_deps_config(&cfg)?;
    check_deps_status()
}

/// 手动设置 whisper-cli.exe 路径
pub fn set_custom_whisper_cli_path(path: String) -> AppResult<DepsStatus> {
    let trimmed = path.trim();
    let mut cfg = load_deps_config();
    if trimmed.is_empty() {
        cfg.whisper_cli_path = None;
    } else {
        let pb = PathBuf::from(trimmed);
        if !pb.is_file() {
            return Err(AppError::InvalidInput(format!(
                "指定的文件不存在：{trimmed}"
            )));
        }
        cfg.whisper_cli_path = Some(pb.to_string_lossy().to_string());
    }
    save_deps_config(&cfg)?;
    check_deps_status()
}

/// 设置当前激活的 Whisper 模型或自定义 `.bin` 模型路径
pub fn set_active_whisper_model(
    model_id: String,
    custom_path: Option<String>,
) -> AppResult<DepsStatus> {
    let mut cfg = load_deps_config();
    cfg.active_whisper_model = Some(model_id.trim().to_string());
    if let Some(cp) = custom_path {
        let trimmed = cp.trim();
        if trimmed.is_empty() {
            cfg.whisper_model_path = None;
        } else {
            let pb = PathBuf::from(trimmed);
            if !pb.is_file() {
                return Err(AppError::InvalidInput(format!("模型文件不存在：{trimmed}")));
            }
            cfg.whisper_model_path = Some(pb.to_string_lossy().to_string());
        }
    }
    save_deps_config(&cfg)?;
    check_deps_status()
}

/// 保存可选云端 API 配置
pub fn save_cloud_api_config(cloud_api: CloudApiConfig) -> AppResult<DepsStatus> {
    let mut cfg = load_deps_config();
    cfg.cloud_api = cloud_api;
    save_deps_config(&cfg)?;
    check_deps_status()
}

/// 通用带进度流式下载辅助函数
async fn stream_download_to_file(
    app: &AppHandle,
    task: &str,
    url: &str,
    dest: &Path,
    label: &str,
    start_pct: f32,
    span_pct: f32,
) -> AppResult<()> {
    let client = reqwest::Client::builder()
        .user_agent("LouisFlow/0.4.0")
        // 大文件下载不能设总超时（会把慢速大模型下载掐断），
        // 改用连接超时 + 读取空闲超时：仅在网络真正卡死时失败
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(45))
        .build()?;
    let resp = client.get(url).send().await?.error_for_status()?;
    let total_size = resp.content_length().unwrap_or(0);

    // 先写入临时 .part 文件，避免下载中断留下损坏文件
    let part_path = dest.with_extension("part");
    let mut file = tokio::fs::File::create(&part_path).await?;
    let mut stream = resp.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_emit = std::time::Instant::now();

    while let Some(chunk) = stream.next().await {
        let bytes = chunk?;
        tokio::io::AsyncWriteExt::write_all(&mut file, &bytes).await?;
        downloaded += bytes.len() as u64;
        if last_emit.elapsed().as_millis() >= 150 || downloaded == total_size {
            last_emit = std::time::Instant::now();
            let pct = if total_size > 0 {
                start_pct + (downloaded as f32 / total_size as f32) * span_pct
            } else {
                start_pct + span_pct * 0.5
            };
            let msg = if total_size > 0 {
                format!(
                    "正在下载 {label} ({:.1} MB / {:.1} MB)...",
                    downloaded as f64 / 1_048_576.0,
                    total_size as f64 / 1_048_576.0
                )
            } else {
                format!(
                    "正在下载 {label} ({:.1} MB)...",
                    downloaded as f64 / 1_048_576.0
                )
            };
            let _ = app.emit(
                "deps-progress",
                ProgressEvent {
                    task: task.to_string(),
                    percent: pct,
                    message: msg,
                    done: false,
                },
            );
        }
    }
    drop(file);

    if dest.exists() {
        let _ = fs::remove_file(dest);
    }
    fs::rename(&part_path, dest)?;
    Ok(())
}

/// 一键下载便携版 FFmpeg 并解压到托管目录（Windows 自动下载便携 zip；macOS 自动复用 Homebrew 或下载静态包；Linux 自动探测系统包）
pub async fn download_ffmpeg(app: AppHandle) -> AppResult<DepsStatus> {
    let emit = |percent: f32, message: &str, done: bool| {
        let _ = app.emit(
            "deps-progress",
            ProgressEvent {
                task: "ffmpeg-download".to_string(),
                percent,
                message: message.to_string(),
                done,
            },
        );
    };

    #[cfg(target_os = "macos")]
    {
        if let Some(existing) = resolve_binary(&None, "ffmpeg") {
            let mut cfg = load_deps_config();
            cfg.ffmpeg_path = Some(existing.to_string_lossy().to_string());
            if let Some(probe) = resolve_binary(&None, "ffprobe") {
                cfg.ffprobe_path = Some(probe.to_string_lossy().to_string());
            }
            save_deps_config(&cfg)?;
            emit(100.0, "已检测到本机 FFmpeg 并自动启用。", true);
            return check_deps_status();
        }

        emit(3.0, "正在下载 macOS 静态版 FFmpeg...", false);
        let bin_dir = managed_bin_dir()?;
        for (idx, (bin_name, url)) in [
            ("ffmpeg", "https://evermeet.cx/ffmpeg/getrelease/zip"),
            (
                "ffprobe",
                "https://evermeet.cx/ffmpeg/getrelease/ffprobe/zip",
            ),
        ]
        .iter()
        .enumerate()
        {
            let tmp = app_data_dir()?.join(format!("{bin_name}-macos-temp.zip"));
            let start_p = if idx == 0 { 5.0 } else { 52.0 };
            if let Err(err) =
                stream_download_to_file(&app, "ffmpeg-download", url, &tmp, bin_name, start_p, 42.0)
                    .await
            {
                if idx == 0 {
                    return Err(AppError::Dependency(format!(
                        "自动下载 macOS FFmpeg 失败（{err}）。推荐直接在终端执行 `brew install ffmpeg` 后点击重新检测。"
                    )));
                }
                continue;
            }
            let tmp_c = tmp.clone();
            let dir_c = bin_dir.clone();
            let name_s = (*bin_name).to_string();
            let _ = tokio::task::spawn_blocking(move || -> AppResult<()> {
                use std::os::unix::fs::PermissionsExt;
                let f = fs::File::open(&tmp_c)?;
                let mut archive =
                    zip::ZipArchive::new(f).map_err(|e| AppError::Zip(e.to_string()))?;
                for i in 0..archive.len() {
                    let mut entry = archive
                        .by_index(i)
                        .map_err(|e| AppError::Zip(e.to_string()))?;
                    let ename = entry.name().to_string();
                    let fname = Path::new(&ename)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("");
                    if fname == name_s {
                        let out_path = dir_c.join(&name_s);
                        let mut out_file = fs::File::create(&out_path)?;
                        std::io::copy(&mut entry, &mut out_file)?;
                        let _ = fs::set_permissions(&out_path, fs::Permissions::from_mode(0o755));
                        break;
                    }
                }
                Ok(())
            })
            .await;
            let _ = fs::remove_file(&tmp);
        }

        let ff = bin_dir.join("ffmpeg");
        if !ff.is_file() {
            return Err(AppError::Dependency(
                "解压 macOS FFmpeg 失败，请在终端运行 `brew install ffmpeg` 后重试。".to_string(),
            ));
        }
        let mut cfg = load_deps_config();
        cfg.ffmpeg_path = Some(ff.to_string_lossy().to_string());
        let fp = bin_dir.join("ffprobe");
        if fp.is_file() {
            cfg.ffprobe_path = Some(fp.to_string_lossy().to_string());
        }
        save_deps_config(&cfg)?;
        emit(100.0, "macOS FFmpeg 安装完成，已自动启用。", true);
        return check_deps_status();
    }

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        if let Some(existing) = resolve_binary(&None, "ffmpeg") {
            let mut cfg = load_deps_config();
            cfg.ffmpeg_path = Some(existing.to_string_lossy().to_string());
            if let Some(probe) = resolve_binary(&None, "ffprobe") {
                cfg.ffprobe_path = Some(probe.to_string_lossy().to_string());
            }
            save_deps_config(&cfg)?;
            emit(100.0, "已检测到系统 FFmpeg 并自动启用。", true);
            return check_deps_status();
        }
        return Err(AppError::Dependency(
            "Linux 端请先使用系统包管理器安装 FFmpeg（如 `sudo apt install ffmpeg` / `sudo dnf install ffmpeg` / `sudo pacman -S ffmpeg`），然后点击「重新检测」或手动浏览路径。"
                .to_string(),
        ));
    }

    #[cfg(target_os = "windows")]
    {
        emit(2.0, "正在连接 FFmpeg 官方镜像源...", false);
        let temp_zip = app_data_dir()?.join("ffmpeg-download-temp.zip");
        stream_download_to_file(
            &app,
            "ffmpeg-download",
            FFMPEG_DOWNLOAD_URL,
            &temp_zip,
            "FFmpeg",
            5.0,
            75.0,
        )
        .await?;

        emit(
            82.0,
            "下载完成，正在解压 ffmpeg.exe 与 ffprobe.exe...",
            false,
        );
        let bin_dir = managed_bin_dir()?;
        let temp_zip_clone = temp_zip.clone();
        let bin_dir_clone = bin_dir.clone();

        tokio::task::spawn_blocking(move || -> AppResult<()> {
            let f = fs::File::open(&temp_zip_clone)?;
            let mut archive = zip::ZipArchive::new(f).map_err(|e| AppError::Zip(e.to_string()))?;
            let mut extracted_count = 0usize;

            for i in 0..archive.len() {
                let mut entry = archive
                    .by_index(i)
                    .map_err(|e| AppError::Zip(e.to_string()))?;
                let name = entry.name().to_string();
                let file_name = Path::new(&name)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("");

                if file_name.eq_ignore_ascii_case("ffmpeg.exe")
                    || file_name.eq_ignore_ascii_case("ffprobe.exe")
                {
                    let out_path = bin_dir_clone.join(file_name.to_ascii_lowercase());
                    let mut out_file = fs::File::create(&out_path)?;
                    std::io::copy(&mut entry, &mut out_file)?;
                    extracted_count += 1;
                }
            }

            if extracted_count == 0 {
                return Err(AppError::Zip(
                    "压缩包中未找到 ffmpeg.exe，请尝试手动下载并指定路径".to_string(),
                ));
            }
            Ok(())
        })
        .await
        .map_err(|e| AppError::Dependency(format!("解压任务异常中断：{e}")))??;

        let _ = fs::remove_file(&temp_zip);

        let mut cfg = load_deps_config();
        cfg.ffmpeg_path = Some(bin_dir.join("ffmpeg.exe").to_string_lossy().to_string());
        let probe = bin_dir.join("ffprobe.exe");
        if probe.is_file() {
            cfg.ffprobe_path = Some(probe.to_string_lossy().to_string());
        }
        save_deps_config(&cfg)?;

        emit(100.0, "FFmpeg 安装完成，已自动启用。", true);
        check_deps_status()
    }
}

/// 一键下载 whisper.cpp 运行时（Windows 自动下载官方 x64 发布包；macOS / Linux 自动探测本机 whisper-cli）
pub async fn download_whisper_cli(app: AppHandle) -> AppResult<DepsStatus> {
    let emit = |percent: f32, message: &str, done: bool| {
        let _ = app.emit(
            "deps-progress",
            ProgressEvent {
                task: "whisper-cli-download".to_string(),
                percent,
                message: message.to_string(),
                done,
            },
        );
    };

    #[cfg(not(target_os = "windows"))]
    {
        if let Some(existing) = resolve_whisper_cli() {
            let mut cfg = load_deps_config();
            cfg.whisper_cli_path = Some(existing.to_string_lossy().to_string());
            save_deps_config(&cfg)?;
            emit(100.0, "已检测到本机 whisper-cli 并自动启用。", true);
            return check_deps_status();
        }
        if cfg!(target_os = "macos") {
            return Err(AppError::Dependency(
                "macOS 端请在终端运行 `brew install whisper-cpp` 安装离线语音引擎，完成后点击「重新检测」即可自动识别。"
                    .to_string(),
            ));
        }
        return Err(AppError::Dependency(
            "Linux 端请安装 whisper.cpp 并将 `whisper-cli` 放入 PATH（或点击「浏览」手动指定路径）。"
                .to_string(),
        ));
    }

    #[cfg(target_os = "windows")]
    {
        emit(3.0, "正在查询 whisper.cpp 最新官方发布包...", false);
        let client = reqwest::Client::builder()
            .user_agent("LouisFlow/0.4.0")
            .build()?;
        let release_json: Value = client
            .get(WHISPER_LATEST_RELEASE_API)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;

        let asset_url = release_json["assets"]
            .as_array()
            .and_then(|arr| {
                arr.iter().find_map(|item| {
                    let name = item["name"].as_str()?;
                    if name.eq_ignore_ascii_case("whisper-bin-x64.zip") {
                        item["browser_download_url"].as_str().map(str::to_string)
                    } else {
                        None
                    }
                })
            })
            .ok_or_else(|| {
                AppError::Dependency(
                    "未能从 GitHub 最新版本中找到 whisper-bin-x64.zip，请手动下载后指定路径。"
                        .to_string(),
                )
            })?;

        let temp_zip = app_data_dir()?.join("whisper-bin-temp.zip");
        stream_download_to_file(
            &app,
            "whisper-cli-download",
            &asset_url,
            &temp_zip,
            "whisper.cpp 引擎",
            8.0,
            74.0,
        )
        .await?;

        emit(84.0, "正在解压 whisper-cli.exe 与动态库...", false);
        let out_dir = managed_whisper_dir()?;
        let zip_clone = temp_zip.clone();
        let out_clone = out_dir.clone();

        tokio::task::spawn_blocking(move || -> AppResult<()> {
            let f = fs::File::open(&zip_clone)?;
            let mut archive = zip::ZipArchive::new(f).map_err(|e| AppError::Zip(e.to_string()))?;
            let mut found_cli = false;

            for i in 0..archive.len() {
                let mut entry = archive
                    .by_index(i)
                    .map_err(|e| AppError::Zip(e.to_string()))?;
                if entry.is_dir() {
                    continue;
                }
                let entry_name = entry.name().to_string();
                let file_name = Path::new(&entry_name)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("");
                let lower = file_name.to_ascii_lowercase();
                // 平铺提取所有 .exe 与 .dll 文件到托管 whisper 目录
                if lower.ends_with(".exe") || lower.ends_with(".dll") {
                    if lower == "whisper-cli.exe" || lower == "main.exe" {
                        found_cli = true;
                    }
                    let target = out_clone.join(file_name);
                    let mut out_file = fs::File::create(&target)?;
                    std::io::copy(&mut entry, &mut out_file)?;
                }
            }

            if !found_cli {
                return Err(AppError::Zip(
                    "解压后未发现 whisper-cli.exe，请尝试手动指定路径".to_string(),
                ));
            }
            Ok(())
        })
        .await
        .map_err(|e| AppError::Dependency(format!("解压 whisper.cpp 失败：{e}")))??;

        let _ = fs::remove_file(&temp_zip);

        let mut cfg = load_deps_config();
        let cli_path = out_dir.join("whisper-cli.exe");
        if cli_path.is_file() {
            cfg.whisper_cli_path = Some(cli_path.to_string_lossy().to_string());
        }
        save_deps_config(&cfg)?;

        emit(100.0, "whisper.cpp 引擎安装完成！", true);
        check_deps_status()
    }
}

/// 一键下载指定的内置 Whisper 模型（small-q5_1 / large-v3-turbo-q5_0）
/// 默认自动尝试 HuggingFace 官方源，失败时平滑回退到 hf-mirror.com 国内高速镜像
pub async fn download_whisper_model(
    app: AppHandle,
    model_id: String,
    mirror: Option<String>,
) -> AppResult<DepsStatus> {
    let preset = WHISPER_MODEL_PRESETS
        .iter()
        .find(|m| m.id == model_id)
        .ok_or_else(|| AppError::InvalidInput(format!("未知的 Whisper 模型预设：{model_id}")))?;

    let emit = |percent: f32, message: &str, done: bool| {
        let _ = app.emit(
            "deps-progress",
            ProgressEvent {
                task: format!("whisper-model-{}", preset.id),
                percent,
                message: message.to_string(),
                done,
            },
        );
    };

    let hf_mirror_url = preset
        .url
        .replace("https://huggingface.co/", "https://hf-mirror.com/");
    let candidate_urls: Vec<(&str, String)> = match mirror.as_deref().unwrap_or("auto") {
        "hf-mirror" => vec![
            ("hf-mirror 国内镜像", hf_mirror_url),
            ("HuggingFace 官方源", preset.url.to_string()),
        ],
        "huggingface" => vec![
            ("HuggingFace 官方源", preset.url.to_string()),
            ("hf-mirror 国内镜像", hf_mirror_url),
        ],
        _ => vec![
            // 自动模式优先走 hf-mirror 国内高速镜像，失败再回退官方源
            ("hf-mirror 国内镜像", hf_mirror_url),
            ("HuggingFace 官方源", preset.url.to_string()),
        ],
    };

    let dest = managed_models_dir()?.join(preset.file_name);
    let mut last_err: Option<AppError> = None;

    for (source_name, url) in candidate_urls {
        emit(
            1.0,
            &format!("正在通过 {source_name} 下载 {}...", preset.name),
            false,
        );
        match stream_download_to_file(
            &app,
            &format!("whisper-model-{}", preset.id),
            &url,
            &dest,
            &format!("{} ({source_name})", preset.name),
            2.0,
            96.0,
        )
        .await
        {
            Ok(()) => {
                last_err = None;
                break;
            }
            Err(err) => {
                emit(
                    2.0,
                    &format!("{source_name} 下载失败，准备尝试备用源..."),
                    false,
                );
                last_err = Some(err);
            }
        }
    }

    if let Some(err) = last_err {
        return Err(AppError::Dependency(format!(
            "全部下载源均失败（{err}）。您也可以用浏览器手动下载 {} 并放入模型目录（{}），或点击「浏览」指定文件。",
            preset.file_name,
            managed_models_dir()?.to_string_lossy()
        )));
    }

    let mut cfg = load_deps_config();
    cfg.active_whisper_model = Some(preset.id.to_string());
    save_deps_config(&cfg)?;

    emit(
        100.0,
        &format!("{} 下载完成并已设为当前默认模型！", preset.name),
        true,
    );
    check_deps_status()
}

/// 在系统文件管理器中打开托管模型目录，方便用户手动拖入已下载的 .bin 模型
pub fn open_models_dir() -> AppResult<String> {
    let dir = managed_models_dir()?;
    #[cfg(target_os = "windows")]
    {
        hidden_command("explorer").arg(&dir).spawn()?;
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(&dir).spawn();
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(&dir).spawn();
    }
    Ok(dir.to_string_lossy().to_string())
}

/// 在系统文件管理器中定位并选中指定文件（目录则直接打开），用于导出完成后「打开所在文件夹」
pub fn reveal_path(path: String) -> AppResult<String> {
    let target = PathBuf::from(&path);
    #[cfg(target_os = "windows")]
    {
        if target.is_file() {
            // explorer /select, 需要完整路径；隐藏窗口避免闪黑框
            hidden_command("explorer")
                .arg(format!("/select,{}", target.display()))
                .spawn()?;
        } else {
            let dir = if target.is_dir() {
                target.clone()
            } else {
                target
                    .parent()
                    .map(|p| p.to_path_buf())
                    .unwrap_or(target.clone())
            };
            hidden_command("explorer").arg(&dir).spawn()?;
        }
    }
    #[cfg(target_os = "macos")]
    {
        if target.is_file() {
            let _ = Command::new("open").arg("-R").arg(&target).spawn();
        } else {
            let dir = if target.is_dir() {
                target.clone()
            } else {
                target
                    .parent()
                    .map(|p| p.to_path_buf())
                    .unwrap_or(target.clone())
            };
            let _ = Command::new("open").arg(&dir).spawn();
        }
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let dir = if target.is_dir() {
            target.clone()
        } else {
            target
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or(target.clone())
        };
        let _ = Command::new("xdg-open").arg(&dir).spawn();
    }
    Ok(path)
}
