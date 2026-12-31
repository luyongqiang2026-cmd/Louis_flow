use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use chrono::Local;
use tauri::{AppHandle, Emitter};

use crate::deps_manager;
use crate::error::{AppError, AppResult};
use crate::job_manager;
use crate::models::{
    Asset, FaceSwapConfig, FaceSwapHardwareReport, OfflineFaceSwapRequest, ProgressEvent,
};
use crate::project_store;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/**
 * 硬件感知离线与实时换脸引擎
 * 负责检测本机 GPU / 显存 / CPU 算力档位，生成针对性配置建议，
 * 并驱动 FaceFusion CLI 或内置 Python (InsightFace + ONNXRuntime) 脚本完成离线视频照片换脸。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

const FACESWAP_SCRIPT: &str = r#"# -*- coding: utf-8 -*-
import os
import sys
import argparse
import shutil
import tempfile
import numpy as np

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True)
    parser.add_argument("--target", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--provider", default="cpu")
    args = parser.parse_args()

    import cv2
    import insightface
    from insightface.app import FaceAnalysis

    if args.provider == "cuda":
        providers = ["CUDAExecutionProvider", "CPUExecutionProvider"]
        ctx_id = 0
    elif args.provider == "dml":
        providers = ["DmlExecutionProvider", "CPUExecutionProvider"]
        ctx_id = 0
    else:
        providers = ["CPUExecutionProvider"]
        ctx_id = -1

    print("PROGRESS:5", flush=True)
    app = FaceAnalysis(name="buffalo_l", providers=providers)
    app.prepare(ctx_id=ctx_id, det_size=(640, 640))

    src_raw = np.fromfile(args.source, dtype=np.uint8)
    src_img = cv2.imdecode(src_raw, cv2.IMREAD_COLOR)
    if src_img is None:
        sys.stderr.write("无法读取源人脸图片\n")
        sys.exit(2)

    src_faces = app.get(src_img)
    if not src_faces:
        sys.stderr.write("未在上传的照片中检测到清晰人脸，请更换正面清晰人像照\n")
        sys.exit(3)
    src_face = sorted(src_faces, key=lambda f: (f.bbox[2]-f.bbox[0])*(f.bbox[3]-f.bbox[1]), reverse=True)[0]

    print("PROGRESS:12", flush=True)
    swapper = insightface.model_zoo.get_model(args.model, providers=providers)

    # OpenCV 在 Windows 下对 Unicode 路径支持不佳：非 ASCII 路径先复制到临时目录再处理
    tmp_dir = None
    target_path = args.target
    out_tmp_path = args.output
    if not args.target.isascii() or not args.output.isascii():
        tmp_dir = tempfile.mkdtemp(prefix="lf_faceswap_")
    if not args.target.isascii():
        ext = os.path.splitext(args.target)[1] or ".mp4"
        target_copy = os.path.join(tmp_dir, "target" + ext)
        shutil.copy2(args.target, target_copy)
        target_path = target_copy
    if not args.output.isascii():
        out_tmp_path = os.path.join(tmp_dir, "output.mp4")

    cap = cv2.VideoCapture(target_path)
    if not cap.isOpened():
        if tmp_dir:
            shutil.rmtree(tmp_dir, ignore_errors=True)
        sys.stderr.write("无法打开目标视频文件\n")
        sys.exit(4)

    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 1

    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    writer = cv2.VideoWriter(out_tmp_path, fourcc, fps, (width, height))

    frame_idx = 0
    last_pct = 12
    while True:
        ret, frame = cap.read()
        if not ret:
            break
        faces = app.get(frame)
        if faces:
            target_face = sorted(faces, key=lambda f: (f.bbox[2]-f.bbox[0])*(f.bbox[3]-f.bbox[1]), reverse=True)[0]
            frame = swapper.get(frame, target_face, src_face, paste_back=True)
        writer.write(frame)
        frame_idx += 1
        pct = 12 + int((frame_idx / total_frames) * 76)
        if pct > last_pct:
            last_pct = min(pct, 88)
            print(f"PROGRESS:{last_pct}", flush=True)

    cap.release()
    writer.release()
    if out_tmp_path != args.output:
        shutil.move(out_tmp_path, args.output)
    if tmp_dir:
        shutil.rmtree(tmp_dir, ignore_errors=True)
    print("PROGRESS:90", flush=True)

if __name__ == "__main__":
    main()
"#;

fn quiet_cmd(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn config_file_path() -> AppResult<PathBuf> {
    Ok(deps_manager::app_data_dir()?.join("faceswap_config.json"))
}

/// 读取持久化的换脸引擎配置
pub fn load_faceswap_config() -> AppResult<FaceSwapConfig> {
    let path = config_file_path()?;
    if !path.exists() {
        return Ok(FaceSwapConfig::default());
    }
    let raw = fs::read_to_string(&path)?;
    let cfg = serde_json::from_str::<FaceSwapConfig>(&raw).unwrap_or_default();
    Ok(cfg)
}

/// 保存换脸引擎配置
pub fn save_faceswap_config(config: FaceSwapConfig) -> AppResult<FaceSwapConfig> {
    let path = config_file_path()?;
    let content = serde_json::to_string_pretty(&config)?;
    fs::write(&path, content)?;
    Ok(config)
}

/// 探测本机 GPU 型号、厂商与显存大小（MB）
fn detect_gpu() -> (String, String, u64) {
    // 1. 优先用 nvidia-smi 拿精确显存（Win32_VideoController 的 AdapterRAM 在 4GB+ 会溢出为 uint32）
    if let Ok(out) = quiet_cmd("nvidia-smi")
        .args([
            "--query-gpu=name,memory.total",
            "--format=csv,noheader,nounits",
        ])
        .output()
    {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(first_line) = text.lines().find(|l| !l.trim().is_empty()) {
                let parts: Vec<&str> = first_line.split(',').collect();
                if parts.len() >= 2 {
                    let name = parts[0].trim().to_string();
                    let vram = parts[1].trim().parse::<u64>().unwrap_or(0);
                    return (name, "NVIDIA".to_string(), vram);
                }
            }
        }
    }

    // 2. 回退到 Windows CIM 查询（覆盖 AMD / Intel / 核显）
    #[cfg(target_os = "windows")]
    {
        let ps_script = "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress";
        if let Ok(out) = quiet_cmd("powershell")
            .args(["-NoProfile", "-Command", ps_script])
            .output()
        {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout);
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(text.trim()) {
                    let items: Vec<&serde_json::Value> = match &val {
                        serde_json::Value::Array(arr) => arr.iter().collect(),
                        serde_json::Value::Object(_) => vec![&val],
                        _ => vec![],
                    };
                    let mut best: Option<(String, String, u64, i32)> = None;
                    for item in items {
                        let name = item
                            .get("Name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        if name.is_empty() {
                            continue;
                        }
                        let lower = name.to_lowercase();
                        let ram_bytes =
                            item.get("AdapterRAM").and_then(|v| v.as_u64()).unwrap_or(0);
                        let vram_mb = ram_bytes / (1024 * 1024);
                        let (vendor, score) = if lower.contains("nvidia") {
                            ("NVIDIA".to_string(), 30)
                        } else if lower.contains("amd") || lower.contains("radeon") {
                            ("AMD".to_string(), 20)
                        } else if lower.contains("intel") && lower.contains("arc") {
                            ("Intel".to_string(), 18)
                        } else if lower.contains("intel") {
                            ("Intel".to_string(), 10)
                        } else {
                            ("Unknown".to_string(), 5)
                        };
                        let take = match &best {
                            None => true,
                            Some((_, _, b_vram, b_score)) => {
                                score > *b_score || (score == *b_score && vram_mb > *b_vram)
                            }
                        };
                        if take {
                            best = Some((name, vendor, vram_mb, score));
                        }
                    }
                    if let Some((name, vendor, vram_mb, _)) = best {
                        return (name, vendor, vram_mb);
                    }
                }
            }
        }
    }

    (
        "CPU Only / 未检测到独立显卡".to_string(),
        "CPU".to_string(),
        0,
    )
}

/// 探测本机 Python 路径
fn detect_python(configured: &Option<String>) -> Option<String> {
    if let Some(p) = configured {
        let trimmed = p.trim();
        if !trimmed.is_empty() && Path::new(trimmed).exists() {
            return Some(trimmed.to_string());
        }
    }
    for candidate in ["python", "python3", "py"] {
        let args: &[&str] = if candidate == "py" {
            &["-3", "--version"]
        } else {
            &["--version"]
        };
        if let Ok(out) = quiet_cmd(candidate).args(args).output() {
            if out.status.success() {
                return Some(candidate.to_string());
            }
        }
    }
    None
}

/// 检查 Python 环境中是否已安装 insightface + onnxruntime + cv2
fn check_python_onnx_ready(python_bin: &str) -> bool {
    let mut cmd = quiet_cmd(python_bin);
    if python_bin == "py" {
        cmd.arg("-3");
    }
    cmd.args(["-c", "import cv2, onnxruntime, insightface"]);
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

/// 探测 inswapper_128.onnx 模型路径
fn detect_model_path(configured: &Option<String>) -> Option<String> {
    if let Some(p) = configured {
        let trimmed = p.trim();
        if !trimmed.is_empty() && Path::new(trimmed).exists() {
            return Some(trimmed.to_string());
        }
    }
    let mut candidates = Vec::new();
    if let Ok(app_dir) = deps_manager::app_data_dir() {
        candidates.push(app_dir.join("models").join("inswapper_128.onnx"));
        candidates.push(app_dir.join("inswapper_128.onnx"));
    }
    if let Some(home) = dirs::home_dir() {
        candidates.push(
            home.join(".insightface")
                .join("models")
                .join("inswapper_128.onnx"),
        );
    }
    for c in candidates {
        if c.exists() {
            return Some(c.to_string_lossy().to_string());
        }
    }
    None
}

/// 检测本机硬件配置并生成离线 + 实时换脸推荐方案
pub fn detect_faceswap_hardware() -> AppResult<FaceSwapHardwareReport> {
    let config = load_faceswap_config()?;
    let (gpu_name, gpu_vendor, vram_mb) = detect_gpu();
    let cpu_cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);

    let is_nvidia = gpu_vendor == "NVIDIA";
    let is_discrete_non_nvidia =
        (gpu_vendor == "AMD" || gpu_name.to_lowercase().contains("arc")) && vram_mb >= 3000;

    let (tier, recommended_provider, recommended_realtime_mode, summary_zh, summary_en, pip_cmd) =
        if is_nvidia && vram_mb >= 6000 {
            (
                "high".to_string(),
                "cuda".to_string(),
                "vcam".to_string(),
                format!(
                    "高性能 NVIDIA 显卡（{}，{} MB 显存）：实时录制可直连 Deep-Live-Cam / FaceFusion 虚拟摄像头；离线照片换脸推荐 CUDA 加速。",
                    gpu_name, vram_mb
                ),
                format!(
                    "High-tier NVIDIA GPU ({}, {} MB VRAM): Ready for real-time virtual camera (Deep-Live-Cam / FaceFusion) and CUDA-accelerated offline face swap.",
                    gpu_name, vram_mb
                ),
                "pip install insightface onnxruntime-gpu opencv-python".to_string(),
            )
        } else if (is_nvidia && vram_mb >= 3500) || is_discrete_non_nvidia {
            let prov = if is_nvidia { "cuda" } else { "dml" };
            let pip = if is_nvidia {
                "pip install insightface onnxruntime-gpu opencv-python"
            } else {
                "pip install insightface onnxruntime-directml opencv-python"
            };
            (
                "medium".to_string(),
                prov.to_string(),
                "avatar".to_string(),
                format!(
                    "中端独显（{}，{} MB 显存）：实时录制推荐使用「实时虚拟形象」（零负担 30fps），录完后在右侧属性面板一键 {} 离线照片换脸。",
                    gpu_name,
                    vram_mb,
                    prov.to_uppercase()
                ),
                format!(
                    "Mid-tier GPU ({}, {} MB VRAM): Use Live Avatar (zero-GPU 30fps) while recording, then run {} offline photo face swap in Inspector.",
                    gpu_name,
                    vram_mb,
                    prov.to_uppercase()
                ),
                pip.to_string(),
            )
        } else {
            (
                "low".to_string(),
                "cpu".to_string(),
                "avatar".to_string(),
                format!(
                    "核显 / 纯 CPU 配置（{}，{} 核）：强烈推荐录制时使用「实时虚拟形象」（上传 1 张图即可 30fps 语音/头部联动），离线换脸走 CPU 模式速度较慢。",
                    gpu_name, cpu_cores
                ),
                format!(
                    "Integrated GPU / CPU ({}, {} cores): Live Avatar (1 photo, 30fps head/voice reactive) is strongly recommended. Offline CPU face swap works for short clips.",
                    gpu_name, cpu_cores
                ),
                "pip install insightface onnxruntime opencv-python".to_string(),
            )
        };

    let python_path = detect_python(&config.python_path);
    let python_available = python_path.is_some();
    let onnx_ready = python_path
        .as_deref()
        .map(check_python_onnx_ready)
        .unwrap_or(false);
    let facefusion_ready = config
        .facefusion_path
        .as_deref()
        .map(|p| !p.trim().is_empty() && Path::new(p.trim()).exists())
        .unwrap_or(false);
    let detected_model_path = detect_model_path(&config.model_path);
    let model_ready = detected_model_path.is_some();

    Ok(FaceSwapHardwareReport {
        gpu_name,
        gpu_vendor,
        vram_mb,
        cpu_cores,
        tier,
        recommended_provider,
        recommended_realtime_mode,
        summary_zh,
        summary_en,
        python_available,
        python_path,
        onnx_ready,
        facefusion_ready,
        model_ready,
        detected_model_path,
        recommended_pip_cmd: pip_cmd,
        config,
    })
}

fn emit_progress(app: &AppHandle, percent: f32, message: impl Into<String>, done: bool) {
    let _ = app.emit(
        "faceswap-progress",
        ProgressEvent {
            task: "faceswap".to_string(),
            percent,
            message: message.into(),
            done,
        },
    );
}

/// 执行离线照片换脸：优先使用用户配置的 FaceFusion，否则调用内置 Python InsightFace ONNX 脚本
pub async fn run_offline_face_swap(
    app: AppHandle,
    request: OfflineFaceSwapRequest,
) -> AppResult<Asset> {
    let jid = request.job_id.clone().unwrap_or_default();
    if !jid.is_empty() {
        job_manager::register(&jid);
    }
    let res = tokio::task::spawn_blocking(move || run_offline_face_swap_blocking(&app, request))
        .await
        .map_err(|e| AppError::Render(format!("离线换脸任务线程异常：{e}")))?;
    if !jid.is_empty() {
        job_manager::finish(&jid);
    }
    res
}

fn run_offline_face_swap_blocking(
    app: &AppHandle,
    request: OfflineFaceSwapRequest,
) -> AppResult<Asset> {
    let source_path = Path::new(&request.source_face_path);
    let target_path = Path::new(&request.target_video_path);

    if !source_path.exists() {
        return Err(AppError::InvalidInput("未找到源人脸照片文件".to_string()));
    }
    if !target_path.exists() {
        return Err(AppError::InvalidInput("未找到目标视频文件".to_string()));
    }

    emit_progress(app, 2.0, "正在检测本机算力与换脸引擎...", false);
    let report = detect_faceswap_hardware()?;

    let raw_provider = request
        .execution_provider
        .as_deref()
        .unwrap_or(&report.config.execution_provider);
    let provider = if raw_provider == "auto" || raw_provider.trim().is_empty() {
        report.recommended_provider.as_str()
    } else {
        raw_provider
    };

    let out_dir = deps_manager::app_data_dir()?.join("faceswap");
    if !out_dir.exists() {
        fs::create_dir_all(&out_dir)?;
    }
    let stamp = Local::now().format("%Y%m%d_%H%M%S");
    let final_output = out_dir.join(format!("faceswap_{stamp}.mp4"));

    // 模式 A：用户已配置 FaceFusion 路径
    if report.facefusion_ready {
        let ff_path = report.config.facefusion_path.clone().unwrap_or_default();
        emit_progress(
            app,
            10.0,
            format!(
                "正在调用 FaceFusion（{} 模式）换脸...",
                provider.to_uppercase()
            ),
            false,
        );
        let mut cmd = if ff_path.to_lowercase().ends_with(".py") {
            let py = report.python_path.clone().ok_or_else(|| {
                AppError::Dependency("未找到 Python 环境以运行 facefusion.py".to_string())
            })?;
            let mut c = quiet_cmd(&py);
            if py == "py" {
                c.arg("-3");
            }
            c.arg(&ff_path);
            c
        } else {
            quiet_cmd(&ff_path)
        };

        let ff_provider = match provider {
            "cuda" => "cuda",
            "dml" => "directml",
            _ => "cpu",
        };
        cmd.args([
            "headless-run",
            "-s",
            &request.source_face_path,
            "-t",
            &request.target_video_path,
            "-o",
            &final_output.to_string_lossy(),
            "--execution-providers",
            ff_provider,
        ]);
        if report.config.enhance_face {
            cmd.args(["--processors", "face_swapper", "face_enhancer"]);
        }

        let output = cmd.output()?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(AppError::Render(format!(
                "FaceFusion 换脸失败：{}",
                err.chars().take(400).collect::<String>()
            )));
        }
    } else {
        // 模式 B：内置轻量 Python InsightFace + ONNXRuntime 执行器
        let py = report.python_path.clone().ok_or_else(|| {
            AppError::Dependency(
                "未检测到本机 Python 环境。请在「设置 → 换脸与硬件」中配置 Python 或 FaceFusion 路径。"
                    .to_string(),
            )
        })?;
        if !report.onnx_ready {
            return Err(AppError::Dependency(format!(
                "Python 缺少换脸依赖包，请在终端运行：{}",
                report.recommended_pip_cmd
            )));
        }
        let model_path = report.detected_model_path.clone().ok_or_else(|| {
            AppError::Dependency(
                "未找到 inswapper_128.onnx 模型文件，请在「设置 → 换脸与硬件」中指定模型路径。"
                    .to_string(),
            )
        })?;

        let script_dir = deps_manager::app_data_dir()?.join("scripts");
        if !script_dir.exists() {
            fs::create_dir_all(&script_dir)?;
        }
        let script_path = script_dir.join("louisflow_faceswap.py");
        fs::write(&script_path, FACESWAP_SCRIPT)?;

        let raw_video_out = out_dir.join(format!("faceswap_raw_{stamp}.mp4"));

        emit_progress(
            app,
            5.0,
            format!("正在初始化 ONNX 换脸模型（{}）...", provider.to_uppercase()),
            false,
        );

        let mut cmd = quiet_cmd(&py);
        if py == "py" {
            cmd.arg("-3");
        }
        cmd.arg(&script_path)
            .args([
                "--source",
                &request.source_face_path,
                "--target",
                &request.target_video_path,
                "--output",
                &raw_video_out.to_string_lossy(),
                "--model",
                &model_path,
                "--provider",
                provider,
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let job_id = request.job_id.as_deref().unwrap_or("");
        let mut child = cmd.spawn()?;
        if let Some(stdout) = child.stdout.take() {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if !job_id.is_empty() && job_manager::is_cancelled(job_id) {
                    let _ = child.kill();
                    let _ = fs::remove_file(&raw_video_out);
                    emit_progress(app, 0.0, "离线换脸已取消", false);
                    return Err(AppError::Render("离线换脸任务已取消".to_string()));
                }
                if let Some(rest) = line.strip_prefix("PROGRESS:") {
                    if let Ok(pct) = rest.trim().parse::<f32>() {
                        emit_progress(
                            app,
                            pct,
                            format!(
                                "正在逐帧照片换脸（{}）... {}%",
                                provider.to_uppercase(),
                                pct as u32
                            ),
                            false,
                        );
                    }
                }
            }
        }
        let status = child.wait_with_output()?;
        if !job_id.is_empty() && job_manager::is_cancelled(job_id) {
            let _ = fs::remove_file(&raw_video_out);
            return Err(AppError::Render("离线换脸任务已取消".to_string()));
        }
        if !status.status.success() {
            let _ = fs::remove_file(&raw_video_out);
            let err = String::from_utf8_lossy(&status.stderr);
            return Err(AppError::Render(format!(
                "照片换脸执行失败：{}",
                err.chars().take(400).collect::<String>()
            )));
        }

        // 用 FFmpeg 转为标准 H.264 MP4 并保留原视频音轨（确保 WebView 与导出完全兼容）
        emit_progress(app, 92.0, "正在封装 H.264 视频并合并原音轨...", false);
        let ffmpeg = deps_manager::resolve_ffmpeg()?;
        let mux_out = quiet_cmd(&ffmpeg.to_string_lossy())
            .args([
                "-y",
                "-i",
                &raw_video_out.to_string_lossy(),
                "-i",
                &request.target_video_path,
                "-map",
                "0:v:0",
                "-map",
                "1:a?",
                "-c:v",
                "libx264",
                "-preset",
                "fast",
                "-crf",
                "18",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "copy",
                "-movflags",
                "+faststart",
                &final_output.to_string_lossy(),
            ])
            .output()?;
        let _ = fs::remove_file(&raw_video_out);
        if !mux_out.status.success() {
            let err = String::from_utf8_lossy(&mux_out.stderr);
            return Err(AppError::Render(format!(
                "换脸视频封装失败：{}",
                err.chars().take(400).collect::<String>()
            )));
        }
    }

    emit_progress(app, 98.0, "正在导入换脸后的视频素材...", false);
    let mut assets =
        project_store::import_video_files(vec![final_output.to_string_lossy().to_string()])?;
    let asset = assets
        .pop()
        .ok_or_else(|| AppError::Render("无法读取换脸输出视频的元信息".to_string()))?;

    emit_progress(app, 100.0, "照片换脸完成！", true);
    Ok(asset)
}

/// 一键托管初始化离线换脸环境（创建隔离 venv、按显卡安装依赖并下载 inswapper_128.onnx 模型）
pub async fn install_offline_faceswap_env(
    app: AppHandle,
    mirror: Option<String>,
) -> AppResult<FaceSwapHardwareReport> {
    let report = tokio::task::spawn_blocking(detect_faceswap_hardware)
        .await
        .map_err(|e| AppError::Dependency(format!("硬件检测异常：{e}")))??;

    let base_python = report.python_path.clone().ok_or_else(|| {
        AppError::Dependency(
            "未检测到系统 Python 3（3.10~3.12）。请先从 python.org 安装 Python 并勾选 Add to PATH。"
                .to_string(),
        )
    })?;

    let app_dir = deps_manager::app_data_dir()?;
    let venv_dir = app_dir.join("venv_faceswap");
    let venv_python = if cfg!(target_os = "windows") {
        venv_dir.join("Scripts").join("python.exe")
    } else {
        venv_dir.join("bin").join("python3")
    };
    let models_dir = app_dir.join("models");
    fs::create_dir_all(&models_dir)?;
    let model_dest = models_dir.join("inswapper_128.onnx");

    // 1. 创建隔离 venv（如尚未创建）
    if !venv_python.is_file() {
        emit_progress(
            &app,
            8.0,
            "正在创建隔离 Python 虚拟环境（venv_faceswap）...",
            false,
        );
        let base_py_clone = base_python.clone();
        let venv_dir_clone = venv_dir.clone();
        tokio::task::spawn_blocking(move || -> AppResult<()> {
            let mut cmd = quiet_cmd(&base_py_clone);
            if base_py_clone == "py" {
                cmd.arg("-3");
            }
            let out = cmd
                .args(["-m", "venv", &venv_dir_clone.to_string_lossy()])
                .output()?;
            if !out.status.success() {
                return Err(AppError::Dependency(format!(
                    "创建虚拟环境失败：{}",
                    String::from_utf8_lossy(&out.stderr).trim()
                )));
            }
            Ok(())
        })
        .await
        .map_err(|e| AppError::Dependency(format!("虚拟环境线程异常：{e}")))??;
    }

    // 2. 按本机显卡档位安装对应 onnxruntime 与 insightface / opencv-python
    let ort_pkg = match report.recommended_provider.as_str() {
        "cuda" => "onnxruntime-gpu",
        "dml" => "onnxruntime-directml",
        _ => "onnxruntime",
    };
    emit_progress(
        &app,
        24.0,
        format!("正在安装 insightface / opencv-python / {ort_pkg}（首次约需 1~3 分钟）..."),
        false,
    );
    let venv_py_clone = venv_python.clone();
    let ort_pkg_owned = ort_pkg.to_string();
    tokio::task::spawn_blocking(move || -> AppResult<()> {
        let out = quiet_cmd(&venv_py_clone.to_string_lossy())
            .args([
                "-m",
                "pip",
                "install",
                "--upgrade",
                "insightface",
                "opencv-python",
                &ort_pkg_owned,
            ])
            .output()?;
        if !out.status.success() {
            return Err(AppError::Dependency(format!(
                "pip 安装换脸依赖失败：{}",
                String::from_utf8_lossy(&out.stderr)
                    .chars()
                    .take(360)
                    .collect::<String>()
            )));
        }
        Ok(())
    })
    .await
    .map_err(|e| AppError::Dependency(format!("依赖安装线程异常：{e}")))??;

    // 3. 下载 inswapper_128.onnx 模型（支持自动 / hf-mirror / huggingface）
    if !model_dest.is_file() {
        let mirror_mode = mirror.unwrap_or_else(|| "auto".to_string());
        let urls: Vec<&str> = match mirror_mode.as_str() {
            "huggingface" => vec![
                "https://huggingface.co/ezioruan/inswapper_128.onnx/resolve/main/inswapper_128.onnx",
            ],
            "hf-mirror" => vec![
                "https://hf-mirror.com/ezioruan/inswapper_128.onnx/resolve/main/inswapper_128.onnx",
            ],
            _ => vec![
                "https://hf-mirror.com/ezioruan/inswapper_128.onnx/resolve/main/inswapper_128.onnx",
                "https://huggingface.co/ezioruan/inswapper_128.onnx/resolve/main/inswapper_128.onnx",
            ],
        };

        emit_progress(
            &app,
            62.0,
            "正在下载 inswapper_128.onnx 模型（约 554 MB）...",
            false,
        );
        let client = reqwest::Client::builder()
            // 大文件下载改用 connect/read 分离超时，避免 600 秒总超时掐断慢速网络下载
            .connect_timeout(std::time::Duration::from_secs(20))
            .read_timeout(std::time::Duration::from_secs(45))
            .build()?;

        let mut downloaded = false;
        let mut last_err = String::new();
        for url in urls {
            match client.get(url).send().await {
                Ok(resp) if resp.status().is_success() => {
                    let total = resp.content_length().unwrap_or(554_000_000);
                    let tmp_path = model_dest.with_extension("onnx.part");
                    let mut file = fs::File::create(&tmp_path)?;
                    let mut stream = resp.bytes_stream();
                    let mut received: u64 = 0;
                    let mut last_pct = 62.0f32;
                    use futures_util::StreamExt;
                    use std::io::Write;
                    let mut stream_err: Option<String> = None;
                    while let Some(chunk) = stream.next().await {
                        let data = match chunk {
                            Ok(d) => d,
                            Err(e) => {
                                stream_err = Some(e.to_string());
                                break;
                            }
                        };
                        if let Err(e) = file.write_all(&data) {
                            stream_err = Some(e.to_string());
                            break;
                        }
                        received += data.len() as u64;
                        let pct = 62.0 + ((received as f64 / total.max(1) as f64) * 34.0) as f32;
                        if pct - last_pct >= 1.5 {
                            last_pct = pct.min(96.0);
                            emit_progress(
                                &app,
                                last_pct,
                                format!(
                                    "正在下载 inswapper_128.onnx（{:.1} MB / {:.1} MB）...",
                                    received as f64 / 1_048_576.0,
                                    total as f64 / 1_048_576.0
                                ),
                                false,
                            );
                        }
                    }
                    drop(file);
                    if let Some(e) = stream_err {
                        // 下载中断或写入失败时清理临时 .part 文件，避免残留损坏文件
                        let _ = fs::remove_file(&tmp_path);
                        last_err = e;
                        continue;
                    }
                    if let Err(e) = fs::rename(&tmp_path, &model_dest) {
                        let _ = fs::remove_file(&tmp_path);
                        last_err = e.to_string();
                        continue;
                    }
                    downloaded = true;
                    break;
                }
                Ok(resp) => {
                    last_err = format!("HTTP {}", resp.status());
                }
                Err(e) => {
                    last_err = e.to_string();
                }
            }
        }
        if !downloaded {
            return Err(AppError::Dependency(format!(
                "下载 inswapper_128.onnx 失败（{last_err}），可切换镜像源或手动下载后指定模型路径。"
            )));
        }
    }

    // 4. 自动写入配置并刷新硬件状态报告
    let mut cfg = load_faceswap_config()?;
    cfg.python_path = Some(venv_python.to_string_lossy().to_string());
    cfg.model_path = Some(model_dest.to_string_lossy().to_string());
    save_faceswap_config(cfg)?;

    emit_progress(&app, 100.0, "离线换脸环境与模型已全部就绪！", true);
    tokio::task::spawn_blocking(detect_faceswap_hardware)
        .await
        .map_err(|e| AppError::Dependency(format!("刷新状态异常：{e}")))?
}
