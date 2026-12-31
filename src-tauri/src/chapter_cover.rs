use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use base64::Engine;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::deps_manager::{app_data_dir, hidden_command, resolve_ffmpeg};
use crate::error::{AppError, AppResult};

/**
 * 自动章节与智能封面引擎（纯本地、零网络、跨平台）
 *
 * 1. generate_chapters：基于字幕文本做 TextTiling 风格的话题切分——
 *    中文按字二元组、英文按单词构建 TF-IDF 向量，计算相邻窗口余弦相似度的「话题断层深度」，
 *    叠加说话停顿时长加权，在满足最短章节时长约束下贪心选出切点；
 *    每章取 TF-IDF 关键词，并挑选关键词密度最高的一句作为章节标题。
 * 2. pick_cover_frames：在主轨视频上均匀采样候选帧，以 160x90 灰度原始像素计算
 *    清晰度（拉普拉斯方差）、对比度（标准差）与曝光，剔除黑场/白场/模糊帧与近似重复帧，
 *    返回得分最高的若干帧缩略图；
 * 3. save_cover_frame：将选中的帧以原始分辨率导出为 PNG，供前端登记为封面素材。
 */

// ───────────────────────────── 自动章节 ─────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterTextUnit {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterRequest {
    pub units: Vec<ChapterTextUnit>,
    pub total_duration_ms: u64,
    /// 期望章节数（为空时按时长自动估算）
    pub target_chapters: Option<usize>,
    /// 最短章节时长（默认 30 秒）
    pub min_chapter_ms: Option<u64>,
    /// 章节数上限（默认 12）
    pub max_chapters: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedChapter {
    pub start_ms: u64,
    pub end_ms: u64,
    pub title: String,
    pub keywords: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterResult {
    pub chapters: Vec<GeneratedChapter>,
    /// 可直接粘贴到 B站 / YouTube 简介的章节时间戳文本
    pub timestamps_text: String,
}

// 仅保留高频虚词；「能/用/会/对/人」等常构成实词（性能、用户、会议、对比、人工）故不列入
const STOP_CHARS: &str = "的了是在我你他她它们这那和就也都要有个不一来去说着把被吗呢吧啊嗯呃哦么得地还没很再又而与及或其之所为从到给让可以然后那个这个大家一下其实因如果但";

const STOP_WORDS: &[&str] = &[
    "the", "a", "an", "and", "or", "but", "of", "to", "in", "on", "at", "for", "with", "is", "are",
    "was", "were", "be", "been", "it", "this", "that", "these", "those", "we", "you", "i", "he",
    "she", "they", "so", "as", "by", "from", "if", "then", "can", "will", "just", "do", "does",
    "did", "have", "has", "had", "not", "what", "which", "there", "here", "our", "your", "my",
    "me", "us", "them", "its", "about", "into", "also", "very", "really", "okay", "ok", "um",
    "uh", "like", "now", "let", "lets", "going", "gonna", "get", "got", "all", "some", "one",
];

fn is_cjk(c: char) -> bool {
    matches!(c as u32, 0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0xF900..=0xFAFF)
}

/// 将文本切成检索词：英文单词（去停用词）+ 中文连续汉字的二元组（两字均非停用字）
fn tokenize(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut word = String::new();
    let mut prev_cjk: Option<char> = None;

    let flush_word = |w: &mut String, out: &mut Vec<String>| {
        if w.chars().count() >= 2 {
            let lw = w.to_lowercase();
            if !STOP_WORDS.contains(&lw.as_str()) && !lw.chars().all(|c| c.is_ascii_digit()) {
                out.push(lw);
            }
        }
        w.clear();
    };

    for c in text.chars() {
        if c.is_ascii_alphanumeric() {
            word.push(c);
            prev_cjk = None;
            continue;
        }
        flush_word(&mut word, &mut out);
        if is_cjk(c) {
            if let Some(p) = prev_cjk {
                if !STOP_CHARS.contains(p) && !STOP_CHARS.contains(c) {
                    out.push(format!("{p}{c}"));
                }
            }
            prev_cjk = Some(c);
        } else {
            prev_cjk = None;
        }
    }
    flush_word(&mut word, &mut out);
    out
}

type Vector = HashMap<String, f64>;

fn tfidf(tokens: &[&Vec<String>], idf: &HashMap<String, f64>) -> Vector {
    let mut v: Vector = HashMap::new();
    for toks in tokens {
        for t in toks.iter() {
            *v.entry(t.clone()).or_insert(0.0) += 1.0;
        }
    }
    for (k, val) in v.iter_mut() {
        *val *= idf.get(k).copied().unwrap_or(1.0);
    }
    v
}

fn cosine(a: &Vector, b: &Vector) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let (small, big) = if a.len() < b.len() { (a, b) } else { (b, a) };
    let dot: f64 = small
        .iter()
        .filter_map(|(k, x)| big.get(k).map(|y| x * y))
        .sum();
    let na: f64 = a.values().map(|x| x * x).sum::<f64>().sqrt();
    let nb: f64 = b.values().map(|x| x * x).sum::<f64>().sqrt();
    if na == 0.0 || nb == 0.0 {
        0.0
    } else {
        dot / (na * nb)
    }
}

fn clean_title(text: &str, max_chars: usize) -> String {
    let trimmed: String = text
        .trim()
        .trim_matches(|c: char| {
            c.is_whitespace()
                || c.is_ascii_punctuation()
                || matches!(c, '，' | '。' | '、' | '！' | '？' | '；' | '：' | '…')
        })
        .chars()
        .collect();
    // 去掉句首口头语
    let mut s = trimmed.as_str();
    for p in ["那么", "然后", "接下来", "好的", "好", "嗯", "呃", "那", "就是", "所以"] {
        if let Some(rest) = s.strip_prefix(p) {
            if rest.chars().count() >= 4 {
                s = rest.trim_start_matches(['，', ',', ' ']);
            }
        }
    }
    let chars: Vec<char> = s.chars().collect();
    if chars.len() <= max_chars {
        s.to_string()
    } else {
        // 优先在逗号等自然停顿处截断
        let cut = chars[..max_chars]
            .iter()
            .rposition(|c| matches!(c, '，' | ',' | '、' | ' ' | '；'))
            .filter(|&i| i >= max_chars / 2)
            .unwrap_or(max_chars);
        let mut t: String = chars[..cut].iter().collect();
        t = t.trim_end_matches(['，', ',', '、', ' ', '；']).to_string();
        t.push('…');
        t
    }
}

pub fn format_timestamp(ms: u64, with_hours: bool) -> String {
    let sec = ms / 1000;
    let (h, m, s) = (sec / 3600, (sec % 3600) / 60, sec % 60);
    if with_hours {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{:02}:{s:02}", sec / 60)
    }
}

pub fn generate_chapters(req: ChapterRequest) -> AppResult<ChapterResult> {
    let mut units: Vec<ChapterTextUnit> = req
        .units
        .into_iter()
        .filter(|u| !u.text.trim().is_empty() && u.end_ms >= u.start_ms)
        .collect();
    units.sort_by_key(|u| u.start_ms);
    if units.is_empty() {
        return Err(AppError::InvalidInput(
            "没有可用于生成章节的字幕文本，请先生成或导入字幕".to_string(),
        ));
    }

    let total = req
        .total_duration_ms
        .max(units.last().map(|u| u.end_ms).unwrap_or(0));
    let min_ms = req.min_chapter_ms.unwrap_or(30_000).max(5_000);
    let max_chapters = req.max_chapters.unwrap_or(12).clamp(1, 50);
    let hard_cap = ((total / min_ms) as usize).max(1);
    let desired = req
        .target_chapters
        .unwrap_or_else(|| ((total as f64 / 120_000.0).round() as usize).max(2))
        .clamp(1, max_chapters)
        .min(hard_cap);

    let tokens: Vec<Vec<String>> = units.iter().map(|u| tokenize(&u.text)).collect();

    // 全局 IDF
    let n_docs = tokens.len() as f64;
    let mut df: HashMap<String, f64> = HashMap::new();
    for toks in &tokens {
        let uniq: HashSet<&String> = toks.iter().collect();
        for t in uniq {
            *df.entry(t.clone()).or_insert(0.0) += 1.0;
        }
    }
    let idf: HashMap<String, f64> = df
        .iter()
        .map(|(k, d)| (k.clone(), ((n_docs + 1.0) / (d + 1.0)).ln() + 1.0))
        .collect();

    // 候选切点：每个 unit 的起点（第一个除外），得分 = 话题断层深度 + 停顿加权
    let window = 3usize;
    let mut candidates: Vec<(usize, f64)> = Vec::new();
    for i in 1..units.len() {
        let lo = i.saturating_sub(window);
        let hi = (i + window).min(units.len());
        let left: Vec<&Vec<String>> = tokens[lo..i].iter().collect();
        let right: Vec<&Vec<String>> = tokens[i..hi].iter().collect();
        let sim = cosine(&tfidf(&left, &idf), &tfidf(&right, &idf));
        let gap = units[i].start_ms.saturating_sub(units[i - 1].end_ms) as f64;
        let pause_bonus = (gap / 3000.0).min(1.0) * 0.35;
        candidates.push((i, (1.0 - sim) + pause_bonus));
    }
    candidates.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    let mut cuts: Vec<u64> = Vec::new();
    for (idx, _) in &candidates {
        if cuts.len() + 1 >= desired {
            break;
        }
        let t = units[*idx].start_ms;
        if t < min_ms || total.saturating_sub(t) < min_ms {
            continue;
        }
        if cuts.iter().all(|c| c.abs_diff(t) >= min_ms) {
            cuts.push(t);
        }
    }
    cuts.sort_unstable();

    let mut bounds = vec![0u64];
    bounds.extend(cuts.iter().copied());
    bounds.push(total);

    let mut chapters = Vec::with_capacity(bounds.len() - 1);
    let mut used_titles: HashSet<String> = HashSet::new();
    for w in bounds.windows(2) {
        let (s, e) = (w[0], w[1]);
        let members: Vec<usize> = (0..units.len())
            .filter(|&i| units[i].start_ms >= s && units[i].start_ms < e)
            .collect();

        let refs: Vec<&Vec<String>> = members.iter().map(|&i| &tokens[i]).collect();
        let vec = tfidf(&refs, &idf);
        let mut ranked: Vec<(&String, &f64)> = vec.iter().collect();
        ranked.sort_by(|a, b| {
            b.1.partial_cmp(a.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.0.cmp(b.0))
        });
        let top: Vec<String> = ranked.iter().take(8).map(|(k, _)| (*k).clone()).collect();

        // 标题：关键词覆盖度最高、长度适中的一句
        let mut best: Option<(f64, usize)> = None;
        for &i in &members {
            let len = units[i].text.chars().count();
            if len < 4 {
                continue;
            }
            let score: f64 = tokens[i]
                .iter()
                .filter_map(|t| vec.get(t))
                .sum::<f64>()
                / (len as f64).sqrt();
            let candidate_title = clean_title(&units[i].text, 18);
            if used_titles.contains(&candidate_title) {
                continue;
            }
            if best.map_or(true, |(b, _)| score > b) {
                best = Some((score, i));
            }
        }
        let title = match best {
            Some((_, i)) => clean_title(&units[i].text, 18),
            None if !top.is_empty() => top.iter().take(3).cloned().collect::<Vec<_>>().join(" · "),
            None => format!("第 {} 章", chapters.len() + 1),
        };
        used_titles.insert(title.clone());

        chapters.push(GeneratedChapter {
            start_ms: s,
            end_ms: e,
            title,
            keywords: top.into_iter().take(3).collect(),
        });
    }

    let with_hours = total >= 3_600_000;
    let timestamps_text = chapters
        .iter()
        .map(|c| format!("{} {}", format_timestamp(c.start_ms, with_hours), c.title))
        .collect::<Vec<_>>()
        .join("\n");

    Ok(ChapterResult {
        chapters,
        timestamps_text,
    })
}

// ───────────────────────────── 智能封面 ─────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverSource {
    pub media_path: String,
    pub trim_in_ms: u64,
    pub trim_out_ms: u64,
    /// 该片段在成片时间轴上的起点
    pub timeline_offset_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverPickRequest {
    pub sources: Vec<CoverSource>,
    /// 候选采样帧数（默认 24，最多 60）
    pub candidate_count: Option<usize>,
    /// 返回帧数（默认 6，最多 12）
    pub top_k: Option<usize>,
    /// 返回缩略图宽度（默认 480）
    pub width: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverCandidate {
    pub media_path: String,
    pub source_time_ms: u64,
    pub timeline_ms: u64,
    pub score: f32,
    pub sharpness: f32,
    pub brightness: f32,
    pub contrast: f32,
    pub data_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCoverFrameRequest {
    pub media_path: String,
    pub time_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedCoverFrame {
    pub path: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

const PROBE_W: usize = 160;
const PROBE_H: usize = 90;

#[derive(Debug, Clone)]
pub struct FrameMetrics {
    pub brightness: f32,
    pub contrast: f32,
    pub sharpness: f32,
    /// 16x9 缩略签名，用于近似重复去重
    pub signature: Vec<u8>,
}

/// 根据灰度像素计算清晰度/对比度/曝光与缩略签名
pub fn frame_metrics(gray: &[u8], w: usize, h: usize) -> FrameMetrics {
    let n = (w * h).max(1) as f64;
    let mean = gray.iter().map(|&p| p as f64).sum::<f64>() / n;
    let var = gray
        .iter()
        .map(|&p| (p as f64 - mean).powi(2))
        .sum::<f64>()
        / n;

    // 拉普拉斯方差（越大越清晰）
    let mut lap_sum = 0.0;
    let mut lap_sq = 0.0;
    let mut cnt = 0.0;
    for y in 1..h.saturating_sub(1) {
        for x in 1..w.saturating_sub(1) {
            let c = gray[y * w + x] as f64;
            let l = gray[y * w + x - 1] as f64
                + gray[y * w + x + 1] as f64
                + gray[(y - 1) * w + x] as f64
                + gray[(y + 1) * w + x] as f64
                - 4.0 * c;
            lap_sum += l;
            lap_sq += l * l;
            cnt += 1.0;
        }
    }
    let lap_var = if cnt > 0.0 {
        lap_sq / cnt - (lap_sum / cnt).powi(2)
    } else {
        0.0
    };

    let (sw, sh) = (16usize, 9usize);
    let mut signature = Vec::with_capacity(sw * sh);
    for by in 0..sh {
        for bx in 0..sw {
            let (x0, x1) = (bx * w / sw, ((bx + 1) * w / sw).max(bx * w / sw + 1));
            let (y0, y1) = (by * h / sh, ((by + 1) * h / sh).max(by * h / sh + 1));
            let mut s = 0u64;
            let mut c = 0u64;
            for y in y0..y1.min(h) {
                for x in x0..x1.min(w) {
                    s += gray[y * w + x] as u64;
                    c += 1;
                }
            }
            signature.push((s / c.max(1)) as u8);
        }
    }

    FrameMetrics {
        brightness: mean as f32,
        contrast: var.sqrt() as f32,
        sharpness: lap_var as f32,
        signature,
    }
}

/// 综合评分（0~1）。黑场/白场/几乎纯色画面返回 None
pub fn score_frame(m: &FrameMetrics) -> Option<f32> {
    if m.brightness < 22.0 || m.brightness > 238.0 || m.contrast < 12.0 {
        return None;
    }
    let sharp = ((m.sharpness.max(1.0)).ln() / 8.0).clamp(0.0, 1.0);
    let contrast = (m.contrast / 70.0).clamp(0.0, 1.0);
    let exposure = 1.0 - ((m.brightness - 128.0).abs() / 128.0).clamp(0.0, 1.0);
    Some(sharp * 0.5 + contrast * 0.3 + exposure * 0.2)
}

fn signature_distance(a: &[u8], b: &[u8]) -> f32 {
    let n = a.len().min(b.len()).max(1);
    a.iter()
        .zip(b.iter())
        .map(|(x, y)| (*x as i32 - *y as i32).unsigned_abs())
        .sum::<u32>() as f32
        / n as f32
}

fn probe_gray(ffmpeg: &Path, media: &str, t_ms: u64) -> Option<Vec<u8>> {
    let out = hidden_command(ffmpeg)
        .args([
            "-v",
            "error",
            "-ss",
            &format!("{:.3}", t_ms as f64 / 1000.0),
            "-i",
            media,
            "-frames:v",
            "1",
            "-vf",
            &format!("scale={PROBE_W}:{PROBE_H},format=gray"),
            "-f",
            "rawvideo",
            "-pix_fmt",
            "gray",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    (out.status.success() && out.stdout.len() >= PROBE_W * PROBE_H)
        .then(|| out.stdout[..PROBE_W * PROBE_H].to_vec())
}

fn grab_jpeg_data_url(ffmpeg: &Path, media: &str, t_ms: u64, width: u32) -> Option<String> {
    let out = hidden_command(ffmpeg)
        .args([
            "-v",
            "error",
            "-ss",
            &format!("{:.3}", t_ms as f64 / 1000.0),
            "-i",
            media,
            "-frames:v",
            "1",
            "-vf",
            &format!("scale={width}:-2"),
            "-q:v",
            "4",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    (out.status.success() && !out.stdout.is_empty()).then(|| {
        format!(
            "data:image/jpeg;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&out.stdout)
        )
    })
}

/// 在各视频片段内按时长比例分配采样时间点（避开首尾 4% 的转场/黑场区域）
pub fn plan_sample_times(sources: &[CoverSource], count: usize) -> Vec<(usize, u64)> {
    let spans: Vec<u64> = sources
        .iter()
        .map(|s| s.trim_out_ms.saturating_sub(s.trim_in_ms))
        .collect();
    let total: u64 = spans.iter().sum();
    if total == 0 || count == 0 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(count);
    for k in 0..count {
        // 全局均匀位置
        let mut g = ((k as f64 + 0.5) / count as f64 * total as f64) as u64;
        for (i, span) in spans.iter().enumerate() {
            if g < *span || i == spans.len() - 1 {
                let margin = span / 25;
                let local = g.clamp(margin, span.saturating_sub(margin).max(margin));
                out.push((i, sources[i].trim_in_ms + local));
                break;
            }
            g -= span;
        }
    }
    out
}

pub async fn pick_cover_frames(req: CoverPickRequest) -> AppResult<Vec<CoverCandidate>> {
    let sources: Vec<CoverSource> = req
        .sources
        .into_iter()
        .filter(|s| s.trim_out_ms > s.trim_in_ms && Path::new(&s.media_path).is_file())
        .collect();
    if sources.is_empty() {
        return Err(AppError::InvalidInput(
            "主轨道上没有可用的视频片段，无法自动挑选封面".to_string(),
        ));
    }
    let ffmpeg = resolve_ffmpeg()?;
    let candidate_count = req.candidate_count.unwrap_or(24).clamp(4, 60);
    let top_k = req.top_k.unwrap_or(6).clamp(1, 12);
    let width = req.width.unwrap_or(480).clamp(240, 960);

    tokio::task::spawn_blocking(move || -> AppResult<Vec<CoverCandidate>> {
        let plan = plan_sample_times(&sources, candidate_count);
        let threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(1, 4))
            .unwrap_or(2);

        // 并行探测候选帧
        let chunk = plan.len().div_ceil(threads).max(1);
        let mut scored: Vec<(usize, u64, FrameMetrics, f32)> = std::thread::scope(|scope| {
            let handles: Vec<_> = plan
                .chunks(chunk)
                .map(|part| {
                    let ffmpeg = &ffmpeg;
                    let sources = &sources;
                    scope.spawn(move || {
                        part.iter()
                            .filter_map(|&(si, t)| {
                                let gray = probe_gray(ffmpeg, &sources[si].media_path, t)?;
                                let m = frame_metrics(&gray, PROBE_W, PROBE_H);
                                let s = score_frame(&m)?;
                                Some((si, t, m, s))
                            })
                            .collect::<Vec<_>>()
                    })
                })
                .collect();
            handles
                .into_iter()
                .flat_map(|h| h.join().unwrap_or_default())
                .collect()
        });

        scored.sort_by(|a, b| b.3.partial_cmp(&a.3).unwrap_or(std::cmp::Ordering::Equal));

        // 去除近似重复画面
        let mut picked: Vec<(usize, u64, FrameMetrics, f32)> = Vec::new();
        for item in scored {
            if picked.len() >= top_k {
                break;
            }
            if picked
                .iter()
                .all(|p| signature_distance(&p.2.signature, &item.2.signature) > 8.0)
            {
                picked.push(item);
            }
        }

        let mut result = Vec::with_capacity(picked.len());
        for (si, t, m, s) in picked {
            let src = &sources[si];
            if let Some(data_url) = grab_jpeg_data_url(&ffmpeg, &src.media_path, t, width) {
                result.push(CoverCandidate {
                    media_path: src.media_path.clone(),
                    source_time_ms: t,
                    timeline_ms: src.timeline_offset_ms + t.saturating_sub(src.trim_in_ms),
                    score: (s * 100.0).round() / 100.0,
                    sharpness: m.sharpness,
                    brightness: m.brightness,
                    contrast: m.contrast,
                    data_url,
                });
            }
        }
        if result.is_empty() {
            return Err(AppError::Render(
                "未能找到合适的封面帧（画面可能过暗或无法解码）".to_string(),
            ));
        }
        Ok(result)
    })
    .await
    .map_err(|e| AppError::Render(format!("封面挑选线程异常：{e}")))?
}

/// 读取 PNG 头部 IHDR 中的宽高
fn png_dimensions(path: &Path) -> Option<(u32, u32)> {
    let bytes = fs::read(path).ok()?;
    if bytes.len() < 24 || &bytes[1..4] != b"PNG" {
        return None;
    }
    let w = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let h = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    Some((w, h))
}

pub async fn save_cover_frame(req: SaveCoverFrameRequest) -> AppResult<SavedCoverFrame> {
    if !Path::new(&req.media_path).is_file() {
        return Err(AppError::InvalidInput(format!(
            "媒体文件不存在：{}",
            req.media_path
        )));
    }
    let ffmpeg = resolve_ffmpeg()?;
    tokio::task::spawn_blocking(move || -> AppResult<SavedCoverFrame> {
        let dir: PathBuf = app_data_dir()?.join("covers");
        fs::create_dir_all(&dir)?;
        let out_path = dir.join(format!("cover_{}.png", &Uuid::new_v4().to_string()[..8]));
        let out = hidden_command(&ffmpeg)
            .args([
                "-y",
                "-v",
                "error",
                "-ss",
                &format!("{:.3}", req.time_ms as f64 / 1000.0),
                "-i",
                &req.media_path,
                "-frames:v",
                "1",
                &out_path.to_string_lossy(),
            ])
            .stdin(Stdio::null())
            .output()?;
        if !out.status.success() || !out_path.is_file() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(AppError::Render(format!(
                "导出封面帧失败：{}",
                err.lines().last().unwrap_or("未知错误")
            )));
        }
        let dims = png_dimensions(&out_path);
        Ok(SavedCoverFrame {
            path: out_path.to_string_lossy().to_string(),
            width: dims.map(|d| d.0),
            height: dims.map(|d| d.1),
        })
    })
    .await
    .map_err(|e| AppError::Render(format!("导出封面线程异常：{e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(s: u64, e: u64, t: &str) -> ChapterTextUnit {
        ChapterTextUnit {
            start_ms: s,
            end_ms: e,
            text: t.to_string(),
        }
    }

    #[test]
    fn tokenize_mixed_text() {
        let toks = tokenize("今天我们来讲 Rust 性能优化");
        assert!(toks.contains(&"rust".to_string()));
        assert!(toks.contains(&"性能".to_string()));
        assert!(toks.contains(&"优化".to_string()));
        assert!(!toks.iter().any(|t| t == "我们"));
    }

    #[test]
    fn chapters_split_on_topic_change() {
        let mut units = Vec::new();
        let mut t = 0;
        for _ in 0..10 {
            units.push(unit(t, t + 5000, "数据库索引可以加速查询，索引结构是 B+ 树"));
            t += 6000;
        }
        t += 2500; // 话题之间的长停顿
        for _ in 0..10 {
            units.push(unit(t, t + 5000, "前端组件渲染性能，组件缓存减少重复渲染"));
            t += 6000;
        }
        let res = generate_chapters(ChapterRequest {
            units,
            total_duration_ms: t,
            target_chapters: Some(2),
            min_chapter_ms: Some(20_000),
            max_chapters: None,
        })
        .unwrap();
        assert_eq!(res.chapters.len(), 2);
        assert_eq!(res.chapters[0].start_ms, 0);
        assert_eq!(res.chapters[1].start_ms, 62_500);
        assert!(res.chapters[0].keywords.iter().any(|k| k == "索引"));
        assert!(res.chapters[1].keywords.iter().any(|k| k == "组件" || k == "渲染"));
        assert!(res.timestamps_text.starts_with("00:00 "));
    }

    #[test]
    fn chapters_respect_min_length() {
        let units: Vec<_> = (0..20)
            .map(|i| unit(i * 1000, i * 1000 + 900, &format!("话题{i} 内容{i}")))
            .collect();
        let res = generate_chapters(ChapterRequest {
            units,
            total_duration_ms: 20_000,
            target_chapters: Some(5),
            min_chapter_ms: Some(30_000),
            max_chapters: None,
        })
        .unwrap();
        assert_eq!(res.chapters.len(), 1);
    }

    #[test]
    fn empty_subtitles_error() {
        assert!(generate_chapters(ChapterRequest {
            units: vec![],
            total_duration_ms: 1000,
            target_chapters: None,
            min_chapter_ms: None,
            max_chapters: None,
        })
        .is_err());
    }

    #[test]
    fn clean_title_truncates() {
        let t = clean_title("那么接下来我们详细介绍一下数据库索引的底层实现原理以及优化方法。", 12);
        assert!(t.ends_with('…'));
        assert!(t.chars().count() <= 13);
        assert!(!t.starts_with("那么"));
    }

    #[test]
    fn timestamp_format() {
        assert_eq!(format_timestamp(65_000, false), "01:05");
        assert_eq!(format_timestamp(3_725_000, true), "1:02:05");
    }

    #[test]
    fn metrics_reject_black_and_prefer_sharp() {
        let black = vec![0u8; PROBE_W * PROBE_H];
        assert!(score_frame(&frame_metrics(&black, PROBE_W, PROBE_H)).is_none());

        let checker: Vec<u8> = (0..PROBE_W * PROBE_H)
            .map(|i| if ((i % PROBE_W) / 4 + (i / PROBE_W) / 4) % 2 == 0 { 40 } else { 210 })
            .collect();
        let gradient: Vec<u8> = (0..PROBE_W * PROBE_H)
            .map(|i| (40 + (i % PROBE_W) * 170 / PROBE_W) as u8)
            .collect();
        let s_sharp = score_frame(&frame_metrics(&checker, PROBE_W, PROBE_H)).unwrap();
        let s_blur = score_frame(&frame_metrics(&gradient, PROBE_W, PROBE_H)).unwrap();
        assert!(s_sharp > s_blur);
    }

    #[test]
    fn sample_plan_spreads_across_sources() {
        let src = |p: &str, a: u64, b: u64| CoverSource {
            media_path: p.to_string(),
            trim_in_ms: a,
            trim_out_ms: b,
            timeline_offset_ms: 0,
        };
        let plan = plan_sample_times(&[src("a", 0, 10_000), src("b", 5_000, 15_000)], 10);
        assert_eq!(plan.len(), 10);
        assert_eq!(plan.iter().filter(|p| p.0 == 0).count(), 5);
        assert!(plan.iter().filter(|p| p.0 == 1).all(|p| p.1 >= 5_000 && p.1 <= 15_000));
    }
}
