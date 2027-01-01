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
use crate::job_manager;
use crate::models::{
    ProgressEvent, SlideTtsOutput, SlidesTtsRequest, SlidesTtsResult, TtsEnvStatus,
    TtsPreviewRequest,
};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 默认离线中英混读神经 TTS 模型（Sherpa-ONNX MeloTTS，~170MB）
const SHERPA_MELO_NAME: &str = "vits-melo-tts-zh_en";
const SHERPA_MELO_HF_REPO: &str = "csukuangfj/vits-melo-tts-zh_en";

/// 多说话人离线神经 TTS 模型（Sherpa-ONNX Kokoro Multi-Lang v1.0，支持中英男女多音色）
const SHERPA_KOKORO_NAME: &str = "kokoro-multi-lang-v1_0";
const SHERPA_KOKORO_HF_REPO: &str = "csukuangfj/kokoro-multi-lang-v1_0";

/**
 * PPT 备注三合一神经配音引擎（TTS Studio Backend）
 * 支持：
 * 1. Sherpa-ONNX 离线神经模型（MeloTTS 中英混读 & Kokoro 多音色男女声，纯 CPU 100% 离线）
 * 2. Edge-TTS 微软神经语音（支持一键托管安装进独立 venv_tts）
 * 3. 本地语音克隆 / OpenAI 兼容 HTTP API（CosyVoice / GPT-SoVITS / Fish Speech / IndexTTS 等）
 * 4. Windows 本地 System.Speech.Synthesis 零安装兜底
 * 5. 单句试听（preview_tts_line）与 job_manager 协作式取消
 *
 * @author luyongqiang
 * @date 2026-12-27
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
    if cfg!(target_os = "windows") {
        Ok(venv_dir()?.join("Scripts").join("python.exe"))
    } else {
        Ok(venv_dir()?.join("bin").join("python3"))
    }
}

fn venv_edge_tts_path() -> AppResult<PathBuf> {
    if cfg!(target_os = "windows") {
        Ok(venv_dir()?.join("Scripts").join("edge-tts.exe"))
    } else {
        Ok(venv_dir()?.join("bin").join("edge-tts"))
    }
}

fn sherpa_melo_dir() -> AppResult<PathBuf> {
    Ok(tts_root_dir()?.join("models").join(SHERPA_MELO_NAME))
}

fn sherpa_kokoro_dir() -> AppResult<PathBuf> {
    Ok(tts_root_dir()?.join("models").join(SHERPA_KOKORO_NAME))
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

fn is_sherpa_melo_ready(model_dir: &Path) -> bool {
    model_dir.join("model.onnx").is_file() && model_dir.join("tokens.txt").is_file()
}

fn is_sherpa_kokoro_ready(model_dir: &Path) -> bool {
    model_dir.join("model.onnx").is_file()
        && model_dir.join("voices.bin").is_file()
        && model_dir.join("tokens.txt").is_file()
}

/// 检查本机托管 TTS 运行环境与模型就绪状态
pub fn check_tts_env() -> AppResult<TtsEnvStatus> {
    let py = venv_python_path()?;
    let melo_dir = sherpa_melo_dir()?;
    let kokoro_dir = sherpa_kokoro_dir()?;
    let venv_ready = py.is_file();
    let edge_tts_ready = resolve_edge_tts_bin().is_some();
    let sherpa_ready = venv_ready && is_sherpa_module_ready(&py);
    let sherpa_model_ready = is_sherpa_melo_ready(&melo_dir);
    let sherpa_kokoro_ready = is_sherpa_kokoro_ready(&kokoro_dir);

    Ok(TtsEnvStatus {
        venv_ready,
        edge_tts_ready,
        sherpa_ready,
        sherpa_model_ready,
        sherpa_kokoro_ready,
        sherpa_model_name: SHERPA_MELO_NAME.to_string(),
        python_path: if venv_ready {
            Some(py.to_string_lossy().to_string())
        } else {
            None
        },
        model_dir: melo_dir.to_string_lossy().to_string(),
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
    let mut args = vec!["-m", "pip", "install", "--upgrade"];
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

fn download_hf_repo(
    app: &AppHandle,
    py: &Path,
    root: &Path,
    repo_id: &str,
    model_dir: &Path,
    mirror: &str,
    job_id: &str,
) -> AppResult<()> {
    fs::create_dir_all(model_dir)?;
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
    local_dir_use_symlinks=False,
)
print("OK", flush=True)
"#;
    fs::write(&dl_script, script_code)?;

    let custom_endpoint = mirror.trim().to_string();
    let mut child = quiet_cmd(&py.to_string_lossy())
        .arg(&dl_script)
        .arg(repo_id)
        .arg(model_dir)
        .arg(&custom_endpoint)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::Audio(format!("启动模型拉取脚本失败：{e}")))?;

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            if !job_id.is_empty() && job_manager::is_cancelled(job_id) {
                let _ = child.kill();
                return Err(AppError::Audio("模型下载已取消".to_string()));
            }
            if line.trim() == "DOWNLOADING" {
                emit_install_progress(
                    app,
                    72.0,
                    format!("正在下载 {repo_id} 权重与词典（支持断点续传）..."),
                    false,
                );
            }
        }
    }

    let output = child.wait_with_output()?;
    if !job_id.is_empty() && job_manager::is_cancelled(job_id) {
        return Err(AppError::Audio("模型下载已取消".to_string()));
    }
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Audio(format!(
            "离线语音模型拉取失败：{}",
            stderr.trim()
        )));
    }
    Ok(())
}

/// 一键托管安装 TTS 运行环境（target: "sherpa" | "sherpa-kokoro" | "edge" | "all", mirror: 可选 HF_ENDPOINT）
pub async fn install_tts_runtime(
    app: AppHandle,
    target: String,
    mirror: String,
    job_id: Option<String>,
) -> AppResult<TtsEnvStatus> {
    let jid = job_id.unwrap_or_default();
    if !jid.is_empty() {
        job_manager::register(&jid);
    }
    let jid_clone = jid.clone();

    let res = tokio::task::spawn_blocking(move || -> AppResult<TtsEnvStatus> {
        let root = tts_root_dir()?;
        let vdir = venv_dir()?;
        let py = venv_python_path()?;
        let melo_dir = sherpa_melo_dir()?;
        let kokoro_dir = sherpa_kokoro_dir()?;
        fs::create_dir_all(&root)?;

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
                return Err(AppError::Audio(format!(
                    "创建 venv_tts 失败：{}",
                    err.trim()
                )));
            }
        }

        if !jid_clone.is_empty() && job_manager::is_cancelled(&jid_clone) {
            return Err(AppError::Audio("安装任务已取消".to_string()));
        }

        let install_edge = target == "edge" || target == "all";
        let install_melo = target == "sherpa" || target == "all";
        let install_kokoro = target == "sherpa-kokoro";

        // 2. 安装 edge-tts
        if install_edge {
            emit_install_progress(&app, 24.0, "正在安装 Edge-TTS 神经语音引擎...", false);
            pip_install(&py, &["edge-tts"])?;
        }

        // 3. 安装 sherpa-onnx + huggingface_hub
        if install_melo || install_kokoro {
            if !is_sherpa_module_ready(&py) {
                emit_install_progress(
                    &app,
                    40.0,
                    "正在安装 Sherpa-ONNX 离线推理库（纯 CPU 高速推理）...",
                    false,
                );
                pip_install(&py, &["sherpa-onnx", "huggingface_hub"])?;
            }

            if install_melo && !is_sherpa_melo_ready(&melo_dir) {
                emit_install_progress(
                    &app,
                    56.0,
                    "正在拉取 MeloTTS 中英混读神经模型（约 170MB）...",
                    false,
                );
                download_hf_repo(
                    &app,
                    &py,
                    &root,
                    SHERPA_MELO_HF_REPO,
                    &melo_dir,
                    &mirror,
                    &jid_clone,
                )?;
                if !is_sherpa_melo_ready(&melo_dir) {
                    return Err(AppError::Audio("MeloTTS 模型文件不完整".to_string()));
                }
            }

            if install_kokoro && !is_sherpa_kokoro_ready(&kokoro_dir) {
                emit_install_progress(
                    &app,
                    56.0,
                    "正在拉取 Kokoro 多音色神经模型（支持中英男女声，约 330MB）...",
                    false,
                );
                download_hf_repo(
                    &app,
                    &py,
                    &root,
                    SHERPA_KOKORO_HF_REPO,
                    &kokoro_dir,
                    &mirror,
                    &jid_clone,
                )?;
                if !is_sherpa_kokoro_ready(&kokoro_dir) {
                    return Err(AppError::Audio("Kokoro 模型文件不完整".to_string()));
                }
            }
        }

        emit_install_progress(&app, 100.0, "神经语音模型与运行环境已就绪！", true);
        check_tts_env()
    })
    .await
    .map_err(|e| AppError::Audio(format!("安装 TTS 环境线程异常：{e}")))?;

    if !jid.is_empty() {
        job_manager::finish(&jid);
    }
    res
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

    if !output.status.success() || !out_path.is_file() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Audio(format!(
            "edge-tts 合成失败：{}",
            stderr.trim()
        )));
    }
    Ok(())
}

fn synthesize_one_windows_sapi(
    text: &str,
    voice: &str,
    rate: f32,
    out_path: &PathBuf,
) -> AppResult<()> {
    let tmp_txt = out_path.with_extension("txt");
    fs::write(&tmp_txt, text)?;

    #[cfg(target_os = "windows")]
    {
        let sapi_rate = (((rate.clamp(0.6, 1.8) - 1.0) * 8.0).round() as i32).clamp(-6, 6);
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
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                &script,
            ])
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
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let wpm = (180.0 * rate.clamp(0.6, 1.8)).round() as u32;
        let mut cmd = quiet_cmd("say");
        let trimmed_voice = voice.trim();
        if !trimmed_voice.is_empty() && trimmed_voice != "auto" {
            let mapped = if trimmed_voice.to_ascii_lowercase().starts_with("zh") {
                "Tingting"
            } else if trimmed_voice.to_ascii_lowercase().starts_with("en") {
                "Samantha"
            } else {
                trimmed_voice
            };
            cmd.args(["-v", mapped]);
        }
        let output = cmd
            .args([
                "-r",
                &wpm.to_string(),
                "-f",
                &tmp_txt.to_string_lossy(),
                "-o",
                &out_path.to_string_lossy(),
                "--data-format=LEI16@22050",
            ])
            .output()
            .map_err(|e| AppError::Audio(format!("调用 macOS 系统语音 say 失败：{e}")))?;
        let _ = fs::remove_file(&tmp_txt);
        if !output.status.success() || !out_path.is_file() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(AppError::Audio(format!(
                "macOS 系统语音合成失败：{}",
                stderr.trim()
            )));
        }
        return Ok(());
    }

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let wpm = (165.0 * rate.clamp(0.6, 1.8)).round() as u32;
        let mut ran_ok = false;
        for bin in ["espeak-ng", "espeak"] {
            let mut cmd = quiet_cmd(bin);
            let trimmed_voice = voice.trim();
            if !trimmed_voice.is_empty() && trimmed_voice != "auto" {
                cmd.args(["-v", trimmed_voice]);
            }
            if let Ok(output) = cmd
                .args([
                    "-s",
                    &wpm.to_string(),
                    "-f",
                    &tmp_txt.to_string_lossy(),
                    "-w",
                    &out_path.to_string_lossy(),
                ])
                .output()
            {
                if output.status.success() && out_path.is_file() {
                    ran_ok = true;
                    break;
                }
            }
        }
        let _ = fs::remove_file(&tmp_txt);
        if !ran_ok {
            return Err(AppError::Audio(
                "Linux 系统离线语音需要安装 espeak-ng，或请直接切换「Sherpa-ONNX 离线神经语音 / Edge TTS」。"
                    .to_string(),
            ));
        }
        Ok(())
    }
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
    model_kind: &str,
    sid: i32,
    speed: f32,
    manifest: &[SherpaManifestItem],
    out_dir: &Path,
    job_id: &str,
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
model_kind = sys.argv[2]
manifest_path = sys.argv[3]
sid = int(sys.argv[4])
speed = float(sys.argv[5])

dict_dir = os.path.join(model_dir, "dict")
fsts = []
for name in ("date.fst", "phone.fst", "number.fst", "date-zh.fst", "phone-zh.fst", "number-zh.fst"):
    p = os.path.join(model_dir, name)
    if os.path.isfile(p):
        fsts.append(p)

if model_kind == "kokoro-multi":
    lexicons = []
    for name in ("lexicon-us-en.txt", "lexicon-zh.txt"):
        p = os.path.join(model_dir, name)
        if os.path.isfile(p):
            lexicons.append(p)
    data_dir = os.path.join(model_dir, "espeak-ng-data")
    model_cfg = sherpa_onnx.OfflineTtsModelConfig(
        kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(
            model=os.path.join(model_dir, "model.onnx"),
            voices=os.path.join(model_dir, "voices.bin"),
            tokens=os.path.join(model_dir, "tokens.txt"),
            data_dir=data_dir if os.path.isdir(data_dir) else "",
            dict_dir=dict_dir if os.path.isdir(dict_dir) else "",
            lexicon=",".join(lexicons),
        ),
        provider="cpu",
        num_threads=max(2, min(8, os.cpu_count() or 4)),
    )
else:
    model_cfg = sherpa_onnx.OfflineTtsModelConfig(
        vits=sherpa_onnx.OfflineTtsVitsModelConfig(
            model=os.path.join(model_dir, "model.onnx"),
            lexicon=os.path.join(model_dir, "lexicon.txt"),
            tokens=os.path.join(model_dir, "tokens.txt"),
            dict_dir=dict_dir if os.path.isdir(dict_dir) else "",
        ),
        provider="cpu",
        num_threads=max(2, min(8, os.cpu_count() or 4)),
    )

tts_config = sherpa_onnx.OfflineTtsConfig(
    model=model_cfg,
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
        .arg(model_kind)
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
            if !job_id.is_empty() && job_manager::is_cancelled(job_id) {
                let _ = child.kill();
                return Err(AppError::Audio("语音合成任务已取消".to_string()));
            }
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
    if !job_id.is_empty() && job_manager::is_cancelled(job_id) {
        return Err(AppError::Audio("语音合成任务已取消".to_string()));
    }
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
    job_id: &str,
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
        if !job_id.is_empty() && job_manager::is_cancelled(job_id) {
            return Err(AppError::Audio("语音合成任务已取消".to_string()));
        }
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
        if let Some(key) = req
            .api_key
            .as_ref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
        {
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
                html_meta: None,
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
        html_meta: None,
    };
    Ok((asset, dur_ms))
}

/// 单句 TTS 试听：合成单段文本并返回临时音频路径供前端直接试听
pub async fn preview_tts_line(app: AppHandle, req: TtsPreviewRequest) -> AppResult<String> {
    let trimmed = req.text.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("试听文本不能为空".to_string()));
    }
    let batch_req = SlidesTtsRequest {
        engine: req.engine,
        voice: req.voice,
        rate: req.rate,
        sherpa_model_id: req.sherpa_model_id,
        api_base_url: req.api_base_url,
        api_key: req.api_key,
        api_model: req.api_model,
        job_id: None,
        items: vec![crate::models::SlideTtsItem {
            clip_id: "preview".to_string(),
            label: "Preview".to_string(),
            text: trimmed.chars().take(180).collect(),
        }],
    };
    let result = synthesize_slides_tts(app, batch_req).await?;
    result
        .outputs
        .first()
        .map(|o| o.asset.path.clone())
        .ok_or_else(|| AppError::Audio("试听合成未生成音频文件".to_string()))
}

/// 批量为 PPT 页面备注合成配音并提取时长与波形（支持 job_manager 协作取消）
pub async fn synthesize_slides_tts(
    app: AppHandle,
    req: SlidesTtsRequest,
) -> AppResult<SlidesTtsResult> {
    if req.items.is_empty() {
        return Err(AppError::InvalidInput(
            "没有可合成的页面讲稿内容".to_string(),
        ));
    }

    let jid = req.job_id.clone().unwrap_or_default();
    if !jid.is_empty() {
        job_manager::register(&jid);
    }

    let out_dir = deps_manager::app_data_dir()?
        .join("tts_outputs")
        .join(Local::now().format("%Y%m%d_%H%M%S_%3f").to_string());
    fs::create_dir_all(&out_dir)?;

    let res = if req.engine == "openai-api" {
        synthesize_slides_openai_api(app, req, out_dir, &jid).await
    } else {
        let jid_inner = jid.clone();
        tokio::task::spawn_blocking(move || -> AppResult<SlidesTtsResult> {
            // 1. Sherpa-ONNX 离线神经模型（支持 MeloTTS 与 Kokoro 多音色）
            if req.engine == "sherpa-onnx" {
                let py = venv_python_path()?;
                let model_kind = req.sherpa_model_id.as_deref().unwrap_or("melo-zh-en");
                let (model_dir, ready) = if model_kind == "kokoro-multi" {
                    let d = sherpa_kokoro_dir()?;
                    let r = is_sherpa_kokoro_ready(&d);
                    (d, r)
                } else {
                    let d = sherpa_melo_dir()?;
                    let r = is_sherpa_melo_ready(&d);
                    (d, r)
                };

                if !is_sherpa_module_ready(&py) || !ready {
                    return Err(AppError::Audio(
                        "所选 Sherpa-ONNX 离线模型尚未安装，请先点击上方一键安装按钮".to_string(),
                    ));
                }

                let _ = app.emit(
                    "tts-progress",
                    ProgressEvent {
                        task: "tts".to_string(),
                        percent: 8.0,
                        message: format!("正在加载 Sherpa-ONNX ({model_kind}) 离线神经语音模型..."),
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
                synthesize_batch_sherpa(
                    &app, &py, &model_dir, model_kind, sid, req.rate, &manifest, &out_dir,
                    &jid_inner,
                )?;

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
                        message: format!(
                            "已完成 {} 页 Sherpa-ONNX 离线神经语音合成！",
                            outputs.len()
                        ),
                        done: true,
                    },
                );
                return Ok(SlidesTtsResult {
                    outputs,
                    used_engine: format!("sherpa-onnx/{model_kind}"),
                });
            }

            // 2. Edge-TTS 神经语音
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
                if !jid_inner.is_empty() && job_manager::is_cancelled(&jid_inner) {
                    return Err(AppError::Audio("语音合成任务已取消".to_string()));
                }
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
                        message: format!(
                            "正在合成第 {}/{} 页配音：{}...",
                            idx + 1,
                            total,
                            item.label
                        ),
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
    };

    if !jid.is_empty() {
        job_manager::finish(&jid);
    }
    res
}
