use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

use crate::job_manager;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::deps_manager::{
    hidden_command, load_deps_config, resolve_ffmpeg, resolve_whisper_cli,
    resolve_whisper_model_path,
};
use crate::error::{AppError, AppResult};
use crate::models::{
    CloudApiConfig, ProgressEvent, SlideAlignmentResult, SubtitleItem, TranscribeRequest,
    TranscribeResult,
};

/**
 * 语音识别（whisper.cpp）与 PPT 长音频翻页自动对齐引擎
 * 1. 使用 FFmpeg 将任意音频转为 16kHz 单声道 WAV，调用 whisper-cli 生成带时间戳的中英字幕。
 * 2. 提供纯本地零大模型负担的“中英 2-gram + TF-IDF + 单调动态规划（DP）”翻页点估算算法。
 * 3. 可选支持云端 API（Gemini / OpenAI 兼容接口）做语义对齐增强，未配置或失败时平滑回退本地算法。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

/// 使用 FFmpeg 将音频片段转码为 Whisper 所需的 16kHz 单声道 PCM WAV
fn convert_audio_to_wav16k(
    audio_path: &Path,
    out_wav: &Path,
    trim_in_ms: u64,
    trim_out_ms: u64,
) -> AppResult<()> {
    let ffmpeg = resolve_ffmpeg()?;
    let mut args: Vec<String> = vec!["-y".into(), "-hide_banner".into(), "-loglevel".into(), "error".into()];

    if trim_in_ms > 0 {
        args.push("-ss".into());
        args.push(format!("{:.3}", trim_in_ms as f64 / 1000.0));
    }
    args.push("-i".into());
    args.push(audio_path.to_string_lossy().to_string());
    if trim_out_ms > trim_in_ms {
        let dur_s = (trim_out_ms - trim_in_ms) as f64 / 1000.0;
        args.push("-t".into());
        args.push(format!("{dur_s:.3}"));
    }

    args.extend([
        "-ar".into(),
        "16000".into(),
        "-ac".into(),
        "1".into(),
        "-c:a".into(),
        "pcm_s16le".into(),
        out_wav.to_string_lossy().to_string(),
    ]);

    let output = hidden_command(ffmpeg).args(&args).output()?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Audio(format!("转码 16kHz WAV 失败：{err}")));
    }
    Ok(())
}

/// 从 PPT 全部页面文字提取简洁的 initial_prompt，帮助 Whisper 准确拼写中英专业术语
fn build_whisper_prompt(slide_texts: &[String]) -> Option<String> {
    let mut combined = String::new();
    for text in slide_texts {
        let clean: String = text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if clean.is_empty() {
            continue;
        }
        if combined.chars().count() >= 180 {
            break;
        }
        if !combined.is_empty() {
            combined.push_str("，");
        }
        let snippet: String = clean.chars().take(48).collect();
        combined.push_str(&snippet);
    }
    if combined.is_empty() {
        None
    } else {
        Some(combined)
    }
}

/// 从 whisper-cli `-pp` 输出行中提取识别进度百分比（0..=100）
fn parse_whisper_progress_percent(line: &str) -> Option<f32> {
    let idx = line.find("progress =")?;
    let rest = line[idx + 10..].trim();
    let num_str: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    let val = num_str.parse::<f32>().ok()?;
    Some(val.clamp(0.0, 100.0))
}

/// 解析 whisper.cpp `-oj` 输出的 JSON 时间戳（兼容 offset 与 timestamps 字段）
fn parse_whisper_json(
    json_path: &Path,
    start_offset_ms: u64,
    font_size: u32,
    color: &str,
    bg_opacity: f32,
) -> AppResult<Vec<SubtitleItem>> {
    let raw = fs::read_to_string(json_path)?;
    let parsed: Value = serde_json::from_str(&raw)?;
    let segments = parsed["transcription"]
        .as_array()
        .ok_or_else(|| AppError::Audio("whisper.cpp 输出 JSON 缺少 transcription 数组".to_string()))?;

    let mut items = Vec::new();
    for seg in segments {
        let text = seg["text"]
            .as_str()
            .unwrap_or("")
            .replace(['\r', '\n'], " ")
            .trim()
            .to_string();
        if text.is_empty() {
            continue;
        }

        let from_ms = seg["offsets"]["from"]
            .as_u64()
            .unwrap_or(0);
        let to_ms = seg["offsets"]["to"]
            .as_u64()
            .unwrap_or(from_ms + 1000)
            .max(from_ms + 250);

        items.push(SubtitleItem {
            id: format!("sub_{}", &Uuid::new_v4().to_string()[..8]),
            start_ms: start_offset_ms + from_ms,
            end_ms: start_offset_ms + to_ms,
            text,
            secondary_text: None,
            font_size,
            color: color.to_string(),
            background_opacity: bg_opacity.clamp(0.0, 1.0),
            style_preset: None,
            highlight_color: None,
        });
    }

    Ok(items)
}

/// 执行中英混合词元化：提取英文词（小写）+ 中文字符 2-gram 与单字
fn tokenize_bilingual(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut ascii_word = String::new();
    let mut cjk_buf: Vec<char> = Vec::new();

    let flush_ascii = |w: &mut String, out: &mut Vec<String>| {
        if w.len() >= 2 {
            out.push(w.to_ascii_lowercase());
        }
        w.clear();
    };

    let flush_cjk = |buf: &mut Vec<char>, out: &mut Vec<String>| {
        if buf.len() == 1 {
            out.push(buf[0].to_string());
        } else {
            for win in buf.windows(2) {
                let mut s = String::with_capacity(8);
                s.push(win[0]);
                s.push(win[1]);
                out.push(s);
            }
            for &ch in buf.iter() {
                out.push(ch.to_string());
            }
        }
        buf.clear();
    };

    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            flush_cjk(&mut cjk_buf, &mut tokens);
            ascii_word.push(ch);
        } else if ('\u{4E00}'..='\u{9FFF}').contains(&ch) {
            flush_ascii(&mut ascii_word, &mut tokens);
            cjk_buf.push(ch);
        } else {
            flush_ascii(&mut ascii_word, &mut tokens);
            flush_cjk(&mut cjk_buf, &mut tokens);
        }
    }
    flush_ascii(&mut ascii_word, &mut tokens);
    flush_cjk(&mut cjk_buf, &mut tokens);

    // 过滤极高频中英文停用词，减少噪声
    let stop: HashSet<&str> = [
        "the", "and", "for", "that", "this", "with", "from", "are", "was", "have", "you", "not",
        "的", "了", "是", "在", "和", "我", "有", "我们", "可以", "这个", "一个", "就是", "什么",
    ]
    .into_iter()
    .collect();

    tokens
        .into_iter()
        .filter(|t| !stop.contains(t.as_str()))
        .collect()
}

/// 纯本地中英双语单调动态规划（DP）翻页点对齐算法
/// 输入：按时间排序的字幕条目 + 按顺序排列的 PPT 每页文字
/// 输出：每页 PPT 在音频内的起始时间与停留时长建议
pub fn align_slides_local_dp(
    subtitles: &[SubtitleItem],
    slide_texts: &[String],
    start_offset_ms: u64,
    total_audio_ms: u64,
) -> Vec<SlideAlignmentResult> {
    let n_slides = slide_texts.len();
    let n_segs = subtitles.len();
    if n_slides == 0 || total_audio_ms == 0 {
        return Vec::new();
    }

    // 如果只有 1 页，或字幕条数少于页数，则按总时长均匀分配
    if n_slides == 1 || n_segs < n_slides {
        let per = (total_audio_ms / n_slides as u64).max(500);
        let mut cursor = 0u64;
        return (0..n_slides)
            .map(|i| {
                let dur = if i + 1 == n_slides {
                    total_audio_ms.saturating_sub(cursor).max(500)
                } else {
                    per
                };
                let item = SlideAlignmentResult {
                    slide_index: i,
                    start_ms: cursor,
                    duration_ms: dur,
                    confidence: if n_slides == 1 { 1.0 } else { 0.35 },
                };
                cursor += dur;
                item
            })
            .collect();
    }

    // 1. 为每页 PPT 构建加权词频向量（TF-IDF）
    let slide_tokens: Vec<Vec<String>> = slide_texts.iter().map(|t| tokenize_bilingual(t)).collect();
    let mut df: HashMap<String, usize> = HashMap::new();
    for toks in &slide_tokens {
        let uniq: HashSet<&String> = toks.iter().collect();
        for tok in uniq {
            *df.entry(tok.clone()).or_insert(0) += 1;
        }
    }

    let idf = |tok: &str| -> f64 {
        let doc_f = *df.get(tok).unwrap_or(&0) as f64;
        ((n_slides as f64 + 1.0) / (doc_f + 1.0)).ln() + 1.0
    };

    let slide_weights: Vec<HashMap<String, f64>> = slide_tokens
        .iter()
        .map(|toks| {
            let mut map = HashMap::new();
            for tok in toks {
                // 英文词和中文 2-gram 权重高于中文单字
                let base_w = if tok.chars().count() >= 2 { 1.5 } else { 0.45 };
                *map.entry(tok.clone()).or_insert(0.0) += base_w * idf(tok);
            }
            map
        })
        .collect();

    // 2. 计算相似度得分矩阵 score[slide][seg]
    let mut score = vec![vec![0.0f64; n_segs]; n_slides];
    for (i, sw) in slide_weights.iter().enumerate() {
        let denom: f64 = sw.values().map(|v| v * v).sum::<f64>().sqrt().max(1.0);
        for (j, sub) in subtitles.iter().enumerate() {
            let toks = tokenize_bilingual(&sub.text);
            let mut dot = 0.0f64;
            for tok in toks {
                if let Some(&w) = sw.get(&tok) {
                    dot += w;
                }
            }
            score[i][j] = dot / denom;
        }
    }

    // 3. 构建前缀和以便 O(1) 计算区间 [l, r) 对第 i 页的匹配总分
    let mut prefix = vec![vec![0.0f64; n_segs + 1]; n_slides];
    for i in 0..n_slides {
        for j in 0..n_segs {
            prefix[i][j + 1] = prefix[i][j] + score[i][j];
        }
    }

    let expected_len = n_segs as f64 / n_slides as f64;
    let neg_inf = f64::NEG_INFINITY;
    let mut dp = vec![vec![neg_inf; n_segs + 1]; n_slides + 1];
    let mut parent = vec![vec![0usize; n_segs + 1]; n_slides + 1];
    dp[0][0] = 0.0;

    // 4. 单调 DP 求解最优划分点（每页至少分配 1 条字幕）
    for i in 1..=n_slides {
        let min_end = i;
        let max_end = n_segs - (n_slides - i);
        for end in min_end..=max_end {
            let min_start = i - 1;
            let max_start = end - 1;
            for start in min_start..=max_start {
                if dp[i - 1][start] == neg_inf {
                    continue;
                }
                let match_gain = prefix[i - 1][end] - prefix[i - 1][start];
                // 轻微长度偏离正则项：防止纯图片页/文字极少页被压缩到仅剩一句话
                let span_len = (end - start) as f64;
                let reg_penalty = ((span_len - expected_len) / expected_len.max(1.0)).powi(2) * 0.18;
                let cand = dp[i - 1][start] + match_gain - reg_penalty;
                if cand > dp[i][end] {
                    dp[i][end] = cand;
                    parent[i][end] = start;
                }
            }
        }
    }

    // 5. 回溯得到每一页起始字幕索引
    let mut boundaries = vec![0usize; n_slides + 1];
    boundaries[n_slides] = n_segs;
    for i in (1..=n_slides).rev() {
        boundaries[i - 1] = parent[i][boundaries[i]];
    }

    let mut results = Vec::with_capacity(n_slides);
    for i in 0..n_slides {
        let seg_start = boundaries[i];
        let seg_end = boundaries[i + 1];
        let start_ms = if i == 0 {
            0
        } else {
            subtitles[seg_start].start_ms.saturating_sub(start_offset_ms)
        };
        let end_ms = if i + 1 == n_slides {
            total_audio_ms
        } else {
            subtitles[seg_end].start_ms.saturating_sub(start_offset_ms)
        };
        let dur = end_ms.saturating_sub(start_ms).max(500);
        let raw_gain = prefix[i][seg_end] - prefix[i][seg_start];
        let confidence = (raw_gain / (raw_gain + 1.2)).clamp(0.25, 0.96) as f32;
        results.push(SlideAlignmentResult {
            slide_index: i,
            start_ms,
            duration_ms: dur,
            confidence,
        });
    }

    results
}

/// 构造 Google Cloud Vertex AI 或 Gemini AI Studio 的 generateContent 请求地址
#[cfg(test)]
fn build_google_generate_url(cfg: &CloudApiConfig) -> String {
    build_google_generate_url_with_project(cfg, None)
}

/// 构造 Google Cloud 请求地址（支持用 OAuth 推导出的默认 project_id 兜底）
fn build_google_generate_url_with_project(
    cfg: &CloudApiConfig,
    fallback_project: Option<&str>,
) -> String {
    let model = if cfg.model.trim().is_empty() {
        "gemini-2.5-flash"
    } else {
        cfg.model.trim()
    };

    if cfg.provider == "google-cloud-vertex" {
        let project = if !cfg.gcp_project_id.trim().is_empty() {
            cfg.gcp_project_id.trim()
        } else {
            fallback_project.unwrap_or("").trim()
        };
        let location = if cfg.gcp_location.trim().is_empty() {
            "global"
        } else {
            cfg.gcp_location.trim()
        };
        let host = if !cfg.base_url.trim().is_empty() {
            cfg.base_url.trim().trim_end_matches('/').to_string()
        } else if location == "global" || project.is_empty() {
            "https://aiplatform.googleapis.com".to_string()
        } else {
            format!("https://{location}-aiplatform.googleapis.com")
        };

        if project.is_empty() {
            // Google Cloud Vertex AI Express Mode（仅需 API Key）
            format!("{host}/v1/publishers/google/models/{model}:generateContent")
        } else {
            format!(
                "{host}/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:generateContent"
            )
        }
    } else {
        // 标准 Google AI Studio Gemini API
        let base = if cfg.base_url.trim().is_empty() {
            "https://generativelanguage.googleapis.com"
        } else {
            cfg.base_url.trim().trim_end_matches('/')
        };
        format!("{base}/v1beta/models/{model}:generateContent")
    }
}

/// 统一调用云端大模型文本生成接口（支持 API Key / gcloud ADC / Service Account JSON / Bearer Token）
pub async fn call_cloud_text(cfg: &CloudApiConfig, prompt: &str, max_secs: u64) -> AppResult<String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(max_secs))
        .build()?;

    let use_oauth = cfg.auth_mode != "api-key" && !cfg.auth_mode.trim().is_empty();

    if cfg.provider == "gemini" || cfg.provider == "google-cloud-vertex" {
        let body = json!({
            "contents": [{ "role": "user", "parts": [{ "text": prompt }] }],
            "generationConfig": { "temperature": 0.1 }
        });

        let (url, req_builder) = if use_oauth {
            let (token, detected_project) = crate::gcp_auth::resolve_oauth_bearer_token(cfg).await?;
            let url = build_google_generate_url_with_project(cfg, detected_project.as_deref());
            if cfg.provider == "google-cloud-vertex"
                && cfg.gcp_project_id.trim().is_empty()
                && detected_project.is_none()
            {
                return Err(AppError::InvalidInput(
                    "使用 OAuth 调用 Google Cloud Vertex AI 时必须填写 GCP Project ID（或确保 gcloud 默认项目 / Service Account JSON 中包含 project_id）。".to_string(),
                ));
            }
            let builder = client.post(&url).bearer_auth(token);
            (url, builder)
        } else {
            let api_key = cfg.api_key.trim();
            if api_key.is_empty() {
                return Err(AppError::Dependency("尚未填写云端 API Key".to_string()));
            }
            let fallback_proj = crate::gcp_auth::read_service_account_project_id(&cfg.service_account_path);
            let url = build_google_generate_url_with_project(cfg, fallback_proj.as_deref());
            let builder = client.post(&url).header("x-goog-api-key", api_key);
            (url, builder)
        };

        let resp = req_builder.json(&body).send().await?;

        let status = resp.status();
        let text_body = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let hint = if cfg.provider == "google-cloud-vertex"
                && !use_oauth
                && (text_body.contains("OAuth") || status.as_u16() == 401)
            {
                "（提示：标准 Vertex AI / Agent Platform API 需要 OAuth 2.0，请将上方「鉴权方式」切换为 gcloud ADC 或 Service Account JSON）"
            } else {
                ""
            };
            return Err(AppError::InvalidInput(format!(
                "Google API 请求失败 (HTTP {status}, {url})：{text_body}{hint}"
            )));
        }

        let parsed: Value = serde_json::from_str(&text_body)?;
        return Ok(extract_google_reply_text(&parsed));
    }

    // OpenAI 兼容协议（含 DeepSeek / SiliconFlow / Vertex OpenAI 网关等）
    let secret = if use_oauth {
        crate::gcp_auth::resolve_oauth_bearer_token(cfg).await?.0
    } else {
        let key = cfg.api_key.trim();
        if key.is_empty() {
            return Err(AppError::Dependency("尚未填写云端 API Key".to_string()));
        }
        key.to_string()
    };

    let base = if cfg.base_url.trim().is_empty() {
        "https://api.openai.com/v1"
    } else {
        cfg.base_url.trim().trim_end_matches('/')
    };
    let model = if cfg.model.trim().is_empty() {
        "gpt-4o-mini"
    } else {
        cfg.model.trim()
    };
    let url = format!("{base}/chat/completions");
    let body = json!({
        "model": model,
        "temperature": 0.1,
        "messages": [{ "role": "user", "content": prompt }]
    });
    let resp = client
        .post(url)
        .bearer_auth(secret)
        .json(&body)
        .send()
        .await?;
    let status = resp.status();
    let text_body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::InvalidInput(format!(
            "云端 API 请求失败 (HTTP {status})：{text_body}"
        )));
    }
    let parsed: Value = serde_json::from_str(&text_body)?;
    Ok(parsed["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("")
        .to_string())
}

/// 提取 Google generateContent 响应文本，自动跳过思考模型（reasoning: true）的 thought 块
fn extract_google_reply_text(parsed: &Value) -> String {
    let Some(parts) = parsed["candidates"][0]["content"]["parts"].as_array() else {
        return String::new();
    };
    let mut non_thought = Vec::new();
    let mut all_text = Vec::new();
    for part in parts {
        let Some(t) = part["text"].as_str() else {
            continue;
        };
        all_text.push(t);
        let is_thought = part["thought"].as_bool().unwrap_or(false);
        if !is_thought {
            non_thought.push(t);
        }
    }
    if !non_thought.is_empty() {
        non_thought.join("")
    } else {
        all_text.join("")
    }
}

/// 测试用户配置的云端 API Key 是否可正常连通
pub async fn test_cloud_api_connection(cfg: CloudApiConfig) -> AppResult<String> {
    let reply = call_cloud_text(&cfg, "只回复 OK 两个字母。", 25).await?;
    let clean = reply.trim().replace('\n', " ");
    Ok(format!("连接成功！模型响应：{clean}"))
}

/// 通过可选云端 API（Google Cloud Vertex AI / Gemini / OpenAI 兼容格式）请求语义翻页起始字幕下标
async fn align_slides_cloud(
    cfg: &CloudApiConfig,
    subtitles: &[SubtitleItem],
    slide_texts: &[String],
    start_offset_ms: u64,
    total_audio_ms: u64,
) -> AppResult<Vec<SlideAlignmentResult>> {
    if !crate::gcp_auth::has_cloud_credentials(cfg) {
        return Err(AppError::Dependency("尚未配置云端鉴权凭据".to_string()));
    }
    let n_slides = slide_texts.len();
    let n_segs = subtitles.len();
    if n_slides <= 1 || n_segs < n_slides {
        return Ok(align_slides_local_dp(
            subtitles,
            slide_texts,
            start_offset_ms,
            total_audio_ms,
        ));
    }

    let mut prompt = String::from(
        "你是视频剪辑助手。下面是按时间顺序识别的语音字幕列表（下标从 0 开始）以及 PPT 各页文字摘要。\n\
         请判断每一页 PPT 应该从哪一条字幕开始切入（必须单调递增，第 0 页固定从 0 开始）。\n\
         只返回纯 JSON 数组，格式为整数下标数组，例如 [0, 5, 12, 19]，数组长度必须严格等于 PPT 页数，不要输出任何额外说明。\n\n\
         【PPT 页面】\n",
    );
    for (i, t) in slide_texts.iter().enumerate() {
        let short: String = t.replace('\n', " ").chars().take(120).collect();
        prompt.push_str(&format!("P{i}: {short}\n"));
    }
    prompt.push_str("\n【语音字幕】\n");
    for (j, s) in subtitles.iter().enumerate() {
        let rel_s = s.start_ms.saturating_sub(start_offset_ms) as f64 / 1000.0;
        let short: String = s.text.chars().take(80).collect();
        prompt.push_str(&format!("[{j}] ({rel_s:.1}s) {short}\n"));
    }

    let reply_text = call_cloud_text(cfg, &prompt, 60).await?;

    // 从回复中提取 JSON 数组（兼容 Markdown 代码块包裹）
    let start_idx = reply_text.find('[').ok_or_else(|| {
        AppError::InvalidInput("云端模型返回内容中未找到 JSON 数组".to_string())
    })?;
    let end_idx = reply_text.rfind(']').ok_or_else(|| {
        AppError::InvalidInput("云端模型返回内容 JSON 不完整".to_string())
    })?;
    let indices: Vec<usize> = serde_json::from_str(&reply_text[start_idx..=end_idx])?;
    if indices.len() != n_slides {
        return Err(AppError::InvalidInput(format!(
            "云端返回下标数量（{}）与 PPT 页数（{}）不一致",
            indices.len(),
            n_slides
        )));
    }

    // 规范化下标单调递增
    let mut fixed = indices;
    fixed[0] = 0;
    for i in 1..n_slides {
        let min_v = fixed[i - 1] + 1;
        let max_v = n_segs.saturating_sub(n_slides - i);
        fixed[i] = fixed[i].clamp(min_v.min(n_segs - 1), max_v.max(min_v.min(n_segs - 1)));
    }

    let mut out = Vec::with_capacity(n_slides);
    for i in 0..n_slides {
        let start_ms = if i == 0 {
            0
        } else {
            subtitles[fixed[i]].start_ms.saturating_sub(start_offset_ms)
        };
        let end_ms = if i + 1 == n_slides {
            total_audio_ms
        } else {
            subtitles[fixed[i + 1]].start_ms.saturating_sub(start_offset_ms)
        };
        out.push(SlideAlignmentResult {
            slide_index: i,
            start_ms,
            duration_ms: end_ms.saturating_sub(start_ms).max(500),
            confidence: 0.9,
        });
    }

    Ok(out)
}

/// 完整执行：音频转 16k WAV -> whisper.cpp 识别字幕 -> 自动计算 PPT 翻页点
pub async fn transcribe_and_align(
    app: AppHandle,
    req: TranscribeRequest,
) -> AppResult<TranscribeResult> {
    let emit = |pct: f32, msg: &str, done: bool| {
        let _ = app.emit(
            "asr-progress",
            ProgressEvent {
                task: "asr".to_string(),
                percent: pct,
                message: msg.to_string(),
                done,
            },
        );
    };

    let cli = resolve_whisper_cli().ok_or_else(|| {
        AppError::Dependency(
            "未检测到 whisper-cli.exe。请在右上角「引擎设置 -> 离线语音」中一键下载或手动指定路径。"
                .to_string(),
        )
    })?;
    let model = resolve_whisper_model_path(req.model_id.as_deref()).ok_or_else(|| {
        AppError::Dependency(
            "尚未下载 Whisper 语音模型。请在「引擎设置 -> 离线语音」中下载 Large V3 Turbo 或 Small 模型。"
                .to_string(),
        )
    })?;
    let audio_path = Path::new(&req.audio_path).to_path_buf();
    if !audio_path.is_file() {
        return Err(AppError::InvalidInput(format!(
            "音频文件不存在：{}",
            req.audio_path
        )));
    }

    emit(10.0, "正在将音频预处理为 16kHz 标准格式...", false);

    let temp_dir = tempfile::tempdir()
        .map_err(|e| AppError::Audio(format!("创建临时目录失败：{e}")))?;
    let wav_path = temp_dir.path().join("input_16k.wav");
    let out_prefix = temp_dir.path().join("result");
    let json_path = temp_dir.path().join("result.json");

    let wav_clone = wav_path.clone();
    let audio_clone = audio_path.clone();
    let trim_in = req.trim_in_ms;
    let trim_out = req.trim_out_ms;
    tokio::task::spawn_blocking(move || convert_audio_to_wav16k(&audio_clone, &wav_clone, trim_in, trim_out))
        .await
        .map_err(|e| AppError::Audio(format!("音频预处理线程异常：{e}")))??;

    let model_name = model
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("whisper-model")
        .to_string();
    emit(20.0, &format!("正在加载 {model_name}（首次加载模型约需 5~15 秒）..."), false);

    let prompt = build_whisper_prompt(&req.slide_texts);
    // 在 4 核 8 线程等低压 CPU 上使用 4~6 个线程（避免超线程争抢造成反减速）
    let threads = std::thread::available_parallelism()
        .map(|n| (n.get() / 2).max(2).min(6))
        .unwrap_or(4);
    let lang = if req.language.trim().is_empty() {
        "auto".to_string()
    } else {
        req.language.trim().to_string()
    };

    let cli_clone = cli.clone();
    let model_clone = model.clone();
    let wav_clone2 = wav_path.clone();
    let out_prefix_clone = out_prefix.clone();
    let json_clone = json_path.clone();
    let start_offset = req.start_offset_ms;
    let font_size = req.subtitle_font_size;
    let color = req.subtitle_color.clone();
    let bg_opacity = req.subtitle_bg_opacity;
    let app_for_asr = app.clone();
    let model_name_for_asr = model_name.clone();

    // 注册任务取消标记（whisper 长任务可通过前端「取消」按钮终止）
    let job_id = req.job_id.clone().unwrap_or_default();
    job_manager::register(&job_id);
    if job_manager::is_cancelled(&job_id) {
        job_manager::finish(&job_id);
        return Err(AppError::Audio("识别任务已取消".to_string()));
    }

    let job_in_task = job_id.clone();
    let whisper_joined = tokio::task::spawn_blocking(move || -> AppResult<Vec<SubtitleItem>> {
        use std::io::{BufRead, BufReader};
        use std::process::Stdio;

        let mut cmd = hidden_command(&cli_clone);
        cmd.args([
            "-m",
            &model_clone.to_string_lossy(),
            "-f",
            &wav_clone2.to_string_lossy(),
            "-l",
            &lang,
            "-t",
            &threads.to_string(),
            "-oj",
            "-of",
            &out_prefix_clone.to_string_lossy(),
            "-pp",
        ]);
        if let Some(p) = &prompt {
            cmd.args(["--prompt", p]);
        }
        // 确保运行目录设为 whisper-cli 所在目录，方便 Windows 正确加载同目录 DLL
        if let Some(parent) = cli_clone.parent() {
            cmd.current_dir(parent);
        }
        cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());

        let mut child = cmd.spawn()?;
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        // 子进程放进共享互斥体：等待循环每 150ms 尝试 try_wait 并检查取消标记，
        // 不在 wait() 期间长期持锁，保证「取消」能随时 kill 掉 whisper
        let child_arc = Arc::new(Mutex::new(child));

        // 实时解析 stderr 进度行（同时兼容 \r 与 \n 分隔），动态推送 22% -> 86% 进度事件
        let app_err = app_for_asr.clone();
        let mname_err = model_name_for_asr.clone();
        let err_handle = std::thread::spawn(move || -> String {
            use std::io::Read;
            let mut tail = String::new();
            if let Some(mut err_pipe) = stderr {
                let mut chunk = [0u8; 512];
                let mut line_buf: Vec<u8> = Vec::with_capacity(256);
                let mut last_pct: f32 = -1.0;

                let mut process_line = |raw: &[u8]| {
                    let line = String::from_utf8_lossy(raw);
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        return;
                    }
                    if let Some(pct) = parse_whisper_progress_percent(trimmed) {
                        if (pct - last_pct).abs() >= 1.0 {
                            last_pct = pct;
                            let mapped = 22.0 + (pct / 100.0) * 64.0;
                            let _ = app_err.emit(
                                "asr-progress",
                                ProgressEvent {
                                    task: "asr".to_string(),
                                    percent: mapped,
                                    message: format!("正在离线识别（{mname_err}）：{pct:.0}%"),
                                    done: false,
                                },
                            );
                        }
                    }
                    if tail.len() < 4096 {
                        tail.push_str(trimmed);
                        tail.push('\n');
                    } else {
                        let cut = tail.len().saturating_sub(2048);
                        tail = tail[cut..].to_string();
                        tail.push_str(trimmed);
                        tail.push('\n');
                    }
                };

                while let Ok(n) = err_pipe.read(&mut chunk) {
                    if n == 0 {
                        break;
                    }
                    for &b in &chunk[..n] {
                        if b == b'\n' || b == b'\r' {
                            if !line_buf.is_empty() {
                                process_line(&line_buf);
                                line_buf.clear();
                            }
                        } else {
                            line_buf.push(b);
                        }
                    }
                }
                if !line_buf.is_empty() {
                    process_line(&line_buf);
                }
            }
            tail
        });

        // 实时读取 stdout 最新识别出的字幕片段，让用户直观看到识别正在推进
        let app_out = app_for_asr.clone();
        let out_handle = std::thread::spawn(move || {
            if let Some(out_pipe) = stdout {
                let reader = BufReader::new(out_pipe);
                for line in reader.lines().map_while(Result::ok) {
                    let trimmed = line.trim();
                    if let Some(pos) = trimmed.find(']') {
                        let preview = trimmed[pos + 1..].trim();
                        if !preview.is_empty() {
                            let short: String = preview.chars().take(36).collect();
                            let _ = app_out.emit(
                                "asr-progress",
                                ProgressEvent {
                                    task: "asr".to_string(),
                                    percent: 0.0, // 前端可忽略 0 或仅更新最新识别文本
                                    message: format!("已识别：{short}"),
                                    done: false,
                                },
                            );
                        }
                    }
                }
            }
        });

        // 轮询等待子进程结束，同时响应取消信号（避免 wait() 长期持锁导致取消失效）
        let mut cancelled = false;
        let status = loop {
            let maybe_status = { child_arc.lock().unwrap().try_wait()? };
            if let Some(st) = maybe_status {
                break Some(st);
            }
            if job_manager::is_cancelled(&job_in_task) {
                if let Ok(mut guard) = child_arc.lock() {
                    let _ = guard.kill();
                }
                cancelled = true;
                let _ = child_arc.lock().unwrap().wait();
                break None;
            }
            std::thread::sleep(std::time::Duration::from_millis(150));
        };
        let stderr_tail = err_handle.join().unwrap_or_default();
        let _ = out_handle.join();

        if cancelled || job_manager::is_cancelled(&job_in_task) {
            return Err(AppError::Audio("识别任务已取消".to_string()));
        }
        let status = status
            .ok_or_else(|| AppError::Audio("whisper.cpp 进程异常退出（未获取到退出状态）".to_string()))?;

        if !status.success() {
            return Err(AppError::Audio(format!(
                "whisper.cpp 识别失败（退出码 {:?}）：{}",
                status.code(),
                stderr_tail.trim()
            )));
        }

        parse_whisper_json(&json_clone, start_offset, font_size, &color, bg_opacity)
    })
    .await;

    // 任务结束（成功/失败/取消）后注销取消标记
    job_manager::finish(&job_id);
    let mut subtitles = whisper_joined.map_err(|e| AppError::Audio(format!("识别线程异常：{e}")))??;

    // 修复：音频片段设置了倍速时，whisper 输出的原始时间需按倍速换算到时间轴，
    // 否则字幕与翻页点整体偏移（倍速 > 1 时字幕晚出现，< 1 时提前）
    let speed = if req.speed > 0.01 {
        req.speed.clamp(0.25, 4.0)
    } else {
        1.0
    };
    if (speed - 1.0).abs() > 0.001 {
        let inv = 1.0 / speed as f64;
        for sub in &mut subtitles {
            let rel_start = (sub.start_ms.saturating_sub(start_offset)) as f64 * inv;
            let rel_end = (sub.end_ms.saturating_sub(start_offset)) as f64 * inv;
            sub.start_ms = start_offset + rel_start.round() as u64;
            sub.end_ms = start_offset + rel_end.round() as u64;
            if sub.end_ms <= sub.start_ms {
                sub.end_ms = sub.start_ms + 250;
            }
        }
    }

    // 推断整段音频持续时长（以最后一个字幕结束或 trim 参数为准）
    let inferred_total_ms = if req.trim_out_ms > req.trim_in_ms {
        req.trim_out_ms - req.trim_in_ms
    } else {
        subtitles
            .last()
            .map(|s| s.end_ms.saturating_sub(req.start_offset_ms))
            .unwrap_or(0)
    };

    let mut alignments = Vec::new();
    let mut align_engine = "none".to_string();

    if req.compute_alignment && !req.slide_texts.is_empty() {
        let deps_cfg = load_deps_config();
        if req.align_mode == "cloud" && deps_cfg.cloud_api.enabled {
            emit(88.0, "正在调用云端 API 进行 PPT 翻页语义对齐...", false);
            match align_slides_cloud(
                &deps_cfg.cloud_api,
                &subtitles,
                &req.slide_texts,
                req.start_offset_ms,
                inferred_total_ms,
            )
            .await
            {
                Ok(res) => {
                    alignments = res;
                    align_engine = format!("cloud:{}", deps_cfg.cloud_api.provider);
                }
                Err(err) => {
                    emit(
                        92.0,
                        &format!("云端对齐失败（{err}），自动回退到本地算法..."),
                        false,
                    );
                    alignments = align_slides_local_dp(
                        &subtitles,
                        &req.slide_texts,
                        req.start_offset_ms,
                        inferred_total_ms,
                    );
                    align_engine = "local-dp-fallback".to_string();
                }
            }
        } else {
            emit(90.0, "正在使用本地中英双语 DP 算法计算翻页时间点...", false);
            alignments = align_slides_local_dp(
                &subtitles,
                &req.slide_texts,
                req.start_offset_ms,
                inferred_total_ms,
            );
            align_engine = "local-dp".to_string();
        }
    }

    emit(
        100.0,
        &format!("识别完成！共生成 {} 条字幕。", subtitles.len()),
        true,
    );

    Ok(TranscribeResult {
        subtitles,
        alignments,
        used_engine: format!("whisper.cpp:{model_name}"),
        align_engine,
    })
}

fn parse_srt_timestamp_ms(raw: &str) -> Option<u64> {
    let clean = raw.trim().replace(',', ".");
    let parts: Vec<&str> = clean.split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let h: u64 = parts[0].trim().parse().ok()?;
    let m: u64 = parts[1].trim().parse().ok()?;
    let sec_parts: Vec<&str> = parts[2].split('.').collect();
    let s: u64 = sec_parts[0].trim().parse().ok()?;
    let ms: u64 = if sec_parts.len() > 1 {
        let ms_str = format!("{:0<3}", sec_parts[1].trim());
        ms_str[..3].parse().unwrap_or(0)
    } else {
        0
    };
    Some(((h * 3600 + m * 60 + s) * 1000) + ms)
}

fn format_srt_timestamp_ms(ms: u64) -> String {
    let millis = ms % 1000;
    let total_s = ms / 1000;
    let s = total_s % 60;
    let total_m = total_s / 60;
    let m = total_m % 60;
    let h = total_m / 60;
    format!("{h:02}:{m:02}:{s:02},{millis:03}")
}

/// 将原始字节解码为字符串：优先 UTF-8，失败后回退 GBK（兼容旧版中文 Windows 字幕文件）
fn decode_srt_bytes(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => {
            let (cow, _, _) = encoding_rs::GBK.decode(bytes);
            cow.into_owned()
        }
    }
}

/// 解析单个 SRT 时间块（已按空行切块并去除空行）
fn parse_srt_block(lines: &[&str]) -> Option<SubtitleItem> {
    let t_idx = lines.iter().position(|l| l.contains("-->"))?;
    let mut range_parts = lines[t_idx].split("-->");
    let start_ms = range_parts.next().and_then(parse_srt_timestamp_ms)?;
    let end_ms = range_parts.next().and_then(parse_srt_timestamp_ms)?;
    let text_lines = &lines[t_idx + 1..];
    if text_lines.is_empty() {
        return None;
    }
    let primary = text_lines[0].to_string();
    let secondary = if text_lines.len() >= 2 {
        Some(text_lines[1..].join(" "))
    } else {
        None
    };
    Some(SubtitleItem {
        id: format!("sub_{}", &Uuid::new_v4().to_string()[..8]),
        start_ms,
        end_ms: end_ms.max(start_ms + 250),
        text: primary,
        secondary_text: secondary,
        font_size: 42,
        color: "#ffffff".to_string(),
        background_opacity: 0.65,
        style_preset: None,
        highlight_color: None,
    })
}

/// 解析 SRT 文本内容（兼容 CRLF、BOM、多余空行），并将每条结束时间收紧到下一条开始时间
pub fn parse_srt_content(raw: &str) -> Vec<SubtitleItem> {
    let normalized = raw
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let mut items: Vec<SubtitleItem> = Vec::new();
    let mut block_lines: Vec<&str> = Vec::new();

    // 循环扫描行，遇空行（或文件结束）即结算一个时间块，避免 split("\n\n") 对连续空行不健壮的问题
    for line in normalized.lines().chain(std::iter::once("")) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if !block_lines.is_empty() {
                if let Some(item) = parse_srt_block(&block_lines) {
                    items.push(item);
                }
                block_lines.clear();
            }
        } else {
            block_lines.push(trimmed);
        }
    }

    // 结束时间不超过下一条字幕开始时间，避免字幕区间重叠
    for i in 0..items.len().saturating_sub(1) {
        let next_start = items[i + 1].start_ms;
        let cur_start = items[i].start_ms;
        if next_start > cur_start && items[i].end_ms > next_start {
            items[i].end_ms = next_start;
        }
    }
    items
}

/// 导入外部 .srt 字幕文件（若单个时间块含两行文本，自动识别为双语主/副字幕）
pub fn import_srt_file(path: String) -> AppResult<Vec<SubtitleItem>> {
    let raw_bytes = std::fs::read(&path)
        .map_err(|e| AppError::InvalidInput(format!("读取 SRT 字幕失败：{e}")))?;
    let raw = decode_srt_bytes(&raw_bytes);
    let items = parse_srt_content(&raw);

    if items.is_empty() {
        return Err(AppError::InvalidInput("SRT 文件中未解析到有效字幕条目".to_string()));
    }
    Ok(items)
}

/// 导出工程字幕轨为标准 UTF-8 .srt 文件（自动输出双语副行）
pub fn export_srt_file(path: String, mut subtitles: Vec<SubtitleItem>) -> AppResult<String> {
    subtitles.sort_by_key(|s| s.start_ms);
    let mut out = String::new();
    // 写入 UTF-8 BOM，避免旧版 Windows 记事本等工具打开中文 SRT 时乱码
    out.push('\u{feff}');
    let mut idx = 1usize;
    for item in &subtitles {
        if item.text.trim().is_empty() || item.end_ms <= item.start_ms {
            continue;
        }
        out.push_str(&format!(
            "{idx}\n{} --> {}\n{}",
            format_srt_timestamp_ms(item.start_ms),
            format_srt_timestamp_ms(item.end_ms),
            item.text.trim()
        ));
        if let Some(sec) = &item.secondary_text {
            if !sec.trim().is_empty() {
                out.push('\n');
                out.push_str(sec.trim());
            }
        }
        out.push_str("\n\n");
        idx += 1;
    }
    std::fs::write(&path, out)?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_sub(id: &str, start_ms: u64, end_ms: u64, text: &str) -> SubtitleItem {
        SubtitleItem {
            id: id.to_string(),
            start_ms,
            end_ms,
            text: text.to_string(),
            secondary_text: None,
            font_size: 44,
            color: "#ffffff".to_string(),
            background_opacity: 0.55,
            style_preset: None,
            highlight_color: None,
        }
    }

    #[test]
    fn test_local_dp_bilingual_alignment() {
        let slides = vec![
            "LouisFlow 产品介绍 Overview".to_string(),
            "系统架构 Rust Tauri v2 FFmpeg 渲染管线".to_string(),
            "语音识别 Whisper Large V3 Turbo 中英混合字幕".to_string(),
        ];
        let subs = vec![
            make_sub("1", 0, 3000, "大家好今天介绍 LouisFlow 产品"),
            make_sub("2", 3000, 6000, "overview 目标是快速制作视频"),
            make_sub("3", 6000, 9500, "接下来看架构设计使用 Rust 和 Tauri v2"),
            make_sub("4", 9500, 13000, "导出部分用 FFmpeg 渲染管线"),
            make_sub("5", 13000, 17000, "最后我们用 Whisper Large V3 Turbo 做识别"),
            make_sub("6", 17000, 21000, "生成中英混合字幕非常准确"),
        ];

        let aligned = align_slides_local_dp(&subs, &slides, 0, 21000);
        assert_eq!(aligned.len(), 3);
        assert_eq!(aligned[0].start_ms, 0);
        assert_eq!(aligned[1].start_ms, 6000);
        assert_eq!(aligned[2].start_ms, 13000);
        assert_eq!(aligned[0].duration_ms + aligned[1].duration_ms + aligned[2].duration_ms, 21000);
    }

    #[test]
    fn test_local_dp_short_subtitles_fallback() {
        let slides = vec!["P1".to_string(), "P2".to_string(), "P3".to_string()];
        let subs = vec![make_sub("1", 0, 9000, "只有一句话")];
        let aligned = align_slides_local_dp(&subs, &slides, 0, 9000);
        assert_eq!(aligned.len(), 3);
        assert_eq!(aligned.iter().map(|a| a.duration_ms).sum::<u64>(), 9000);
    }

    #[test]
    fn test_google_cloud_url_builder() {
        // Vertex AI Express Mode（留空项目 ID）
        let express = CloudApiConfig {
            provider: "google-cloud-vertex".to_string(),
            auth_mode: "api-key".to_string(),
            api_key: "test".to_string(),
            service_account_path: String::new(),
            bearer_token: String::new(),
            base_url: String::new(),
            model: "gemini-2.5-flash".to_string(),
            gcp_project_id: String::new(),
            gcp_location: "global".to_string(),
            enabled: true,
        };
        assert_eq!(
            build_google_generate_url(&express),
            "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent"
        );

        // Vertex AI 指定项目与区域
        let regional = CloudApiConfig {
            gcp_project_id: "my-gcp-proj".to_string(),
            gcp_location: "us-central1".to_string(),
            ..express.clone()
        };
        assert_eq!(
            build_google_generate_url(&regional),
            "https://us-central1-aiplatform.googleapis.com/v1/projects/my-gcp-proj/locations/us-central1/publishers/google/models/gemini-2.5-flash:generateContent"
        );

        // Google AI Studio Gemini API
        let studio = CloudApiConfig {
            provider: "gemini".to_string(),
            ..express
        };
        assert_eq!(
            build_google_generate_url(&studio),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
        );
    }

    #[test]
    fn test_extract_google_reply_skips_thought_parts() {
        let sample = json!({
            "candidates": [{
                "content": {
                    "parts": [
                        { "thought": true, "text": "内部思考过程..." },
                        { "text": "[0, 4, 9]" }
                    ]
                }
            }]
        });
        assert_eq!(extract_google_reply_text(&sample), "[0, 4, 9]");
    }

    #[test]
    fn test_parse_whisper_progress_percent() {
        assert_eq!(
            parse_whisper_progress_percent("whisper_print_progress_callback: progress =  45%"),
            Some(45.0)
        );
        assert_eq!(
            parse_whisper_progress_percent("whisper_print_progress_callback: progress = 100%"),
            Some(100.0)
        );
        assert_eq!(parse_whisper_progress_percent("unrelated log"), None);
    }

    #[test]
    fn test_parse_srt_extra_blank_lines_and_crlf() {
        let raw = "\u{feff}1\r\n00:00:00,000 --> 00:00:02,000\r\n第一句\r\nEnglish one\r\n\r\n\r\n2\r\n00:00:02,000 --> 00:00:04,500\r\n第二句\r\n\r\n\r\n";
        let items = parse_srt_content(raw);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].start_ms, 0);
        assert_eq!(items[0].end_ms, 2000);
        assert_eq!(items[0].text, "第一句");
        assert_eq!(items[0].secondary_text.as_deref(), Some("English one"));
        assert_eq!(items[1].start_ms, 2000);
        assert_eq!(items[1].end_ms, 4500);
        assert_eq!(items[1].text, "第二句");
    }

    #[test]
    fn test_parse_srt_clamps_overlap_to_next_start() {
        let raw = "1\n00:00:00,000 --> 00:00:05,000\nA\n\n2\n00:00:03,000 --> 00:00:06,000\nB\n";
        let items = parse_srt_content(raw);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].end_ms, 3000);
        assert_eq!(items[1].end_ms, 6000);
    }

    #[test]
    fn test_decode_srt_gbk() {
        let (encoded, _, _) = encoding_rs::GBK.encode("1\n00:00:00,000 --> 00:00:01,000\n中文字幕\n");
        let decoded = decode_srt_bytes(&encoded);
        let items = parse_srt_content(&decoded);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].text, "中文字幕");
    }

    #[test]
    fn test_export_srt_with_bom_and_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("out.srt");
        let subs = vec![make_sub("1", 0, 1500, "你好")];
        export_srt_file(path.to_string_lossy().to_string(), subs).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(&bytes[..3], &[0xEF, 0xBB, 0xBF]);
        let parsed = import_srt_file(path.to_string_lossy().to_string()).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].text, "你好");
        assert_eq!(parsed[0].end_ms, 1500);
    }
}
