use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::audio_engine::detect_audio_silences;
use crate::deps_manager::{
    app_data_dir, hidden_command, resolve_ffmpeg, resolve_whisper_cli, resolve_whisper_model_path,
};
use crate::error::{AppError, AppResult};
use crate::models::ProgressEvent;

/**
 * AI 自动粗剪与双语字幕本地感知引擎（跨平台：Windows / macOS / Linux）
 *
 * 设计思路（本地确定性声学/词级证据 + 按需关键帧抽取 + 内置 Skill）：
 * 1. analyze_timeline_speech：将目标音频/视频轨提取为 16kHz 单声道 WAV，并行/依次完成
 *    纯 Rust 静音气口检测与 whisper.cpp 词级时间戳转写，产出全局编号词表、停顿组、
 *    填充词候选与重复重录候选；
 * 2. extract_review_frames：按需抽取指定时间点（最多 9 帧）的低分辨率 JPEG Base64 缩略图，
 *    供多模态大模型判断停顿是「有效画面演示」还是「冗余空白」；
 * 3. export_builtin_skills：将内置剪辑/字幕规范 Markdown 释放到本地应用目录，供外部 MCP Agent 读取。
 */

pub const SKILL_SPEECH_CUT_MD: &str = include_str!("../../resources/skills/speech-cut.md");
pub const SKILL_BILINGUAL_SUBTITLES_MD: &str =
    include_str!("../../resources/skills/bilingual-subtitles.md");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechWord {
    pub id: usize,
    pub text: String,
    pub start_ms: u64,
    pub end_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechPauseGroup {
    pub id: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechFillerCandidate {
    pub word_id: usize,
    pub text: String,
    pub start_ms: u64,
    pub end_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechRepeatCandidate {
    pub first_from: usize,
    pub first_to: usize,
    pub second_from: usize,
    pub second_to: usize,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechAnalysisRequest {
    pub media_path: String,
    pub trim_in_ms: Option<u64>,
    pub trim_out_ms: Option<u64>,
    pub timeline_offset_ms: Option<u64>,
    pub language: Option<String>,
    pub silence_threshold_db: Option<f32>,
    pub min_silence_ms: Option<u64>,
    pub run_whisper: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechAnalysisReport {
    pub analysis_id: String,
    pub media_path: String,
    pub whisper_used: bool,
    pub whisper_note: Option<String>,
    pub words: Vec<SpeechWord>,
    pub pause_groups: Vec<SpeechPauseGroup>,
    pub filler_candidates: Vec<SpeechFillerCandidate>,
    pub repeat_candidates: Vec<SpeechRepeatCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractFramesRequest {
    pub media_path: String,
    pub times_ms: Vec<u64>,
    pub width: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewFrame {
    pub time_ms: u64,
    pub data_url: String,
}

/// 将媒体（音频或含音轨的视频）导出为 16kHz 单声道 WAV，用于精准静音检测与 Whisper 词级转写
fn extract_wav_16k(
    media_path: &Path,
    out_wav: &Path,
    trim_in_ms: u64,
    trim_out_ms: Option<u64>,
) -> AppResult<()> {
    let ffmpeg = resolve_ffmpeg()?;
    let mut cmd = hidden_command(&ffmpeg);
    cmd.arg("-y");
    if trim_in_ms > 0 {
        cmd.args(["-ss", &format!("{:.3}", trim_in_ms as f64 / 1000.0)]);
    }
    cmd.args(["-i", &media_path.to_string_lossy()]);
    if let Some(out_ms) = trim_out_ms {
        if out_ms > trim_in_ms + 100 {
            let dur = (out_ms - trim_in_ms) as f64 / 1000.0;
            cmd.args(["-t", &format!("{dur:.3}")]);
        }
    }
    let output = cmd
        .args([
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            &out_wav.to_string_lossy(),
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| AppError::Audio(format!("调用 FFmpeg 提取音轨失败：{e}")))?;

    if !output.status.success() || !out_wav.is_file() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Audio(format!(
            "提取音轨失败（可能该片段无音轨）：{}",
            stderr.lines().last().unwrap_or("未知错误")
        )));
    }
    Ok(())
}

/// 解析 whisper.cpp `-ojf`（全量 token 时间戳）或 `-oj`（段落级）JSON 为带全局编号的词表
fn parse_whisper_words(json_path: &Path, timeline_offset_ms: u64) -> AppResult<Vec<SpeechWord>> {
    let raw = fs::read_to_string(json_path)?;
    let parsed: Value = serde_json::from_str(&raw)?;
    let segments = parsed["transcription"]
        .as_array()
        .ok_or_else(|| AppError::Audio("whisper.cpp JSON 缺少 transcription 数组".to_string()))?;

    let mut words: Vec<SpeechWord> = Vec::new();

    for seg in segments {
        let seg_from = seg["offsets"]["from"].as_u64().unwrap_or(0);
        let seg_to = seg["offsets"]["to"]
            .as_u64()
            .unwrap_or(seg_from + 800)
            .max(seg_from + 120);

        if let Some(tokens) = seg["tokens"].as_array() {
            let mut parsed_any_token = false;
            for tok in tokens {
                let raw_text = tok["text"].as_str().unwrap_or("");
                // 跳过 Whisper 特殊控制 token（如 [_BEG_], [_TT_123], [BLANK_AUDIO]）
                let trimmed = raw_text.trim();
                if trimmed.is_empty()
                    || (trimmed.starts_with('[') && trimmed.ends_with(']'))
                    || (trimmed.starts_with("<|") && trimmed.ends_with("|>"))
                {
                    continue;
                }
                let t_from = tok["offsets"]["from"].as_u64().unwrap_or(seg_from);
                let t_to = tok["offsets"]["to"]
                    .as_u64()
                    .unwrap_or(t_from + 120)
                    .max(t_from + 40);

                // 合并英文单词碎片（若不以空格开头且前一个也是 ASCII 字母数字，则并入上一词）
                let starts_with_space = raw_text.starts_with(' ');
                let is_ascii_piece = trimmed
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '\'' || c == '-');
                if !starts_with_space && is_ascii_piece {
                    if let Some(prev) = words.last_mut() {
                        let prev_ascii = prev
                            .text
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || c == '\'' || c == '-');
                        if prev_ascii
                            && t_from.saturating_sub(prev.end_ms.saturating_sub(timeline_offset_ms))
                                <= 200
                        {
                            prev.text.push_str(trimmed);
                            prev.end_ms = (timeline_offset_ms + t_to).max(prev.end_ms);
                            parsed_any_token = true;
                            continue;
                        }
                    }
                }

                let id = words.len();
                words.push(SpeechWord {
                    id,
                    text: trimmed.to_string(),
                    start_ms: timeline_offset_ms + t_from,
                    end_ms: timeline_offset_ms + t_to,
                });
                parsed_any_token = true;
            }
            if parsed_any_token {
                continue;
            }
        }

        // 回退：没有 token 数组时，把整句按词/字符均匀切分时间
        let text = seg["text"]
            .as_str()
            .unwrap_or("")
            .replace(['\r', '\n'], " ")
            .trim()
            .to_string();
        if text.is_empty() {
            continue;
        }
        let pieces = split_text_to_units(&text);
        let n = pieces.len().max(1) as u64;
        let span = seg_to.saturating_sub(seg_from).max(n * 40);
        for (i, piece) in pieces.into_iter().enumerate() {
            let s = seg_from + (span * i as u64) / n;
            let e = seg_from + (span * (i as u64 + 1)) / n;
            let id = words.len();
            words.push(SpeechWord {
                id,
                text: piece,
                start_ms: timeline_offset_ms + s,
                end_ms: timeline_offset_ms + e.max(s + 40),
            });
        }
    }

    Ok(words)
}

fn split_text_to_units(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut ascii = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() || ch == '\'' || ch == '-' || ch == '.' {
            ascii.push(ch);
        } else {
            if !ascii.is_empty() {
                out.push(std::mem::take(&mut ascii));
            }
            if !ch.is_whitespace() && !matches!(ch, ',' | '，' | '。' | '、' | ';' | '；') {
                out.push(ch.to_string());
            }
        }
    }
    if !ascii.is_empty() {
        out.push(ascii);
    }
    out
}

fn detect_fillers(words: &[SpeechWord]) -> Vec<SpeechFillerCandidate> {
    const FILLERS: &[&str] = &[
        "嗯", "呃", "啊", "哦", "额", "呐", "um", "uh", "erm", "hmm", "ah",
    ];
    let mut res = Vec::new();
    for (idx, w) in words.iter().enumerate() {
        let clean = w
            .text
            .trim()
            .trim_matches(|c: char| {
                c.is_ascii_punctuation() || matches!(c, '，' | '。' | '、' | '！' | '？')
            })
            .to_ascii_lowercase();
        if FILLERS.contains(&clean.as_str()) {
            // 优先标记孤立填充音（前后存在停顿，或处于句首）
            let gap_before = idx
                .checked_sub(1)
                .map(|p| w.start_ms.saturating_sub(words[p].end_ms))
                .unwrap_or(400);
            let gap_after = words
                .get(idx + 1)
                .map(|n| n.start_ms.saturating_sub(w.end_ms))
                .unwrap_or(400);
            if gap_before >= 120 || gap_after >= 120 {
                res.push(SpeechFillerCandidate {
                    word_id: w.id,
                    text: w.text.clone(),
                    start_ms: w.start_ms,
                    end_ms: w.end_ms,
                });
            }
        }
    }
    res
}

fn detect_repeats(words: &[SpeechWord]) -> Vec<SpeechRepeatCandidate> {
    let mut res = Vec::new();
    if words.len() < 6 {
        return res;
    }
    let norm: Vec<String> = words
        .iter()
        .map(|w| {
            w.text
                .trim()
                .trim_matches(|c: char| c.is_ascii_punctuation() || matches!(c, '，' | '。' | '、'))
                .to_ascii_lowercase()
        })
        .collect();

    let mut i = 0;
    while i + 3 < norm.len() {
        let mut matched = false;
        // 在后续 12 个词 / 10 秒窗口内寻找连续 3 个以上相同词的起句重录
        let max_j = (i + 24).min(norm.len().saturating_sub(3));
        for j in (i + 3)..=max_j {
            if words[j].start_ms.saturating_sub(words[i].start_ms) > 10_000 {
                break;
            }
            if !norm[i].is_empty()
                && norm[i] == norm[j]
                && norm[i + 1] == norm[j + 1]
                && norm[i + 2] == norm[j + 2]
            {
                let mut len = 3;
                while i + len < j && j + len < norm.len() && norm[i + len] == norm[j + len] {
                    len += 1;
                }
                let preview = words[i..(i + len)]
                    .iter()
                    .map(|w| w.text.as_str())
                    .collect::<Vec<_>>()
                    .join("");
                res.push(SpeechRepeatCandidate {
                    first_from: words[i].id,
                    first_to: words[j - 1].id,
                    second_from: words[j].id,
                    second_to: words[(j + len).min(words.len()) - 1].id,
                    preview,
                });
                i = j + len;
                matched = true;
                break;
            }
        }
        if !matched {
            i += 1;
        }
    }
    res
}

/// 综合执行本地声学静音分析 + Whisper 词级时间戳转写，输出供 AI 自动粗剪/双语字幕使用的结构化证据表
pub async fn analyze_timeline_speech(
    app: AppHandle,
    req: SpeechAnalysisRequest,
) -> AppResult<SpeechAnalysisReport> {
    let media_path = PathBuf::from(&req.media_path);
    if !media_path.is_file() {
        return Err(AppError::InvalidInput(format!(
            "媒体文件不存在：{}",
            req.media_path
        )));
    }

    let trim_in_ms = req.trim_in_ms.unwrap_or(0);
    let trim_out_ms = req.trim_out_ms;
    let timeline_offset_ms = req.timeline_offset_ms.unwrap_or(0);
    let threshold_db = req.silence_threshold_db.unwrap_or(-34.0);
    let min_silence_ms = req.min_silence_ms.unwrap_or(350);
    let want_whisper = req.run_whisper.unwrap_or(true);
    let lang = req
        .language
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("auto")
        .to_string();

    let emit = |pct: f32, msg: &str, done: bool| {
        let _ = app.emit(
            "asr-progress",
            ProgressEvent {
                task: "ai-speech-analysis".to_string(),
                percent: pct,
                message: msg.to_string(),
                done,
            },
        );
    };

    emit(10.0, "正在提取音轨并扫描静音气口...", false);

    let temp_dir =
        tempfile::tempdir().map_err(|e| AppError::Audio(format!("创建临时目录失败：{e}")))?;
    let wav_path = temp_dir.path().join("analysis_16k.wav");
    let out_prefix = temp_dir.path().join("whisper_words");
    let json_path = temp_dir.path().join("whisper_words.json");

    let media_clone = media_path.clone();
    let wav_clone = wav_path.clone();
    tokio::task::spawn_blocking(move || {
        extract_wav_16k(&media_clone, &wav_clone, trim_in_ms, trim_out_ms)
    })
    .await
    .map_err(|e| AppError::Audio(format!("提取音轨线程异常：{e}")))??;

    // 1. 纯 Rust 毫秒级静音气口检测（保留 80ms 呼吸缓冲）
    let wav_for_silence = wav_path.clone();
    let silences = tokio::task::spawn_blocking(move || {
        detect_audio_silences(&wav_for_silence, threshold_db, min_silence_ms, 80)
    })
    .await
    .map_err(|e| AppError::Audio(format!("静音分析线程异常：{e}")))??;

    let pause_groups: Vec<SpeechPauseGroup> = silences
        .into_iter()
        .enumerate()
        .map(|(i, s)| SpeechPauseGroup {
            id: format!("p{}", i + 1),
            start_ms: timeline_offset_ms + s.start_ms,
            end_ms: timeline_offset_ms + s.end_ms,
            duration_ms: s.end_ms.saturating_sub(s.start_ms),
        })
        .collect();

    // 2. 可选 Whisper.cpp 词级时间戳转写（使用 -ojf 输出完整 token 偏移）
    let mut words = Vec::new();
    let mut whisper_used = false;
    let mut whisper_note: Option<String> = None;

    if want_whisper {
        let cli_opt = resolve_whisper_cli();
        let model_opt = resolve_whisper_model_path(None);
        match (cli_opt, model_opt) {
            (Some(cli), Some(model)) => {
                emit(35.0, "正在运行本地 Whisper.cpp 生成词级时间戳...", false);
                let threads = std::thread::available_parallelism()
                    .map(|n| (n.get() / 2).max(2).min(6))
                    .unwrap_or(4);
                let wav_c = wav_path.clone();
                let prefix_c = out_prefix.clone();
                let json_c = json_path.clone();
                let lang_c = lang.clone();
                let res = tokio::task::spawn_blocking(move || -> AppResult<Vec<SpeechWord>> {
                    let mut cmd = hidden_command(&cli);
                    cmd.args([
                        "-m",
                        &model.to_string_lossy(),
                        "-f",
                        &wav_c.to_string_lossy(),
                        "-l",
                        &lang_c,
                        "-t",
                        &threads.to_string(),
                        "-ojf",
                        "-of",
                        &prefix_c.to_string_lossy(),
                    ]);
                    if let Some(parent) = cli.parent() {
                        cmd.current_dir(parent);
                    }
                    let output = cmd.stdin(Stdio::null()).output()?;
                    if !output.status.success() || !json_c.is_file() {
                        // 兼容不支持 -ojf 的旧版 whisper-cli，降级用 -oj
                        let mut fallback = hidden_command(&cli);
                        fallback.args([
                            "-m",
                            &model.to_string_lossy(),
                            "-f",
                            &wav_c.to_string_lossy(),
                            "-l",
                            &lang_c,
                            "-t",
                            &threads.to_string(),
                            "-oj",
                            "-of",
                            &prefix_c.to_string_lossy(),
                        ]);
                        if let Some(parent) = cli.parent() {
                            fallback.current_dir(parent);
                        }
                        let fb_out = fallback.stdin(Stdio::null()).output()?;
                        if !fb_out.status.success() || !json_c.is_file() {
                            let err = String::from_utf8_lossy(&fb_out.stderr);
                            return Err(AppError::Audio(format!(
                                "whisper.cpp 转写失败：{}",
                                err.lines().last().unwrap_or("未知错误")
                            )));
                        }
                    }
                    parse_whisper_words(&json_c, timeline_offset_ms)
                })
                .await
                .map_err(|e| AppError::Audio(format!("Whisper 转写线程异常：{e}")))?;

                match res {
                    Ok(w) => {
                        words = w;
                        whisper_used = true;
                    }
                    Err(e) => {
                        whisper_note = Some(format!("Whisper 词级转写跳过：{e}"));
                    }
                }
            }
            (None, _) => {
                whisper_note = Some(
                    "本机尚未安装 whisper-cli（可在「引擎设置 -> 离线语音」安装），本次仅返回静音气口分析。"
                        .to_string(),
                );
            }
            (_, None) => {
                whisper_note = Some(
                    "本机尚未下载 Whisper 模型（可在「引擎设置 -> 离线语音」下载），本次仅返回静音气口分析。"
                        .to_string(),
                );
            }
        }
    }

    let filler_candidates = detect_fillers(&words);
    let repeat_candidates = detect_repeats(&words);

    emit(100.0, "声学与词级分析完成", true);

    Ok(SpeechAnalysisReport {
        analysis_id: format!("ana_{}", &Uuid::new_v4().to_string()[..8]),
        media_path: req.media_path,
        whisper_used,
        whisper_note,
        words,
        pause_groups,
        filler_candidates,
        repeat_candidates,
    })
}

/// 按需抽取指定时间点（最多 9 帧）的低分辨率 JPEG 缩略图供多模态模型审阅画面
pub async fn extract_review_frames(req: ExtractFramesRequest) -> AppResult<Vec<ReviewFrame>> {
    let media_path = PathBuf::from(&req.media_path);
    if !media_path.is_file() {
        return Err(AppError::InvalidInput(format!(
            "媒体文件不存在：{}",
            req.media_path
        )));
    }
    let ffmpeg = resolve_ffmpeg()?;
    let width = req.width.unwrap_or(480).clamp(240, 960);
    let times: Vec<u64> = req.times_ms.into_iter().take(9).collect();
    if times.is_empty() {
        return Ok(Vec::new());
    }

    tokio::task::spawn_blocking(move || -> AppResult<Vec<ReviewFrame>> {
        let mut frames = Vec::with_capacity(times.len());
        let tmp = tempfile::tempdir()?;
        for (idx, t_ms) in times.into_iter().enumerate() {
            let out_jpg = tmp.path().join(format!("frame_{idx}.jpg"));
            let out = hidden_command(&ffmpeg)
                .args([
                    "-y",
                    "-ss",
                    &format!("{:.3}", t_ms as f64 / 1000.0),
                    "-i",
                    &media_path.to_string_lossy(),
                    "-frames:v",
                    "1",
                    "-vf",
                    &format!("scale={width}:-2"),
                    "-q:v",
                    "5",
                    &out_jpg.to_string_lossy(),
                ])
                .stdin(Stdio::null())
                .output()?;

            if out.status.success() && out_jpg.is_file() {
                if let Ok(bytes) = fs::read(&out_jpg) {
                    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
                    frames.push(ReviewFrame {
                        time_ms: t_ms,
                        data_url: format!("data:image/jpeg;base64,{b64}"),
                    });
                }
            }
        }
        Ok(frames)
    })
    .await
    .map_err(|e| AppError::Render(format!("抽帧线程异常：{e}")))?
}

/// 将内置 Skill Markdown 释放到本机应用数据目录（Windows/macOS/Linux 通用），方便外部 Agent 挂载
pub fn export_builtin_skills() -> AppResult<String> {
    let dir = app_data_dir()?.join("skills");
    fs::create_dir_all(&dir)?;
    fs::write(dir.join("speech-cut.md"), SKILL_SPEECH_CUT_MD)?;
    fs::write(
        dir.join("bilingual-subtitles.md"),
        SKILL_BILINGUAL_SUBTITLES_MD,
    )?;
    Ok(dir.to_string_lossy().to_string())
}
