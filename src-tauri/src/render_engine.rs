use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Stdio;

use tauri::{AppHandle, Emitter};

use crate::deps_manager::{hidden_command, resolve_ffmpeg};
use crate::error::{AppError, AppResult};
use crate::models::{
    Asset, AudioClip, ExportRequest, ProgressEvent, Project, TransitionType,
};

/**
 * FFmpeg 离线高质量渲染导出引擎
 * 将统一的 .lflow 多轨时间轴编译为确定的 FFmpeg filter_complex 计算图，
 * 精确处理封面片头、MP4 封面元数据、页间转场（无音画漂移）、配音裁切混音与 BGM 叠加。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

/// 单个待渲染的视频段（已合并封面片头与主轨道）
struct RenderVideoSegment {
    path: String,
    /// 逻辑持续时长（毫秒）
    duration_ms: u64,
    /// 退出转场类型
    transition_type: TransitionType,
    /// 退出转场时长（毫秒，已按前后段长度安全钳制）
    transition_ms: u64,
}

/// 将枚举转场映射为 FFmpeg xfade 支持的转场名称
fn map_xfade_name(kind: &TransitionType) -> Option<&'static str> {
    match kind {
        TransitionType::None => None,
        TransitionType::Fade => Some("fadeblack"),
        TransitionType::Dissolve => Some("fade"),
        TransitionType::WipeLeft => Some("wipeleft"),
        TransitionType::WipeRight => Some("wiperight"),
        TransitionType::SlideLeft => Some("slideleft"),
        TransitionType::ZoomIn => Some("zoomin"),
    }
}

/// 构建最终待渲染的视频片段序列（含可选封面片头）
fn build_video_segments(project: &Project, asset_map: &HashMap<&str, &Asset>) -> AppResult<Vec<RenderVideoSegment>> {
    let mut segments: Vec<RenderVideoSegment> = Vec::new();

    // 1. 如果配置了封面且片头展示时长 > 0，将封面放在序列最前面
    if let Some(cover_id) = &project.cover.asset_id {
        if project.cover.intro_duration_ms > 0 {
            if let Some(asset) = asset_map.get(cover_id.as_str()) {
                if Path::new(&asset.path).is_file() {
                    segments.push(RenderVideoSegment {
                        path: asset.path.clone(),
                        duration_ms: project.cover.intro_duration_ms.max(200),
                        transition_type: project.cover.transition.kind.clone(),
                        transition_ms: project.cover.transition.duration_ms,
                    });
                }
            }
        }
    }

    // 2. 追加主轨道全部有效片段
    for clip in &project.timeline.main_track {
        let Some(asset) = asset_map.get(clip.asset_id.as_str()) else {
            continue;
        };
        if !Path::new(&asset.path).is_file() {
            return Err(AppError::Render(format!(
                "素材文件丢失，无法导出：{}",
                asset.path
            )));
        }
        segments.push(RenderVideoSegment {
            path: asset.path.clone(),
            duration_ms: clip.duration_ms.max(200),
            transition_type: clip.transition_out.kind.clone(),
            transition_ms: clip.transition_out.duration_ms,
        });
    }

    if segments.is_empty() {
        return Err(AppError::Render(
            "时间轴主轨道为空，请先导入 PPT 页面或封面图片后再导出。".to_string(),
        ));
    }

    // 3. 安全钳制转场时长：确保不超过当前段和下一段时长的一半，且最后一个片段不带退出转场
    let count = segments.len();
    for i in 0..count {
        if i + 1 == count || map_xfade_name(&segments[i].transition_type).is_none() {
            segments[i].transition_ms = 0;
        } else {
            let max_trans = (segments[i].duration_ms / 2)
                .min(segments[i + 1].duration_ms / 2)
                .min(2000);
            segments[i].transition_ms = segments[i].transition_ms.min(max_trans);
            if segments[i].transition_ms < 80 {
                segments[i].transition_ms = 0;
            }
        }
    }

    Ok(segments)
}

/// 筛选有效的音频片段（配音 + BGM，忽略静音与缺失文件）
fn collect_audio_clips<'a>(
    project: &'a Project,
    asset_map: &HashMap<&str, &'a Asset>,
) -> Vec<(&'a AudioClip, &'a Asset)> {
    let mut list = Vec::new();
    for clip in project
        .timeline
        .voice_track
        .iter()
        .chain(project.timeline.bgm_track.iter())
    {
        if clip.muted || clip.volume <= 0.001 || clip.trim_out_ms <= clip.trim_in_ms {
            continue;
        }
        if let Some(asset) = asset_map.get(clip.asset_id.as_str()) {
            if Path::new(&asset.path).is_file() {
                list.push((clip, *asset));
            }
        }
    }
    list
}

/// 解析最终选用的视频编码器（auto 模式优先尝试硬件加速）
fn choose_encoder(ffmpeg_path: &Path, requested: &str) -> String {
    if requested != "auto" && !requested.trim().is_empty() {
        return requested.to_string();
    }
    let output = hidden_command(ffmpeg_path)
        .args(["-hide_banner", "-encoders"])
        .output();
    if let Ok(out) = output {
        let text = String::from_utf8_lossy(&out.stdout);
        for hw in ["h264_nvenc", "h264_qsv", "h264_amf"] {
            if text.contains(hw) {
                return hw.to_string();
            }
        }
    }
    "libx264".to_string()
}

/// 根据编码器构造对应的质量参数
fn encoder_quality_args(encoder: &str, quality: u32) -> Vec<String> {
    let q = quality.clamp(16, 35).to_string();
    match encoder {
        "h264_nvenc" => vec!["-preset".into(), "p4".into(), "-cq".into(), q],
        "h264_qsv" => vec!["-preset".into(), "medium".into(), "-global_quality".into(), q],
        "h264_amf" => vec!["-quality".into(), "balanced".into(), "-qp_i".into(), q.clone(), "-qp_p".into(), q],
        _ => vec!["-preset".into(), "medium".into(), "-crf".into(), q],
    }
}

/// 异步执行视频导出，支持自动降级到 libx264 并实时推送进度事件
pub async fn export_project_video(app: AppHandle, req: ExportRequest) -> AppResult<String> {
    let ffmpeg_path = resolve_ffmpeg()?;
    let output_path = PathBuf::from(&req.output_path);
    if let Some(parent) = output_path.parent() {
        if !parent.exists() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let selected_encoder = choose_encoder(&ffmpeg_path, &req.encoder);
    let app_clone = app.clone();
    let req_clone = req.clone();
    let ffmpeg_clone = ffmpeg_path.clone();

    let result = tokio::task::spawn_blocking(move || -> AppResult<String> {
        match run_ffmpeg_export(&app_clone, &ffmpeg_clone, &req_clone, &selected_encoder) {
            Ok(out) => Ok(out),
            // 如果硬件编码器因驱动不支持等原因失败，自动回退到通用软件编码 libx264
            Err(err) if selected_encoder != "libx264" && req_clone.encoder == "auto" => {
                let _ = app_clone.emit(
                    "export-progress",
                    ProgressEvent {
                        task: "export".to_string(),
                        percent: 2.0,
                        message: format!(
                            "硬件编码 {selected_encoder} 不可用（{err}），自动切换至 libx264 重试..."
                        ),
                        done: false,
                    },
                );
                run_ffmpeg_export(&app_clone, &ffmpeg_clone, &req_clone, "libx264")
            }
            Err(err) => Err(err),
        }
    })
    .await
    .map_err(|e| AppError::Render(format!("导出线程异常中断：{e}")))??;

    Ok(result)
}

/// 构建并执行单次 FFmpeg 渲染任务
fn run_ffmpeg_export(
    app: &AppHandle,
    ffmpeg_path: &Path,
    req: &ExportRequest,
    encoder: &str,
) -> AppResult<String> {
    let project = &req.project;
    let width = project.meta.width.max(320) & !1; // 保证偶数分辨率兼容 yuv420p
    let height = project.meta.height.max(240) & !1;
    let fps = project.meta.fps.clamp(15, 60);

    let asset_map: HashMap<&str, &Asset> = project
        .assets
        .iter()
        .map(|a| (a.id.as_str(), a))
        .collect();

    let video_segs = build_video_segments(project, &asset_map)?;
    let audio_clips = collect_audio_clips(project, &asset_map);
    let total_video_ms: u64 = video_segs.iter().map(|s| s.duration_ms).sum();
    let total_secs = (total_video_ms as f64 / 1000.0).max(0.2);

    // 判断是否需要把封面作为 MP4 缩略图元数据（attached_pic）嵌入
    let thumb_path: Option<String> = if project.cover.embed_as_thumbnail {
        project
            .cover
            .asset_id
            .as_deref()
            .and_then(|id| asset_map.get(id))
            .map(|a| a.path.clone())
            .filter(|p| Path::new(p).is_file())
    } else {
        None
    };

    let emit = |pct: f32, msg: &str, done: bool| {
        let _ = app.emit(
            "export-progress",
            ProgressEvent {
                task: "export".to_string(),
                percent: pct,
                message: msg.to_string(),
                done,
            },
        );
    };

    emit(1.0, &format!("正在编排渲染管线（编码器：{encoder}）..."), false);

    let mut args: Vec<String> = vec!["-y".into(), "-hide_banner".into()];

    // 1. 注册视频图片输入源（多加 1 个退出转场时长，保证 xfade 后总时长与音频精确对齐）
    for seg in &video_segs {
        let input_dur_secs = (seg.duration_ms + seg.transition_ms) as f64 / 1000.0;
        args.push("-loop".into());
        args.push("1".into());
        args.push("-framerate".into());
        args.push(fps.to_string());
        args.push("-t".into());
        args.push(format!("{input_dur_secs:.3}"));
        args.push("-i".into());
        args.push(seg.path.clone());
    }

    // 2. 注册音频输入源
    let audio_input_start_idx = video_segs.len();
    for (_clip, asset) in &audio_clips {
        args.push("-i".into());
        args.push(asset.path.clone());
    }

    // 3. 若无有效音频，注入静音输入以生成标准音轨
    let mut dummy_silence_idx: Option<usize> = None;
    if audio_clips.is_empty() {
        dummy_silence_idx = Some(audio_input_start_idx);
        args.push("-f".into());
        args.push("lavfi".into());
        args.push("-t".into());
        args.push(format!("{total_secs:.3}"));
        args.push("-i".into());
        args.push("anullsrc=channel_layout=stereo:sample_rate=44100".into());
    }

    // 4. 若需嵌入封面元数据缩略图，追加为最后一个输入流
    let thumb_input_idx = if let Some(tp) = &thumb_path {
        let idx = video_segs.len()
            + audio_clips.len()
            + if dummy_silence_idx.is_some() { 1 } else { 0 };
        args.push("-i".into());
        args.push(tp.clone());
        Some(idx)
    } else {
        None
    };

    // 5. 构建 filter_complex 计算图
    let mut filters: Vec<String> = Vec::new();

    // 5a. 统一每个视频片段的分辨率、像素格式与帧率
    for i in 0..video_segs.len() {
        filters.push(format!(
            "[{i}:v]scale={width}:{height}:force_original_aspect_ratio=decrease,\
             pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=#0e1014,\
             setsar=1,fps={fps},format=yuv420p,setpts=PTS-STARTPTS[v{i}]"
        ));
    }

    // 5b. 串联页间转场或直接拼接
    let final_v_label = if video_segs.len() == 1 {
        "[v0]".to_string()
    } else {
        let mut current_label = "v0".to_string();
        let mut logical_elapsed_ms: u64 = video_segs[0].duration_ms;

        for i in 0..(video_segs.len() - 1) {
            let next_in = format!("v{}", i + 1);
            let out_label = format!("vx{i}");
            let trans_ms = video_segs[i].transition_ms;

            if let Some(xfade_name) = map_xfade_name(&video_segs[i].transition_type) {
                if trans_ms > 0 {
                    let dur_s = trans_ms as f64 / 1000.0;
                    // 转场起始偏移 = 累积逻辑时长，因为前一段已多延长了 trans_ms
                    let offset_s = logical_elapsed_ms as f64 / 1000.0;
                    filters.push(format!(
                        "[{current_label}][{next_in}]xfade=transition={xfade_name}:duration={dur_s:.3}:offset={offset_s:.3}[{out_label}]"
                    ));
                } else {
                    filters.push(format!("[{current_label}][{next_in}]concat=n=2:v=1:a=0[{out_label}]"));
                }
            } else {
                filters.push(format!("[{current_label}][{next_in}]concat=n=2:v=1:a=0[{out_label}]"));
            }

            logical_elapsed_ms += video_segs[i + 1].duration_ms;
            current_label = out_label;
        }
        format!("[{current_label}]")
    };

    // 5c. 音频轨道裁切、音量增益、淡入淡出、时间轴延迟定位与混音
    let final_a_label = if audio_clips.is_empty() {
        format!("[{}:a]", dummy_silence_idx.unwrap())
    } else {
        let mut mix_inputs = Vec::with_capacity(audio_clips.len());
        for (idx, (clip, _asset)) in audio_clips.iter().enumerate() {
            let in_idx = audio_input_start_idx + idx;
            let trim_start = clip.trim_in_ms as f64 / 1000.0;
            let trim_end = clip.trim_out_ms as f64 / 1000.0;
            let clip_dur = (clip.trim_out_ms - clip.trim_in_ms) as f64 / 1000.0;
            let vol = clip.volume.clamp(0.0, 2.5);

            let mut chain = format!(
                "atrim=start={trim_start:.3}:end={trim_end:.3},asetpts=PTS-STARTPTS,\
                 aformat=sample_rates=44100:channel_layouts=stereo,volume={vol:.3}"
            );
            if clip.fade_in_ms > 0 {
                let fi = (clip.fade_in_ms as f64 / 1000.0).min(clip_dur / 2.0);
                chain.push_str(&format!(",afade=t=in:st=0:d={fi:.3}"));
            }
            if clip.fade_out_ms > 0 {
                let fo = (clip.fade_out_ms as f64 / 1000.0).min(clip_dur / 2.0);
                let st = (clip_dur - fo).max(0.0);
                chain.push_str(&format!(",afade=t=out:st={st:.3}:d={fo:.3}"));
            }
            if clip.start_ms > 0 {
                chain.push_str(&format!(",adelay={}|{}", clip.start_ms, clip.start_ms));
            }
            // 超出主视频总时长的音频进行安全裁切，避免黑屏尾巴
            filters.push(format!("[{in_idx}:a]{chain}[a{idx}]"));
            mix_inputs.push(format!("[a{idx}]"));
        }

        if mix_inputs.len() == 1 {
            filters.push(format!(
                "{}apad=whole_dur={total_secs:.3},atrim=0:{total_secs:.3}[aout]",
                mix_inputs[0]
            ));
        } else {
            filters.push(format!(
                "{}amix=inputs={}:normalize=0:dropout_transition=0,\
                 apad=whole_dur={total_secs:.3},atrim=0:{total_secs:.3}[aout]",
                mix_inputs.join(""),
                mix_inputs.len()
            ));
        }
        "[aout]".to_string()
    };

    // 将超长 filter_complex 写入临时脚本文件，避免突破 Windows 命令行长度限制
    let filter_script_path = tempfile::NamedTempFile::new()
        .map_err(|e| AppError::Render(format!("创建临时滤镜脚本失败：{e}")))?;
    std::fs::write(filter_script_path.path(), filters.join(";"))?;

    args.push("-filter_complex_script".into());
    args.push(filter_script_path.path().to_string_lossy().to_string());

    // 映射视频与音频主输出
    args.push("-map".into());
    args.push(final_v_label);
    args.push("-map".into());
    args.push(final_a_label);

    // 若存在封面缩略图输入，映射为 attached_pic 封面流
    if let Some(t_idx) = thumb_input_idx {
        args.push("-map".into());
        args.push(format!("{t_idx}:v:0"));
        args.push("-c:v:1".into());
        args.push("copy".into());
        args.push("-disposition:v:1".into());
        args.push("attached_pic".into());
    }

    // 主视频流编码参数
    args.push("-c:v:0".into());
    args.push(encoder.to_string());
    args.extend(encoder_quality_args(encoder, req.quality));
    args.push("-pix_fmt:v:0".into());
    args.push("yuv420p".into());

    // 音频编码参数
    args.push("-c:a".into());
    args.push("aac".into());
    args.push("-b:a".into());
    args.push("192k".into());
    args.push("-ar".into());
    args.push("44100".into());

    // 输出时长严格锁死为时间轴总时长，并启用网页秒开 faststart
    args.push("-t".into());
    args.push(format!("{total_secs:.3}"));
    args.push("-movflags".into());
    args.push("+faststart".into());

    // 实时机器可读进度输出
    args.push("-progress".into());
    args.push("pipe:1".into());
    args.push("-nostats".into());
    args.push(req.output_path.clone());

    let mut child = hidden_command(ffmpeg_path)
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    // 在后台线程收集 stderr 以便失败时返回完整原因
    let stderr_handle = std::thread::spawn(move || -> String {
        let mut buf = String::new();
        if let Some(err_pipe) = stderr {
            let reader = BufReader::new(err_pipe);
            for line in reader.lines().map_while(Result::ok) {
                if buf.len() < 4096 {
                    buf.push_str(&line);
                    buf.push('\n');
                } else {
                    // 只保留最后一段错误信息，避免日志无限增长
                    let tail_start = buf.len().saturating_sub(2048);
                    buf = buf[tail_start..].to_string();
                    buf.push_str(&line);
                    buf.push('\n');
                }
            }
        }
        buf
    });

    if let Some(out_pipe) = stdout {
        let reader = BufReader::new(out_pipe);
        for line in reader.lines().map_while(Result::ok) {
            if let Some(val) = line.strip_prefix("out_time_us=") {
                if let Ok(us) = val.trim().parse::<u64>() {
                    let cur_secs = us as f64 / 1_000_000.0;
                    let pct = ((cur_secs / total_secs) * 96.0).clamp(2.0, 98.0) as f32;
                    emit(
                        pct,
                        &format!("正在渲染输出 ({cur_secs:.1}s / {total_secs:.1}s)..."),
                        false,
                    );
                }
            }
        }
    }

    let status = child.wait()?;
    let stderr_text = stderr_handle.join().unwrap_or_default();

    if !status.success() {
        return Err(AppError::Render(format!(
            "FFmpeg 退出码 {:?}：{}",
            status.code(),
            stderr_text.trim()
        )));
    }

    emit(100.0, "导出完成！", true);
    Ok(req.output_path.clone())
}
