use std::fs::File;
use std::path::{Path, PathBuf};

use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::models::{Asset, AssetKind};

/**
 * 音频探测与波形峰值提取引擎
 * 基于纯 Rust 的 symphonia 解码音频文件，无需依赖 FFmpeg 即可获取精确时长与可视化波形峰值数组。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

/// 单个音频资产默认提取的波形采样桶数量（兼顾清晰度与 JSON 体积）
const DEFAULT_WAVEFORM_BUCKETS: usize = 240;

/// 探测音频精确时长并提取归一化波形峰值（0.0 ~ 1.0）
pub fn analyze_audio_file(path: &Path, buckets: usize) -> AppResult<(u64, Vec<f32>)> {
    let file = File::open(path)?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| AppError::Audio(format!("无法识别音频格式（{}）：{e}", path.display())))?;

    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| AppError::Audio("音频文件中未找到有效音轨".to_string()))?;

    let track_id = track.id;
    let sample_rate = track.codec_params.sample_rate.unwrap_or(44_100).max(1);
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| AppError::Audio(format!("初始化音频解码器失败：{e}")))?;

    let mut total_frames: u64 = 0;
    let mut sample_buf: Option<SampleBuffer<f32>> = None;
    // 先记录粗粒度窗口峰值（每 ~2048 帧一个峰值），最后再重采样为目标桶数
    let mut raw_peaks: Vec<f32> = Vec::with_capacity(2048);
    let window_size = (sample_rate / 40).max(256) as usize;
    let mut current_peak: f32 = 0.0;
    let mut current_count: usize = 0;

    loop {
        let packet = match format.next_packet() {
            Ok(pkt) => pkt,
            Err(SymphoniaError::IoError(err))
                if err.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(SymphoniaError::ResetRequired) => {
                continue;
            }
            Err(_) => break,
        };

        if packet.track_id() != track_id {
            continue;
        }

        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(_) => break,
        };

        let spec = *decoded.spec();
        let channels = spec.channels.count().max(1);
        let frames = decoded.frames();
        total_frames += frames as u64;

        let buf = sample_buf.get_or_insert_with(|| {
            SampleBuffer::<f32>::new(decoded.capacity() as u64, spec)
        });
        // 如果后续数据包容量变大则重新分配
        if buf.capacity() < frames * channels {
            *buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        }
        buf.copy_interleaved_ref(decoded);
        let samples = buf.samples();

        for frame_chunk in samples.chunks_exact(channels) {
            // 多声道合并取平均绝对振幅
            let mut sum = 0.0f32;
            for &s in frame_chunk {
                sum += s.abs();
            }
            let amp = sum / channels as f32;
            if amp > current_peak {
                current_peak = amp;
            }
            current_count += 1;
            if current_count >= window_size {
                raw_peaks.push(current_peak);
                current_peak = 0.0;
                current_count = 0;
            }
        }
    }

    if current_count > 0 {
        raw_peaks.push(current_peak);
    }

    let duration_ms = ((total_frames as f64 / sample_rate as f64) * 1000.0).round() as u64;
    if duration_ms == 0 {
        return Err(AppError::Audio("音频时长为 0，可能文件已损坏或为空".to_string()));
    }

    let waveform = downsample_peaks(&raw_peaks, buckets.max(32));
    Ok((duration_ms, waveform))
}

/// 将原始窗口峰值重采样并归一化到 [0.05, 1.0]
fn downsample_peaks(raw: &[f32], target_len: usize) -> Vec<f32> {
    if raw.is_empty() {
        return vec![0.1; target_len];
    }

    let mut out = Vec::with_capacity(target_len);
    for i in 0..target_len {
        let start = (i * raw.len()) / target_len;
        let end = (((i + 1) * raw.len()) / target_len).max(start + 1).min(raw.len());
        let max_val = raw[start..end]
            .iter()
            .copied()
            .fold(0.0f32, f32::max);
        out.push(max_val);
    }

    let global_max = out.iter().copied().fold(0.0f32, f32::max).max(0.001);
    for v in &mut out {
        *v = (*v / global_max).clamp(0.04, 1.0);
    }
    out
}

/// 批量导入音频文件并生成带波形的素材对象
pub async fn import_audio_files(paths: Vec<String>) -> AppResult<Vec<Asset>> {
    let mut assets = Vec::with_capacity(paths.len());
    for p in paths {
        let path_buf = PathBuf::from(&p);
        if !path_buf.is_file() {
            return Err(AppError::InvalidInput(format!("音频文件不存在：{p}")));
        }
        let name = path_buf
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("未命名音频")
            .to_string();

        let p_clone = path_buf.clone();
        let (duration_ms, waveform) = tokio::task::spawn_blocking(move || {
            analyze_audio_file(&p_clone, DEFAULT_WAVEFORM_BUCKETS)
        })
        .await
        .map_err(|e| AppError::Audio(format!("音频分析线程异常：{e}")))??;

        assets.push(Asset {
            id: Uuid::new_v4().to_string(),
            name,
            kind: AssetKind::Audio,
            path: p,
            duration_ms: Some(duration_ms),
            width: None,
            height: None,
            waveform: Some(waveform),
            slide_index: None,
            slide_text: None,
            slide_notes: None,
            source_deck_id: None,
            html_meta: None,
        });
    }
    Ok(assets)
}

/// 基于 symphonia 纯 Rust 检测音频中的静音气口区间（用于一键剪气口 / Jump Cut）
pub fn detect_audio_silences(
    path: &Path,
    threshold_db: f32,
    min_duration_ms: u64,
    padding_ms: u64,
) -> AppResult<Vec<crate::models::SilenceRegion>> {
    let file = File::open(path)?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| AppError::Audio(format!("无法读取音频文件（{}）：{e}", path.display())))?;

    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| AppError::Audio("音频文件中未找到有效音轨".to_string()))?;

    let track_id = track.id;
    let sample_rate = track.codec_params.sample_rate.unwrap_or(44_100).max(1);
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| AppError::Audio(format!("初始化音频解码器失败：{e}")))?;

    let threshold_amp = 10.0_f32.powf(threshold_db.clamp(-60.0, -5.0) / 20.0);
    // 20ms 一帧 RMS 检测窗口
    let window_frames = ((sample_rate as f64) * 0.02).round().max(128.0) as usize;
    let mut sample_buf: Option<SampleBuffer<f32>> = None;
    let mut sum_sq: f64 = 0.0;
    let mut acc_frames: usize = 0;
    let mut window_rms: Vec<f32> = Vec::with_capacity(4096);

    loop {
        let packet = match format.next_packet() {
            Ok(pkt) => pkt,
            Err(SymphoniaError::IoError(err))
                if err.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(SymphoniaError::ResetRequired) => continue,
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(_) => break,
        };
        let spec = *decoded.spec();
        let channels = spec.channels.count().max(1);
        let frames = decoded.frames();
        let buf = sample_buf.get_or_insert_with(|| {
            SampleBuffer::<f32>::new(decoded.capacity() as u64, spec)
        });
        if buf.capacity() < frames * channels {
            *buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        }
        buf.copy_interleaved_ref(decoded);
        let samples = buf.samples();

        for chunk in samples.chunks_exact(channels) {
            let mut mono = 0.0f64;
            for &s in chunk {
                mono += s as f64;
            }
            mono /= channels as f64;
            sum_sq += mono * mono;
            acc_frames += 1;
            if acc_frames >= window_frames {
                let rms = (sum_sq / acc_frames as f64).sqrt() as f32;
                window_rms.push(rms);
                sum_sq = 0.0;
                acc_frames = 0;
            }
        }
    }
    if acc_frames > 0 {
        let rms = (sum_sq / acc_frames as f64).sqrt() as f32;
        window_rms.push(rms);
    }

    let step_ms = 20u64;
    let min_dur = min_duration_ms.max(180);
    let pad = padding_ms.min(min_dur / 3);
    let mut regions: Vec<crate::models::SilenceRegion> = Vec::new();
    let mut in_silence = false;
    let mut start_idx = 0usize;

    for (i, &rms) in window_rms.iter().enumerate() {
        let silent = rms < threshold_amp;
        if silent && !in_silence {
            in_silence = true;
            start_idx = i;
        } else if !silent && in_silence {
            in_silence = false;
            let raw_start = start_idx as u64 * step_ms;
            let raw_end = i as u64 * step_ms;
            if raw_end.saturating_sub(raw_start) >= min_dur {
                let s = raw_start + pad;
                let e = raw_end.saturating_sub(pad);
                if e > s + 60 {
                    regions.push(crate::models::SilenceRegion {
                        start_ms: s,
                        end_ms: e,
                    });
                }
            }
        }
    }
    if in_silence {
        let raw_start = start_idx as u64 * step_ms;
        let raw_end = window_rms.len() as u64 * step_ms;
        if raw_end.saturating_sub(raw_start) >= min_dur {
            let s = raw_start + pad;
            let e = raw_end.saturating_sub(pad);
            if e > s + 60 {
                regions.push(crate::models::SilenceRegion {
                    start_ms: s,
                    end_ms: e,
                });
            }
        }
    }

    Ok(regions)
}

/// 纯 Rust 程序化合成常用轻量音效与片头/片尾配乐 WAV，100% 离线零外部依赖
pub fn generate_sfx_wav_file(sfx_kind: &str) -> AppResult<PathBuf> {
    let kind = match sfx_kind.to_ascii_lowercase().as_str() {
        "whoosh" => "whoosh",
        "whoosh_air" => "whoosh_air",
        "flip" => "flip",
        "ding" => "ding",
        "pop" => "pop",
        "click" | "click_crisp" => "click",
        "click_soft" => "click_soft",
        "click_mechanical" => "click_mechanical",
        "type" | "type_laptop" => "type",
        "type_mechanical" => "type_mechanical",
        "type_typewriter" => "type_typewriter",
        "type_soft" => "type_soft",
        "intro_tech" => "intro_tech",
        "intro_warm" => "intro_warm",
        "intro_cinematic" => "intro_cinematic",
        "intro_minimal" => "intro_minimal",
        "outro_resolve" => "outro_resolve",
        "outro_upbeat" => "outro_upbeat",
        _ => "whoosh",
    };

    let sfx_dir = dirs::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("LouisFlow")
        .join("sfx");
    std::fs::create_dir_all(&sfx_dir)?;
    let out_path = sfx_dir.join(format!("sfx_{kind}_v3.wav"));
    if out_path.is_file() {
        return Ok(out_path);
    }

    let sample_rate: u32 = 44_100;
    let duration_s: f32 = match kind {
        "whoosh" => 0.36,
        "whoosh_air" => 0.28,
        "flip" => 0.22,
        "ding" => 0.55,
        "pop" => 0.14,
        "click" => 0.08,
        "click_soft" => 0.09,
        "click_mechanical" => 0.075,
        "type" => 0.09,
        "type_mechanical" => 0.085,
        "type_typewriter" => 0.11,
        "type_soft" => 0.095,
        "intro_tech" => 2.8,
        "intro_warm" => 3.0,
        "intro_cinematic" => 3.2,
        "intro_minimal" => 2.2,
        "outro_resolve" => 4.0,
        "outro_upbeat" => 3.8,
        _ => 0.30,
    };
    let num_samples = (sample_rate as f32 * duration_s) as usize;
    let mut pcm: Vec<i16> = Vec::with_capacity(num_samples * 2);

    // 简单确定的线性同余伪随机数用于合成轻风/纸张噪声纹理
    let mut seed: u32 = 0x51A7_93E1;
    let mut next_noise = || -> f32 {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        ((seed >> 16) as f32 / 32768.0) - 1.0
    };
    let mut lp_state = 0.0f32;
    let mut phase = 0.0f32;
    let tau = std::f32::consts::TAU;

    let bell_note = |t: f32, start: f32, freq: f32, decay: f32, amp: f32| -> f32 {
        if t < start {
            return 0.0;
        }
        let dt = t - start;
        let attack = (dt * 110.0).min(1.0);
        let env = attack * (-dt * decay).exp() * amp;
        let w = tau * freq * dt;
        (w.sin() + 0.32 * (2.0 * w).sin() + 0.11 * (3.0 * w).sin()) * env
    };

    let epiano_chord = |t: f32, start: f32, freqs: &[f32], decay: f32, amp: f32| -> (f32, f32) {
        if t < start {
            return (0.0, 0.0);
        }
        let dt = t - start;
        let attack = (dt * 35.0).min(1.0);
        let env = attack * (-dt * decay).exp() * amp;
        let mut l = 0.0f32;
        let mut r = 0.0f32;
        for (idx, &f) in freqs.iter().enumerate() {
            let detune = if idx % 2 == 0 { 1.0018 } else { 0.9982 };
            let wl = tau * f * dt;
            let wr = tau * (f * detune) * dt;
            l += wl.sin() + 0.22 * (2.0 * wl).sin() * (-dt * 2.5).exp();
            r += wr.sin() + 0.22 * (2.0 * wr).sin() * (-dt * 2.5).exp();
        }
        let norm = (freqs.len().max(1) as f32).sqrt();
        (l * env / norm, r * env / norm)
    };

    for i in 0..num_samples {
        let t = i as f32 / sample_rate as f32;
        let u = i as f32 / num_samples.max(1) as f32;
        let fade_out = if u > 0.82 {
            ((1.0 - u) / 0.18).clamp(0.0, 1.0)
        } else {
            1.0
        };

        let (left, right): (f32, f32) = match kind {
            "whoosh" => {
                let env = (u * std::f32::consts::PI).sin().powf(1.6) * 0.42;
                let cutoff = 0.04 + 0.22 * (u * std::f32::consts::PI).sin();
                let n = next_noise();
                lp_state += cutoff * (n - lp_state);
                let tone = (tau * (180.0 + 320.0 * u) * t).sin() * 0.15;
                let s = (lp_state * 0.85 + tone) * env;
                (s, s)
            }
            "whoosh_air" => {
                // 更轻盈的高频空气掠过感（适合快速缩放切镜）
                let env = (u * std::f32::consts::PI).sin().powf(1.25) * 0.34;
                let cutoff = 0.14 + 0.36 * (u * std::f32::consts::PI).sin();
                let n = next_noise();
                lp_state += cutoff * (n - lp_state);
                let hp = n - lp_state * 0.55;
                let s = hp * env * 0.65;
                (s, s)
            }
            "flip" => {
                let env = (1.0 - u).powf(2.2) * (u * 12.0).min(1.0) * 0.48;
                let n = next_noise();
                lp_state += 0.32 * (n - lp_state);
                let s = ((n - lp_state) * 0.75 + lp_state * 0.25) * env;
                (s, s)
            }
            "ding" => {
                let s = bell_note(t, 0.0, 880.0, 6.2, 0.40);
                (s, s)
            }
            "pop" => {
                let env = (1.0 - u).powf(2.4) * (u * 20.0).min(1.0) * 0.50;
                let freq = 260.0 + 520.0 * u;
                phase += tau * freq / sample_rate as f32;
                let s = phase.sin() * env;
                (s, s)
            }
            "click" => {
                // 清脆鼠标点击声（短促瞬态脉冲 + 高频轻衰减，类似 DogSC CrispSwitch）
                let env = (1.0 - u).powf(6.5) * (u * 120.0).min(1.0) * 0.62;
                let body = (tau * 1850.0 * t).sin() * 0.55 + (tau * 3400.0 * t).sin() * 0.25;
                let n = next_noise();
                let transient = n * (-t * 180.0).exp() * 0.45;
                let s = (body + transient) * env;
                (s, s)
            }
            "click_soft" => {
                // 静音微动柔和点击声（低频圆润、不刺耳）
                let env = (1.0 - u).powf(5.0) * (u * 90.0).min(1.0) * 0.54;
                let body = (tau * 760.0 * t).sin() * 0.65 + (tau * 1320.0 * t).sin() * 0.18;
                let n = next_noise();
                lp_state += 0.18 * (n - lp_state);
                let s = (body + lp_state * (-t * 120.0).exp() * 0.25) * env;
                (s, s)
            }
            "click_mechanical" => {
                // 脆响微动机械点击声（双峰瞬态）
                let env = (1.0 - u).powf(7.5) * (u * 150.0).min(1.0) * 0.64;
                let body = (tau * 2450.0 * t).sin() * 0.50 + (tau * 4100.0 * t).sin() * 0.30;
                let rebound = if t > 0.018 {
                    (tau * 1900.0 * (t - 0.018)).sin() * (-(t - 0.018) * 240.0).exp() * 0.35
                } else {
                    0.0
                };
                let transient = next_noise() * (-t * 210.0).exp() * 0.52;
                let s = (body + rebound + transient) * env;
                (s, s)
            }
            "type" => {
                // 柔和键盘轻敲声（木质低频共鸣 + 微弱键帽噪声，类似 DogSC Laptop/Walnut）
                let env = (1.0 - u).powf(4.8) * (u * 90.0).min(1.0) * 0.48;
                let n = next_noise();
                lp_state += 0.22 * (n - lp_state);
                let thock = (tau * 420.0 * t).sin() * (-t * 75.0).exp() * 0.52;
                let cap = (n - lp_state) * (-t * 140.0).exp() * 0.35;
                let s = (thock + cap) * env;
                (s, s)
            }
            "type_mechanical" => {
                // 机械青/茶轴敲击声（中高频脆响 + 底部闷声）
                let env = (1.0 - u).powf(5.5) * (u * 110.0).min(1.0) * 0.56;
                let n = next_noise();
                lp_state += 0.34 * (n - lp_state);
                let click_leaf = (tau * 1680.0 * t).sin() * (-t * 165.0).exp() * 0.48;
                let bottom = (tau * 310.0 * t).sin() * (-t * 65.0).exp() * 0.42;
                let cap = (n - lp_state) * (-t * 150.0).exp() * 0.40;
                let s = (click_leaf + bottom + cap) * env;
                (s, s)
            }
            "type_typewriter" => {
                // 复古打字机敲击声（清亮金属撞击质感）
                let env = (1.0 - u).powf(4.2) * (u * 120.0).min(1.0) * 0.55;
                let n = next_noise();
                let ping = (tau * 1420.0 * t).sin() * (-t * 48.0).exp() * 0.42
                    + (tau * 2760.0 * t).sin() * (-t * 95.0).exp() * 0.28;
                let hammer = n * (-t * 190.0).exp() * 0.52;
                let s = (ping + hammer) * env;
                (s, s)
            }
            "type_soft" => {
                // 轻柔静音薄膜/红轴敲击声
                let env = (1.0 - u).powf(4.2) * (u * 80.0).min(1.0) * 0.42;
                let n = next_noise();
                lp_state += 0.14 * (n - lp_state);
                let thock = (tau * 280.0 * t).sin() * (-t * 60.0).exp() * 0.58;
                let s = (thock + lp_state * (-t * 90.0).exp() * 0.28) * env;
                (s, s)
            }
            "intro_tech" => {
                // 科技感上升琶音 + 柔光铺底 + 轻风引入
                let n = next_noise();
                lp_state += 0.08 * (n - lp_state);
                let air = lp_state * ((u * std::f32::consts::PI).sin().powf(2.0)) * 0.12;
                let (pl, pr) = epiano_chord(t, 0.15, &[130.81, 261.63, 392.0, 493.88], 0.9, 0.24);
                let arp_l = bell_note(t, 0.08, 523.25, 3.2, 0.22)
                    + bell_note(t, 0.26, 659.25, 3.0, 0.22)
                    + bell_note(t, 0.44, 783.99, 2.8, 0.24)
                    + bell_note(t, 0.62, 987.77, 2.4, 0.25)
                    + bell_note(t, 0.82, 1174.66, 1.8, 0.26);
                let arp_r = bell_note(t, 0.11, 523.25, 3.2, 0.20)
                    + bell_note(t, 0.29, 659.25, 3.0, 0.22)
                    + bell_note(t, 0.47, 783.99, 2.8, 0.24)
                    + bell_note(t, 0.65, 987.77, 2.4, 0.25)
                    + bell_note(t, 0.85, 1174.66, 1.8, 0.26);
                ((pl + arp_l + air) * fade_out, (pr + arp_r + air) * fade_out)
            }
            "intro_warm" => {
                // 温暖知识电钢和弦（Fmaj9 -> G6）+ 清脆高音点缀
                let (c1l, c1r) = epiano_chord(t, 0.05, &[174.61, 220.0, 261.63, 329.63, 392.0], 1.15, 0.34);
                let (c2l, c2r) = epiano_chord(t, 1.15, &[196.0, 246.94, 293.66, 329.63, 440.0], 0.95, 0.36);
                let chime = bell_note(t, 1.18, 880.0, 2.4, 0.18) + bell_note(t, 1.48, 1046.5, 2.0, 0.16);
                ((c1l + c2l + chime) * fade_out, (c1r + c2r + chime * 0.92) * fade_out)
            }
            "intro_cinematic" => {
                // 震撼片头重音：低频下潜 + 五度宽广铜管感铺底 + 闪亮重音点
                let sub_f = 96.0 - 46.0 * (t / 1.4).min(1.0);
                phase += tau * sub_f / sample_rate as f32;
                let sub_env = (t * 8.0).min(1.0) * (-t * 1.15).exp() * 0.36;
                let sub = phase.sin() * sub_env;
                let (pl, pr) = epiano_chord(t, 0.45, &[130.81, 196.0, 261.63, 392.0, 523.25], 0.85, 0.38);
                let hit = bell_note(t, 0.45, 523.25, 2.2, 0.22) + bell_note(t, 0.45, 1046.5, 2.8, 0.15);
                ((sub + pl + hit) * fade_out, (sub + pr + hit) * fade_out)
            }
            "intro_minimal" => {
                // 极简播客铃音（卡林巴琴三连音 + 立体声回声）
                let l = bell_note(t, 0.05, 392.0, 4.5, 0.30)
                    + bell_note(t, 0.25, 493.88, 4.2, 0.30)
                    + bell_note(t, 0.45, 587.33, 3.8, 0.32)
                    + bell_note(t, 0.70, 783.99, 2.2, 0.36);
                let r = bell_note(t, 0.08, 392.0, 4.5, 0.26)
                    + bell_note(t, 0.28, 493.88, 4.2, 0.28)
                    + bell_note(t, 0.48, 587.33, 3.8, 0.30)
                    + bell_note(t, 0.73, 783.99, 2.2, 0.36);
                (l * fade_out, r * fade_out)
            }
            "outro_resolve" => {
                // 片尾舒缓收尾进行（Fmaj7 -> G6 -> Cmaj9）
                let (a1l, a1r) = epiano_chord(t, 0.05, &[174.61, 220.0, 261.63, 329.63], 1.25, 0.32);
                let (a2l, a2r) = epiano_chord(t, 1.20, &[196.0, 246.94, 293.66, 329.63], 1.25, 0.32);
                let (a3l, a3r) = epiano_chord(t, 2.30, &[130.81, 261.63, 329.63, 392.0, 493.88], 0.85, 0.38);
                let top = bell_note(t, 2.35, 783.99, 1.8, 0.16) + bell_note(t, 2.75, 1046.5, 1.5, 0.14);
                ((a1l + a2l + a3l + top) * fade_out, (a1r + a2r + a3r + top) * fade_out)
            }
            "outro_upbeat" => {
                // 片尾轻快关注引导节奏
                let (b1l, b1r) = epiano_chord(t, 0.05, &[261.63, 329.63, 392.0], 1.4, 0.28);
                let (b2l, b2r) = epiano_chord(t, 0.95, &[220.0, 261.63, 329.63, 392.0], 1.4, 0.28);
                let (b3l, b3r) = epiano_chord(t, 1.85, &[174.61, 220.0, 261.63, 329.63], 1.3, 0.28);
                let (b4l, b4r) = epiano_chord(t, 2.65, &[196.0, 246.94, 293.66, 392.0], 0.95, 0.34);
                let melody = bell_note(t, 0.10, 523.25, 4.0, 0.20)
                    + bell_note(t, 0.50, 659.25, 4.0, 0.20)
                    + bell_note(t, 1.00, 783.99, 3.8, 0.22)
                    + bell_note(t, 1.90, 659.25, 3.8, 0.20)
                    + bell_note(t, 2.70, 783.99, 2.4, 0.24)
                    + bell_note(t, 3.05, 1046.5, 1.8, 0.22);
                ((b1l + b2l + b3l + b4l + melody) * fade_out, (b1r + b2r + b3r + b4r + melody * 0.94) * fade_out)
            }
            _ => (0.0, 0.0),
        };
        pcm.push((left.clamp(-0.98, 0.98) * 32767.0).round() as i16);
        pcm.push((right.clamp(-0.98, 0.98) * 32767.0).round() as i16);
    }

    // 写入标准 44 字节 RIFF/WAVE 头 + 16-bit 立体声 PCM
    let data_bytes = (pcm.len() * 2) as u32;
    let riff_size = 36 + data_bytes;
    let mut wav = Vec::with_capacity((44 + data_bytes) as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&riff_size.to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&2u16.to_le_bytes()); // Stereo
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&(sample_rate * 4).to_le_bytes());
    wav.extend_from_slice(&4u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for s in pcm {
        wav.extend_from_slice(&s.to_le_bytes());
    }
    std::fs::write(&out_path, wav)?;
    Ok(out_path)
}

/// 生成内置音效或片头/片尾配乐并直接包装为可入轨的音频 Asset
pub async fn generate_sfx_asset(sfx_kind: String) -> AppResult<Asset> {
    let label = match sfx_kind.to_ascii_lowercase().as_str() {
        "whoosh" => "音效_轻风Whoosh.wav",
        "flip" => "音效_纸张翻页.wav",
        "ding" => "音效_高亮提示Ding.wav",
        "pop" => "音效_气泡点击Pop.wav",
        "intro_tech" => "片头配乐_科技开场.wav",
        "intro_warm" => "片头配乐_温暖知识.wav",
        "intro_cinematic" => "片头配乐_震撼重音.wav",
        "intro_minimal" => "片头配乐_极简铃音.wav",
        "outro_resolve" => "片尾配乐_舒缓收尾.wav",
        "outro_upbeat" => "片尾配乐_轻快引导.wav",
        _ => "音效_提示音.wav",
    }
    .to_string();
    let wav_path = tokio::task::spawn_blocking(move || generate_sfx_wav_file(&sfx_kind))
        .await
        .map_err(|e| AppError::Audio(format!("合成音效线程异常：{e}")))??;
    let (dur_ms, waveform) = analyze_audio_file(&wav_path, 60).unwrap_or((350, vec![0.4; 24]));
    Ok(Asset {
        id: format!("sfx_{}", Uuid::new_v4().simple()),
        name: label,
        kind: AssetKind::Audio,
        path: wav_path.to_string_lossy().to_string(),
        duration_ms: Some(dur_ms),
        width: None,
        height: None,
        waveform: Some(waveform),
        slide_index: None,
        slide_text: None,
        slide_notes: None,
        source_deck_id: None,
        html_meta: None,
    })
}

#[cfg(test)]
mod tests {
    use super::generate_sfx_wav_file;

    #[test]
    fn test_generate_all_sfx_variants() {
        for kind in [
            "click",
            "click_soft",
            "click_mechanical",
            "type",
            "type_mechanical",
            "type_typewriter",
            "type_soft",
            "whoosh",
            "whoosh_air",
        ] {
            let path = generate_sfx_wav_file(kind).expect("sfx should generate");
            let meta = std::fs::metadata(&path).expect("wav file should exist");
            assert!(meta.len() > 44, "wav for {kind} should contain PCM data");
        }
    }
}
