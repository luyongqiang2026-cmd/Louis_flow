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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_word_id: Option<usize>,
    pub text: String,
    pub start_ms: u64,
    pub end_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechRepeatCandidate {
    pub first_from: usize,
    pub first_to: usize,
    pub second_from: usize,
    pub second_to: usize,
    pub preview: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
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

fn normalize_token(text: &str) -> String {
    text.trim()
        .trim_matches(|c: char| {
            c.is_ascii_punctuation()
                || matches!(c, '，' | '。' | '、' | '！' | '？' | '；' | '：' | '…')
        })
        .to_ascii_lowercase()
}

fn gap_before_ms(words: &[SpeechWord], idx: usize) -> u64 {
    idx.checked_sub(1)
        .map(|p| words[idx].start_ms.saturating_sub(words[p].end_ms))
        .unwrap_or(400)
}

fn gap_after_ms(words: &[SpeechWord], idx: usize) -> u64 {
    words
        .get(idx + 1)
        .map(|n| n.start_ms.saturating_sub(words[idx].end_ms))
        .unwrap_or(400)
}

fn detect_fillers(words: &[SpeechWord]) -> Vec<SpeechFillerCandidate> {
    const SINGLE_FILLERS: &[&str] = &[
        "嗯", "呃", "啊", "哦", "额", "呐", "唔", "哼", "um", "uh", "uhh", "umm", "erm", "hmm",
        "ah",
    ];
    // 词级口头禅短语（按长到短匹配），仅在前后存在明显停顿或紧邻填充音时才标记，避免误伤正常语义表达
    const PHRASE_FILLERS: &[(&[&str], &str)] = &[
        (&["呃", "那", "个"], "phrase_filler"),
        (&["嗯", "那", "个"], "phrase_filler"),
        (&["那", "个"], "phrase_filler"),
        (&["那个"], "phrase_filler"),
        (&["就", "是"], "phrase_filler"),
        (&["就是"], "phrase_filler"),
        (&["然", "后"], "phrase_filler"),
        (&["然后"], "phrase_filler"),
        (&["you", "know"], "phrase_filler"),
        (&["i", "mean"], "phrase_filler"),
        (&["sort", "of"], "phrase_filler"),
        (&["kind", "of"], "phrase_filler"),
    ];

    let norm: Vec<String> = words.iter().map(|w| normalize_token(&w.text)).collect();
    let is_single_filler = |i: usize| -> bool {
        norm.get(i)
            .is_some_and(|s| SINGLE_FILLERS.contains(&s.as_str()))
    };

    let mut res = Vec::new();
    let mut i = 0;
    while i < words.len() {
        // 1. 优先匹配多词口头禅短语（需前后至少一侧存在 >= 180ms 停顿，或处于句首/句尾）
        let mut matched_phrase = false;
        for (pat, reason) in PHRASE_FILLERS {
            let plen = pat.len();
            if i + plen <= words.len()
                && pat.iter().enumerate().all(|(k, p)| norm[i + k] == *p)
            {
                let gb = gap_before_ms(words, i);
                let ga = gap_after_ms(words, i + plen - 1);
                let adjacent_hesitation =
                    (i > 0 && is_single_filler(i - 1)) || is_single_filler(i + plen);
                // 两字中文短语内部不能停顿太长（否则不是同一口头禅）
                let internal_ok = (0..plen.saturating_sub(1))
                    .all(|k| words[i + k + 1].start_ms.saturating_sub(words[i + k].end_ms) <= 350);
                if internal_ok && (gb >= 180 || ga >= 180 || adjacent_hesitation) {
                    let first = &words[i];
                    let last = &words[i + plen - 1];
                    let joined = if pat[0].is_ascii() {
                        words[i..i + plen]
                            .iter()
                            .map(|w| w.text.as_str())
                            .collect::<Vec<_>>()
                            .join(" ")
                    } else {
                        words[i..i + plen]
                            .iter()
                            .map(|w| w.text.as_str())
                            .collect::<Vec<_>>()
                            .join("")
                    };
                    res.push(SpeechFillerCandidate {
                        word_id: first.id,
                        end_word_id: (plen > 1).then_some(last.id),
                        text: joined,
                        start_ms: first.start_ms,
                        end_ms: last.end_ms,
                        reason: Some((*reason).to_string()),
                    });
                    i += plen;
                    matched_phrase = true;
                    break;
                }
            }
        }
        if matched_phrase {
            continue;
        }

        // 2. 孤立填充音（前后存在 >= 100ms 停顿，或紧邻其他填充音）
        if is_single_filler(i) {
            let gb = gap_before_ms(words, i);
            let ga = gap_after_ms(words, i);
            let adj_filler = (i > 0 && is_single_filler(i - 1)) || is_single_filler(i + 1);
            if gb >= 100 || ga >= 100 || adj_filler {
                let w = &words[i];
                res.push(SpeechFillerCandidate {
                    word_id: w.id,
                    end_word_id: None,
                    text: w.text.clone(),
                    start_ms: w.start_ms,
                    end_ms: w.end_ms,
                    reason: Some("filler".to_string()),
                });
            }
        }
        i += 1;
    }
    res
}

fn join_preview(words: &[SpeechWord], from: usize, to: usize) -> String {
    let slice = &words[from..=to.min(words.len().saturating_sub(1))];
    let all_ascii = slice
        .iter()
        .all(|w| w.text.is_ascii() && !w.text.trim().is_empty());
    let sep = if all_ascii { " " } else { "" };
    slice
        .iter()
        .map(|w| w.text.as_str())
        .collect::<Vec<_>>()
        .join(sep)
}

fn is_single_cjk_char(s: &str) -> bool {
    let mut chars = s.chars();
    match (chars.next(), chars.next()) {
        (Some(c), None) => matches!(c as u32, 0x4E00..=0x9FFF | 0x3400..=0x4DBF),
        _ => false,
    }
}

fn detect_repeats(words: &[SpeechWord]) -> Vec<SpeechRepeatCandidate> {
    let mut res = Vec::new();
    if words.len() < 2 {
        return res;
    }
    let norm: Vec<String> = words.iter().map(|w| normalize_token(&w.text)).collect();

    let mut i = 0;
    while i < norm.len() {
        if norm[i].is_empty() {
            i += 1;
            continue;
        }

        // 1. 连续 3+ 词完全重复的起句重录（10 秒 / 24 词窗口）
        if i + 3 < norm.len() {
            let mut matched = false;
            let max_j = (i + 24).min(norm.len().saturating_sub(3));
            for j in (i + 3)..=max_j {
                if words[j].start_ms.saturating_sub(words[i].start_ms) > 10_000 {
                    break;
                }
                if !norm[i + 1].is_empty()
                    && !norm[i + 2].is_empty()
                    && norm[i] == norm[j]
                    && norm[i + 1] == norm[j + 1]
                    && norm[i + 2] == norm[j + 2]
                {
                    let mut len = 3;
                    while i + len < j && j + len < norm.len() && norm[i + len] == norm[j + len] {
                        len += 1;
                    }
                    res.push(SpeechRepeatCandidate {
                        first_from: words[i].id,
                        first_to: words[j - 1].id,
                        second_from: words[j].id,
                        second_to: words[(j + len).min(words.len()) - 1].id,
                        preview: join_preview(words, i, i + len - 1),
                        kind: Some("repeat".to_string()),
                    });
                    i = j + len;
                    matched = true;
                    break;
                }
            }
            if matched {
                continue;
            }
        }

        // 2. 紧邻 2 词结巴/重复（如 "我们 我们" / "in the in the"）
        if i + 3 < norm.len()
            && !norm[i + 1].is_empty()
            && norm[i] == norm[i + 2]
            && norm[i + 1] == norm[i + 3]
            && words[i + 2].start_ms.saturating_sub(words[i + 1].end_ms) <= 1_500
        {
            res.push(SpeechRepeatCandidate {
                first_from: words[i].id,
                first_to: words[i + 1].id,
                second_from: words[i + 2].id,
                second_to: words[i + 3].id,
                preview: join_preview(words, i, i + 1),
                kind: Some("stutter".to_string()),
            });
            i += 4;
            continue;
        }

        // 3. 紧邻单词结巴重复（如 "the the" / "我 ... 我"）；单个汉字需存在 >= 80ms 停顿避免误伤「谢谢/看看/慢慢」
        if i + 1 < norm.len() && norm[i] == norm[i + 1] {
            let gap = words[i + 1].start_ms.saturating_sub(words[i].end_ms);
            let is_cjk_char = is_single_cjk_char(&norm[i]);
            let ok = if is_cjk_char {
                (80..=1_500).contains(&gap)
            } else {
                gap <= 1_500
            };
            if ok {
                res.push(SpeechRepeatCandidate {
                    first_from: words[i].id,
                    first_to: words[i].id,
                    second_from: words[i + 1].id,
                    second_to: words[i + 1].id,
                    preview: words[i].text.clone(),
                    kind: Some("stutter".to_string()),
                });
                i += 2;
                continue;
            }
        }

        // 4. 带停顿的模糊起句重录（如前句说错后停顿 >= 200ms 重来，前 2 词与新起句一致且后续 4 词内还有第 3 个词对齐）
        if i + 5 < norm.len() && !norm[i + 1].is_empty() {
            let max_j = (i + 16).min(norm.len().saturating_sub(2));
            let mut matched = false;
            for j in (i + 3)..=max_j {
                if words[j].start_ms.saturating_sub(words[i].start_ms) > 12_000 {
                    break;
                }
                let pause_before = words[j].start_ms.saturating_sub(words[j - 1].end_ms);
                if pause_before < 200 {
                    continue;
                }
                if norm[i] == norm[j] && norm[i + 1] == norm[j + 1] {
                    // 在接下来 3 个词内确认有至少 1 个额外锚点词对齐，降低误报
                    let has_anchor = ((i + 2)..(i + 5).min(j)).any(|ai| {
                        !norm[ai].is_empty()
                            && ((j + 2)..(j + 5).min(norm.len())).any(|aj| norm[ai] == norm[aj])
                    });
                    if has_anchor {
                        let end_second = (j + 2).min(norm.len() - 1);
                        res.push(SpeechRepeatCandidate {
                            first_from: words[i].id,
                            first_to: words[j - 1].id,
                            second_from: words[j].id,
                            second_to: words[end_second].id,
                            preview: join_preview(words, i, (i + 2).min(j - 1)),
                            kind: Some("retake".to_string()),
                        });
                        i = end_second + 1;
                        matched = true;
                        break;
                    }
                }
            }
            if matched {
                continue;
            }
        }

        i += 1;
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

#[cfg(test)]
mod tests {
    use super::*;

    fn word(id: usize, text: &str, start_ms: u64, end_ms: u64) -> SpeechWord {
        SpeechWord {
            id,
            text: text.to_string(),
            start_ms,
            end_ms,
        }
    }

    #[test]
    fn detects_phrase_and_single_fillers_with_pauses() {
        let words = vec![
            word(0, "今天", 0, 300),
            word(1, "嗯", 500, 700),
            word(2, "我们", 950, 1150),
            word(3, "呃", 1400, 1520),
            word(4, "那", 1560, 1660),
            word(5, "个", 1680, 1780),
            word(6, "然后", 2050, 2250),
            word(7, "you", 2500, 2650),
            word(8, "know", 2680, 2850),
            word(9, "start", 3100, 3400),
        ];
        let fillers = detect_fillers(&words);
        assert!(fillers
            .iter()
            .any(|f| f.text == "嗯" && f.reason.as_deref() == Some("filler")));
        assert!(fillers
            .iter()
            .any(|f| f.text == "呃那个" && f.word_id == 3 && f.end_word_id == Some(5)));
        assert!(fillers
            .iter()
            .any(|f| f.text == "you know" && f.end_word_id == Some(8)));
    }

    #[test]
    fn detects_stutters_and_ignores_fluent_cjk_reduplication() {
        let words = vec![
            word(0, "谢谢", 0, 300),
            word(1, "看", 320, 440),
            word(2, "看", 450, 560), // 无停顿叠词，不应误报
            word(3, "the", 700, 820),
            word(4, "the", 860, 980), // 英文连词结巴
            word(5, "我", 1200, 1320),
            word(6, "我", 1500, 1620), // 中文带停顿结巴
        ];
        let reps = detect_repeats(&words);
        assert!(!reps.iter().any(|r| r.first_from == 1));
        assert!(reps
            .iter()
            .any(|r| r.preview == "the" && r.kind.as_deref() == Some("stutter")));
        assert!(reps
            .iter()
            .any(|r| r.preview == "我" && r.kind.as_deref() == Some("stutter")));
    }

    #[test]
    fn detects_exact_repeat_and_pause_backed_retake() {
        let words = vec![
            word(0, "今天", 0, 200),
            word(1, "我们", 210, 400),
            word(2, "先", 410, 500),
            word(3, "讲", 510, 620),
            // 停顿后模糊重录（跳过「先」字）
            word(4, "今天", 1000, 1200),
            word(5, "我们", 1210, 1400),
            word(6, "直接", 1410, 1600),
            word(7, "讲", 1610, 1720),
        ];
        let reps = detect_repeats(&words);
        assert_eq!(reps.len(), 1);
        assert_eq!(reps[0].first_from, 0);
        assert_eq!(reps[0].first_to, 3);
        assert_eq!(reps[0].kind.as_deref(), Some("retake"));
    }
}
