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
