use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use futures_util::StreamExt;
use tauri::{AppHandle, Emitter};

use crate::error::{AppError, AppResult};
use crate::models::{DepsConfig, DepsStatus, ProgressEvent};

/**
 * 外部依赖管理器
 * 负责检测本机 FFmpeg / FFprobe / PowerPoint / 硬件编码器状态，
 * 支持将用户自定义路径持久化，并支持一键自动下载便携版 FFmpeg 到应用数据目录。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

/// 默认 Windows FFmpeg 便携包下载地址（gyan.dev release essentials）
const FFMPEG_DOWNLOAD_URL: &str =
    "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";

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
            "未检测到 FFmpeg。请在右上角“依赖设置”中点击一键下载，或手动指定 ffmpeg.exe 路径。"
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
    // 兜底：从 ffmpeg 同目录推导 ffprobe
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
fn detect_h264_encoders(ffmpeg_path: &Path) -> Vec<String> {
    let mut result = Vec::new();
    let Ok(output) = hidden_command(ffmpeg_path)
        .args(["-hide_banner", "-encoders"])
        .output()
    else {
        return vec!["libx264".to_string()];
    };
    let text = String::from_utf8_lossy(&output.stdout);
    for candidate in ["h264_nvenc", "h264_qsv", "h264_amf", "libx264"] {
        if text.contains(candidate) {
            result.push(candidate.to_string());
        }
    }
    if result.is_empty() {
        result.push("libx264".to_string());
    }
    result
}

/// 检测本机是否安装 PowerPoint 并可通过 COM 自动化调用
#[cfg(target_os = "windows")]
pub fn check_powerpoint_com() -> Option<String> {
    let script = r#"
$ErrorActionPreference = 'Stop'
try {
    $pp = New-Object -ComObject PowerPoint.Application
    $ver = $pp.Version
    $pp.Quit()
    [System.Runtime.Interopservices.Marshal]::ReleaseComObject($pp) | Out-Null
    Write-Output "OK:$ver"
} catch {
    Write-Output "NO"
}
"#;
    let output = hidden_command("powershell")
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script])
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
    None
}

/// 综合检测全部依赖状态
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

    Ok(DepsStatus {
        ffmpeg_available: ffmpeg.is_some(),
        ffmpeg_path: ffmpeg.map(|p| p.to_string_lossy().to_string()),
        ffmpeg_version,
        ffprobe_available: ffprobe.is_some(),
        ffprobe_path: ffprobe.map(|p| p.to_string_lossy().to_string()),
        powerpoint_available: powerpoint_version.is_some(),
        powerpoint_version,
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
            "指定的文件不存在：{}",
            trimmed
        )));
    }
    if query_ffmpeg_version(&path).is_none() {
        return Err(AppError::InvalidInput(
            "该文件无法作为有效的 FFmpeg 可执行文件运行".to_string(),
        ));
    }

    let mut cfg = load_deps_config();
    cfg.ffmpeg_path = Some(path.to_string_lossy().to_string());
    // 若同目录存在 ffprobe.exe，自动关联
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

/// 一键下载便携版 FFmpeg 并解压到托管目录，实时推送进度事件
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

    emit(2.0, "正在连接 FFmpeg 官方镜像源...", false);

    let client = reqwest::Client::builder()
        .user_agent("LouisFlow/0.1.0")
        .build()?;
    let resp = client.get(FFMPEG_DOWNLOAD_URL).send().await?.error_for_status()?;
    let total_size = resp.content_length().unwrap_or(0);

    let temp_zip = app_data_dir()?.join("ffmpeg-download-temp.zip");
    let mut file = tokio::fs::File::create(&temp_zip).await?;
    let mut stream = resp.bytes_stream();
    let mut downloaded: u64 = 0;

    while let Some(chunk) = stream.next().await {
        let bytes = chunk?;
        tokio::io::AsyncWriteExt::write_all(&mut file, &bytes).await?;
        downloaded += bytes.len() as u64;
        if total_size > 0 {
            let pct = 5.0 + (downloaded as f32 / total_size as f32) * 75.0;
            emit(
                pct,
                &format!(
                    "正在下载 FFmpeg ({:.1} MB / {:.1} MB)...",
                    downloaded as f64 / 1_048_576.0,
                    total_size as f64 / 1_048_576.0
                ),
                false,
            );
        } else {
            emit(
                40.0,
                &format!(
                    "正在下载 FFmpeg ({:.1} MB)...",
                    downloaded as f64 / 1_048_576.0
                ),
                false,
            );
        }
    }
    drop(file);

    emit(82.0, "下载完成，正在解压 ffmpeg.exe 与 ffprobe.exe...", false);

    let bin_dir = managed_bin_dir()?;
    let temp_zip_clone = temp_zip.clone();
    let bin_dir_clone = bin_dir.clone();

    // 在阻塞线程池中执行 ZIP 解压，避免阻塞 Tokio 异步运行时
    tokio::task::spawn_blocking(move || -> AppResult<()> {
        let f = fs::File::open(&temp_zip_clone)?;
        let mut archive =
            zip::ZipArchive::new(f).map_err(|e| AppError::Zip(e.to_string()))?;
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

    // 清理临时压缩包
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
