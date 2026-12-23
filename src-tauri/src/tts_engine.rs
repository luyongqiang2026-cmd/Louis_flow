use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use chrono::Local;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::audio_engine;
use crate::deps_manager;
use crate::error::{AppError, AppResult};
use crate::models::{
    ProgressEvent, SlideTtsOutput, SlidesTtsRequest, SlidesTtsResult, TtsEnvStatus,
};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 默认内置离线中英混读神经 TTS 模型（Sherpa-ONNX MeloTTS 中英双语，纯 CPU 实时合成）
const SHERPA_MODEL_NAME: &str = "vits-melo-tts-zh_en";
const SHERPA_HF_REPO: &str = "csukuangfj/vits-melo-tts-zh_en";

/**
 * PPT 备注三合一神经配音引擎（TTS Studio Backend）
 * 支持：
 * 1. Sherpa-ONNX 离线神经模型（vits-melo-tts-zh_en，纯 CPU 100% 离线中英混读，支持一键托管安装）
 * 2. Edge-TTS 微软神经语音（支持一键托管安装进独立 venv_tts）
 * 3. 本地语音克隆 / OpenAI 兼容 HTTP API（CosyVoice / GPT-SoVITS / Fish Speech / IndexTTS 等）
 * 4. Windows 本地 System.Speech.Synthesis 零安装兜底
 *
 * @author luyongqiang
 * @date 2026-12-20
 */

fn quiet_cmd(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn tts_root_dir() -> AppResult<PathBuf> {
    Ok(deps_manager::app_data_dir()?.join("tts"))
}

fn venv_dir() -> AppResult<PathBuf> {
    Ok(tts_root_dir()?.join("venv_tts"))
}

fn venv_python_path() -> AppResult<PathBuf> {
    // Windows 虚拟环境位于 Scripts\python.exe，macOS / Linux 位于 bin/python
    let dir = venv_dir()?;
    #[cfg(target_os = "windows")]
    {
        return Ok(dir.join("Scripts").join("python.exe"));
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(dir.join("bin").join("python"))
    }
}

fn venv_edge_tts_path() -> AppResult<PathBuf> {
    let dir = venv_dir()?;
    #[cfg(target_os = "windows")]
    {
        return Ok(dir.join("Scripts").join("edge-tts.exe"));
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(dir.join("bin").join("edge-tts"))
    }
}

fn sherpa_model_dir() -> AppResult<PathBuf> {
    Ok(tts_root_dir()?.join("models").join(SHERPA_MODEL_NAME))
}

fn find_system_python() -> Option<(String, Vec<&'static str>)> {
    for (prog, args) in [
        ("python", vec!["--version"]),
        ("py", vec!["-3", "--version"]),
        ("python3", vec!["--version"]),
    ] {
        if let Ok(out) = quiet_cmd(prog).args(&args).output() {
            if out.status.success() {
                let prefix = if prog == "py" { vec!["-3"] } else { vec![] };
                return Some((prog.to_string(), prefix));
            }
        }
    }
    None
}

fn resolve_edge_tts_bin() -> Option<String> {
    if let Ok(p) = venv_edge_tts_path() {
        if p.is_file() {
            return Some(p.to_string_lossy().to_string());
        }
    }
    if quiet_cmd("edge-tts")
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
    {
        return Some("edge-tts".to_string());
    }
    None
}

fn is_sherpa_module_ready(py: &Path) -> bool {
    if !py.is_file() {
        return false;
    }
    quiet_cmd(&py.to_string_lossy())
        .args(["-c", "import sherpa_onnx"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn is_sherpa_model_ready(model_dir: &Path) -> bool {
    model_dir.join("model.onnx").is_file() && model_dir.join("tokens.txt").is_file()
}

/// 检查本机托管 TTS 运行环境与模型就绪状态
pub fn check_tts_env() -> AppResult<TtsEnvStatus> {
    let py = venv_python_path()?;
    let model_dir = sherpa_model_dir()?;
    let venv_ready = py.is_file();
    let edge_tts_ready = resolve_edge_tts_bin().is_some();
    let sherpa_ready = venv_ready && is_sherpa_module_ready(&py);
    let sherpa_model_ready = is_sherpa_model_ready(&model_dir);

    Ok(TtsEnvStatus {
        venv_ready,
        edge_tts_ready,
        sherpa_ready,
        sherpa_model_ready,
        sherpa_model_name: SHERPA_MODEL_NAME.to_string(),
        python_path: if venv_ready {
            Some(py.to_string_lossy().to_string())
        } else {
            None
        },
        model_dir: model_dir.to_string_lossy().to_string(),
    })
}

fn emit_install_progress(app: &AppHandle, percent: f32, message: impl Into<String>, done: bool) {
    let _ = app.emit(
        "tts-install-progress",
        ProgressEvent {
            task: "tts-install".to_string(),
            percent,
            message: message.into(),
            done,
        },
    );
}

fn pip_install(py: &Path, packages: &[&str]) -> AppResult<()> {
    let py_str = py.to_string_lossy().to_string();
    let mut args = vec!["-m", "pip", "install", "--upgrade", "--timeout", "90"];
    args.extend_from_slice(packages);
    let out = quiet_cmd(&py_str).args(&args).output()?;
    if out.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&out.stderr);
    Err(AppError::Audio(format!(
        "pip 安装 {} 失败：{}",
        packages.join(" "),
        stderr.trim()
    )))
}

/// 一键托管安装 TTS 运行环境（target: "sherpa" | "edge" | "all", mirror: 可选自定义 HF_ENDPOINT）
pub async fn install_tts_runtime(
    app: AppHandle,
    target: String,
    mirror: String,
) -> AppResult<TtsEnvStatus> {
    tokio::task::spawn_blocking(move || -> AppResult<TtsEnvStatus> {
        let root = tts_root_dir()?;
        let vdir = venv_dir()?;
        let py = venv_python_path()?;
        let model_dir = sherpa_model_dir()?;
        fs::create_dir_all(&model_dir)?;

        // 1. 创建独立 Python venv_tts
        if !py.is_file() {
            emit_install_progress(&app, 8.0, "正在创建独立语音合成环境 venv_tts...", false);
            let (sys_py, prefix) = find_system_python().ok_or_else(|| {
                AppError::Audio(
                    "未检测到系统 Python 3（请先安装 Python 3.10+ 并勾选 Add to PATH）".to_string(),
                )
            })?;
            let mut cmd = quiet_cmd(&sys_py);
            for a in prefix {
                cmd.arg(a);
            }
            let out = cmd
                .args(["-m", "venv", &vdir.to_string_lossy()])
                .output()
                .map_err(|e| AppError::Audio(format!("创建 venv_tts 失败：{e}")))?;
            if !out.status.success() || !py.is_file() {
                let err = String::from_utf8_lossy(&out.stderr);
                return Err(AppError::Audio(format!("创建 venv_tts 失败：{}", err.trim())));
            }
        }

        let install_edge = target == "edge" || target == "all";
        let install_sherpa = target == "sherpa" || target == "all";

        // 2. 安装 edge-tts
        if install_edge {
            emit_install_progress(&app, 24.0, "正在安装 Edge-TTS 神经语音引擎...", false);
            pip_install(&py, &["edge-tts"])?;
        }

        // 3. 安装 sherpa-onnx + huggingface_hub 并拉取中英混读模型
        if install_sherpa {
            if !is_sherpa_module_ready(&py) {
                emit_install_progress(
                    &app,
                    40.0,
                    "正在安装 Sherpa-ONNX 离线推理库（纯 CPU 高速推理）...",
                    false,
                );
                pip_install(&py, &["sherpa-onnx", "huggingface_hub"])?;
            }

            if !is_sherpa_model_ready(&model_dir) {
                emit_install_progress(
                    &app,
                    58.0,
                    "正在拉取 Sherpa-ONNX 中英混读神经模型（vits-melo-tts-zh_en，约 170MB）...",
                    false,
                );
                let dl_script = root.join("download_sherpa_model.py");
                let script_code = r#"import os, sys
from huggingface_hub import snapshot_download

repo_id = sys.argv[1]
local_dir = sys.argv[2]
endpoint = sys.argv[3].strip()
if endpoint:
    os.environ["HF_ENDPOINT"] = endpoint

print("DOWNLOADING", flush=True)
snapshot_download(
    repo_id=repo_id,
    local_dir=local_dir,
)
print("OK", flush=True)
"#;
                fs::write(&dl_script, script_code)?;

                let custom_endpoint = mirror.trim().to_string();
                let mut child = quiet_cmd(&py.to_string_lossy())
                    .arg(&dl_script)
                    .arg(SHERPA_HF_REPO)
                    .arg(&model_dir)
                    .arg(&custom_endpoint)
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .spawn()
                    .map_err(|e| AppError::Audio(format!("启动模型拉取脚本失败：{e}")))?;

                if let Some(stdout) = child.stdout.take() {
                    let reader = BufReader::new(stdout);
                    for line in reader.lines().map_while(Result::ok) {
                        if line.trim() == "DOWNLOADING" {
                            emit_install_progress(
                                &app,
                                72.0,
                                "正在下载模型权重与中英词典（支持断点续传）...",
                                false,
                            );
                        }
                    }
                }

                let output = child.wait_with_output()?;
                if !output.status.success() || !is_sherpa_model_ready(&model_dir) {
                    let stderr = String::from_utf8_lossy(&output.stderr);
                    return Err(AppError::Audio(format!(
                        "离线语音模型拉取失败：{}",
                        stderr.trim()
                    )));
                }
            }
        }

        emit_install_progress(&app, 100.0, "神经语音模型与运行环境已就绪！", true);
        check_tts_env()
    })
    .await
    .map_err(|e| AppError::Audio(format!("安装 TTS 环境线程异常：{e}")))?
}

fn synthesize_one_edge_tts(
    edge_bin: &str,
    text: &str,
    voice: &str,
    rate: f32,
    out_path: &PathBuf,
) -> AppResult<()> {
    let pct = ((rate.clamp(0.6, 1.8) - 1.0) * 100.0).round() as i32;
    let rate_str = if pct >= 0 {
        format!("+{pct}%")
    } else {
        format!("{pct}%")
    };

    // edge-tts 依赖微软在线服务，偶发网络抖动或限流时重试 2 次（退避 800ms / 1600ms）
    let mut last_err = String::new();
    for attempt in 0..3u32 {
        let output = quiet_cmd(edge_bin)
            .args([
                "--voice",
                voice,
                "--rate",
                &rate_str,
                "--text",
                text,
                "--write-media",
                &out_path.to_string_lossy(),
            ])
            .output()
            .map_err(|e| AppError::Audio(format!("启动 edge-tts 失败：{e}")))?;

        if output.status.success() && out_path.is_file() {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&output.stderr);
        last_err = stderr.trim().to_string();
        let _ = fs::remove_file(out_path);
        if attempt < 2 {
            std::thread::sleep(std::time::Duration::from_millis(800 * (attempt as u64 + 1)));
        }
    }
    Err(AppError::Audio(format!("edge-tts 合成失败：{last_err}")))
}

fn synthesize_one_windows_sapi(
    text: &str,
    voice: &str,
    rate: f32,
    out_path: &PathBuf,
) -> AppResult<()> {
    let sapi_rate = (((rate.clamp(0.6, 1.8) - 1.0) * 8.0).round() as i32).clamp(-6, 6);
    let tmp_txt = out_path.with_extension("txt");
    // 写入 UTF-8 BOM，确保 Windows PowerShell 5.1 的 Get-Content -Encoding UTF8 正确识别中文
    let mut txt_bytes = Vec::with_capacity(text.len() + 3);
    txt_bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    txt_bytes.extend_from_slice(text.as_bytes());
    fs::write(&tmp_txt, txt_bytes)?;

    let voice_escaped = voice.replace('\'', "''");
    let txt_escaped = tmp_txt.to_string_lossy().replace('\'', "''");
    let out_escaped = out_path.to_string_lossy().replace('\'', "''");

    let script = format!(
        "Add-Type -AssemblyName System.Speech; \
         $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; \
         $s.Rate = {sapi_rate}; \
         $wanted = '{voice_escaped}'; \
         if ($wanted -ne '' -and $wanted -ne 'auto') {{ \
           foreach ($v in $s.GetInstalledVoices()) {{ \
             if ($v.VoiceInfo.Name -like \"*$wanted*\" -or $v.VoiceInfo.Culture.Name -like \"$wanted*\") {{ \
               $s.SelectVoice($v.VoiceInfo.Name); break \
             }} \
           }} \
         }}; \
         $txt = Get-Content -LiteralPath '{txt_escaped}' -Raw -Encoding UTF8; \
         $s.SetOutputToWaveFile('{out_escaped}'); \
         $s.Speak($txt); \
         $s.Dispose();"
    );

    let output = quiet_cmd("powershell")
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &script])
        .output()
        .map_err(|e| AppError::Audio(format!("调用 Windows 本地语音合成失败：{e}")))?;

    let _ = fs::remove_file(&tmp_txt);

    if !output.status.success() || !out_path.is_file() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Audio(format!(
            "Windows 本地离线语音合成失败：{}",
            stderr.trim()
        )));
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SherpaManifestItem {
    index: usize,
    text: String,
    out_path: String,
}

fn synthesize_batch_sherpa(
    app: &AppHandle,
    py: &Path,
    model_dir: &Path,
    sid: i32,
    speed: f32,
    manifest: &[SherpaManifestItem],
    out_dir: &Path,
) -> AppResult<()> {
    let manifest_path = out_dir.join("sherpa_manifest.json");
    fs::write(
        &manifest_path,
        serde_json::to_string_pretty(manifest)
            .map_err(|e| AppError::Audio(format!("写入清单失败：{e}")))?,
    )?;

    let runner_path = out_dir.join("run_sherpa_tts.py");
    let script = r#"import array, json, os, sys, wave
import sherpa_onnx

model_dir = sys.argv[1]
manifest_path = sys.argv[2]
sid = int(sys.argv[3])
speed = float(sys.argv[4])

dict_dir = os.path.join(model_dir, "dict")
fsts = []
for name in ("date.fst", "phone.fst", "number.fst"):
    p = os.path.join(model_dir, name)
    if os.path.isfile(p):
        fsts.append(p)

tts_config = sherpa_onnx.OfflineTtsConfig(
    model=sherpa_onnx.OfflineTtsModelConfig(
        vits=sherpa_onnx.OfflineTtsVitsModelConfig(
            model=os.path.join(model_dir, "model.onnx"),
            lexicon=os.path.join(model_dir, "lexicon.txt"),
            tokens=os.path.join(model_dir, "tokens.txt"),
            dict_dir=dict_dir if os.path.isdir(dict_dir) else "",
        ),
        provider="cpu",
        num_threads=max(2, min(8, os.cpu_count() or 4)),
    ),
    rule_fsts=",".join(fsts),
    max_num_sentences=1,
)

tts = sherpa_onnx.OfflineTts(tts_config)

with open(manifest_path, "r", encoding="utf-8") as f:
    items = json.load(f)

for item in items:
    audio = tts.generate(item["text"], sid=sid, speed=speed)
    samples = audio.samples
    pcm = array.array("h", (max(-32767, min(32767, int(s * 32767.0))) for s in samples))
    with wave.open(item["outPath"], "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(int(audio.sample_rate))
        wf.writeframes(pcm.tobytes())
    print(f"DONE:{item['index']}", flush=True)
"#;
    fs::write(&runner_path, script)?;

    let total = manifest.len().max(1);
    let mut child = quiet_cmd(&py.to_string_lossy())
        .arg(&runner_path)
        .arg(model_dir)
        .arg(&manifest_path)
        .arg(sid.to_string())
        .arg(format!("{:.2}", speed.clamp(0.6, 1.8)))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::Audio(format!("启动 Sherpa-ONNX 合成进程失败：{e}")))?;

    let mut completed = 0usize;
    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            if line.starts_with("DONE:") {
                completed += 1;
                let pct = 10.0 + (completed as f32 / total as f32) * 80.0;
                let _ = app.emit(
                    "tts-progress",
                    ProgressEvent {
                        task: "tts".to_string(),
                        percent: pct.min(92.0),
                        message: format!(
                            "Sherpa-ONNX 离线神经模型已合成 {}/{} 页...",
                            completed, total
                        ),
                        done: false,
                    },
                );
            }
        }
    }

    let output = child.wait_with_output()?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Audio(format!(
            "Sherpa-ONNX 离线合成失败：{}",
            stderr.trim()
        )));
    }
    Ok(())
}

async fn synthesize_slides_openai_api(
    app: AppHandle,
    req: SlidesTtsRequest,
    out_dir: PathBuf,
) -> AppResult<SlidesTtsResult> {
    let raw_url = req
        .api_base_url
        .clone()
        .unwrap_or_default()
        .trim()
        .to_string();
    if raw_url.is_empty() {
        return Err(AppError::InvalidInput(
            "请填写本地语音克隆 / OpenAI 兼容 TTS 接口地址（例如本地服务的 /v1/audio/speech 端点）"
                .to_string(),
        ));
    }
    let endpoint = if raw_url.ends_with("/audio/speech") || raw_url.contains("/tts") {
        raw_url
    } else {
        format!("{}/v1/audio/speech", raw_url.trim_end_matches('/'))
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| AppError::Audio(format!("初始化 HTTP 客户端失败：{e}")))?;

    let model = req
        .api_model
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "tts-1".to_string());
    let voice = if req.voice.trim().is_empty() {
        "alloy".to_string()
    } else {
        req.voice.clone()
    };

    let total = req.items.len();
    let mut outputs = Vec::with_capacity(total);

    for (idx, item) in req.items.iter().enumerate() {
        let trimmed = item.text.trim();
        if trimmed.is_empty() {
            continue;
        }
        let pct = ((idx as f32 / total.max(1) as f32) * 88.0).clamp(5.0, 90.0);
        let _ = app.emit(
            "tts-progress",
            ProgressEvent {
                task: "tts".to_string(),
                percent: pct,
                message: format!("正在请求本地 TTS API 合成第 {}/{} 页...", idx + 1, total),
                done: false,
            },
        );

        let payload = serde_json::json!({
            "model": model,
            "input": trimmed,
            "voice": voice,
            "speed": req.rate.clamp(0.5, 2.0),
            "response_format": "wav",
        });

        let mut builder = client.post(&endpoint).json(&payload);
        if let Some(key) = req.api_key.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
            builder = builder.bearer_auth(key);
        }

        let resp = builder
            .send()
            .await
            .map_err(|e| AppError::Audio(format!("请求本地 TTS API 失败：{e}")))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(AppError::Audio(format!(
                "本地 TTS API 返回错误 ({status})：{}",
                body.chars().take(240).collect::<String>()
            )));
        }

        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_lowercase();
        let ext = if content_type.contains("mpeg") || content_type.contains("mp3") {
            "mp3"
        } else if content_type.contains("ogg") {
            "ogg"
        } else if content_type.contains("flac") {
            "flac"
        } else {
            "wav"
        };

        let bytes = resp
            .bytes()
            .await
            .map_err(|e| AppError::Audio(format!("读取 TTS API 音频流失败：{e}")))?;

        let out_path = out_dir.join(format!("slide_{:03}.{ext}", idx + 1));
        fs::write(&out_path, &bytes)?;

        let path_for_probe = out_path.clone();
        let (dur_ms, waveform) = tokio::task::spawn_blocking(move || {
            audio_engine::analyze_audio_file(&path_for_probe, 240)
        })
        .await
        .map_err(|e| AppError::Audio(format!("音频分析线程异常：{e}")))??;

        outputs.push(SlideTtsOutput {
            clip_id: item.clip_id.clone(),
            asset: crate::models::Asset {
                id: uuid::Uuid::new_v4().to_string(),
                name: format!("TTS - {}", item.label),
                kind: crate::models::AssetKind::Audio,
                path: out_path.to_string_lossy().to_string(),
                duration_ms: Some(dur_ms),
                width: None,
                height: None,
                waveform: Some(waveform),
                slide_index: None,
                slide_text: None,
                slide_notes: None,
                source_deck_id: None,
            },
            duration_ms: dur_ms,
        });
    }

    let _ = app.emit(
        "tts-progress",
        ProgressEvent {
            task: "tts".to_string(),
            percent: 100.0,
            message: format!("已完成 {} 页本地 API 语音合成！", outputs.len()),
            done: true,
        },
    );

    Ok(SlidesTtsResult {
        outputs,
        used_engine: "openai-api".to_string(),
    })
}

fn build_audio_asset(label: &str, path: &Path) -> AppResult<(crate::models::Asset, u64)> {
    let (dur_ms, waveform) = audio_engine::analyze_audio_file(path, 240)?;
    let asset = crate::models::Asset {
        id: uuid::Uuid::new_v4().to_string(),
        name: format!("TTS - {}", label),
        kind: crate::models::AssetKind::Audio,
        path: path.to_string_lossy().to_string(),
        duration_ms: Some(dur_ms),
        width: None,
        height: None,
        waveform: Some(waveform),
        slide_index: None,
        slide_text: None,
        slide_notes: None,
        source_deck_id: None,
    };
    Ok((asset, dur_ms))
}

/// 批量为 PPT 页面备注合成配音并提取时长与波形
pub async fn synthesize_slides_tts(
    app: AppHandle,
    req: SlidesTtsRequest,
) -> AppResult<SlidesTtsResult> {
    if req.items.is_empty() {
        return Err(AppError::InvalidInput("没有可合成的页面讲稿内容".to_string()));
    }

    let out_dir = deps_manager::app_data_dir()?
        .join("tts_outputs")
        .join(Local::now().format("%Y%m%d_%H%M%S").to_string());
    fs::create_dir_all(&out_dir)?;

    if req.engine == "openai-api" {
        return synthesize_slides_openai_api(app, req, out_dir).await;
    }

    tokio::task::spawn_blocking(move || -> AppResult<SlidesTtsResult> {
        // 1. Sherpa-ONNX 离线神经模型（一次加载模型，批量合成全部页面）
        if req.engine == "sherpa-onnx" {
            let py = venv_python_path()?;
            let model_dir = sherpa_model_dir()?;
            if !is_sherpa_module_ready(&py) || !is_sherpa_model_ready(&model_dir) {
                return Err(AppError::Audio(
                    "Sherpa-ONNX 离线模型尚未安装，请先在上方点击「一键安装离线神经模型」"
                        .to_string(),
                ));
            }
            let _ = app.emit(
                "tts-progress",
                ProgressEvent {
                    task: "tts".to_string(),
                    percent: 8.0,
                    message: "正在加载 Sherpa-ONNX 离线中英神经语音模型...".to_string(),
                    done: false,
                },
            );

            let mut manifest = Vec::new();
            let mut active_items = Vec::new();
            for (idx, item) in req.items.iter().enumerate() {
                let trimmed = item.text.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let out_path = out_dir.join(format!("slide_{:03}.wav", idx + 1));
                manifest.push(SherpaManifestItem {
                    index: idx,
                    text: trimmed.to_string(),
                    out_path: out_path.to_string_lossy().to_string(),
                });
                active_items.push((item, out_path));
            }

            let sid = req.voice.trim().parse::<i32>().unwrap_or(0);
            synthesize_batch_sherpa(&app, &py, &model_dir, sid, req.rate, &manifest, &out_dir)?;

            let mut outputs = Vec::with_capacity(active_items.len());
            for (item, out_path) in active_items {
                let (asset, dur_ms) = build_audio_asset(&item.label, &out_path)?;
                outputs.push(SlideTtsOutput {
                    clip_id: item.clip_id.clone(),
                    asset,
                    duration_ms: dur_ms,
                });
            }

            let _ = app.emit(
                "tts-progress",
                ProgressEvent {
                    task: "tts".to_string(),
                    percent: 100.0,
                    message: format!("已完成 {} 页 Sherpa-ONNX 离线神经语音合成！", outputs.len()),
                    done: true,
                },
            );
            return Ok(SlidesTtsResult {
                outputs,
                used_engine: "sherpa-onnx".to_string(),
            });
        }

        // 2. Edge-TTS 神经语音（优先使用 venv_tts 托管版本）
        let edge_bin = resolve_edge_tts_bin();
        let use_edge = req.engine == "edge-tts" && edge_bin.is_some();
        if req.engine == "edge-tts" && edge_bin.is_none() {
            return Err(AppError::Audio(
                "Edge-TTS 尚未安装，请先在上方点击「一键安装 Edge-TTS」".to_string(),
            ));
        }
        let used_engine = if use_edge {
            "edge-tts".to_string()
        } else {
            "windows-sapi".to_string()
        };

        let total = req.items.len();
        let mut outputs: Vec<SlideTtsOutput> = Vec::with_capacity(total);

        for (idx, item) in req.items.iter().enumerate() {
            let trimmed = item.text.trim();
            if trimmed.is_empty() {
                continue;
            }
            let pct = ((idx as f32 / total.max(1) as f32) * 90.0).clamp(5.0, 92.0);
            let _ = app.emit(
                "tts-progress",
                ProgressEvent {
                    task: "tts".to_string(),
                    percent: pct,
                    message: format!("正在合成第 {}/{} 页配音：{}...", idx + 1, total, item.label),
                    done: false,
                },
            );

            let ext = if use_edge { "mp3" } else { "wav" };
            let out_path = out_dir.join(format!("slide_{:03}.{ext}", idx + 1));

            if let Some(bin) = edge_bin.as_deref().filter(|_| use_edge) {
                synthesize_one_edge_tts(bin, trimmed, &req.voice, req.rate, &out_path)?;
            } else {
                let sapi_voice = if req.voice.contains("Neural") {
                    if req.voice.starts_with("en-") {
                        "en-US"
                    } else {
                        "zh-CN"
                    }
                } else {
                    req.voice.as_str()
                };
                synthesize_one_windows_sapi(trimmed, sapi_voice, req.rate, &out_path)?;
            }

            let (asset, dur_ms) = build_audio_asset(&item.label, &out_path)?;
            outputs.push(SlideTtsOutput {
                clip_id: item.clip_id.clone(),
                asset,
                duration_ms: dur_ms,
            });
        }

        let _ = app.emit(
            "tts-progress",
            ProgressEvent {
                task: "tts".to_string(),
                percent: 100.0,
                message: format!("已完成 {} 页配音合成！", outputs.len()),
                done: true,
            },
        );

        Ok(SlidesTtsResult {
            outputs,
            used_engine,
        })
    })
    .await
    .map_err(|e| AppError::Audio(format!("TTS 配音线程异常：{e}")))?
}
