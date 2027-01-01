use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Emitter};

use crate::deps_manager::{hidden_command, probe_video_encoder, resolve_ffmpeg, resolve_ffprobe};
use crate::error::{AppError, AppResult};
use crate::job_manager;
use crate::models::{
    AnnotationClip, AnnotationKind, Asset, AssetKind, AudioClip, CanvasStyleConfig, ExportRequest,
    FocusZoomKeyframe, MotionPreset, OverlayClip, OverlayShape, ProgressEvent, Project,
    SubtitleItem, TransitionType, VolumeKeyframe,
};

/**
 * FFmpeg 离线高质量渲染导出引擎
 * 将统一的 .lflow 多轨时间轴编译为确定的 FFmpeg filter_complex 计算图，
 * 精确处理封面片头、MP4 封面元数据、页间转场（无音画漂移）、变速、局部聚焦缩放、
 * 隐私打码与标注、双语字幕、人声降噪与响度归一化、BGM 闪避以及一键横竖屏双出。
 *
 * @author luyongqiang
 * @date 2026-12-20
 */

/// 单个待渲染的视频段（已合并封面片头、静态 PPT 与原生动画视频片段）
struct RenderVideoSegment {
    path: String,
    /// 是否为视频/原生动画片段（true 时启用 tpad 末帧定格补齐语音时长）
    is_video: bool,
    /// 视频片段入点偏移（毫秒，用于主轨道视频分割/裁剪）
    trim_in_ms: u64,
    /// 静态画面运镜预设
    motion: MotionPreset,
    /// 播放倍速（0.25 ~ 4.0）
    speed: f32,
    /// 可选变速曲线预设："none" | "montage" | "hero" | "flash" | "bullet"
    speed_ramp_preset: Option<String>,
    /// 局部放大聚焦关键帧
    zoom_keyframes: Vec<FocusZoomKeyframe>,
    /// 逻辑持续时长（毫秒）
    duration_ms: u64,
    /// 退出转场类型
    transition_type: TransitionType,
    /// 退出转场时长（毫秒，已按前后段长度安全钳制）
    transition_ms: u64,
    /// 可选翻页音效类型：whoosh | flip | pop
    transition_sfx: Option<String>,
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
        TransitionType::SlideRight => Some("slideright"),
        TransitionType::SlideUp => Some("slideup"),
        TransitionType::SlideDown => Some("slidedown"),
        TransitionType::SmoothLeft => Some("smoothleft"),
        TransitionType::CircleOpen => Some("circleopen"),
        TransitionType::Pixelize => Some("pixelize"),
        TransitionType::ZoomIn => Some("zoomin"),
        TransitionType::WhipPan => Some("smoothright"),
        TransitionType::FlashWhite => Some("fadewhite"),
        TransitionType::Glitch => Some("pixelize"),
    }
}

/// 构建最终待渲染的视频片段序列（含可选封面片头）
fn build_video_segments(
    project: &Project,
    asset_map: &HashMap<&str, &Asset>,
) -> AppResult<Vec<RenderVideoSegment>> {
    let mut segments: Vec<RenderVideoSegment> = Vec::new();

    // 1. 如果配置了封面且片头展示时长 > 0，将封面放在序列最前面
    if let Some(cover_id) = &project.cover.asset_id {
        if project.cover.intro_duration_ms > 0 {
            if let Some(asset) = asset_map.get(cover_id.as_str()) {
                if Path::new(&asset.path).is_file() {
                    segments.push(RenderVideoSegment {
                        path: asset.path.clone(),
                        is_video: asset.kind == AssetKind::Video,
                        trim_in_ms: 0,
                        motion: MotionPreset::None,
                        speed: 1.0,
                        speed_ramp_preset: None,
                        zoom_keyframes: Vec::new(),
                        duration_ms: project.cover.intro_duration_ms.max(200),
                        transition_type: project.cover.transition.kind.clone(),
                        transition_ms: project.cover.transition.duration_ms,
                        transition_sfx: project.cover.transition.sfx.clone(),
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
            is_video: asset.kind == AssetKind::Video,
            trim_in_ms: clip.trim_in_ms,
            motion: clip.motion.clone(),
            speed: clip.speed.clamp(0.25, 4.0),
            speed_ramp_preset: clip.speed_ramp_preset.clone(),
            zoom_keyframes: clip.zoom_keyframes.clone(),
            duration_ms: clip.duration_ms.max(200),
            transition_type: clip.transition_out.kind.clone(),
            transition_ms: clip.transition_out.duration_ms,
            transition_sfx: clip.transition_out.sfx.clone(),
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

/// 将毫秒格式化为 ASS 字幕时间戳（H:MM:SS.CC）
fn format_ass_time(ms: u64) -> String {
    let total_cs = ms / 10;
    let cs = total_cs % 100;
    let total_s = total_cs / 100;
    let s = total_s % 60;
    let total_m = total_s / 60;
    let m = total_m % 60;
    let h = total_m / 60;
    format!("{h}:{m:02}:{s:02}.{cs:02}")
}

/// 将 #RRGGBB 与透明度（0=完全不透明, 1=完全透明）转换为 ASS &HAABBGGRR 颜色
fn hex_to_ass_color(hex: &str, alpha_transparency: f32) -> String {
    let clean = hex.trim().trim_start_matches('#');
    let (r, g, b) = if clean.len() == 6 {
        let rv = u8::from_str_radix(&clean[0..2], 16).unwrap_or(255);
        let gv = u8::from_str_radix(&clean[2..4], 16).unwrap_or(255);
        let bv = u8::from_str_radix(&clean[4..6], 16).unwrap_or(255);
        (rv, gv, bv)
    } else {
        (255, 255, 255)
    };
    let aa = (alpha_transparency.clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("&H{aa:02X}{b:02X}{g:02X}{r:02X}")
}

/// 转义 Windows 文件路径以安全用于 FFmpeg filter_complex 参数
fn escape_ffmpeg_filter_path(path: &Path) -> String {
    path.to_string_lossy()
        .replace('\\', "/")
        .replace(':', "\\:")
        .replace('\'', "\\'")
}

/// 构造 FFmpeg 级联 atempo 滤镜链以支持 0.25x ~ 4.0x 全区间变速
fn build_atempo_chain(speed: f32) -> String {
    let mut rem = speed.clamp(0.25, 4.0);
    if (rem - 1.0).abs() < 0.005 {
        return String::new();
    }
    let mut parts = Vec::new();
    while rem > 2.0 {
        parts.push("atempo=2.0".to_string());
        rem /= 2.0;
    }
    while rem < 0.5 {
        parts.push("atempo=0.5".to_string());
        rem /= 0.5;
    }
    if (rem - 1.0).abs() >= 0.005 {
        parts.push(format!("atempo={rem:.4}"));
    }
    parts.join(",")
}

/// 构造严格单调递增的 FFmpeg 变速曲线 setpts 滤镜（不改变总时长、不产生回退帧）
fn build_speed_ramp_setpts(preset: Option<&str>, base_speed: f32, target_dur_s: f64) -> Option<String> {
    let p = preset.unwrap_or("none");
    if p.is_empty() || p == "none" {
        return None;
    }
    let dur = target_dur_s.max(0.2);
    let spd = base_speed.clamp(0.25, 4.0);
    // 归一化输入进度 u = clip(T / src_dur, 0, 1)，保证导数恒正避免乱序帧
    let src_dur = (dur * spd as f64).max(0.2);
    let curve_expr = match p {
        // 快 -> 慢 -> 快
        "montage" => "p-0.11*sin(2*PI*p)",
        // 慢 -> 快（高燃收尾）
        "hero" => "p+0.18*sin(PI*p)",
        // 快 -> 慢（聚焦结尾）
        "flash" => "p-0.18*sin(PI*p)",
        // 子弹时间（中段强慢放）
        "bullet" => "p-0.13*sin(2*PI*p)",
        _ => return None,
    };
    let expr = curve_expr.replace('p', &format!("clip((PTS-STARTPTS)*TB/{src_dur:.4},0,1)"));
    Some(format!("setpts='({expr})*{dur:.4}/TB'"))
}

/// 构造基于关键帧的 FFmpeg 分段线性音量包络表达式（适用于 volume='...':eval=frame）
fn build_volume_envelope_expr(kfs: &[VolumeKeyframe], base_vol: f32) -> Option<String> {
    if kfs.is_empty() {
        return None;
    }
    let mut sorted: Vec<(f64, f64)> = kfs
        .iter()
        .map(|k| (k.time_ms as f64 / 1000.0, (k.volume.clamp(0.0, 2.5) * base_vol.clamp(0.0, 2.5)) as f64))
        .collect();
    sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
    sorted.dedup_by(|a, b| (a.0 - b.0).abs() < 0.005);
    if sorted.len() == 1 {
        return Some(format!("{:.3}", sorted[0].1.clamp(0.0, 2.5)));
    }
    // 从右向左嵌套 if(lt(t, t_next), lerp, ...)
    let last_v = sorted.last().unwrap().1.clamp(0.0, 2.5);
    let mut expr = format!("{last_v:.3}");
    for w in sorted.windows(2).rev() {
        let (t0, v0) = w[0];
        let (t1, v1) = w[1];
        let dt = (t1 - t0).max(0.001);
        let dv = v1 - v0;
        let seg_expr = if dv.abs() < 0.001 {
            format!("{v0:.3}")
        } else {
            format!("{v0:.3}+({dv:.3})*(t-{t0:.3})/{dt:.3}")
        };
        expr = format!("if(lt(t,{t1:.3}),{seg_expr},{expr})");
    }
    let (first_t, first_v) = sorted[0];
    expr = format!("if(lt(t,{first_t:.3}),{first_v:.3},{expr})");
    Some(expr)
}


/// 构造局部放大聚焦关键帧滤镜链（使用 FFmpeg 帧级 scale + crop 平滑聚焦）
/// 修复：此前只渲染第一个关键帧，同一片段内添加多个聚焦点时其余全部丢失；
/// 现按顺序串联全部关键帧（各关键帧时间区间互不重叠时逐段生效，与预览一致）。
fn build_focus_zoom_filter(kfs: &[FocusZoomKeyframe], width: u32, height: u32) -> Option<String> {
    let mut parts = Vec::new();
    for kf in kfs
        .iter()
        .filter(|k| k.end_ms > k.start_ms && k.zoom > 1.01)
    {
        let s = kf.start_ms as f64 / 1000.0;
        let e = kf.end_ms as f64 / 1000.0;
        let tr = (kf.transition_ms.max(80) as f64 / 1000.0)
            .min((e - s) / 2.2)
            .max(0.05);
        let z_delta = (kf.zoom.clamp(1.1, 3.0) - 1.0) as f64;
        let cx = kf.center_x.clamp(0.1, 0.9) as f64;
        let cy = kf.center_y.clamp(0.1, 0.9) as f64;
        // 使用 Smoothstep (3r^2 - 2r^3) 平滑缓动曲线，推拉镜头更自然
        let r_in = format!("min(max((t-{s:.3})/{tr:.3},0),1)");
        let r_out = format!("min(max(({e:.3}-t)/{tr:.3},0),1)");
        let ramp = format!("({r_in}*{r_in}*(3-2*{r_in}))*({r_out}*{r_out}*(3-2*{r_out}))");
        let z_expr = format!("1+{z_delta:.4}*({ramp})");
        parts.push(format!(
            "scale=w='trunc({width}*({z_expr})/2)*2':h='trunc({height}*({z_expr})/2)*2':eval=frame,\
             crop={width}:{height}:x='max(0,min(iw-{width},iw*{cx:.4}-{width}/2))':y='max(0,min(ih-{height},ih*{cy:.4}-{height}/2))'"
        ));
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(","))
    }
}

/// 构造视频片段等比适配画幅的「环境模糊延展填充」滤镜链（替代纯色黑边 pad）
/// 原理：底层取视频自身低分辨率放大+模糊铺满全画幅，上层按原比例等比居中叠加；
/// 既能完整保留原始画面内容，又消除比例不一致时的生硬黑竖条，局部放大推近时边缘过渡也更自然。
/// in_spec 为空串表示 -vf 默认未命名输入，out_spec 为空串表示 -vf 默认未命名输出。
fn build_ambient_fit_chain(
    in_spec: &str,
    out_spec: &str,
    width: u32,
    height: u32,
    tag: &str,
) -> String {
    format!(
        "{in_spec}split=2[ambr{tag}][ambs{tag}];\
         [ambs{tag}]scale=320:180:force_original_aspect_ratio=increase,crop=320:180,boxblur=16:2,\
         scale={width}:{height}:flags=bicubic,setsar=1,format=yuv420p[ambb{tag}];\
         [ambr{tag}]scale={width}:{height}:force_original_aspect_ratio=decrease,setsar=1,format=yuv420p[ambf{tag}];\
         [ambb{tag}][ambf{tag}]overlay=(W-w)/2:(H-h)/2{out_spec}"
    )
}

/// 计算指定成片时间轴时刻的局部聚焦放大变换（与 PreviewCanvas 的 focusScale / tx / ty 完全同口径）
/// 返回 (缩放倍率 scale, 平移像素 tx, 平移像素 ty)，供导出端光标与点击波纹在放大推近时跟随目标位置同步移动
fn focus_transform_at(project: &Project, timeline_ms: u64, cw: f64, ch: f64) -> (f64, f64, f64) {
    let mut cursor = if project.cover.asset_id.is_some() {
        project.cover.intro_duration_ms
    } else {
        0
    };
    for clip in &project.timeline.main_track {
        let clip_end = cursor.saturating_add(clip.duration_ms);
        if timeline_ms >= cursor && timeline_ms <= clip_end {
            let local_ms = (timeline_ms - cursor) as f64;
            for kf in &clip.zoom_keyframes {
                let s_ms = kf.start_ms as f64;
                let e_ms = kf.end_ms as f64;
                if local_ms >= s_ms && local_ms <= e_ms && kf.zoom > 1.01 && e_ms > s_ms {
                    let tr_ms = (kf.transition_ms.max(80) as f64)
                        .min((e_ms - s_ms) / 2.2)
                        .max(50.0);
                    let rise = ((local_ms - s_ms) / tr_ms).clamp(0.0, 1.0);
                    let fall = ((e_ms - local_ms) / tr_ms).clamp(0.0, 1.0);
                    let smooth = (rise * rise * (3.0 - 2.0 * rise)) * (fall * fall * (3.0 - 2.0 * fall));
                    let z_max = (kf.zoom as f64).clamp(1.1, 3.0);
                    let scale = 1.0 + (z_max - 1.0) * smooth;
                    let fx = (kf.center_x as f64).clamp(0.1, 0.9);
                    let fy = (kf.center_y as f64).clamp(0.1, 0.9);
                    let tx = (cw - cw * scale).max((cw * 0.5 - fx * cw * scale).min(0.0));
                    let ty = (ch - ch * scale).max((ch * 0.5 - fy * ch * scale).min(0.0));
                    return (scale, tx, ty);
                }
            }
            return (1.0, 0.0, 0.0);
        }
        cursor = clip_end;
    }
    (1.0, 0.0, 0.0)
}

/// 将工程字幕轨与文字/箭头标注生成标准 ASS 内容（支持双语副字幕与绝对坐标标签）
fn generate_ass_content(
    subtitles: &[SubtitleItem],
    annotations: &[AnnotationClip],
    width: u32,
    height: u32,
) -> String {
    let margin_v = if height > width {
        (height as f32 * 0.14).round() as u32
    } else {
        (height as f32 * 0.065).round() as u32
    };
    let base_size = subtitles
        .first()
        .map(|s| s.font_size)
        .unwrap_or(44)
        .clamp(18, 96);

    let mut ass = format!(
        "[Script Info]\n\
         ScriptType: v4.00+\n\
         PlayResX: {width}\n\
         PlayResY: {height}\n\
         WrapStyle: 0\n\
         ScaledBorderAndShadow: yes\n\n\
         [V4+ Styles]\n\
         Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, \
         Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, \
         Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n\
         Style: Default,Microsoft YaHei,{base_size},&H00FFFFFF,&H000000FF,&H80000000,&H80000000,\
         0,0,0,0,100,100,0,0,3,10,0,2,48,48,{margin_v},1\n\
         Style: Callout,Microsoft YaHei,34,&H00FFFFFF,&H000000FF,&H20000000,&H20000000,\
         -1,0,0,0,100,100,0,0,3,12,0,5,16,16,16,1\n\n\
         [Events]\n\
         Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    );

    for item in subtitles {
        if item.text.trim().is_empty() || item.end_ms <= item.start_ms {
            continue;
        }
        let start = format_ass_time(item.start_ms);
        let end = format_ass_time(item.end_ms);
        let primary = hex_to_ass_color(&item.color, 0.0);
        let hl_hex = item.highlight_color.as_deref().unwrap_or("#facc15");
        let highlight = hex_to_ass_color(hl_hex, 0.0);
        let bg_trans = 1.0 - item.background_opacity.clamp(0.0, 1.0);
        let bg_color = hex_to_ass_color("#000000", bg_trans);
        let font_sz = item.font_size.clamp(18, 96);
        let preset = item.style_preset.as_deref().unwrap_or("classic");

        let esc = |s: &str| {
            s.replace('\\', "\\\\")
                .replace('{', "\\{")
                .replace('}', "\\}")
                .replace('\n', "\\N")
        };

        let main_body = if preset == "karaoke" {
            let dur_cs = ((item.end_ms - item.start_ms) / 10).max(10);
            let tokens: Vec<String> = if item.text.contains(' ') {
                item.text
                    .split_inclusive(' ')
                    .map(|t| esc(t))
                    .collect()
            } else {
                item.text.chars().map(|ch| esc(&ch.to_string())).collect()
            };
            let n = tokens.len().max(1) as u64;
            let base_cs = (dur_cs / n).max(4);
            tokens
                .into_iter()
                .map(|t| format!("{{\\kf{base_cs}}}{t}"))
                .collect::<String>()
        } else {
            esc(&item.text)
        };

        let style_tags = match preset {
            "karaoke" => format!(
                "{{\\fs{font_sz}\\c{highlight}\\2c{primary}\\bord3\\shad1\\3c&H00000000&}}"
            ),
            "pill" => format!(
                "{{\\fs{font_sz}\\c{primary}\\bord14\\3c{bg_color}\\4c{bg_color}\\shad0}}"
            ),
            "neon" => format!(
                "{{\\fs{font_sz}\\c{primary}\\bord4\\shad3\\3c{highlight}\\4c{highlight}}}"
            ),
            "outline" => format!(
                "{{\\fs{font_sz}\\c{primary}\\bord4\\shad2\\3c&H00000000&\\4c&H60000000&}}"
            ),
            _ => format!("{{\\fs{font_sz}\\c{primary}\\3c{bg_color}\\4c{bg_color}}}"),
        };

        let sec_part = if let Some(sec) = &item.secondary_text {
            let trimmed = sec.trim();
            if !trimmed.is_empty() {
                let sub_sz = ((font_sz as f32 * 0.74).round() as u32).max(16);
                let esc_sec = esc(trimmed);
                format!("\\N{{\\fs{sub_sz}\\c&H00E4E4E7&}}{esc_sec}")
            } else {
                String::new()
            }
        } else {
            String::new()
        };
        ass.push_str(&format!(
            "Dialogue: 0,{start},{end},Default,,0,0,0,,{style_tags}{main_body}{sec_part}\n"
        ));
    }

    for ann in annotations {
        if ann.duration_ms < 50 {
            continue;
        }
        if ann.kind != AnnotationKind::Text && ann.kind != AnnotationKind::Arrow {
            continue;
        }
        let label_txt = match ann.kind {
            AnnotationKind::Arrow => ann
                .text
                .as_deref()
                .filter(|t| !t.trim().is_empty())
                .unwrap_or("➜"),
            AnnotationKind::Text => ann
                .text
                .as_deref()
                .filter(|t| !t.trim().is_empty())
                .unwrap_or(&ann.label),
            _ => continue,
        };
        let start = format_ass_time(ann.start_ms);
        let end = format_ass_time(ann.start_ms + ann.duration_ms);
        let px = (ann.x.clamp(0.05, 0.95) * width as f32).round() as u32;
        let py = (ann.y.clamp(0.05, 0.95) * height as f32).round() as u32;
        let bg = hex_to_ass_color(&ann.color, 0.12);
        let fs = if ann.kind == AnnotationKind::Arrow {
            56
        } else {
            32
        };
        let esc = label_txt
            .replace('\\', "\\\\")
            .replace('{', "\\{")
            .replace('}', "\\}")
            .replace('\n', "\\N");
        ass.push_str(&format!(
            "Dialogue: 1,{start},{end},Callout,,0,0,0,,{{\\an5\\pos({px},{py})\\fs{fs}\\c&H00FFFFFF&\\3c{bg}\\4c{bg}}}{esc}\n"
        ));
    }

    ass
}

/// 筛选有效的音频片段并标记来源轨道（is_bgm）与闪避开关
fn collect_audio_clips<'a>(
    project: &'a Project,
    asset_map: &HashMap<&str, &'a Asset>,
) -> Vec<(&'a AudioClip, &'a Asset, bool)> {
    let mut list = Vec::new();
    for clip in &project.timeline.voice_track {
        if clip.muted || clip.volume <= 0.001 || clip.trim_out_ms <= clip.trim_in_ms {
            continue;
        }
        if let Some(asset) = asset_map.get(clip.asset_id.as_str()) {
            if Path::new(&asset.path).is_file() {
                list.push((clip, *asset, false));
            }
        }
    }
    for clip in &project.timeline.bgm_track {
        if clip.muted || clip.volume <= 0.001 || clip.trim_out_ms <= clip.trim_in_ms {
            continue;
        }
        if let Some(asset) = asset_map.get(clip.asset_id.as_str()) {
            if Path::new(&asset.path).is_file() {
                list.push((clip, *asset, true));
            }
        }
    }
    list
}

/// 解析最终选用的视频编码器（auto 模式逐个实测硬件编码器可用性）
/// 修复：此前仅检查 `-encoders` 列表文本，编码器"存在"不代表"可用"
/// （缺驱动 / 无显存 / 许可证缺失时列表包含但初始化失败，导致整次导出报错回退）；
/// 现在真实编码一帧黑屏画面验证通过后才选用。
fn choose_encoder(ffmpeg_path: &Path, requested: &str) -> String {
    if requested != "auto" && !requested.trim().is_empty() {
        // 用户手动指定的编码器同样先实测初始化：不可用（如误选 NVENC/AMF）时自动改走本机可用编码器
        if probe_video_encoder(ffmpeg_path, requested) {
            return requested.to_string();
        }
    }
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, String>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.get(ffmpeg_path) {
            return hit.clone();
        }
    }

    let candidates: &[&str] = if cfg!(target_os = "macos") {
        &["h264_videotoolbox"]
    } else {
        &["h264_nvenc", "h264_qsv", "h264_amf"]
    };
    let mut chosen = "libx264".to_string();
    for hw in candidates {
        if probe_video_encoder(ffmpeg_path, hw) {
            chosen = (*hw).to_string();
            break;
        }
    }
    if let Ok(mut guard) = cache.lock() {
        guard.insert(ffmpeg_path.to_path_buf(), chosen.clone());
    }
    chosen
}

/// 根据编码器构造对应的质量参数
fn encoder_quality_args(encoder: &str, quality: u32) -> Vec<String> {
    let clamped = quality.clamp(16, 35);
    let q = clamped.to_string();
    match encoder {
        "h264_videotoolbox" => {
            // VideoToolbox 质量值 1..100（越高画质越好），由 CRF(16..35) 映射过来
            let vt_q = (100u32.saturating_sub((clamped - 16) * 3)).clamp(45, 82);
            vec!["-q:v".into(), vt_q.to_string()]
        }
        "h264_nvenc" => vec!["-preset".into(), "p4".into(), "-cq".into(), q],
        "h264_qsv" => vec![
            "-preset".into(),
            "medium".into(),
            "-global_quality".into(),
            q,
        ],
        "h264_amf" => vec![
            "-quality".into(),
            "balanced".into(),
            "-qp_i".into(),
            q.clone(),
            "-qp_p".into(),
            q,
        ],
        _ => vec!["-preset".into(), "medium".into(), "-crf".into(), q],
    }
}

/// 后台空闲预渲染状态摘要
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrerenderStatus {
    pub total_heavy: usize,
    pub cache_hits: usize,
    pub newly_rendered: usize,
}

fn collect_heavy_segments(project: &Project) -> (u32, u32, u32, Vec<(String, RenderVideoSegment)>) {
    let width = project.meta.width.max(320) & !1;
    let height = project.meta.height.max(240) & !1;
    let fps = project.meta.fps.clamp(15, 60);
    let asset_map: HashMap<&str, &Asset> =
        project.assets.iter().map(|a| (a.id.as_str(), a)).collect();
    let Ok(video_segs) = build_video_segments(project, &asset_map) else {
        return (width, height, fps, Vec::new());
    };
    const PRERENDER_ENCODER_KEY: &str = "prerender-x264-crf18-ambient1";
    let mut heavy: Vec<(String, RenderVideoSegment)> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for seg in video_segs {
        let is_heavy = seg.motion == MotionPreset::None
            && (!seg.zoom_keyframes.is_empty()
                || (seg.is_video && (seg.speed - 1.0).abs() >= 0.01));
        if !is_heavy {
            continue;
        }
        let zoom_json = serde_json::to_string(&seg.zoom_keyframes).unwrap_or_default();
        let motion_key = format!("{:?}", seg.motion);
        let fp = crate::export_cache::compute_segment_fingerprint(
            &seg.path,
            seg.is_video,
            seg.trim_in_ms,
            seg.duration_ms + seg.transition_ms,
            seg.speed,
            &motion_key,
            &zoom_json,
            width,
            height,
            fps,
            PRERENDER_ENCODER_KEY,
        );
        if seen.insert(fp.clone()) {
            heavy.push((fp, seg));
        }
    }
    (width, height, fps, heavy)
}

/// 快速查询当前工程耗时片段的缓存就绪数（不启动 FFmpeg）
pub fn get_prerender_readiness(project: &Project) -> PrerenderStatus {
    let (_, _, _, heavy) = collect_heavy_segments(project);
    let total_heavy = heavy.len();
    if total_heavy == 0 {
        return PrerenderStatus {
            total_heavy: 0,
            cache_hits: 0,
            newly_rendered: 0,
        };
    }
    let fps_list: Vec<String> = heavy.iter().map(|(fp, _)| fp.clone()).collect();
    let cached = crate::export_cache::lookup_cached_segments(&fps_list);
    let cache_hits = fps_list.iter().filter(|fp| cached.contains_key(*fp)).count();
    PrerenderStatus {
        total_heavy,
        cache_hits,
        newly_rendered: 0,
    }
}

static PRERENDER_EPOCH: AtomicU64 = AtomicU64::new(0);

/// 取消正在进行的后台预渲染批次（新编辑、播放或开始导出时立即协作式终止）
pub fn cancel_prerender() {
    PRERENDER_EPOCH.fetch_add(1, Ordering::SeqCst);
}

/// 编辑间隙低优先级后台预渲染耗时片段（单线程、复用 export_cache，与导出管线完全共享指纹）
pub async fn prerender_heavy_segments(project: Project) -> AppResult<PrerenderStatus> {
    let ffmpeg_path = resolve_ffmpeg()?;
    let my_epoch = PRERENDER_EPOCH.fetch_add(1, Ordering::SeqCst) + 1;
    tokio::task::spawn_blocking(move || -> AppResult<PrerenderStatus> {
        if PRERENDER_EPOCH.load(Ordering::SeqCst) != my_epoch {
            return Ok(PrerenderStatus {
                total_heavy: 0,
                cache_hits: 0,
                newly_rendered: 0,
            });
        }
        let (width, height, fps, heavy) = collect_heavy_segments(&project);
        let total_heavy = heavy.len();
        if total_heavy == 0 {
            return Ok(PrerenderStatus {
                total_heavy: 0,
                cache_hits: 0,
                newly_rendered: 0,
            });
        }

        let fps_list: Vec<String> = heavy.iter().map(|(fp, _)| fp.clone()).collect();
        let cached = crate::export_cache::lookup_cached_segments(&fps_list);
        let cache_hits = fps_list.iter().filter(|fp| cached.contains_key(*fp)).count();

        let pending: Vec<(String, RenderVideoSegment)> = heavy
            .into_iter()
            .filter(|(fp, _)| !cached.contains_key(fp))
            .collect();
        if pending.is_empty() {
            return Ok(PrerenderStatus {
                total_heavy,
                cache_hits,
                newly_rendered: 0,
            });
        }

        let tmp_dir = tempfile::tempdir()?;
        let mut rendered: Vec<(String, PathBuf)> = Vec::new();
        // 空闲预渲染最多使用 1 核半并发，避免影响预览播放流畅度
        let bg_threads = std::thread::available_parallelism()
            .map(|n| (n.get() / 4).max(1))
            .unwrap_or(1);
        for (idx, (fp, seg)) in pending.into_iter().enumerate() {
            if PRERENDER_EPOCH.load(Ordering::SeqCst) != my_epoch {
                break;
            }
            let tmp_out = tmp_dir.path().join(format!("bg_{idx}.mp4"));
            let args = build_prerender_args(&seg, width, height, fps, bg_threads, &tmp_out);
            if let Ok(out) = hidden_command(&ffmpeg_path).args(&args).output() {
                if PRERENDER_EPOCH.load(Ordering::SeqCst) != my_epoch {
                    break;
                }
                if out.status.success() && tmp_out.is_file() {
                    rendered.push((fp, tmp_out));
                }
            }
        }

        let newly_rendered = if !rendered.is_empty() {
            crate::export_cache::store_cached_segments(&rendered)
                .map(|m| m.len())
                .unwrap_or(0)
        } else {
            0
        };

        Ok(PrerenderStatus {
            total_heavy,
            cache_hits,
            newly_rendered,
        })
    })
    .await
    .map_err(|e| AppError::Render(format!("后台预渲染线程异常：{e}")))?
}

/// 异步执行视频导出，支持自动降级到 libx264、任务取消并实时推送进度事件
pub async fn export_project_video(app: AppHandle, req: ExportRequest) -> AppResult<String> {
    cancel_prerender();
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
    let job_id = req.job_id.clone().unwrap_or_default();
    // 注册协作式取消标记（旧版前端未传 job_id 时为空字符串，行为不变）
    job_manager::register(&job_id);
    let job_id_in = job_id.clone();

    let result = tokio::task::spawn_blocking(move || -> AppResult<String> {
        let (primary_out, final_enc) = match run_ffmpeg_export(&app_clone, &ffmpeg_clone, &req_clone, &selected_encoder, &job_id_in) {
            Ok(out) => (out, selected_encoder.clone()),
            // 任何非软件编码器失败（含手动指定硬编失败）都自动回退 libx264；用户主动取消时不重试
            Err(err) if selected_encoder != "libx264" && !job_manager::is_cancelled(&job_id_in) => {
                let _ = app_clone.emit(
                    "export-progress",
                    ProgressEvent {
                        task: "export".to_string(),
                        percent: 2.0,
                        message: format!(
                            "编码器 {selected_encoder} 不可用（{err}），自动切换至 libx264 重试..."
                        ),
                        done: false,
                    },
                );
                (
                    run_ffmpeg_export(&app_clone, &ffmpeg_clone, &req_clone, "libx264", &job_id_in)?,
                    "libx264".to_string(),
                )
            }
            Err(err) => return Err(err),
        };

        let targets = resolve_companion_targets(&req_clone);
        if !targets.is_empty() {
            let src = PathBuf::from(&primary_out);
            let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("output");
            let crop_mode = req_clone
                .vertical_crop_mode
                .as_deref()
                .unwrap_or("blur");
            let pointer_kfs = if crop_mode == "followPointer" {
                collect_pointer_keyframes(
                    &req_clone.project,
                    req_clone.range_start_ms,
                    req_clone.range_end_ms,
                    28,
                )
            } else {
                Vec::new()
            };
            let total_targets = targets.len();
            for (idx, (label, suffix, tw, th)) in targets.into_iter().enumerate() {
                if job_manager::is_cancelled(&job_id_in) {
                    return Err(AppError::Render("导出任务已取消".to_string()));
                }
                let out_path = src.with_file_name(format!("{stem}_{suffix}.mp4"));
                let (v_filter, effective_mode) = build_companion_filter(
                    req_clone.project.meta.width,
                    req_clone.project.meta.height,
                    tw,
                    th,
                    crop_mode,
                    &pointer_kfs,
                );
                let mode_note = match (crop_mode, effective_mode) {
                    ("followPointer", "followPointer") => "，跟随鼠标裁切",
                    ("followPointer", _) => "，无鼠标轨迹自动毛玻璃填充",
                    ("center", _) => "，居中裁切",
                    _ => "，毛玻璃填充",
                };
                let pct = 92.0 + (idx as f32 / total_targets as f32) * 7.0;
                let _ = app_clone.emit(
                    "export-progress",
                    ProgressEvent {
                        task: "export".to_string(),
                        percent: pct,
                        message: format!(
                            "正在生成 {label} 伴随版 ({}/{total_targets}{mode_note})...",
                            idx + 1
                        ),
                        done: false,
                    },
                );
                let mut v_args: Vec<String> = vec![
                    "-y".into(),
                    "-hide_banner".into(),
                    "-i".into(),
                    primary_out.clone(),
                    "-filter_complex".into(),
                    v_filter,
                    "-map".into(),
                    "[vout]".into(),
                    "-map".into(),
                    "0:a?".into(),
                    "-c:v".into(),
                    final_enc.clone(),
                ];
                v_args.extend(encoder_quality_args(&final_enc, req_clone.quality));
                v_args.extend([
                    "-pix_fmt".into(),
                    "yuv420p".into(),
                    "-c:a".into(),
                    "copy".into(),
                    "-movflags".into(),
                    "+faststart".into(),
                    out_path.to_string_lossy().to_string(),
                ]);
                let v_status = hidden_command(&ffmpeg_clone).args(&v_args).output()?;
                if !v_status.status.success() {
                    let err_txt = String::from_utf8_lossy(&v_status.stderr);
                    return Err(AppError::Render(format!(
                        "{label} 伴随版导出失败：{}",
                        err_txt.chars().take(300).collect::<String>()
                    )));
                }
            }
            let _ = app_clone.emit(
                "export-progress",
                ProgressEvent {
                    task: "export".to_string(),
                    percent: 100.0,
                    message: format!("多比例批量导出完成（共 {} 个伴随版本）！", total_targets),
                    done: true,
                },
            );
        }

        Ok(primary_out)
    })
    .await;

    // 无论成功或失败（含取消），都注销任务标记，避免注册表累积
    job_manager::finish(&job_id);
    let result = result.map_err(|e| AppError::Render(format!("导出线程异常中断：{e}")))?;
    result
}

/// 解析需要批量导出的伴随画幅预设：(显示名, 文件后缀, 宽, 高)
fn resolve_companion_targets(req: &ExportRequest) -> Vec<(&'static str, &'static str, u32, u32)> {
    let mut keys: Vec<&str> = req.extra_aspects.iter().map(String::as_str).collect();
    if req.export_vertical_companion && !keys.contains(&"9:16") {
        keys.insert(0, "9:16");
    }
    let src_w = req.project.meta.width.max(1) as f64;
    let src_h = req.project.meta.height.max(1) as f64;
    let src_ratio = src_w / src_h;

    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for key in keys {
        let spec = match key {
            "9:16" => ("9:16", "9x16", 1080u32, 1920u32),
            "1:1" => ("1:1", "1x1", 1080u32, 1080u32),
            "4:5" => ("4:5", "4x5", 1080u32, 1350u32),
            _ => continue,
        };
        let target_ratio = spec.2 as f64 / spec.3 as f64;
        // 跳过与主导出比例几乎相同的画幅，避免冗余编码
        if (src_ratio - target_ratio).abs() < 0.08 {
            continue;
        }
        if seen.insert(spec.1) {
            out.push(spec);
        }
    }
    out
}

/// 从主轨录屏片段提取并平滑下采样鼠标 X 轨迹关键帧（返回成片时间秒数 + 归一化 x 坐标 0..1）
fn collect_pointer_keyframes(
    project: &Project,
    range_start_ms: Option<u64>,
    range_end_ms: Option<u64>,
    max_points: usize,
) -> Vec<(f64, f64)> {
    let mut raw: Vec<(u64, f64)> = Vec::new();
    let mut cursor = if project.cover.asset_id.is_some() {
        project.cover.intro_duration_ms
    } else {
        0
    };
    let r_start = range_start_ms.unwrap_or(0);
    let r_end = range_end_ms.unwrap_or(u64::MAX);

    for clip in &project.timeline.main_track {
        let speed = clip.speed.clamp(0.25, 4.0) as f64;
        let clip_end = cursor.saturating_add(clip.duration_ms);
        if clip_end > r_start && cursor < r_end && !clip.pointer_events.is_empty() {
            for ev in &clip.pointer_events {
                if ev.time_ms < clip.trim_in_ms {
                    continue;
                }
                let local_ms = ((ev.time_ms - clip.trim_in_ms) as f64 / speed).round() as u64;
                if local_ms > clip.duration_ms {
                    continue;
                }
                let timeline_ms = cursor.saturating_add(local_ms);
                if timeline_ms >= r_start && timeline_ms <= r_end {
                    raw.push((timeline_ms - r_start, (ev.x as f64).clamp(0.0, 1.0)));
                }
            }
        }
        cursor = clip_end;
    }

    if raw.is_empty() {
        return Vec::new();
    }
    raw.sort_by_key(|p| p.0);

    // 按 >= 500ms 分桶并做轻量指数平滑，避免竖屏镜头高频抖动
    let bucket_ms = 500u64;
    let total_ms = raw.last().map(|p| p.0).unwrap_or(0);
    let effective_bucket = if max_points > 1 && total_ms / bucket_ms >= max_points as u64 {
        (total_ms / (max_points as u64 - 1)).max(bucket_ms)
    } else {
        bucket_ms
    };

    let mut out: Vec<(f64, f64)> = Vec::new();
    let mut ema = raw[0].1;
    let mut bucket_start = raw[0].0;
    let mut sum = 0.0;
    let mut count = 0usize;

    for (t_ms, x) in raw {
        if t_ms.saturating_sub(bucket_start) >= effective_bucket && count > 0 {
            let avg = sum / count as f64;
            ema = ema * 0.45 + avg * 0.55;
            out.push((bucket_start as f64 / 1000.0, ema));
            bucket_start = t_ms;
            sum = 0.0;
            count = 0;
        }
        sum += x;
        count += 1;
    }
    if count > 0 {
        let avg = sum / count as f64;
        ema = ema * 0.45 + avg * 0.55;
        out.push((bucket_start as f64 / 1000.0, ema));
    }
    out.truncate(max_points.max(1));
    out
}

/// 将平滑鼠标关键帧编译为 FFmpeg `crop` 滤镜的分段线性 `x` 表达式（逗号已按 filter_complex 转义）
fn build_pointer_crop_x_expr(keyframes: &[(f64, f64)]) -> String {
    if keyframes.is_empty() {
        return "(iw-ow)/2".to_string();
    }
    if keyframes.len() == 1 {
        let x = keyframes[0].1.clamp(0.0, 1.0);
        return format!("clip(iw*{x:.4}-ow/2\\,0\\,iw-ow)");
    }
    // 从后向前构造嵌套 if(lt(t, t_next), lerp(...), ...)
    let last_x = keyframes.last().unwrap().1.clamp(0.0, 1.0);
    let mut expr = format!("iw*{last_x:.4}-ow/2");
    for w in keyframes.windows(2).rev() {
        let (t0, x0) = w[0];
        let (t1, x1) = w[1];
        let dt = (t1 - t0).max(0.05);
        let dx = x1 - x0;
        let seg = format!("iw*({x0:.4}+({dx:.4})*(t-{t0:.2})/{dt:.2})-ow/2");
        expr = format!("if(lt(t\\,{t1:.2})\\,{seg}\\,{expr})");
    }
    format!("clip({expr}\\,0\\,iw-ow)")
}

/// 根据源画幅、目标画幅、适配模式与鼠标轨迹构造 FFmpeg `-filter_complex` 字符串
fn build_companion_filter(
    src_w: u32,
    src_h: u32,
    tw: u32,
    th: u32,
    mode: &str,
    pointer_kfs: &[(f64, f64)],
) -> (String, &'static str) {
    let src_wider = src_w.max(1) as u64 * th as u64 > tw as u64 * src_h.max(1) as u64;
    match mode {
        "followPointer" if src_wider && !pointer_kfs.is_empty() => {
            let x_expr = build_pointer_crop_x_expr(pointer_kfs);
            (
                format!(
                    "[0:v]scale=-2:{th}:flags=lanczos,crop={tw}:{th}:x='{x_expr}':y=0,format=yuv420p[vout]"
                ),
                "followPointer",
            )
        }
        "center" => (
            format!(
                "[0:v]scale={tw}:{th}:force_original_aspect_ratio=increase:flags=lanczos,crop={tw}:{th}:(iw-ow)/2:(ih-oh)/2,format=yuv420p[vout]"
            ),
            "center",
        ),
        _ => (
            format!(
                "[0:v]split[bg][fg];\
                 [bg]scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th},boxblur=28:3[bgb];\
                 [fg]scale={tw}:-2[fgm];\
                 [bgb][fgm]overlay=(W-w)/2:(H-h)/2,format=yuv420p[vout]"
            ),
            "blur",
        ),
    }
}

/// 构造单个耗时片段（局部放大 / 变速）预渲染的 FFmpeg 参数，支持限制单任务线程数避免并发过载
fn build_prerender_args(
    seg: &RenderVideoSegment,
    width: u32,
    height: u32,
    fps: u32,
    threads: usize,
    tmp_out: &Path,
) -> Vec<String> {
    let seg_dur_s = (seg.duration_ms + seg.transition_ms) as f64 / 1000.0;
    let mut pre_args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-threads".into(),
        threads.max(1).to_string(),
    ];
    if seg.is_video {
        if seg.trim_in_ms > 0 {
            pre_args.push("-ss".into());
            pre_args.push(format!("{:.3}", seg.trim_in_ms as f64 / 1000.0));
        }
        pre_args.push("-i".into());
        pre_args.push(seg.path.clone());
    } else {
        pre_args.push("-loop".into());
        pre_args.push("1".into());
        pre_args.push("-framerate".into());
        pre_args.push(fps.to_string());
        pre_args.push("-t".into());
        pre_args.push(format!("{seg_dur_s:.3}"));
        pre_args.push("-i".into());
        pre_args.push(seg.path.clone());
    }
    // 与主渲染链保持一致的「环境模糊延展填充」适配（避免缓存片段与非缓存片段黑边表现不一致）
    let mut vf_parts: Vec<String> = if seg.is_video {
        vec![build_ambient_fit_chain("", "", width, height, "pre")]
    } else {
        vec![format!(
            "scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1"
        )]
    };
    if seg.is_video && (seg.speed - 1.0).abs() >= 0.01 {
        vf_parts.push(format!("setpts=PTS/{:.4}", seg.speed.clamp(0.25, 4.0)));
    }
    if let Some(zf) = build_focus_zoom_filter(&seg.zoom_keyframes, width, height) {
        vf_parts.push(zf);
    }
    vf_parts.push(format!("fps={fps},format=yuv420p"));
    pre_args.extend([
        "-an".into(),
        "-vf".into(),
        vf_parts.join(","),
        "-t".into(),
        format!("{seg_dur_s:.3}"),
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        "veryfast".into(),
        "-crf".into(),
        "18".into(),
        "-threads".into(),
        threads.max(1).to_string(),
        "-movflags".into(),
        "+faststart".into(),
        tmp_out.to_string_lossy().to_string(),
    ]);
    pre_args
}

/// 构建并执行单次 FFmpeg 渲染任务
fn run_ffmpeg_export(
    app: &AppHandle,
    ffmpeg_path: &Path,
    req: &ExportRequest,
    encoder: &str,
    job_id: &str,
) -> AppResult<String> {
    let project = &req.project;
    let width = project.meta.width.max(320) & !1; // 保证偶数分辨率兼容 yuv420p
    let height = project.meta.height.max(240) & !1;
    let fps = project.meta.fps.clamp(15, 60);

    let asset_map: HashMap<&str, &Asset> =
        project.assets.iter().map(|a| (a.id.as_str(), a)).collect();

    let video_segs = build_video_segments(project, &asset_map)?;
    let audio_clips = collect_audio_clips(project, &asset_map);
    // 筛选有效的覆盖轨片段（Logo 水印 / 图片叠加 / 画中画视频）
    let overlay_clips: Vec<(&OverlayClip, &Asset)> = project
        .timeline
        .overlay_track
        .iter()
        .filter_map(|oc| {
            let asset = asset_map.get(oc.asset_id.as_str())?;
            if oc.duration_ms >= 100 && oc.opacity > 0.01 && Path::new(&asset.path).is_file() {
                Some((oc, *asset))
            } else {
                None
            }
        })
        .collect();
    let total_video_ms: u64 = video_segs.iter().map(|s| s.duration_ms).sum();
    // 修复：输出总时长此前锁死为主轨总长，配音/BGM 超出最后一页的部分会被静默截断；
    // 现取「主轨总长」与「音频轨最远结束点」的较大值（音频时长已按片段倍速折算到时间轴），
    // 多出的部分由末帧定格补齐视频流，保证音频完整输出。
    let audio_total_ms: u64 = audio_clips
        .iter()
        .map(|(clip, _, _)| {
            let spd = clip.speed.clamp(0.25, 4.0) as f64;
            clip.start_ms + (((clip.trim_out_ms - clip.trim_in_ms) as f64 / spd).round() as u64)
        })
        .max()
        .unwrap_or(0);
    let total_ms = total_video_ms.max(audio_total_ms).max(200);
    let total_secs = total_ms as f64 / 1000.0;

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

    emit(
        1.0,
        &format!("正在编排渲染管线（编码器：{encoder}）..."),
        false,
    );

    // 0. 查询/并行预渲染片段级 SHA-256 缓存（命中时跳过 局部放大/变速 等重计算滤镜）
    const PRERENDER_ENCODER_KEY: &str = "prerender-x264-crf18-ambient1";
    let seg_fps: Vec<String> = video_segs
        .iter()
        .map(|seg| {
            let zoom_json = serde_json::to_string(&seg.zoom_keyframes).unwrap_or_default();
            let motion_key = format!("{:?}", seg.motion);
            crate::export_cache::compute_segment_fingerprint(
                &seg.path,
                seg.is_video,
                seg.trim_in_ms,
                seg.duration_ms + seg.transition_ms,
                seg.speed,
                &motion_key,
                &zoom_json,
                width,
                height,
                fps,
                PRERENDER_ENCODER_KEY,
            )
        })
        .collect();

    // 批量查询缓存（单次读写 index.json）
    let mut cached_paths = crate::export_cache::lookup_cached_segments(&seg_fps);
    let cache_hits = seg_fps
        .iter()
        .filter(|fp| cached_paths.contains_key(fp.as_str()))
        .count();

    // 收集未命中且需要独立预渲染的耗时片段（按指纹去重，避免重复编码同一片段）
    let temp_cache_dir = tempfile::tempdir().ok();
    let mut jobs: Vec<(String, &RenderVideoSegment, PathBuf)> = Vec::new();
    let mut seen_job_fps = std::collections::HashSet::new();
    if let Some(tdir) = temp_cache_dir.as_ref() {
        for (idx, (seg, fp)) in video_segs.iter().zip(seg_fps.iter()).enumerate() {
            if cached_paths.contains_key(fp.as_str()) {
                continue;
            }
            // 对包含局部放大或视频变速的耗时片段做一次独立预渲染并写入指纹缓存（静态 zoompan 运镜仍走主滤镜图保持逐帧一致）
            let heavy_segment = seg.motion == MotionPreset::None
                && (!seg.zoom_keyframes.is_empty()
                    || (seg.is_video && (seg.speed - 1.0).abs() >= 0.01));
            if heavy_segment && seen_job_fps.insert(fp.as_str()) {
                jobs.push((fp.clone(), seg, tdir.path().join(format!("seg_{idx}.mp4"))));
            }
        }
    }

    let mut cache_stored = 0usize;
    if !jobs.is_empty() {
        let total_jobs = jobs.len();
        let cpus = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(2);
        let workers = (cpus / 2).clamp(1, 4).min(total_jobs);
        let threads_per_job = (cpus / workers).max(1);
        emit(
            2.0,
            &format!("正在并行预渲染 {total_jobs} 个耗时片段（{workers} 路并发）..."),
            false,
        );

        let next_idx = AtomicUsize::new(0);
        let done_count = AtomicUsize::new(0);
        let rendered: Vec<(String, PathBuf)> = std::thread::scope(|scope| {
            let mut handles = Vec::with_capacity(workers);
            for _ in 0..workers {
                let jobs_ref = &jobs;
                let next_ref = &next_idx;
                let done_ref = &done_count;
                handles.push(scope.spawn(move || {
                    let mut local_done = Vec::new();
                    loop {
                        if !job_id.is_empty() && job_manager::is_cancelled(job_id) {
                            break;
                        }
                        let i = next_ref.fetch_add(1, Ordering::Relaxed);
                        if i >= jobs_ref.len() {
                            break;
                        }
                        let (fp, seg, tmp_out) = &jobs_ref[i];
                        let pre_args =
                            build_prerender_args(seg, width, height, fps, threads_per_job, tmp_out);
                        if let Ok(out) = hidden_command(ffmpeg_path).args(&pre_args).output() {
                            if out.status.success() && tmp_out.is_file() {
                                local_done.push((fp.clone(), tmp_out.clone()));
                            }
                        }
                        let finished = done_ref.fetch_add(1, Ordering::Relaxed) + 1;
                        let pct = 2.0 + (finished as f32 / total_jobs as f32) * 2.0;
                        emit(
                            pct,
                            &format!("正在并行预渲染耗时片段 ({finished}/{total_jobs})..."),
                            false,
                        );
                    }
                    local_done
                }));
            }
            let mut all = Vec::new();
            for h in handles {
                if let Ok(mut part) = h.join() {
                    all.append(&mut part);
                }
            }
            all
        });

        if !job_id.is_empty() && job_manager::is_cancelled(job_id) {
            return Err(AppError::Render("导出任务已取消".to_string()));
        }

        if !rendered.is_empty() {
            if let Ok(stored_map) = crate::export_cache::store_cached_segments(&rendered) {
                cache_stored = stored_map.len();
                cached_paths.extend(stored_map);
            }
        }
    }

    let resolved_segs: Vec<RenderVideoSegment> = video_segs
        .into_iter()
        .zip(seg_fps.into_iter())
        .map(|(seg, fp)| {
            if let Some(cached_path) = cached_paths.get(&fp) {
                RenderVideoSegment {
                    path: cached_path.to_string_lossy().to_string(),
                    is_video: true,
                    trim_in_ms: 0,
                    motion: MotionPreset::None,
                    speed: 1.0,
                    speed_ramp_preset: None,
                    zoom_keyframes: Vec::new(),
                    duration_ms: seg.duration_ms,
                    transition_type: seg.transition_type,
                    transition_ms: seg.transition_ms,
                    transition_sfx: seg.transition_sfx,
                }
            } else {
                seg
            }
        })
        .collect();
    let video_segs = resolved_segs;
    if cache_hits > 0 || cache_stored > 0 {
        emit(
            4.0,
            &format!(
                "片段缓存命中 {cache_hits}/{} 段，新建缓存 {cache_stored} 段...",
                video_segs.len()
            ),
            false,
        );
    }

    let mut args: Vec<String> = vec!["-y".into(), "-hide_banner".into()];

    // 1. 注册视频/图片输入源（多加 1 个退出转场时长，保证 xfade 后总时长与音频精确对齐）
    for seg in &video_segs {
        let input_dur_secs = (seg.duration_ms + seg.transition_ms) as f64 / 1000.0;
        if seg.is_video {
            // 原生动画/外部视频片段：直接读取视频流，后续在滤镜图中用 tpad 末帧定格补齐或 trim 裁切
            args.push("-i".into());
            args.push(seg.path.clone());
        } else if seg.motion != MotionPreset::None {
            // 静态运镜片段只需读取单帧，后续由 zoompan 滤镜精确生成 total_frames 帧
            args.push("-i".into());
            args.push(seg.path.clone());
        } else {
            args.push("-loop".into());
            args.push("1".into());
            args.push("-framerate".into());
            args.push(fps.to_string());
            args.push("-t".into());
            args.push(format!("{input_dur_secs:.3}"));
            args.push("-i".into());
            args.push(seg.path.clone());
        }
    }

    // 1b. 注册覆盖轨输入源（Logo 水印 / 图片叠加 / 圆形与圆角人像画中画）
    struct OverlayExtraInputs {
        ov_w: u32,
        ov_h: u32,
        mask_idx: Option<usize>,
        border_idx: Option<usize>,
    }
    let overlay_input_start_idx = video_segs.len();
    let mut next_input_idx = overlay_input_start_idx;
    let mut overlay_extras: Vec<OverlayExtraInputs> = Vec::with_capacity(overlay_clips.len());
    let mut _overlay_temp_paths: Vec<tempfile::TempPath> = Vec::new();

    for (oc, asset) in &overlay_clips {
        if asset.kind == AssetKind::Video {
            args.push("-i".into());
            args.push(asset.path.clone());
        } else {
            let dur_s = oc.duration_ms as f64 / 1000.0;
            args.push("-loop".into());
            args.push("1".into());
            args.push("-framerate".into());
            args.push(fps.to_string());
            args.push("-t".into());
            args.push(format!("{dur_s:.3}"));
            args.push("-i".into());
            args.push(asset.path.clone());
        }
        next_input_idx += 1;
    }

    // 1c. 为需要圆形/圆角裁切或描边的覆盖轨生成静态抗锯齿蒙版与边框环输入（循环帧流以与视频严格同步）
    for (oc, asset) in &overlay_clips {
        let ov_w = ((width as f32 * oc.scale.clamp(0.05, 1.0)).round() as u32).max(24) & !1;
        let ov_h = if oc.shape == OverlayShape::Circle {
            ov_w
        } else if let Some((sw, sh)) = probe_media_dimensions(Path::new(&asset.path), asset) {
            ((ov_w as f64 * (sh as f64 / sw.max(1) as f64)).round() as u32).max(24) & !1
        } else {
            ((ov_w as f64 * 9.0 / 16.0).round() as u32).max(24) & !1
        };
        let dur_s = (oc.duration_ms as f64 / 1000.0).max(0.1);

        let mask_idx = if oc.shape != OverlayShape::Rect {
            let mask_path = write_overlay_mask_pgm(ov_w, ov_h, oc.shape, oc.border_radius)?;
            args.push("-loop".into());
            args.push("1".into());
            args.push("-framerate".into());
            args.push(fps.to_string());
            args.push("-t".into());
            args.push(format!("{dur_s:.3}"));
            args.push("-i".into());
            args.push(mask_path.to_string_lossy().to_string());
            _overlay_temp_paths.push(mask_path);
            let idx = next_input_idx;
            next_input_idx += 1;
            Some(idx)
        } else {
            None
        };

        let scaled_bw = ((oc.border_width as f32) * (width as f32 / 1920.0)).round() as u32;
        let border_idx = if oc.border_width > 0 && scaled_bw > 0 {
            let border_path = write_overlay_border_pam(
                ov_w,
                ov_h,
                oc.shape,
                oc.border_radius,
                scaled_bw.max(1),
                &oc.border_color,
            )?;
            args.push("-loop".into());
            args.push("1".into());
            args.push("-framerate".into());
            args.push(fps.to_string());
            args.push("-t".into());
            args.push(format!("{dur_s:.3}"));
            args.push("-i".into());
            args.push(border_path.to_string_lossy().to_string());
            _overlay_temp_paths.push(border_path);
            let idx = next_input_idx;
            next_input_idx += 1;
            Some(idx)
        } else {
            None
        };

        overlay_extras.push(OverlayExtraInputs {
            ov_w,
            ov_h,
            mask_idx,
            border_idx,
        });
    }

    // 1d. 若启用了画布包装、点击波纹、平滑光标、暗角或颗粒，注册静态辅助流
    let canvas_style_opt = project.meta.canvas_style.as_ref().filter(|cs| {
        cs.has_framing()
            || cs.click_ripple
            || cs.cursor_style != "hidden"
            || cs.vignette > 0.01
            || cs.grain > 0.01
            || cs.motion_blur
            || cs.tilt_x.abs() > 0.2
            || cs.tilt_y.abs() > 0.2
            || cs.tilt_z.abs() > 0.2
    });
    let mut canvas_bg_is_wallpaper_img = false;
    let mut canvas_backdrop_idx: Option<usize> = None;
    let mut canvas_chrome_idx: Option<usize> = None;
    let mut canvas_mask_idx: Option<usize> = None;
    let mut canvas_frame_rect: Option<CanvasFrameRect> = None;
    let mut click_ripples: Vec<(u64, f32, f32, bool)> = Vec::new();
    let mut ripple_left_idx: Option<usize> = None;
    let mut ripple_right_idx: Option<usize> = None;
    let ripple_size: u32 = ((width as f32 * 0.055).round() as u32).clamp(48, 128) & !1;
    let has_clip_3d = project.timeline.main_track.iter().any(|c| c.screen_3d.is_some());
    let mut cursor_keyframes: Vec<(f64, f64, f64)> = Vec::new();
    let mut cursor_sprite_idx: Option<usize> = None;
    let mut cursor_auto_sprites: Vec<(String, usize, Vec<(f64, f64)>)> = Vec::new();
    let cursor_scale: f32 = canvas_style_opt
        .map(|cs| cs.cursor_size.clamp(0.7, 2.2))
        .unwrap_or(1.0);
    let cursor_sprite_size: u32 =
        ((width as f32 * 0.032 * cursor_scale).round() as u32).clamp(28, 128) & !1;

    if let Some(cs) = canvas_style_opt {
        if cs.has_framing() {
            let rect = compute_canvas_frame_rect(width, height, cs);
            let tilt_active = has_clip_3d
                || cs.tilt_x.abs() >= 0.2
                || cs.tilt_y.abs() >= 0.2
                || cs.tilt_z.abs() >= 0.2
                || cs.screen_3d_preset.as_deref() == Some("breath");
            let custom_wp = if cs.background_type == "wallpaper" {
                cs.wallpaper_path
                    .as_deref()
                    .filter(|p| !p.trim().is_empty() && Path::new(p).is_file())
            } else {
                None
            };
            let bg_input_str = if let Some(wp) = custom_wp {
                canvas_bg_is_wallpaper_img = true;
                wp.to_string()
            } else {
                let bg_path = if tilt_active {
                    write_canvas_pure_bg_ppm(width, height, cs)?
                } else {
                    write_canvas_backdrop_ppm(width, height, &rect, cs)?
                };
                let s = bg_path.to_string_lossy().to_string();
                _overlay_temp_paths.push(bg_path);
                s
            };
            args.push("-loop".into());
            args.push("1".into());
            args.push("-framerate".into());
            args.push(fps.to_string());
            args.push("-t".into());
            args.push(format!("{total_secs:.3}"));
            args.push("-i".into());
            args.push(bg_input_str);
            canvas_backdrop_idx = Some(next_input_idx);
            next_input_idx += 1;

            if tilt_active || canvas_bg_is_wallpaper_img {
                let chrome_path = write_window_chrome_pam(&rect, cs)?;
                args.push("-loop".into());
                args.push("1".into());
                args.push("-framerate".into());
                args.push(fps.to_string());
                args.push("-t".into());
                args.push(format!("{total_secs:.3}"));
                args.push("-i".into());
                args.push(chrome_path.to_string_lossy().to_string());
                _overlay_temp_paths.push(chrome_path);
                canvas_chrome_idx = Some(next_input_idx);
                next_input_idx += 1;
            }

            if rect.radius > 0 {
                let mask_path = write_main_frame_mask_pgm(
                    rect.inner_w,
                    rect.inner_h,
                    rect.radius as f32,
                    rect.chrome_h == 0,
                )?;
                args.push("-loop".into());
                args.push("1".into());
                args.push("-framerate".into());
                args.push(fps.to_string());
                args.push("-t".into());
                args.push(format!("{total_secs:.3}"));
                args.push("-i".into());
                args.push(mask_path.to_string_lossy().to_string());
                _overlay_temp_paths.push(mask_path);
                canvas_mask_idx = Some(next_input_idx);
                next_input_idx += 1;
            }
            canvas_frame_rect = Some(rect);
        }

        if cs.click_ripple {
            click_ripples =
                collect_click_ripples(project, req.range_start_ms, req.range_end_ms, 40);
            let has_left = click_ripples.iter().any(|c| !c.3);
            let has_right = click_ripples.iter().any(|c| c.3);
            if has_left {
                let rp = write_click_ripple_pam(ripple_size, "#38bdf8")?;
                args.push("-loop".into());
                args.push("1".into());
                args.push("-framerate".into());
                args.push(fps.to_string());
                args.push("-t".into());
                args.push(format!("{total_secs:.3}"));
                args.push("-i".into());
                args.push(rp.to_string_lossy().to_string());
                _overlay_temp_paths.push(rp);
                ripple_left_idx = Some(next_input_idx);
                next_input_idx += 1;
            }
            if has_right {
                let rp = write_click_ripple_pam(ripple_size, "#f59e0b")?;
                args.push("-loop".into());
                args.push("1".into());
                args.push("-framerate".into());
                args.push(fps.to_string());
                args.push("-t".into());
                args.push(format!("{total_secs:.3}"));
                args.push("-i".into());
                args.push(rp.to_string_lossy().to_string());
                _overlay_temp_paths.push(rp);
                ripple_right_idx = Some(next_input_idx);
                next_input_idx += 1;
            }
        }

        if cs.cursor_style != "hidden" {
            cursor_keyframes = collect_smoothed_pointer_xy(
                project,
                req.range_start_ms,
                req.range_end_ms,
                640,
            );
            // 光标是在主画面局部放大之后叠加的，坐标必须同步施加放大变换，否则推近时高亮光标会偏离目标按钮
            let r_start_ms = req.range_start_ms.unwrap_or(0);
            for pt in &mut cursor_keyframes {
                let tl_ms = (pt.0 * 1000.0).round() as u64 + r_start_ms;
                let (sc, tx, ty) =
                    focus_transform_at(project, tl_ms, width as f64, height as f64);
                pt.1 = (pt.1 * sc + tx / width as f64).clamp(0.0, 1.0);
                pt.2 = (pt.2 * sc + ty / height as f64).clamp(0.0, 1.0);
            }
            if !cursor_keyframes.is_empty() {
                if cs.cursor_style == "auto" {
                    let shape_groups = collect_pointer_shape_intervals(
                        project,
                        req.range_start_ms,
                        req.range_end_ms,
                        total_secs,
                    );
                    if shape_groups.len() <= 1 {
                        let shape = shape_groups
                            .first()
                            .map(|(s, _)| s.as_str())
                            .unwrap_or("default");
                        let cp = write_cursor_pam(cursor_sprite_size, shape)?;
                        args.push("-loop".into());
                        args.push("1".into());
                        args.push("-framerate".into());
                        args.push(fps.to_string());
                        args.push("-t".into());
                        args.push(format!("{total_secs:.3}"));
                        args.push("-i".into());
                        args.push(cp.to_string_lossy().to_string());
                        _overlay_temp_paths.push(cp);
                        cursor_sprite_idx = Some(next_input_idx);
                        next_input_idx += 1;
                    } else {
                        for (shape, intervals) in shape_groups {
                            let cp = write_cursor_pam(cursor_sprite_size, &shape)?;
                            args.push("-loop".into());
                            args.push("1".into());
                            args.push("-framerate".into());
                            args.push(fps.to_string());
                            args.push("-t".into());
                            args.push(format!("{total_secs:.3}"));
                            args.push("-i".into());
                            args.push(cp.to_string_lossy().to_string());
                            _overlay_temp_paths.push(cp);
                            cursor_auto_sprites.push((shape, next_input_idx, intervals));
                            next_input_idx += 1;
                        }
                    }
                } else {
                    let cp = write_cursor_pam(cursor_sprite_size, &cs.cursor_style)?;
                    args.push("-loop".into());
                    args.push("1".into());
                    args.push("-framerate".into());
                    args.push(fps.to_string());
                    args.push("-t".into());
                    args.push(format!("{total_secs:.3}"));
                    args.push("-i".into());
                    args.push(cp.to_string_lossy().to_string());
                    _overlay_temp_paths.push(cp);
                    cursor_sprite_idx = Some(next_input_idx);
                    next_input_idx += 1;
                }
            }
        }
    }

    // 2. 注册音频输入源
    let audio_input_start_idx = next_input_idx;
    for (_clip, asset, _is_bgm) in &audio_clips {
        args.push("-i".into());
        args.push(asset.path.clone());
    }

    // 2b. 收集页间翻页音效、点击/键盘/缩放运镜音效切点与音量，并注册为额外音频输入
    let mut sfx_events: Vec<(usize, u64, f32)> = Vec::new();
    let sfx_input_start_idx = audio_input_start_idx + audio_clips.len();
    let mut sfx_next_idx = sfx_input_start_idx;
    if video_segs.len() > 1 {
        let mut elapsed_ms: u64 = 0;
        for seg in video_segs.iter().take(video_segs.len() - 1) {
            elapsed_ms += seg.duration_ms;
            if let Some(sfx_name) = seg.transition_sfx.as_deref() {
                if !sfx_name.is_empty() && sfx_name != "none" {
                    if let Ok(wav_path) = crate::audio_engine::generate_sfx_wav_file(sfx_name) {
                        args.push("-i".into());
                        args.push(wav_path.to_string_lossy().to_string());
                        sfx_events.push((sfx_next_idx, elapsed_ms, 0.35));
                        sfx_next_idx += 1;
                    }
                }
            }
        }
    }
    if let Some(cs) = project.meta.canvas_style.as_ref() {
        if cs.click_sfx {
            let clicks = collect_click_ripples(project, req.range_start_ms, req.range_end_ms, 25);
            if !clicks.is_empty() {
                let kind = match cs.click_sfx_variant.as_str() {
                    "soft" => "click_soft",
                    "mechanical" => "click_mechanical",
                    _ => "click",
                };
                let vol = cs.click_sfx_volume.clamp(0.0, 1.0) * 0.75;
                if vol > 0.01 {
                    if let Ok(wav_path) = crate::audio_engine::generate_sfx_wav_file(kind) {
                        for (t_ms, _, _, _) in clicks {
                            args.push("-i".into());
                            args.push(wav_path.to_string_lossy().to_string());
                            sfx_events.push((sfx_next_idx, t_ms, vol));
                            sfx_next_idx += 1;
                        }
                    }
                }
            }
        }
        if cs.key_sfx {
            let keys = collect_key_hint_times(project, req.range_start_ms, req.range_end_ms, 25);
            if !keys.is_empty() {
                let kind = match cs.key_sfx_variant.as_str() {
                    "mechanical" => "type_mechanical",
                    "typewriter" => "type_typewriter",
                    "soft" => "type_soft",
                    _ => "type",
                };
                let vol = cs.key_sfx_volume.clamp(0.0, 1.0) * 0.65;
                if vol > 0.01 {
                    if let Ok(wav_path) = crate::audio_engine::generate_sfx_wav_file(kind) {
                        for t_ms in keys {
                            args.push("-i".into());
                            args.push(wav_path.to_string_lossy().to_string());
                            sfx_events.push((sfx_next_idx, t_ms, vol));
                            sfx_next_idx += 1;
                        }
                    }
                }
            }
        }
        if cs.zoom_sfx {
            let zooms = collect_zoom_start_times(project, req.range_start_ms, req.range_end_ms, 20);
            if !zooms.is_empty() {
                let kind = match cs.zoom_sfx_variant.as_str() {
                    "air" => "whoosh_air",
                    _ => "whoosh",
                };
                let vol = cs.zoom_sfx_volume.clamp(0.0, 1.0) * 0.55;
                if vol > 0.01 {
                    if let Ok(wav_path) = crate::audio_engine::generate_sfx_wav_file(kind) {
                        for t_ms in zooms {
                            args.push("-i".into());
                            args.push(wav_path.to_string_lossy().to_string());
                            sfx_events.push((sfx_next_idx, t_ms, vol));
                            sfx_next_idx += 1;
                        }
                    }
                }
            }
        }
    }

    // 3. 若无有效音频且无翻页音效，注入静音输入以生成标准音轨
    let mut dummy_silence_idx: Option<usize> = None;
    if audio_clips.is_empty() && sfx_events.is_empty() {
        dummy_silence_idx = Some(sfx_next_idx);
        args.push("-f".into());
        args.push("lavfi".into());
        args.push("-t".into());
        args.push(format!("{total_secs:.3}"));
        args.push("-i".into());
        args.push("anullsrc=channel_layout=stereo:sample_rate=44100".into());
    }

    // 4. 若需嵌入封面元数据缩略图，追加为最后一个输入流
    let thumb_input_idx = if let Some(tp) = &thumb_path {
        let idx = sfx_next_idx + if dummy_silence_idx.is_some() { 1 } else { 0 };
        args.push("-i".into());
        args.push(tp.clone());
        Some(idx)
    } else {
        None
    };

    // 5. 构建 filter_complex 计算图
    let mut filters: Vec<String> = Vec::new();

    // 5a. 统一每个视频片段的分辨率、像素格式、帧率与时间基（AVTB = 1/1000000）；
    // 支持变速、局部聚焦、原生动画末帧定格与 Ken Burns 运镜。
    // 关键：FFmpeg 的 xfade 要求两路输入不仅帧率一致，timebase 也必须完全一致；
    // concat 输出的时间基固定为 1/1000000 (AVTB)，而图片/fps 滤镜输出为 1/fps，
    // 因此必须在每个片段末尾以及 concat/xfade 输出后统一追加 settb=AVTB。
    for (i, seg) in video_segs.iter().enumerate() {
        let target_dur_s = (seg.duration_ms + seg.transition_ms) as f64 / 1000.0;
        let frames = ((target_dur_s * fps as f64).round() as u64).max(2);
        let zoom_tail = build_focus_zoom_filter(&seg.zoom_keyframes, width, height)
            .map(|f| format!(",{f},setsar=1,format=yuv420p"))
            .unwrap_or_default();
        if seg.is_video {
            let trim_in_s = seg.trim_in_ms as f64 / 1000.0;
            let lead_trim = if trim_in_s > 0.001 {
                format!("trim=start={trim_in_s:.3},setpts=PTS-STARTPTS,")
            } else {
                String::new()
            };
            let speed_filter = if let Some(ramp) = build_speed_ramp_setpts(
                seg.speed_ramp_preset.as_deref(),
                seg.speed,
                target_dur_s,
            ) {
                format!("{ramp},fps={fps},")
            } else if (seg.speed - 1.0).abs() >= 0.01 {
                // 变速后必须重新归一帧率：setpts 拉伸时间戳会改变有效帧率，
                // 若不补 fps 滤镜，xfade/concat 会因前后段帧率不一致而直接报错
                format!("setpts=PTS/{:.4},fps={fps},", seg.speed.clamp(0.25, 4.0))
            } else {
                String::new()
            };
            // 先用环境模糊延展填充统一成目标画幅，再做变速与局部聚焦放大（消除比例差带来的死黑边）
            filters.push(build_ambient_fit_chain(
                &format!("[{i}:v]"),
                &format!("[vfit{i}]"),
                width,
                height,
                &format!("m{i}"),
            ));
            filters.push(format!(
                "[vfit{i}]setsar=1,fps={fps},format=yuv420p,\
                 tpad=stop_mode=clone:stop_duration={:.3},\
                 {lead_trim}{speed_filter}trim=duration={target_dur_s:.3},setpts=PTS-STARTPTS{zoom_tail},fps={fps},settb=AVTB[v{i}]",
                target_dur_s * (seg.speed as f64).max(1.0) + trim_in_s
            ));
        } else if seg.motion != MotionPreset::None {
            let up_w = width * 2;
            let up_h = height * 2;
            let f_denom = (frames.saturating_sub(1)).max(1);
            let zp = match seg.motion {
                MotionPreset::ZoomInSlow => {
                    format!("z='1+0.12*(on/{f_denom})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'")
                }
                MotionPreset::ZoomOutSlow => format!(
                    "z='1.12-0.12*(on/{f_denom})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'"
                ),
                MotionPreset::PanLeft => {
                    format!("z='1.12':x='(iw-iw/zoom)*(1-on/{f_denom})':y='ih/2-(ih/zoom/2)'")
                }
                MotionPreset::PanRight => {
                    format!("z='1.12':x='(iw-iw/zoom)*(on/{f_denom})':y='ih/2-(ih/zoom/2)'")
                }
                MotionPreset::PanUp => {
                    format!("z='1.12':x='iw/2-(iw/zoom/2)':y='(ih-ih/zoom)*(1-on/{f_denom})'")
                }
                MotionPreset::PanDown => {
                    format!("z='1.12':x='iw/2-(iw/zoom/2)':y='(ih-ih/zoom)*(on/{f_denom})'")
                }
                MotionPreset::None => unreachable!(),
            };
            filters.push(format!(
                "[{i}:v]scale={up_w}:{up_h}:force_original_aspect_ratio=decrease,\
                 pad={up_w}:{up_h}:(ow-iw)/2:(oh-ih)/2:color=#0e1014,setsar=1,\
                 zoompan={zp}:d={frames}:s={width}x{height}:fps={fps},\
                 format=yuv420p,setpts=PTS-STARTPTS{zoom_tail},settb=AVTB[v{i}]"
            ));
        } else {
            filters.push(format!(
                "[{i}:v]scale={width}:{height}:force_original_aspect_ratio=decrease,\
                 pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=#0e1014,\
                 setsar=1,fps={fps},format=yuv420p,setpts=PTS-STARTPTS{zoom_tail},settb=AVTB[v{i}]"
            ));
        }
    }

    // 5b. 串联页间转场或直接拼接（统一输出帧率与 AVTB 时间基，避免混合 concat + xfade 报错 -22）
    let stitched_v_label = if video_segs.len() == 1 {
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
                        "[{current_label}][{next_in}]xfade=transition={xfade_name}:duration={dur_s:.3}:offset={offset_s:.3},settb=AVTB[{out_label}]"
                    ));
                } else {
                    filters.push(format!(
                        "[{current_label}][{next_in}]concat=n=2:v=1:a=0,fps={fps},settb=AVTB[{out_label}]"
                    ));
                }
            } else {
                filters.push(format!(
                    "[{current_label}][{next_in}]concat=n=2:v=1:a=0,fps={fps},settb=AVTB[{out_label}]"
                ));
            }

            logical_elapsed_ms += video_segs[i + 1].duration_ms;
            current_label = out_label;
        }
        format!("[{current_label}]")
    };

    // 5b-0. 在主画面坐标系内叠加点击波纹（若有）并统一包裹进画布背景/圆角/阴影/样机框
    let mut main_stage_label = stitched_v_label;
    if !click_ripples.is_empty() && (ripple_left_idx.is_some() || ripple_right_idx.is_some()) {
        let left_count = click_ripples.iter().filter(|c| !c.3).count();
        let right_count = click_ripples.iter().filter(|c| c.3).count();
        let mut left_labels: Vec<String> = Vec::with_capacity(left_count);
        let mut right_labels: Vec<String> = Vec::with_capacity(right_count);

        if let Some(li) = ripple_left_idx {
            if left_count == 1 {
                filters.push(format!("[{li}:v]format=rgba[rpl0]"));
                left_labels.push("[rpl0]".to_string());
            } else if left_count > 1 {
                let outs: Vec<String> = (0..left_count).map(|i| format!("[rpl{i}]")).collect();
                filters.push(format!(
                    "[{li}:v]format=rgba,split={left_count}{}",
                    outs.join("")
                ));
                left_labels = outs;
            }
        }
        if let Some(ri) = ripple_right_idx {
            if right_count == 1 {
                filters.push(format!("[{ri}:v]format=rgba[rpr0]"));
                right_labels.push("[rpr0]".to_string());
            } else if right_count > 1 {
                let outs: Vec<String> = (0..right_count).map(|i| format!("[rpr{i}]")).collect();
                filters.push(format!(
                    "[{ri}:v]format=rgba,split={right_count}{}",
                    outs.join("")
                ));
                right_labels = outs;
            }
        }

        let mut li_cursor = 0usize;
        let mut ri_cursor = 0usize;
        let half_r = (ripple_size / 2) as i32;
        for (idx, (t_ms, nx, ny, is_right)) in click_ripples.iter().enumerate() {
            let sprite_lbl = if *is_right {
                let l = right_labels[ri_cursor].clone();
                ri_cursor += 1;
                l
            } else {
                let l = left_labels[li_cursor].clone();
                li_cursor += 1;
                l
            };
            let s = *t_ms as f64 / 1000.0;
            let e = s + 0.42;
            // 波纹存续期间（0.42s）持续采样局部放大变换，确保放大动画中的波纹中心也锁定在原点击目标上
            let r_start_ms = req.range_start_ms.unwrap_or(0);
            let mut rp_kfs: Vec<(f64, f64, f64)> = Vec::with_capacity(6);
            for k in 0..6 {
                let frac = k as f64 / 5.0;
                let rel_t = s + (e - s) * frac;
                let tl_ms = r_start_ms
                    + (*t_ms).saturating_add(((e - s) * 1000.0 * frac).round() as u64);
                let (sc, tx, ty) =
                    focus_transform_at(project, tl_ms, width as f64, height as f64);
                let nxz = (*nx as f64 * sc + tx / width as f64).clamp(0.0, 1.0);
                let nyz = (*ny as f64 * sc + ty / height as f64).clamp(0.0, 1.0);
                rp_kfs.push((rel_t, nxz, nyz));
            }
            let x_expr = build_piecewise_axis_expr(&rp_kfs, false, width as f64, half_r as f64);
            let y_expr = build_piecewise_axis_expr(&rp_kfs, true, height as f64, half_r as f64);
            let out_lbl = format!("[vrip{idx}]");
            filters.push(format!(
                "{main_stage_label}{sprite_lbl}overlay=x='{x_expr}':y='{y_expr}':eof_action=pass:enable='between(t,{s:.3},{e:.3})'{out_lbl}"
            ));
            main_stage_label = out_lbl;
        }
    }

    if !cursor_keyframes.is_empty() {
        // 统一先把主舞台转为 rgba 并仅转换一次，避免多段窗口 overlay 各自重复做全画幅像素格式转换
        let base_lbl = "[vcursor_base]".to_string();
        filters.push(format!("{main_stage_label}format=rgba{base_lbl}"));
        let mut cur_label = base_lbl.clone();
        if !cursor_auto_sprites.is_empty() {
            for (si, (shape, c_idx, intervals)) in cursor_auto_sprites.iter().enumerate() {
                let (hx_frac, hy_frac) = match shape.as_str() {
                    "crosshair" | "ibeam" | "touch" => (0.5, 0.5),
                    _ => (0.25, 0.22),
                };
                let enable_expr = intervals
                    .iter()
                    .map(|(s, e)| format!("between(t,{s:.3},{e:.3})"))
                    .collect::<Vec<_>>()
                    .join("+");
                cur_label = append_cursor_overlay_chain(
                    &mut filters,
                    &cur_label,
                    *c_idx,
                    Some(&enable_expr),
                    &cursor_keyframes,
                    width,
                    height,
                    cursor_sprite_size as f64 * hx_frac,
                    cursor_sprite_size as f64 * hy_frac,
                    &format!("vcauto{si}"),
                );
            }
        } else if let Some(c_idx) = cursor_sprite_idx {
            let (hx_frac, hy_frac) = match canvas_style_opt.map(|cs| cs.cursor_style.as_str()) {
                Some("crosshair") | Some("ibeam") | Some("touch") => (0.5, 0.5),
                _ => (0.25, 0.22),
            };
            cur_label = append_cursor_overlay_chain(
                &mut filters,
                &cur_label,
                c_idx,
                None,
                &cursor_keyframes,
                width,
                height,
                cursor_sprite_size as f64 * hx_frac,
                cursor_sprite_size as f64 * hy_frac,
                "vcsingle",
            );
        }
        if cur_label != base_lbl {
            filters.push(format!("{cur_label}format=yuv420p[vcursor_out]"));
            main_stage_label = "[vcursor_out]".to_string();
        } else {
            main_stage_label = base_lbl;
        }
    }

    if let Some(cs) = canvas_style_opt {
        let mut fx_parts: Vec<String> = Vec::new();
        if cs.motion_blur {
            fx_parts.push("tmix=frames=3:weights='1 2 1'".to_string());
        }
        if cs.vignette > 0.01 {
            // 映射 0..1 到 FFmpeg vignette 角度 PI/7..PI/3
            let angle = 0.45 + cs.vignette.clamp(0.0, 1.0) * 0.55;
            fx_parts.push(format!("vignette=angle={angle:.3}"));
        }
        if cs.grain > 0.01 {
            let strength = (cs.grain.clamp(0.0, 1.0) * 18.0).round().max(1.0) as u32;
            fx_parts.push(format!("noise=alls={strength}:allf=t"));
        }
        if !fx_parts.is_empty() {
            filters.push(format!(
                "{main_stage_label}{}[vfx_grade]",
                fx_parts.join(",")
            ));
            main_stage_label = "[vfx_grade]".to_string();
        }
        if cs.depth_of_field > 0.02 {
            let sigma = (2.0 + cs.depth_of_field.clamp(0.0, 1.0) * 14.0) * (width as f32 / 1920.0).max(0.5);
            // 径向中心清晰、边缘柔和虚化（低分辨率生成 alpha 蒙版再双线性放大，性能极高）
            filters.push(format!(
                "{main_stage_label}split=2[vdof_base][vdof_blur_in];\
                 [vdof_blur_in]gblur=sigma={sigma:.1},format=rgba[vdof_blur];\
                 color=black:s=64x36:r={fps}:d={total_secs:.3},format=gray,\
                 geq=lum='clip(255*(hypot((X-W/2)/(W*0.48),(Y-H/2)/(H*0.48))-0.48)/0.65,0,255)',\
                 scale={width}:{height}:flags=bilinear[vdof_mask];\
                 [vdof_blur][vdof_mask]alphamerge[vdof_masked];\
                 [vdof_base][vdof_masked]overlay=0:0:shortest=1,format=yuv420p[vdof_out]"
            ));
            main_stage_label = "[vdof_out]".to_string();
        }
    }

    if let (Some(bg_idx), Some(rect)) = (canvas_backdrop_idx, canvas_frame_rect) {
        let scaled_lbl = "[vc_scaled]".to_string();
        filters.push(format!(
            "{main_stage_label}scale={}:{}:flags=lanczos,setsar=1,format=rgba{scaled_lbl}",
            rect.inner_w, rect.inner_h
        ));
        let fg_lbl = if let Some(m_idx) = canvas_mask_idx {
            let masked_lbl = "[vc_masked]".to_string();
            filters.push(format!(
                "[{m_idx}:v]format=gray[vc_mgray];{scaled_lbl}[vc_mgray]alphamerge{masked_lbl}"
            ));
            masked_lbl
        } else {
            scaled_lbl
        };

        let bg_prep = if canvas_bg_is_wallpaper_img {
            let blur_sigma = (24.0 * (width as f32 / 1920.0)).max(8.0);
            format!(
                "[{bg_idx}:v]scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},gblur=sigma={blur_sigma:.1},setsar=1,format=rgba[vc_bg]"
            )
        } else {
            format!("[{bg_idx}:v]format=rgba[vc_bg]")
        };
        let framed_lbl = "[vc_framed]".to_string();
        let persp_opt = canvas_style_opt.and_then(|cs| {
            build_clip_perspective_chain(
                project,
                rect.outer_w + 4,
                rect.outer_h + 4,
                cs,
                req.range_start_ms,
                req.range_end_ms,
                fps,
            )
        });
        if let Some(ch_idx) = canvas_chrome_idx {
            if let Some(persp) = persp_opt {
                // 整扇样机窗口（顶部栏 + 圆角视频）一起做 2.5D/3D 倾斜，背景保持平直
                filters.push(format!(
                    "[{ch_idx}:v]format=rgba[vc_chrome];\
                     [vc_chrome]{fg_lbl}overlay=x=0:y={}:shortest=1,format=rgba,pad=iw+4:ih+4:2:2:color=black@0.0,{persp}[vc_win_tilted];\
                     {bg_prep};\
                     [vc_bg][vc_win_tilted]overlay=x={}:y={}:shortest=1,format=yuv420p,settb=AVTB{framed_lbl}",
                    rect.chrome_h,
                    rect.outer_x.saturating_sub(2),
                    rect.outer_y.saturating_sub(2)
                ));
            } else {
                // 自定义模糊壁纸（无倾斜）：独立顶栏 + 圆角视频叠加到模糊壁纸上
                filters.push(format!(
                    "[{ch_idx}:v]format=rgba[vc_chrome];\
                     [vc_chrome]{fg_lbl}overlay=x=0:y={}:shortest=1,format=rgba[vc_win];\
                     {bg_prep};\
                     [vc_bg][vc_win]overlay=x={}:y={}:shortest=1,format=yuv420p,settb=AVTB{framed_lbl}",
                    rect.chrome_h, rect.outer_x, rect.outer_y
                ));
            }
        } else {
            filters.push(format!(
                "{bg_prep};[vc_bg]{fg_lbl}overlay=x={}:y={}:shortest=1,format=yuv420p,settb=AVTB{framed_lbl}",
                rect.inner_x, rect.inner_y
            ));
        }
        main_stage_label = framed_lbl;
    } else if let Some(persp) = canvas_style_opt.and_then(|cs| {
        build_clip_perspective_chain(
            project,
            width,
            height,
            cs,
            req.range_start_ms,
            req.range_end_ms,
            fps,
        )
    }) {
        filters.push(format!(
            "{main_stage_label}format=rgba,pad=iw+4:ih+4:2:2:color=black@0.0,{persp},crop={width}:{height}:2:2,format=yuv420p,settb=AVTB[vpersp]"
        ));
        main_stage_label = "[vpersp]".to_string();
    }

    // 5b-1. 叠加覆盖轨（Logo 水印 / 图片叠加 / 圆形与圆角人像画中画），位于主画面之上、字幕之下
    let mut composed_v_label = main_stage_label;
    for (k, (oc, asset)) in overlay_clips.iter().enumerate() {
        let in_idx = overlay_input_start_idx + k;
        let extra = &overlay_extras[k];
        let ov_w = extra.ov_w;
        let ov_h = extra.ov_h;
        let alpha = oc.opacity.clamp(0.05, 1.0);
        let eff_start_ms = (oc.start_ms as i64 + oc.sync_offset_ms.clamp(-500, 500)).max(0) as u64;
        let start_s = eff_start_ms as f64 / 1000.0;
        let end_s = (eff_start_ms + oc.duration_ms) as f64 / 1000.0;
        let dur_s = oc.duration_ms as f64 / 1000.0;

        let ov_base_lbl = format!("[ovb{k}]");
        let ov_shaped_lbl = format!("[ovs{k}]");
        let ov_lbl = format!("[ov{k}]");
        let out_lbl = format!("[vo{k}]");
        let x_expr = format!("(W*{:.4}-w/2)", oc.x.clamp(0.0, 1.0));
        let y_expr = format!("(H*{:.4}-h/2)", oc.y.clamp(0.0, 1.0));

        // 尺寸缩放（圆形先按短边居中裁为 1:1，圆角按目标宽高精确匹配蒙版）
        let scale_expr = match oc.shape {
            OverlayShape::Circle => format!("crop='min(iw,ih)':'min(iw,ih)',scale={ov_w}:{ov_w}"),
            OverlayShape::Rounded => format!("scale={ov_w}:{ov_h}"),
            OverlayShape::Rect => {
                if extra.border_idx.is_some() {
                    format!("scale={ov_w}:{ov_h}")
                } else {
                    format!("scale={ov_w}:-2")
                }
            }
        };

        if asset.kind == AssetKind::Video {
            filters.push(format!(
                "[{in_idx}:v]{scale_expr},format=rgba,\
                 trim=duration={dur_s:.3},setpts=PTS-STARTPTS+{start_s:.3}/TB{ov_base_lbl}"
            ));
        } else {
            filters.push(format!(
                "[{in_idx}:v]{scale_expr},format=rgba,\
                 setpts=PTS-STARTPTS+{start_s:.3}/TB{ov_base_lbl}"
            ));
        }

        // 若启用圆形或圆角蒙版，使用与主覆层同时间戳的灰度蒙版 alphamerge 裁切出抗锯齿透明通道
        let masked_lbl = if let Some(m_idx) = extra.mask_idx {
            let m_lbl = format!("[ovm{k}]");
            filters.push(format!(
                "[{m_idx}:v]format=gray,setpts=PTS-STARTPTS+{start_s:.3}/TB{m_lbl}"
            ));
            filters.push(format!("{ov_base_lbl}{m_lbl}alphamerge{ov_shaped_lbl}"));
            ov_shaped_lbl
        } else {
            ov_base_lbl
        };

        // 若启用边框描边，将同时间戳的描边环叠加在裁切后的画面上，再统一应用不透明度
        if let Some(b_idx) = extra.border_idx {
            let b_lbl = format!("[ovbd{k}]");
            let merged_lbl = format!("[ovmg{k}]");
            filters.push(format!(
                "[{b_idx}:v]format=rgba,setpts=PTS-STARTPTS+{start_s:.3}/TB{b_lbl}"
            ));
            filters.push(format!(
                "{masked_lbl}{b_lbl}overlay=0:0:eof_action=repeat{merged_lbl}"
            ));
            let anim_chain = match oc.animation.as_deref().unwrap_or("none") {
                "fade" | "pop" => format!(
                    ",fade=t=in:st={start_s:.3}:d=0.25:alpha=1,fade=t=out:st={:.3}:d=0.25:alpha=1",
                    (end_s - 0.25).max(start_s)
                ),
                _ => String::new(),
            };
            filters.push(format!(
                "{merged_lbl}colorchannelmixer=aa={alpha:.3}{anim_chain}{ov_lbl}"
            ));
        } else {
            let anim_chain = match oc.animation.as_deref().unwrap_or("none") {
                "fade" | "pop" => format!(
                    ",fade=t=in:st={start_s:.3}:d=0.25:alpha=1,fade=t=out:st={:.3}:d=0.25:alpha=1",
                    (end_s - 0.25).max(start_s)
                ),
                _ => String::new(),
            };
            filters.push(format!(
                "{masked_lbl}colorchannelmixer=aa={alpha:.3}{anim_chain}{ov_lbl}"
            ));
        }

        let (anim_x_expr, anim_y_expr) = match oc.animation.as_deref().unwrap_or("none") {
            "slideUp" => (
                x_expr.clone(),
                format!("({y_expr})+48*(1-min(max((t-{start_s:.3})/0.28,0),1))"),
            ),
            "slideLeft" => (
                format!("({x_expr})+64*(1-min(max((t-{start_s:.3})/0.28,0),1))"),
                y_expr.clone(),
            ),
            _ => (x_expr.clone(), y_expr.clone()),
        };
        filters.push(format!(
            "{composed_v_label}{ov_lbl}overlay=x='{anim_x_expr}':y='{anim_y_expr}':\
             enable='between(t,{start_s:.3},{end_s:.3})':eof_action=pass{out_lbl}"
        ));
        composed_v_label = out_lbl;
    }

    // 5b-1b. 叠加标注与隐私打码轨（Blur 模糊遮罩 / Box 高亮框）
    for (ai, ann) in project.timeline.annotation_track.iter().enumerate() {
        if ann.duration_ms < 50 {
            continue;
        }
        let start_s = ann.start_ms as f64 / 1000.0;
        let end_s = (ann.start_ms + ann.duration_ms) as f64 / 1000.0;
        let bw = ((ann.width.clamp(0.02, 1.0) * width as f32).round() as u32).max(16) & !1;
        let bh = ((ann.height.clamp(0.02, 1.0) * height as f32).round() as u32).max(16) & !1;
        let bx = ((ann.x.clamp(0.0, 1.0) * width as f32 - bw as f32 / 2.0).round() as i32)
            .clamp(0, (width.saturating_sub(bw)) as i32);
        let by = ((ann.y.clamp(0.0, 1.0) * height as f32 - bh as f32 / 2.0).round() as i32)
            .clamp(0, (height.saturating_sub(bh)) as i32);
        let out_lbl = format!("[van{ai}]");

        match ann.kind {
            AnnotationKind::Blur => {
                let radius = ann
                    .blur_strength
                    .clamp(4, 40)
                    .min(bw / 4)
                    .min(bh / 4)
                    .max(2);
                let bg_l = format!("[anbg{ai}]");
                let src_l = format!("[ansrc{ai}]");
                let bl_l = format!("[anbl{ai}]");
                filters.push(format!("{composed_v_label}split{bg_l}{src_l}"));
                filters.push(format!(
                    "{src_l}crop={bw}:{bh}:{bx}:{by},boxblur={radius}:1{bl_l}"
                ));
                filters.push(format!(
                    "{bg_l}{bl_l}overlay={bx}:{by}:enable='between(t,{start_s:.3},{end_s:.3})'{out_lbl}"
                ));
                composed_v_label = out_lbl;
            }
            AnnotationKind::Box => {
                let hex = ann.color.trim().trim_start_matches('#');
                let safe_hex = if hex.len() == 6 { hex } else { "ef4444" };
                let stroke = ann.stroke_width.clamp(2, 24);
                filters.push(format!(
                    "{composed_v_label}drawbox=x={bx}:y={by}:w={bw}:h={bh}:color=0x{safe_hex}@0.95:t={stroke}:enable='between(t,{start_s:.3},{end_s:.3})'{out_lbl}"
                ));
                composed_v_label = out_lbl;
            }
            AnnotationKind::Spotlight => {
                let right_x = bx + bw as i32;
                let right_w = (width as i32 - right_x).max(0);
                let bot_y = by + bh as i32;
                let bot_h = (height as i32 - bot_y).max(0);
                let hex = ann.color.trim().trim_start_matches('#');
                let safe_hex = if hex.len() == 6 { hex } else { "facc15" };
                let en = format!("between(t,{start_s:.3},{end_s:.3})");
                filters.push(format!(
                    "{composed_v_label}drawbox=x=0:y=0:w=iw:h={by}:color=black@0.62:t=fill:enable='{en}',\
                     drawbox=x=0:y={bot_y}:w=iw:h={bot_h}:color=black@0.62:t=fill:enable='{en}',\
                     drawbox=x=0:y={by}:w={bx}:h={bh}:color=black@0.62:t=fill:enable='{en}',\
                     drawbox=x={right_x}:y={by}:w={right_w}:h={bh}:color=black@0.62:t=fill:enable='{en}',\
                     drawbox=x={bx}:y={by}:w={bw}:h={bh}:color=0x{safe_hex}@0.92:t=3:enable='{en}'{out_lbl}"
                ));
                composed_v_label = out_lbl;
            }
            AnnotationKind::Highlight => {
                let hex = ann.color.trim().trim_start_matches('#');
                let safe_hex = if hex.len() == 6 { hex } else { "fde047" };
                filters.push(format!(
                    "{composed_v_label}drawbox=x={bx}:y={by}:w={bw}:h={bh}:color=0x{safe_hex}@0.38:t=fill:enable='between(t,{start_s:.3},{end_s:.3})'{out_lbl}"
                ));
                composed_v_label = out_lbl;
            }
            AnnotationKind::Arrow | AnnotationKind::Text => {}
        }
    }

    // 5b-2. 若存在字幕或文字/箭头标注，则生成临时 ASS 文件供 libass 硬烧录
    let has_text_annotations = project
        .timeline
        .annotation_track
        .iter()
        .any(|a| a.kind == AnnotationKind::Text || a.kind == AnnotationKind::Arrow);
    let _ass_temp_file = if !project.timeline.subtitle_track.is_empty() || has_text_annotations {
        let ass_file = tempfile::Builder::new()
            .suffix(".ass")
            .tempfile()
            .map_err(|e| AppError::Render(format!("创建临时字幕文件失败：{e}")))?;
        let ass_content = generate_ass_content(
            &project.timeline.subtitle_track,
            &project.timeline.annotation_track,
            width,
            height,
        );
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(ass_content.as_bytes());
        let ass_path = ass_file.into_temp_path();
        std::fs::write(&ass_path, bytes)?;
        let escaped = escape_ffmpeg_filter_path(&ass_path);
        filters.push(format!("{composed_v_label}ass='{escaped}'[vsub]"));
        Some(ass_path)
    } else {
        None
    };
    let final_v_label = if _ass_temp_file.is_some() {
        "[vsub]".to_string()
    } else {
        composed_v_label
    };

    // 音频比主画面更长时（如口播结尾拖尾），对最终视频流做末帧定格补齐，
    // 避免画面提前结束导致播放器黑屏或音频被截
    let final_vout_label = if audio_total_ms > total_video_ms + 150 {
        let pad_s = (audio_total_ms - total_video_ms) as f64 / 1000.0;
        filters.push(format!(
            "{final_v_label}tpad=stop_mode=clone:stop_duration={pad_s:.3}[vpad]"
        ));
        "[vpad]".to_string()
    } else {
        final_v_label
    };

    // 5c. 音频轨道裁切、降噪、响度归一化、变速、音量增益、淡入淡出、时间轴延迟定位、BGM 自动闪避与翻页音效混音
    let final_a_label = if audio_clips.is_empty() && sfx_events.is_empty() {
        format!("[{}:a]", dummy_silence_idx.unwrap())
    } else {
        let mut voice_labels = Vec::new();
        let mut bgm_normal_labels = Vec::new();
        let mut bgm_duck_labels = Vec::new();

        for (idx, (clip, _asset, is_bgm)) in audio_clips.iter().enumerate() {
            let in_idx = audio_input_start_idx + idx;
            let trim_start = clip.trim_in_ms as f64 / 1000.0;
            let trim_end = clip.trim_out_ms as f64 / 1000.0;
            let speed = clip.speed.clamp(0.25, 4.0);
            let clip_dur = ((clip.trim_out_ms - clip.trim_in_ms) as f64 / 1000.0) / speed as f64;
            let vol = clip.volume.clamp(0.0, 2.5);

            let mut chain = format!(
                "atrim=start={trim_start:.3}:end={trim_end:.3},asetpts=PTS-STARTPTS,\
                 aformat=sample_rates=44100:channel_layouts=stereo"
            );
            if clip.denoise_enabled {
                chain.push_str(",highpass=f=80,afftdn=nf=-25");
            }
            if let Some(lufs) = clip.normalize_lufs {
                chain.push_str(&format!(
                    ",loudnorm=I={:.1}:TP=-1.5:LRA=11",
                    lufs.clamp(-24.0, -9.0)
                ));
            }
            let atempo = build_atempo_chain(speed);
            if !atempo.is_empty() {
                chain.push(',');
                chain.push_str(&atempo);
            }
            if let Some(env_expr) = build_volume_envelope_expr(&clip.volume_keyframes, vol) {
                chain.push_str(&format!(",volume='{env_expr}':eval=frame"));
            } else {
                chain.push_str(&format!(",volume={vol:.3}"));
            }
            if clip.fade_in_ms > 0 {
                let fi = (clip.fade_in_ms as f64 / 1000.0).min(clip_dur / 2.0);
                chain.push_str(&format!(",afade=t=in:st=0:d={fi:.3}"));
            }
            if clip.fade_out_ms > 0 {
                let fo = (clip.fade_out_ms as f64 / 1000.0).min(clip_dur / 2.0);
                let st = (clip_dur - fo).max(0.0);
                chain.push_str(&format!(",afade=t=out:st={st:.3}:d={fo:.3}"));
            }
            let eff_start_ms =
                (clip.start_ms as i64 + clip.sync_offset_ms.clamp(-500, 500)).max(0) as u64;
            if eff_start_ms > 0 {
                chain.push_str(&format!(",adelay={eff_start_ms}|{eff_start_ms}"));
            }
            let lbl = format!("[a{idx}]");
            filters.push(format!("[{in_idx}:a]{chain}{lbl}"));

            if *is_bgm {
                if clip.ducking_enabled {
                    bgm_duck_labels.push(lbl);
                } else {
                    bgm_normal_labels.push(lbl);
                }
            } else {
                voice_labels.push(lbl);
            }
        }

        // 若同时存在人声和开启闪避的 BGM，则通过 sidechaincompress 自动压低 BGM
        let mut final_mix_inputs: Vec<String> = Vec::new();
        if !voice_labels.is_empty() && !bgm_duck_labels.is_empty() {
            if voice_labels.len() == 1 {
                filters.push(format!("{}asplit=2[voice_main][voice_sc]", voice_labels[0]));
            } else {
                filters.push(format!(
                    "{}amix=inputs={}:normalize=0:dropout_transition=0,asplit=2[voice_main][voice_sc]",
                    voice_labels.join(""),
                    voice_labels.len()
                ));
            }
            if bgm_duck_labels.len() == 1 {
                filters.push(format!(
                    "{}apad=whole_dur={total_secs:.3}[bgm_duck_raw]",
                    bgm_duck_labels[0]
                ));
            } else {
                filters.push(format!(
                    "{}amix=inputs={}:normalize=0:dropout_transition=0,apad=whole_dur={total_secs:.3}[bgm_duck_raw]",
                    bgm_duck_labels.join(""),
                    bgm_duck_labels.len()
                ));
            }
            filters.push(
                "[bgm_duck_raw][voice_sc]sidechaincompress=threshold=0.04:ratio=5:attack=120:release=450[bgm_ducked]"
                    .to_string(),
            );
            final_mix_inputs.push("[voice_main]".to_string());
            final_mix_inputs.push("[bgm_ducked]".to_string());
            final_mix_inputs.extend(bgm_normal_labels);
        } else {
            final_mix_inputs.extend(voice_labels);
            final_mix_inputs.extend(bgm_duck_labels);
            final_mix_inputs.extend(bgm_normal_labels);
        }

        // 混入翻页/点击/键盘/运镜轻音效（按各自音量与时间戳延迟定位）
        for (si, (in_idx, delay_ms, sfx_vol)) in sfx_events.iter().enumerate() {
            let lbl = format!("[asfx{si}]");
            let vol = sfx_vol.clamp(0.01, 1.5);
            filters.push(format!(
                "[{in_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,volume={vol:.3},adelay={delay_ms}|{delay_ms}{lbl}"
            ));
            final_mix_inputs.push(lbl);
        }

        if final_mix_inputs.len() == 1 {
            filters.push(format!(
                "{}apad=whole_dur={total_secs:.3},atrim=0:{total_secs:.3}[aout]",
                final_mix_inputs[0]
            ));
        } else {
            filters.push(format!(
                "{}amix=inputs={}:normalize=0:dropout_transition=0,\
                 apad=whole_dur={total_secs:.3},atrim=0:{total_secs:.3}[aout]",
                final_mix_inputs.join(""),
                final_mix_inputs.len()
            ));
        }
        "[aout]".to_string()
    };

    // 5d. 若启用顶部章节进度条，在最终视频流顶部叠加一条高对比度进度条
    let mut final_vout_label = final_vout_label;
    let mut final_a_label = final_a_label;
    if req.project.meta.show_chapter_bar && total_secs > 0.1 {
        filters.push(format!(
            "{final_vout_label}drawbox=x=0:y=0:w=iw:h=6:color=black@0.45:t=fill,\
             drawbox=x=0:y=0:w='iw*min(1,t/{total_secs:.3})':h=6:color=0x38bdf8@0.95:t=fill[vchap]"
        ));
        final_vout_label = "[vchap]".to_string();
    }

    // 5e. 局部区间试导出（In/Out Range Export）：仅裁切导出选定的时间范围
    let mut export_secs = total_secs;
    if let (Some(rs_ms), Some(re_ms)) = (req.range_start_ms, req.range_end_ms) {
        if re_ms > rs_ms + 100 {
            let start_s = (rs_ms as f64 / 1000.0).clamp(0.0, (total_secs - 0.1).max(0.0));
            let end_s = (re_ms as f64 / 1000.0).clamp(start_s + 0.1, total_secs);
            filters.push(format!(
                "{final_vout_label}trim=start={start_s:.3}:end={end_s:.3},setpts=PTS-STARTPTS[vrange]"
            ));
            filters.push(format!(
                "{final_a_label}atrim=start={start_s:.3}:end={end_s:.3},asetpts=PTS-STARTPTS[arange]"
            ));
            final_vout_label = "[vrange]".to_string();
            final_a_label = "[arange]".to_string();
            export_secs = (end_s - start_s).max(0.1);
        }
    }

    // 兼容 FFmpeg 4/5/6/7/8：FFmpeg 8.0 已移除 -filter_complex_script（改为 -/filter_complex）；
    // 常规滤镜图直接走通用的 -filter_complex，仅超长滤镜图时再落盘使用 -/filter_complex
    let filter_graph = filters.join(";");
    let _filter_script_path = if filter_graph.len() <= 24_000 {
        args.push("-filter_complex".into());
        args.push(filter_graph);
        None
    } else {
        let f = tempfile::NamedTempFile::new()
            .map_err(|e| AppError::Render(format!("创建临时滤镜脚本失败：{e}")))?;
        let p = f.into_temp_path();
        std::fs::write(&p, &filter_graph)?;
        args.push("-/filter_complex".into());
        args.push(p.to_string_lossy().to_string());
        Some(p)
    };

    // 映射视频与音频主输出
    args.push("-map".into());
    args.push(final_vout_label);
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

    // 输出时长严格锁死为目标导出时长，并启用网页秒开 faststart
    args.push("-t".into());
    args.push(format!("{export_secs:.3}"));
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
                    // 只保留最后一段错误信息，按 UTF-8 字符边界切片避免中文路径触发 panic
                    let mut tail_start = buf.len().saturating_sub(2048);
                    while tail_start < buf.len() && !buf.is_char_boundary(tail_start) {
                        tail_start += 1;
                    }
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
            // 协作式取消：渲染过程中轮询取消标记，命中后立即终止 FFmpeg 子进程
            if !job_id.is_empty() && job_manager::is_cancelled(job_id) {
                let _ = child.kill();
                emit(0.0, "导出已取消", false);
                return Err(AppError::Render("导出任务已取消".to_string()));
            }
            if let Some(val) = line.strip_prefix("out_time_us=") {
                if let Ok(us) = val.trim().parse::<u64>() {
                    let cur_secs = us as f64 / 1_000_000.0;
                    let pct = ((cur_secs / export_secs) * 96.0).clamp(2.0, 98.0) as f32;
                    emit(
                        pct,
                        &format!("正在渲染输出 ({cur_secs:.1}s / {export_secs:.1}s)..."),
                        false,
                    );
                }
            }
        }
    }

    let status = child.wait()?;
    let stderr_text = stderr_handle.join().unwrap_or_default();

    if !job_id.is_empty() && job_manager::is_cancelled(job_id) {
        emit(0.0, "导出已取消", false);
        return Err(AppError::Render("导出任务已取消".to_string()));
    }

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

/// 探测覆盖轨素材的原始像素宽高（优先读取 Asset 元数据，缺失时调用 ffprobe）
fn probe_media_dimensions(path: &Path, asset: &Asset) -> Option<(u32, u32)> {
    if let (Some(w), Some(h)) = (asset.width, asset.height) {
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    if asset.kind == AssetKind::Image {
        if let Some(dims) = crate::project_store::probe_image_dimensions(path) {
            return Some(dims);
        }
    }
    let ffprobe = resolve_ffprobe()?;
    let output = hidden_command(ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height",
            "-of",
            "csv=s=x:p=0",
        ])
        .arg(path)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let line = text.lines().next()?.trim();
    let mut parts = line.split('x');
    let w = parts.next()?.trim().parse::<u32>().ok()?;
    let h = parts.next()?.trim().parse::<u32>().ok()?;
    (w > 0 && h > 0).then_some((w, h))
}

/// 解析 #RRGGBB 十六进制颜色
fn parse_hex_rgb(hex: &str) -> (u8, u8, u8) {
    let s = hex.trim().trim_start_matches('#');
    if s.len() == 6 {
        let r = u8::from_str_radix(&s[0..2], 16).unwrap_or(255);
        let g = u8::from_str_radix(&s[2..4], 16).unwrap_or(255);
        let b = u8::from_str_radix(&s[4..6], 16).unwrap_or(255);
        return (r, g, b);
    }
    (255, 255, 255)
}

/// 计算像素点到形状边界的有符号距离（负值在内部，正值在外部）
#[inline]
fn shape_sdf(px: f32, py: f32, w: f32, h: f32, shape: OverlayShape, border_radius: f32) -> f32 {
    let cx = w * 0.5;
    let cy = h * 0.5;
    let dx = (px - cx).abs();
    let dy = (py - cy).abs();
    match shape {
        OverlayShape::Circle => {
            let r = w.min(h) * 0.5;
            (dx * dx + dy * dy).sqrt() - r
        }
        OverlayShape::Rounded => {
            let r = (w.min(h) * border_radius.clamp(0.0, 0.5)).min(w.min(h) * 0.5);
            let qx = dx - (cx - r);
            let qy = dy - (cy - r);
            let out_len = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt();
            let in_dist = qx.max(qy).min(0.0);
            out_len + in_dist - r
        }
        OverlayShape::Rect => {
            let qx = dx - cx;
            let qy = dy - cy;
            let out_len = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt();
            out_len + qx.max(qy).min(0.0)
        }
    }
}

/// 生成抗锯齿灰度 Alpha 蒙版（P5 PGM 格式，写入后立即释放句柄避免 Windows 文件锁）
fn write_overlay_mask_pgm(
    w: u32,
    h: u32,
    shape: OverlayShape,
    border_radius: f32,
) -> AppResult<tempfile::TempPath> {
    let file = tempfile::Builder::new()
        .suffix(".pgm")
        .tempfile()
        .map_err(|e| AppError::Render(format!("创建覆盖轨蒙版临时文件失败：{e}")))?;
    let header = format!("P5\n{w} {h}\n255\n");
    let mut buf = Vec::with_capacity(header.len() + (w * h) as usize);
    buf.extend_from_slice(header.as_bytes());
    let wf = w as f32;
    let hf = h as f32;
    for y in 0..h {
        let py = y as f32 + 0.5;
        for x in 0..w {
            let px = x as f32 + 0.5;
            let d = shape_sdf(px, py, wf, hf, shape, border_radius);
            // 1.5px 平滑羽化抗锯齿过渡
            let cov = (0.5 - d / 1.5).clamp(0.0, 1.0);
            buf.push((cov * 255.0).round() as u8);
        }
    }
    let path = file.into_temp_path();
    std::fs::write(&path, buf)?;
    Ok(path)
}

/// 生成抗锯齿 RGBA 描边环（P7 PAM RGB_ALPHA 格式，写入后立即释放句柄避免 Windows 文件锁）
fn write_overlay_border_pam(
    w: u32,
    h: u32,
    shape: OverlayShape,
    border_radius: f32,
    border_width: u32,
    hex_color: &str,
) -> AppResult<tempfile::TempPath> {
    let file = tempfile::Builder::new()
        .suffix(".pam")
        .tempfile()
        .map_err(|e| AppError::Render(format!("创建覆盖轨描边临时文件失败：{e}")))?;
    let (r, g, b) = parse_hex_rgb(hex_color);
    let header =
        format!("P7\nWIDTH {w}\nHEIGHT {h}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n");
    let mut buf = Vec::with_capacity(header.len() + (w * h * 4) as usize);
    buf.extend_from_slice(header.as_bytes());
    let wf = w as f32;
    let hf = h as f32;
    let bw = border_width as f32;
    for y in 0..h {
        let py = y as f32 + 0.5;
        for x in 0..w {
            let px = x as f32 + 0.5;
            let d = shape_sdf(px, py, wf, hf, shape, border_radius);
            // 外边缘 d <= 0 且内边缘 d >= -bw 的环形区域
            let outer_cov = (0.5 - d / 1.5).clamp(0.0, 1.0);
            let inner_cov = (0.5 + (d + bw) / 1.5).clamp(0.0, 1.0);
            let a = (outer_cov * inner_cov * 255.0).round() as u8;
            buf.push(r);
            buf.push(g);
            buf.push(b);
            buf.push(a);
        }
    }
    let path = file.into_temp_path();
    std::fs::write(&path, buf)?;
    Ok(path)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CanvasFrameRect {
    outer_x: u32,
    outer_y: u32,
    outer_w: u32,
    outer_h: u32,
    inner_x: u32,
    inner_y: u32,
    inner_w: u32,
    inner_h: u32,
    chrome_h: u32,
    radius: u32,
}

/// 与前端 `src/lib/canvasPresets.ts::computeCanvasFrameRect` 保持严格一致的偶数对齐矩形计算
fn compute_canvas_frame_rect(cw: u32, ch: u32, style: &CanvasStyleConfig) -> CanvasFrameRect {
    let pad = style.padding.clamp(0.0, 0.16);
    let pad_x = (cw as f32 * pad).round() as u32;
    let pad_y = (ch as f32 * pad).round() as u32;
    let chrome_h = match style.frame_style.as_str() {
        "macos" => ((44.0 * ch as f32 / 1080.0).round() as u32).max(24) & !1,
        "browser" => ((56.0 * ch as f32 / 1080.0).round() as u32).max(28) & !1,
        _ => 0,
    };

    let avail_w = cw.saturating_sub(pad_x * 2).max(64) & !1;
    let avail_h = ch.saturating_sub(pad_y * 2 + chrome_h).max(64) & !1;
    let src_ratio = cw as f64 / ch.max(1) as f64;

    let mut inner_w = avail_w;
    let mut inner_h = (avail_w as f64 / src_ratio).round() as u32 & !1;
    if inner_h > avail_h {
        inner_h = avail_h;
        inner_w = (avail_h as f64 * src_ratio).round() as u32 & !1;
    }
    inner_w = inner_w.max(64) & !1;
    inner_h = inner_h.max(64) & !1;

    let outer_w = inner_w;
    let outer_h = inner_h + chrome_h;
    let outer_x = (cw.saturating_sub(outer_w)) / 2;
    let outer_y = (ch.saturating_sub(outer_h)) / 2;
    let radius = ((style.corner_radius.min(48) as f32) * (cw as f32 / 1920.0)).round() as u32;

    CanvasFrameRect {
        outer_x,
        outer_y,
        outer_w,
        outer_h,
        inner_x: outer_x,
        inner_y: outer_y + chrome_h,
        inner_w,
        inner_h,
        chrome_h,
        radius,
    }
}

/// 生成主画面内容区抗锯齿圆角 Alpha 蒙版（P5 PGM）；带样机顶栏时仅对底边两角倒圆
fn write_main_frame_mask_pgm(
    w: u32,
    h: u32,
    radius: f32,
    round_top: bool,
) -> AppResult<tempfile::TempPath> {
    let file = tempfile::Builder::new()
        .suffix(".pgm")
        .tempfile()
        .map_err(|e| AppError::Render(format!("创建画布圆角蒙版失败：{e}")))?;
    let header = format!("P5\n{w} {h}\n255\n");
    let mut buf = Vec::with_capacity(header.len() + (w * h) as usize);
    buf.extend_from_slice(header.as_bytes());
    let wf = w as f32;
    let hf = h as f32;
    let r = radius.clamp(0.0, wf.min(hf) / 2.0);
    for y in 0..h {
        let py = y as f32 + 0.5;
        for x in 0..w {
            let px = x as f32 + 0.5;
            let eff_r = if round_top || py > hf * 0.5 { r } else { 0.0 };
            let qx = (px - wf * 0.5).abs() - (wf * 0.5 - eff_r);
            let qy = (py - hf * 0.5).abs() - (hf * 0.5 - eff_r);
            let d = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt() + qx.max(qy).min(0.0) - eff_r;
            let cov = (0.5 - d / 1.5).clamp(0.0, 1.0);
            buf.push((cov * 255.0).round() as u8);
        }
    }
    let path = file.into_temp_path();
    std::fs::write(&path, buf)?;
    Ok(path)
}

/// 生成单帧画布包装底图（P6 PPM RGB）：渐变/纯色背景 + 柔和外阴影 + macOS/浏览器样机顶栏 + 微弱高光边
fn write_canvas_backdrop_ppm(
    w: u32,
    h: u32,
    rect: &CanvasFrameRect,
    style: &CanvasStyleConfig,
) -> AppResult<tempfile::TempPath> {
    let file = tempfile::Builder::new()
        .suffix(".ppm")
        .tempfile()
        .map_err(|e| AppError::Render(format!("创建画布背景图失败：{e}")))?;
    let header = format!("P6\n{w} {h}\n255\n");
    let mut buf = Vec::with_capacity(header.len() + (w * h * 3) as usize);
    buf.extend_from_slice(header.as_bytes());

    let is_wallpaper = style.background_type == "wallpaper";
    let (r0, g0, b0) = match style.background_type.as_str() {
        "solid" | "gradient" | "wallpaper" => parse_hex_rgb(&style.background_start),
        _ => (11, 13, 17),
    };
    let (r1, g1, b1) = if style.background_type == "gradient" || is_wallpaper {
        parse_hex_rgb(&style.background_end)
    } else {
        (r0, g0, b0)
    };
    let rad = style.background_angle.to_radians();
    let dx = rad.cos();
    let dy = rad.sin();

    let wf = w as f32;
    let hf = h as f32;
    let cx = wf * 0.5;
    let cy = hf * 0.5;
    let proj_max = (cx * dx.abs() + cy * dy.abs()).max(1.0);
    let max_dim = wf.max(hf);
    let aurora_blobs: [(f32, f32, f32, f32, f32, f32, f32); 3] = [
        (wf * 0.2, hf * 0.25, max_dim * 0.58, 56.0, 189.0, 248.0, 0.42),
        (wf * 0.82, hf * 0.72, max_dim * 0.62, 192.0, 132.0, 252.0, 0.38),
        (wf * 0.52, hf * 0.12, max_dim * 0.48, 251.0, 146.0, 60.0, 0.22),
    ];

    let ox = rect.outer_x as f32;
    let oy = rect.outer_y as f32;
    let ow = rect.outer_w as f32;
    let oh = rect.outer_h as f32;
    let ocx = ox + ow * 0.5;
    let ocy = oy + oh * 0.5;
    let rad_px = (rect.radius as f32).clamp(0.0, ow.min(oh) * 0.5);
    let shadow_on = style.shadow && (style.padding > 0.002 || style.frame_style != "none");
    let shadow_alpha = style.shadow_opacity.clamp(0.0, 1.0);
    let shadow_blur = (42.0 * (wf / 1920.0)).max(12.0);
    let shadow_oy = (16.0 * (hf / 1080.0)).max(4.0);

    let chrome_rgb = if style.frame_style == "browser" {
        (31.0f32, 33.0f32, 40.0f32)
    } else {
        (27.0f32, 29.0f32, 36.0f32)
    };
    let dot_y = oy + rect.chrome_h as f32 * 0.5;
    let dot_r = (rect.chrome_h as f32 * 0.145).max(4.0);
    let dot_gap = dot_r * 3.1;
    let dot_x0 = ox + dot_r * 2.8;
    let dots = [
        (dot_x0, (255.0f32, 95.0f32, 87.0f32)),
        (dot_x0 + dot_gap, (254.0f32, 188.0f32, 46.0f32)),
        (dot_x0 + dot_gap * 2.0, (40.0f32, 200.0f32, 64.0f32)),
    ];
    let bar_max = (ow * 0.5).max(16.0);
    let bar_w = (ow * 0.42).clamp(16.0, bar_max);
    let bar_h = rect.chrome_h as f32 * 0.54;
    let bar_x0 = ocx - bar_w * 0.5;
    let bar_y0 = dot_y - bar_h * 0.5;

    for y in 0..h {
        let py = y as f32 + 0.5;
        let ry_off = (py - cy) * dy;
        for x in 0..w {
            let px = x as f32 + 0.5;
            let t = (((px - cx) * dx + ry_off) / (proj_max * 2.0) + 0.5).clamp(0.0, 1.0);
            let mut rf = r0 as f32 + (r1 as f32 - r0 as f32) * t;
            let mut gf = g0 as f32 + (g1 as f32 - g0 as f32) * t;
            let mut bf = b0 as f32 + (b1 as f32 - b0 as f32) * t;
            if is_wallpaper {
                for (bx, by, br, cr, cg, cb, ba) in aurora_blobs {
                    let dist = ((px - bx).powi(2) + (py - by).powi(2)).sqrt();
                    if dist < br {
                        let a = ba * (1.0 - dist / br);
                        rf = rf * (1.0 - a) + cr * a;
                        gf = gf * (1.0 - a) + cg * a;
                        bf = bf * (1.0 - a) + cb * a;
                    }
                }
            }

            // 外阴影
            if shadow_on {
                let sqx = (px - ocx).abs() - (ow * 0.5 - rad_px);
                let sqy = (py - (ocy + shadow_oy)).abs() - (oh * 0.5 - rad_px);
                let sd =
                    (sqx.max(0.0).powi(2) + sqy.max(0.0).powi(2)).sqrt() + sqx.max(sqy).min(0.0)
                        - rad_px;
                if sd > -2.0 && sd < shadow_blur * 1.8 {
                    let norm = (sd.max(0.0) / shadow_blur).clamp(0.0, 1.8);
                    let falloff = (-norm * norm * 2.2).exp();
                    let sa = shadow_alpha * falloff;
                    rf *= 1.0 - sa;
                    gf *= 1.0 - sa;
                    bf *= 1.0 - sa;
                }
            }

            // 外框与样机顶栏
            let qx = (px - ocx).abs() - (ow * 0.5 - rad_px);
            let qy = (py - ocy).abs() - (oh * 0.5 - rad_px);
            let d =
                (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt() + qx.max(qy).min(0.0) - rad_px;
            let inside = (0.5 - d / 1.5).clamp(0.0, 1.0);

            if inside > 0.0 && rect.chrome_h > 0 && py <= oy + rect.chrome_h as f32 {
                let mut cr = chrome_rgb.0;
                let mut cg = chrome_rgb.1;
                let mut cb = chrome_rgb.2;
                // 顶栏底部分割线
                if py >= oy + rect.chrome_h as f32 - 1.5 {
                    cr = cr + (255.0 - cr) * 0.08;
                    cg = cg + (255.0 - cg) * 0.08;
                    cb = cb + (255.0 - cb) * 0.08;
                }
                // 浏览器胶囊地址栏
                if style.frame_style == "browser"
                    && px >= bar_x0
                    && px <= bar_x0 + bar_w
                    && py >= bar_y0
                    && py <= bar_y0 + bar_h
                {
                    let br = bar_h * 0.5;
                    let bqx = (px - ocx).abs() - (bar_w * 0.5 - br);
                    let bqy = (py - dot_y).abs() - (bar_h * 0.5 - br);
                    let bd = (bqx.max(0.0).powi(2) + bqy.max(0.0).powi(2)).sqrt()
                        + bqx.max(bqy).min(0.0)
                        - br;
                    let ba = (0.5 - bd / 1.2).clamp(0.0, 1.0) * 0.09;
                    cr += (255.0 - cr) * ba;
                    cg += (255.0 - cg) * ba;
                    cb += (255.0 - cb) * ba;
                }
                // 红黄绿窗口圆点
                for (dx_pos, (dr, dg, db)) in dots {
                    let dd = ((px - dx_pos).powi(2) + (py - dot_y).powi(2)).sqrt() - dot_r;
                    let da = (0.5 - dd / 1.2).clamp(0.0, 1.0);
                    if da > 0.0 {
                        cr = cr * (1.0 - da) + dr * da;
                        cg = cg * (1.0 - da) + dg * da;
                        cb = cb * (1.0 - da) + db * da;
                    }
                }
                rf = rf * (1.0 - inside) + cr * inside;
                gf = gf * (1.0 - inside) + cg * inside;
                bf = bf * (1.0 - inside) + cb * inside;
            }

            // 1px 极细高光外边框
            if d > -1.2 && d < 1.2 {
                let edge_a = (1.0 - d.abs() / 1.2) * 0.14;
                rf += (255.0 - rf) * edge_a;
                gf += (255.0 - gf) * edge_a;
                bf += (255.0 - bf) * edge_a;
            }

            buf.push(rf.round().clamp(0.0, 255.0) as u8);
            buf.push(gf.round().clamp(0.0, 255.0) as u8);
            buf.push(bf.round().clamp(0.0, 255.0) as u8);
        }
    }
    let path = file.into_temp_path();
    std::fs::write(&path, buf)?;
    Ok(path)
}

/// 生成不含阴影和样机顶栏的纯背景画布（P6 PPM RGB），供 2.5D 整窗倾斜时保持背景平直
fn write_canvas_pure_bg_ppm(
    w: u32,
    h: u32,
    style: &CanvasStyleConfig,
) -> AppResult<tempfile::TempPath> {
    let file = tempfile::Builder::new()
        .suffix(".ppm")
        .tempfile()
        .map_err(|e| AppError::Render(format!("创建纯背景画布失败：{e}")))?;
    let header = format!("P6\n{w} {h}\n255\n");
    let mut buf = Vec::with_capacity(header.len() + (w * h * 3) as usize);
    buf.extend_from_slice(header.as_bytes());

    let is_wallpaper = style.background_type == "wallpaper";
    let (r0, g0, b0) = match style.background_type.as_str() {
        "solid" | "gradient" | "wallpaper" => parse_hex_rgb(&style.background_start),
        _ => (11, 13, 17),
    };
    let (r1, g1, b1) = if style.background_type == "gradient" || is_wallpaper {
        parse_hex_rgb(&style.background_end)
    } else {
        (r0, g0, b0)
    };
    let rad = style.background_angle.to_radians();
    let dx = rad.cos();
    let dy = rad.sin();
    let wf = w as f32;
    let hf = h as f32;
    let cx = wf * 0.5;
    let cy = hf * 0.5;
    let proj_max = (cx * dx.abs() + cy * dy.abs()).max(1.0);
    let max_dim = wf.max(hf);
    let aurora_blobs: [(f32, f32, f32, f32, f32, f32, f32); 3] = [
        (wf * 0.2, hf * 0.25, max_dim * 0.58, 56.0, 189.0, 248.0, 0.42),
        (wf * 0.82, hf * 0.72, max_dim * 0.62, 192.0, 132.0, 252.0, 0.38),
        (wf * 0.52, hf * 0.12, max_dim * 0.48, 251.0, 146.0, 60.0, 0.22),
    ];

    for y in 0..h {
        let py = y as f32 + 0.5;
        let ry_off = (py - cy) * dy;
        for x in 0..w {
            let px = x as f32 + 0.5;
            let t = (((px - cx) * dx + ry_off) / (proj_max * 2.0) + 0.5).clamp(0.0, 1.0);
            let mut rf = r0 as f32 + (r1 as f32 - r0 as f32) * t;
            let mut gf = g0 as f32 + (g1 as f32 - g0 as f32) * t;
            let mut bf = b0 as f32 + (b1 as f32 - b0 as f32) * t;
            if is_wallpaper {
                for (bx, by, br, cr, cg, cb, ba) in aurora_blobs {
                    let dist = ((px - bx).powi(2) + (py - by).powi(2)).sqrt();
                    if dist < br {
                        let a = ba * (1.0 - dist / br);
                        rf = rf * (1.0 - a) + cr * a;
                        gf = gf * (1.0 - a) + cg * a;
                        bf = bf * (1.0 - a) + cb * a;
                    }
                }
            }
            buf.push(rf.round().clamp(0.0, 255.0) as u8);
            buf.push(gf.round().clamp(0.0, 255.0) as u8);
            buf.push(bf.round().clamp(0.0, 255.0) as u8);
        }
    }
    let path = file.into_temp_path();
    std::fs::write(&path, buf)?;
    Ok(path)
}

/// 生成独立样机窗口外框图层（P7 PAM RGBA，尺寸 outer_w x outer_h）：顶部栏 + 1px 高光圆角边框，视频区域透明
fn write_window_chrome_pam(
    rect: &CanvasFrameRect,
    style: &CanvasStyleConfig,
) -> AppResult<tempfile::TempPath> {
    let w = rect.outer_w.max(1);
    let h = rect.outer_h.max(1);
    let file = tempfile::Builder::new()
        .suffix(".pam")
        .tempfile()
        .map_err(|e| AppError::Render(format!("创建样机窗口顶栏图层失败：{e}")))?;
    let header = format!(
        "P7\nWIDTH {w}\nHEIGHT {h}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"
    );
    let mut buf = Vec::with_capacity(header.len() + (w * h * 4) as usize);
    buf.extend_from_slice(header.as_bytes());

    let ow = w as f32;
    let oh = h as f32;
    let ocx = ow * 0.5;
    let ocy = oh * 0.5;
    let rad_px = (rect.radius as f32).clamp(0.0, ow.min(oh) * 0.5);
    let chrome_h_f = rect.chrome_h as f32;
    let chrome_rgb = if style.frame_style == "browser" {
        (31.0f32, 33.0f32, 40.0f32)
    } else {
        (27.0f32, 29.0f32, 36.0f32)
    };
    let dot_y = chrome_h_f * 0.5;
    let dot_r = (chrome_h_f * 0.145).max(4.0);
    let dot_gap = dot_r * 3.1;
    let dot_x0 = dot_r * 2.8;
    let dots = [
        (dot_x0, (255.0f32, 95.0f32, 87.0f32)),
        (dot_x0 + dot_gap, (254.0f32, 188.0f32, 46.0f32)),
        (dot_x0 + dot_gap * 2.0, (40.0f32, 200.0f32, 64.0f32)),
    ];
    let bar_max = (ow * 0.5).max(1.0);
    let bar_min = 16.0f32.min(bar_max);
    let bar_w = (ow * 0.42).clamp(bar_min, bar_max);
    let bar_h = chrome_h_f * 0.54;
    let bar_x0 = ocx - bar_w * 0.5;
    let bar_y0 = dot_y - bar_h * 0.5;

    for y in 0..h {
        let py = y as f32 + 0.5;
        for x in 0..w {
            let px = x as f32 + 0.5;
            let qx = (px - ocx).abs() - (ow * 0.5 - rad_px);
            let qy = (py - ocy).abs() - (oh * 0.5 - rad_px);
            let d =
                (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt() + qx.max(qy).min(0.0) - rad_px;
            let inside = (0.5 - d / 1.5).clamp(0.0, 1.0);

            let mut rf = 0.0f32;
            let mut gf = 0.0f32;
            let mut bf = 0.0f32;
            let mut af = 0.0f32;

            // 多留 0.5px 重叠避免透视插值后在顶栏与视频接缝处露透明线
            if inside > 0.0 && rect.chrome_h > 0 && py <= chrome_h_f + 0.5 {
                let mut cr = chrome_rgb.0;
                let mut cg = chrome_rgb.1;
                let mut cb = chrome_rgb.2;
                if py >= chrome_h_f - 1.5 && py <= chrome_h_f {
                    cr += (255.0 - cr) * 0.08;
                    cg += (255.0 - cg) * 0.08;
                    cb += (255.0 - cb) * 0.08;
                }
                if style.frame_style == "browser"
                    && px >= bar_x0
                    && px <= bar_x0 + bar_w
                    && py >= bar_y0
                    && py <= bar_y0 + bar_h
                {
                    let br = bar_h * 0.5;
                    let bqx = (px - ocx).abs() - (bar_w * 0.5 - br);
                    let bqy = (py - dot_y).abs() - (bar_h * 0.5 - br);
                    let bd = (bqx.max(0.0).powi(2) + bqy.max(0.0).powi(2)).sqrt()
                        + bqx.max(bqy).min(0.0)
                        - br;
                    let ba = (0.5 - bd / 1.2).clamp(0.0, 1.0) * 0.09;
                    cr += (255.0 - cr) * ba;
                    cg += (255.0 - cg) * ba;
                    cb += (255.0 - cb) * ba;
                }
                for (dx_pos, (dr, dg, db)) in dots {
                    let dd = ((px - dx_pos).powi(2) + (py - dot_y).powi(2)).sqrt() - dot_r;
                    let da = (0.5 - dd / 1.2).clamp(0.0, 1.0);
                    if da > 0.0 {
                        cr = cr * (1.0 - da) + dr * da;
                        cg = cg * (1.0 - da) + dg * da;
                        cb = cb * (1.0 - da) + db * da;
                    }
                }
                rf = cr;
                gf = cg;
                bf = cb;
                af = inside;
            }

            if d > -1.2 && d < 1.2 {
                let edge_a = (1.0 - d.abs() / 1.2) * 0.14;
                let out_a = edge_a + af * (1.0 - edge_a);
                if out_a > 1e-4 {
                    rf = (255.0 * edge_a + rf * af * (1.0 - edge_a)) / out_a;
                    gf = (255.0 * edge_a + gf * af * (1.0 - edge_a)) / out_a;
                    bf = (255.0 * edge_a + bf * af * (1.0 - edge_a)) / out_a;
                    af = out_a;
                }
            }

            buf.push(rf.round().clamp(0.0, 255.0) as u8);
            buf.push(gf.round().clamp(0.0, 255.0) as u8);
            buf.push(bf.round().clamp(0.0, 255.0) as u8);
            buf.push((af * 255.0).round().clamp(0.0, 255.0) as u8);
        }
    }
    let path = file.into_temp_path();
    std::fs::write(&path, buf)?;
    Ok(path)
}

/// 生成抗锯齿点击波纹圆环 RGBA 精灵图（P7 PAM 格式）
fn write_click_ripple_pam(size: u32, hex_color: &str) -> AppResult<tempfile::TempPath> {
    let file = tempfile::Builder::new()
        .suffix(".pam")
        .tempfile()
        .map_err(|e| AppError::Render(format!("创建点击波纹精灵图失败：{e}")))?;
    let (r, g, b) = parse_hex_rgb(hex_color);
    let header =
        format!("P7\nWIDTH {size}\nHEIGHT {size}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n");
    let mut buf = Vec::with_capacity(header.len() + (size * size * 4) as usize);
    buf.extend_from_slice(header.as_bytes());
    let c = size as f32 * 0.5;
    let ring_r = c * 0.72;
    let ring_w = (size as f32 * 0.055).max(2.5);
    let inner_r = c * 0.28;
    for y in 0..size {
        let py = y as f32 + 0.5;
        for x in 0..size {
            let px = x as f32 + 0.5;
            let dist = ((px - c).powi(2) + (py - c).powi(2)).sqrt();
            let ring_cov = (1.0 - ((dist - ring_r).abs() / ring_w)).clamp(0.0, 1.0);
            let core_cov = (0.5 - (dist - inner_r) / 1.8).clamp(0.0, 1.0) * 0.28;
            let a = (ring_cov.max(core_cov) * 235.0).round().clamp(0.0, 255.0) as u8;
            buf.push(r);
            buf.push(g);
            buf.push(b);
            buf.push(a);
        }
    }
    let path = file.into_temp_path();
    std::fs::write(&path, buf)?;
    Ok(path)
}

/// 收集映射到成片时间轴上的点击波纹事件（timeline_ms, x, y, is_right），上限 max_clicks
fn collect_click_ripples(
    project: &Project,
    range_start_ms: Option<u64>,
    range_end_ms: Option<u64>,
    max_clicks: usize,
) -> Vec<(u64, f32, f32, bool)> {
    let mut out = Vec::new();
    let mut cursor = if project.cover.asset_id.is_some() {
        project.cover.intro_duration_ms
    } else {
        0
    };
    let r_start = range_start_ms.unwrap_or(0);
    let r_end = range_end_ms.unwrap_or(u64::MAX);

    for clip in &project.timeline.main_track {
        let speed = clip.speed.clamp(0.25, 4.0) as f64;
        let clip_end = cursor.saturating_add(clip.duration_ms);
        if clip_end > r_start && cursor < r_end && !clip.pointer_events.is_empty() {
            for ev in &clip.pointer_events {
                if ev.kind != "leftClick" && ev.kind != "rightClick" {
                    continue;
                }
                if ev.time_ms < clip.trim_in_ms {
                    continue;
                }
                let local_ms = ((ev.time_ms - clip.trim_in_ms) as f64 / speed).round() as u64;
                if local_ms > clip.duration_ms {
                    continue;
                }
                let t_ms = cursor.saturating_add(local_ms);
                if t_ms >= r_start && t_ms <= r_end {
                    out.push((t_ms - r_start, ev.x, ev.y, ev.kind == "rightClick"));
                    if out.len() >= max_clicks {
                        return out;
                    }
                }
            }
        }
        cursor = clip_end;
    }
    out
}

/// 收集映射到成片时间轴上的按键提示时刻（毫秒），用于合成打字音效
fn collect_key_hint_times(
    project: &Project,
    range_start_ms: Option<u64>,
    range_end_ms: Option<u64>,
    max_hints: usize,
) -> Vec<u64> {
    let mut out = Vec::new();
    let mut cursor = if project.cover.asset_id.is_some() {
        project.cover.intro_duration_ms
    } else {
        0
    };
    let r_start = range_start_ms.unwrap_or(0);
    let r_end = range_end_ms.unwrap_or(u64::MAX);

    for clip in &project.timeline.main_track {
        let speed = clip.speed.clamp(0.25, 4.0) as f64;
        let clip_end = cursor.saturating_add(clip.duration_ms);
        if clip_end > r_start && cursor < r_end && !clip.key_hints.is_empty() {
            for kh in &clip.key_hints {
                if kh.time_ms < clip.trim_in_ms {
                    continue;
                }
                let local_ms = ((kh.time_ms - clip.trim_in_ms) as f64 / speed).round() as u64;
                if local_ms > clip.duration_ms {
                    continue;
                }
                let t_ms = cursor.saturating_add(local_ms);
                if t_ms >= r_start && t_ms <= r_end {
                    out.push(t_ms - r_start);
                    if out.len() >= max_hints {
                        return out;
                    }
                }
            }
        }
        cursor = clip_end;
    }
    out
}

/// 收集映射到成片时间轴上的局部放大聚焦起点（毫秒），用于合成运镜呼啸音效
fn collect_zoom_start_times(
    project: &Project,
    range_start_ms: Option<u64>,
    range_end_ms: Option<u64>,
    max_zooms: usize,
) -> Vec<u64> {
    let mut out = Vec::new();
    let mut cursor = if project.cover.asset_id.is_some() {
        project.cover.intro_duration_ms
    } else {
        0
    };
    let r_start = range_start_ms.unwrap_or(0);
    let r_end = range_end_ms.unwrap_or(u64::MAX);

    for clip in &project.timeline.main_track {
        let clip_end = cursor.saturating_add(clip.duration_ms);
        if clip_end > r_start && cursor < r_end && !clip.zoom_keyframes.is_empty() {
            for kf in &clip.zoom_keyframes {
                let t_ms = cursor.saturating_add(kf.start_ms);
                if t_ms >= r_start && t_ms <= r_end && t_ms < clip_end {
                    out.push(t_ms - r_start);
                    if out.len() >= max_zooms {
                        return out;
                    }
                }
            }
        }
        cursor = clip_end;
    }
    out
}

/// 采集平滑下采样的 (t_sec, norm_x, norm_y) 指针关键帧（点击位置锚定，避免拖尾）
fn collect_smoothed_pointer_xy(
    project: &Project,
    range_start_ms: Option<u64>,
    range_end_ms: Option<u64>,
    max_points: usize,
) -> Vec<(f64, f64, f64)> {
    let mut raw: Vec<(u64, f64, f64, bool)> = Vec::new();
    let mut cursor = if project.cover.asset_id.is_some() {
        project.cover.intro_duration_ms
    } else {
        0
    };
    let r_start = range_start_ms.unwrap_or(0);
    let r_end = range_end_ms.unwrap_or(u64::MAX);

    for clip in &project.timeline.main_track {
        let speed = clip.speed.clamp(0.25, 4.0) as f64;
        let clip_end = cursor.saturating_add(clip.duration_ms);
        if clip_end > r_start && cursor < r_end && !clip.pointer_events.is_empty() {
            for ev in &clip.pointer_events {
                if ev.time_ms < clip.trim_in_ms {
                    continue;
                }
                let local_ms = ((ev.time_ms - clip.trim_in_ms) as f64 / speed).round() as u64;
                if local_ms > clip.duration_ms {
                    continue;
                }
                let t_ms = cursor.saturating_add(local_ms);
                if t_ms >= r_start && t_ms <= r_end {
                    let is_click = ev.kind == "leftClick" || ev.kind == "rightClick";
                    raw.push((
                        t_ms - r_start,
                        (ev.x as f64).clamp(0.0, 1.0),
                        (ev.y as f64).clamp(0.0, 1.0),
                        is_click,
                    ));
                }
            }
        }
        cursor = clip_end;
    }
    if raw.is_empty() {
        return Vec::new();
    }
    raw.sort_by_key(|p| p.0);

    let total_ms = raw.last().map(|p| p.0).unwrap_or(0);
    // 按目标点数折算固定采样间隔（80ms ~ 500ms），替代原先长录屏每数秒才采一个点的粗放抽稀，避免光标走折线跳变
    let bucket_ms = if max_points > 1 {
        (total_ms / (max_points as u64).saturating_sub(1).max(1)).clamp(80, 500)
    } else {
        200
    };
    let mut out = Vec::new();
    let mut ex = raw[0].1;
    let mut ey = raw[0].2;
    let mut last_t = raw[0].0;
    out.push((last_t as f64 / 1000.0, ex, ey));

    for (t_ms, x, y, is_click) in raw.into_iter().skip(1) {
        if is_click {
            ex = x;
            ey = y;
        } else {
            ex = ex * 0.45 + x * 0.55;
            ey = ey * 0.45 + y * 0.55;
        }
        // 点击时刻强制落点，常规轨迹按间隔落点；预留少量余量避免点击较多时尾段被提前截断
        if (is_click || t_ms.saturating_sub(last_t) >= bucket_ms)
            && out.len() < max_points + 128
        {
            out.push((t_ms as f64 / 1000.0, ex, ey));
            last_t = t_ms;
        }
    }
    out
}

/// 统计录制期间各系统光标形态（default / pointer / ibeam / crosshair）在成片时间轴上的合并区间
fn collect_pointer_shape_intervals(
    project: &Project,
    range_start_ms: Option<u64>,
    range_end_ms: Option<u64>,
    total_secs: f64,
) -> Vec<(String, Vec<(f64, f64)>)> {
    let mut events: Vec<(f64, String)> = Vec::new();
    let mut cursor = if project.cover.asset_id.is_some() {
        project.cover.intro_duration_ms
    } else {
        0
    };
    let r_start = range_start_ms.unwrap_or(0);
    let r_end = range_end_ms.unwrap_or(u64::MAX);

    for clip in &project.timeline.main_track {
        let speed = clip.speed.clamp(0.25, 4.0) as f64;
        let clip_end = cursor.saturating_add(clip.duration_ms);
        if clip_end > r_start && cursor < r_end {
            for ev in &clip.pointer_events {
                if ev.time_ms < clip.trim_in_ms {
                    continue;
                }
                let local_ms = ((ev.time_ms - clip.trim_in_ms) as f64 / speed).round() as u64;
                if local_ms > clip.duration_ms {
                    continue;
                }
                let t_ms = cursor.saturating_add(local_ms);
                if t_ms >= r_start && t_ms <= r_end {
                    let shape = match ev.cursor_shape.as_deref() {
                        Some("pointer") => "pointer",
                        Some("ibeam") => "ibeam",
                        Some("crosshair") => "crosshair",
                        _ => "default",
                    };
                    events.push(((t_ms - r_start) as f64 / 1000.0, shape.to_string()));
                }
            }
        }
        cursor = clip_end;
    }

    if events.is_empty() {
        return vec![("default".to_string(), vec![(0.0, total_secs.max(0.1))])];
    }
    events.sort_by(|a, b| a.0.total_cmp(&b.0));

    let mut runs: Vec<(String, f64, f64)> = Vec::new();
    for (t, shape) in events {
        if let Some(last) = runs.last_mut() {
            if last.0 == shape {
                continue;
            }
            last.2 = t;
        }
        runs.push((shape, t, total_secs.max(t + 0.05)));
    }
    if let Some(first) = runs.first_mut() {
        first.1 = 0.0;
    }

    let mut by_shape: std::collections::BTreeMap<String, Vec<(f64, f64)>> =
        std::collections::BTreeMap::new();
    for (shape, s, e) in runs {
        if e - s < 0.03 {
            continue;
        }
        by_shape.entry(shape).or_default().push((s, e));
    }
    if by_shape.is_empty() {
        vec![("default".to_string(), vec![(0.0, total_secs.max(0.1))])]
    } else {
        by_shape.into_iter().collect()
    }
}

/// 将光标关键帧按时间窗口分块串联为多段小窗口 `overlay`（每窗口 ≤ 28 个关键点，相邻窗口共享 1 个边界点）
/// 背景：FFmpeg `av_expr` 对单个表达式的函数/运算节点数有硬上限（实测超过约 80~90 个 max 项即报内部 ENOMEM）；
/// 因此不能把整条长轨迹塞进一个表达式。分窗口后每个窗口的 x/y 表达式只含窗口内关键点（≤ 28 项），
/// 共享边界点保证接缝处位置连续，非激活窗口通过 `enable` 关闭；同一光标输入流先 `split` 再供各窗口引用。
#[allow(clippy::too_many_arguments)]
fn append_cursor_overlay_chain(
    filters: &mut Vec<String>,
    main_in: &str,
    sprite_in_idx: usize,
    shape_enable: Option<&str>,
    kfs: &[(f64, f64, f64)],
    width: u32,
    height: u32,
    hotspot_x: f64,
    hotspot_y: f64,
    tag: &str,
) -> String {
    if kfs.len() < 2 {
        return main_in.to_string();
    }

    // 先计算窗口列表（索引区间 [lo, hi)，步长 27 保证相邻窗口首尾共享同一时间点与位置）
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    let mut lo = 0usize;
    while lo < kfs.len() {
        let hi = (lo + 28).min(kfs.len());
        if hi - lo >= 2 {
            ranges.push((lo, hi));
        }
        if hi == kfs.len() {
            break;
        }
        lo += 27;
    }

    // 多窗口时先将光标精灵输入流 split 成多路（FFmpeg 同一输入标签只能被一个滤镜消费）
    let sprite_tags: Vec<String> = (0..ranges.len()).map(|w| format!("{tag}_sp{w}")).collect();
    if ranges.len() > 1 {
        let outs = sprite_tags.iter().map(|t| format!("[{t}]")).collect::<String>();
        filters.push(format!("[{sprite_in_idx}:v]format=rgba,split={}{outs}", ranges.len()));
    }

    let mut current = main_in.to_string();
    for (w, (lo, hi)) in ranges.iter().enumerate() {
        let sub = &kfs[*lo..*hi];
        let ta = sub[0].0;
        let tb = sub[sub.len() - 1].0;
        let win_en = if *lo == 0 && *hi == kfs.len() {
            "1".to_string()
        } else if *lo == 0 {
            format!("lte(t,{tb:.3})")
        } else if *hi == kfs.len() {
            format!("gt(t,{ta:.3})")
        } else {
            format!("gt(t,{ta:.3})*lte(t,{tb:.3})")
        };
        let en_expr = match shape_enable {
            Some(se) if !se.is_empty() => format!("({se})*({win_en})"),
            _ => win_en,
        };
        let x_expr = build_piecewise_axis_expr(sub, false, width as f64, hotspot_x);
        let y_expr = build_piecewise_axis_expr(sub, true, height as f64, hotspot_y);
        let sp_ref = if ranges.len() > 1 {
            format!("[{}]", sprite_tags[w])
        } else {
            format!("[{sprite_in_idx}:v]")
        };
        let out_lbl = format!("[{tag}_w{w}]");
        filters.push(format!(
            "{current}{sp_ref}overlay=x='{x_expr}':y='{y_expr}':eof_action=pass:enable='{en_expr}'{out_lbl}"
        ));
        current = out_lbl;
    }
    current
}

/// 将窗口内平滑 (t, x, y) 关键帧编译为 FFmpeg `overlay` 滤镜的分段线性 `x` / `y` 表达式
/// 使用斜坡基函数（max(0, t-t_k)）线性叠加：调用方需保证单次传入的关键点不超过约 32 个，
/// 以免超出 FFmpeg `av_expr` 单表达式的节点容量上限。采样点首尾保持恒定不外推。
fn build_piecewise_axis_expr(
    kfs: &[(f64, f64, f64)],
    use_y: bool,
    span_px: f64,
    hotspot_offset: f64,
) -> String {
    let pick = |k: &(f64, f64, f64)| -> f64 {
        let v = if use_y { k.2 } else { k.1 };
        v.clamp(0.0, 1.0) * span_px - hotspot_offset
    };
    let mut sorted: Vec<(f64, f64)> = kfs.iter().map(|k| (k.0, pick(k))).collect();
    sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut clean: Vec<(f64, f64)> = Vec::with_capacity(sorted.len());
    for (t, v) in sorted {
        if let Some(last) = clean.last_mut() {
            // 合并间隔小于 5ms 的采样点，保留较新位置防止斜率分母过小
            if (t - last.0).abs() < 0.005 {
                last.1 = v;
                continue;
            }
        }
        clean.push((t, v));
    }
    if clean.is_empty() {
        return format!("{:.1}", -hotspot_offset);
    }
    if clean.len() == 1 {
        return format!("{:.1}", clean[0].1);
    }

    let m = clean.len();
    let slopes: Vec<f64> = (0..m - 1)
        .map(|k| (clean[k + 1].1 - clean[k].1) / (clean[k + 1].0 - clean[k].0).max(0.005))
        .collect();
    let mut expr = format!("{:.1}", clean[0].1);
    for k in 0..m {
        // 边界外斜率为 0：首节点斜率变化为 s_0，末节点为 -s_{last}，中间节点为相邻斜率差
        let ds = if k == 0 {
            slopes[0]
        } else if k == m - 1 {
            -slopes[m - 2]
        } else {
            slopes[k] - slopes[k - 1]
        };
        if ds.abs() > 1e-4 {
            expr.push_str(&format!("+({ds:.4})*max(0\\,t-{:.3})", clean[k].0));
        }
    }
    expr
}

/// 生成高对比度抗锯齿矢量光标 RGBA 精灵图（P7 PAM 格式，支持 default/highlight/pointer/ibeam/crosshair/touch）
fn write_cursor_pam(size: u32, style: &str) -> AppResult<tempfile::TempPath> {
    let file = tempfile::Builder::new()
        .suffix(".pam")
        .tempfile()
        .map_err(|e| AppError::Render(format!("创建光标精灵图失败：{e}")))?;
    let header =
        format!("P7\nWIDTH {size}\nHEIGHT {size}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n");
    let mut buf = Vec::with_capacity(header.len() + (size * size * 4) as usize);
    buf.extend_from_slice(header.as_bytes());
    let s = size as f32;
    let cx = s * 0.5;
    let cy = s * 0.5;
    let hx = s * 0.25;
    let hy = s * 0.22;
    let halo_r = s * 0.23;
    let with_halo = style == "highlight";

    let arrow_pts = [(0.0f32, 0.0f32), (0.0, s * 0.56), (s * 0.36, s * 0.38)];
    let edge = |ax: f32, ay: f32, bx: f32, by: f32, px: f32, py: f32| {
        (px - ax) * (by - ay) - (py - ay) * (bx - ax)
    };
    let pt_seg_dist = |ax: f32, ay: f32, bx: f32, by: f32, px: f32, py: f32| {
        let vx = bx - ax;
        let vy = by - ay;
        let l2 = (vx * vx + vy * vy).max(1e-4);
        let t = (((px - ax) * vx + (py - ay) * vy) / l2).clamp(0.0, 1.0);
        let qx = ax + t * vx;
        let qy = ay + t * vy;
        ((px - qx).powi(2) + (py - qy).powi(2)).sqrt()
    };

    for y in 0..size {
        let py = y as f32 + 0.5;
        for x in 0..size {
            let px = x as f32 + 0.5;
            let mut r = 0.0f32;
            let mut g = 0.0f32;
            let mut b = 0.0f32;
            let mut a = 0.0f32;

            match style {
                "touch" => {
                    let tr = s * 0.26;
                    let d = ((px - cx).powi(2) + (py - cy).powi(2)).sqrt() - tr;
                    if d < 1.5 {
                        let cov = (0.5 - d / 1.5).clamp(0.0, 1.0);
                        let is_rim = d > -s * 0.065;
                        r = 255.0;
                        g = 255.0;
                        b = 255.0;
                        a = cov * if is_rim { 0.95 } else { 0.36 };
                    }
                }
                "crosshair" => {
                    let arm = s * 0.30;
                    let d_h = pt_seg_dist(cx - arm, cy, cx + arm, cy, px, py);
                    let d_v = pt_seg_dist(cx, cy - arm, cx, cy + arm, px, py);
                    let d = d_h.min(d_v);
                    if d < s * 0.04 {
                        r = 255.0;
                        g = 255.0;
                        b = 255.0;
                        a = 1.0;
                    } else if d < s * 0.075 {
                        let cov = (1.0 - (d - s * 0.04) / (s * 0.035)).clamp(0.0, 1.0);
                        r = 15.0;
                        g = 15.0;
                        b = 20.0;
                        a = cov;
                    }
                }
                "ibeam" => {
                    let hh = s * 0.30;
                    let hw = s * 0.13;
                    let d_v = pt_seg_dist(cx, cy - hh, cx, cy + hh, px, py);
                    let d_t = pt_seg_dist(cx - hw, cy - hh, cx + hw, cy - hh, px, py);
                    let d_b = pt_seg_dist(cx - hw, cy + hh, cx + hw, cy + hh, px, py);
                    let d = d_v.min(d_t).min(d_b);
                    if d < s * 0.036 {
                        r = 255.0;
                        g = 255.0;
                        b = 255.0;
                        a = 1.0;
                    } else if d < s * 0.072 {
                        let cov = (1.0 - (d - s * 0.036) / (s * 0.036)).clamp(0.0, 1.0);
                        r = 15.0;
                        g = 15.0;
                        b = 20.0;
                        a = cov;
                    }
                }
                "pointer" => {
                    // 简化高对比度手指点击轮廓（食指圆角柱 + 掌心圆角矩形）
                    let lx = px - hx;
                    let ly = py - hy;
                    let fd = pt_seg_dist(0.0, s * 0.04, 0.0, s * 0.38, lx, ly) - s * 0.085;
                    let pmx = (lx - s * 0.05).abs() - s * 0.16;
                    let pmy = (ly - s * 0.42).abs() - s * 0.12;
                    let pd = (pmx.max(0.0).powi(2) + pmy.max(0.0).powi(2)).sqrt()
                        + pmx.max(pmy).min(0.0)
                        - s * 0.08;
                    let d = fd.min(pd);
                    if d < 0.0 {
                        let is_border = d > -2.4;
                        let (cr, cg, cb) = if is_border {
                            (15.0, 15.0, 20.0)
                        } else {
                            (255.0, 255.0, 255.0)
                        };
                        r = cr;
                        g = cg;
                        b = cb;
                        a = 1.0;
                    } else if d < 1.6 {
                        let cov = (1.0 - d / 1.6).clamp(0.0, 1.0);
                        r = 15.0;
                        g = 15.0;
                        b = 20.0;
                        a = cov;
                    }
                }
                _ => {
                    if with_halo {
                        let d_h = ((px - hx).powi(2) + (py - hy).powi(2)).sqrt() - halo_r;
                        if d_h < 1.2 {
                            let cov = (0.5 - d_h / 1.5).clamp(0.0, 1.0);
                            let ring = if d_h > -2.5 { 0.7 } else { 0.28 };
                            r = 250.0;
                            g = 204.0;
                            b = 21.0;
                            a = cov * ring;
                        }
                    }

                    let lx = px - hx;
                    let ly = py - hy;
                    let e0 = edge(arrow_pts[0].0, arrow_pts[0].1, arrow_pts[1].0, arrow_pts[1].1, lx, ly);
                    let e1 = edge(arrow_pts[1].0, arrow_pts[1].1, arrow_pts[2].0, arrow_pts[2].1, lx, ly);
                    let e2 = edge(arrow_pts[2].0, arrow_pts[2].1, arrow_pts[0].0, arrow_pts[0].1, lx, ly);
                    let inside = (e0 >= 0.0 && e1 >= 0.0 && e2 >= 0.0) || (e0 <= 0.0 && e1 <= 0.0 && e2 <= 0.0);
                    let d0 = pt_seg_dist(arrow_pts[0].0, arrow_pts[0].1, arrow_pts[1].0, arrow_pts[1].1, lx, ly);
                    let d1 = pt_seg_dist(arrow_pts[1].0, arrow_pts[1].1, arrow_pts[2].0, arrow_pts[2].1, lx, ly);
                    let d2 = pt_seg_dist(arrow_pts[2].0, arrow_pts[2].1, arrow_pts[0].0, arrow_pts[0].1, lx, ly);
                    let edge_d = d0.min(d1).min(d2);

                    if inside {
                        let is_border = edge_d < 2.2;
                        let (cr, cg, cb) = if is_border { (15.0, 15.0, 20.0) } else { (255.0, 255.0, 255.0) };
                        r = cr;
                        g = cg;
                        b = cb;
                        a = 1.0;
                    } else if edge_d < 1.8 {
                        let cov = (1.0 - edge_d / 1.8).clamp(0.0, 1.0);
                        r = r * (1.0 - cov) + 15.0 * cov;
                        g = g * (1.0 - cov) + 15.0 * cov;
                        b = b * (1.0 - cov) + 20.0 * cov;
                        a = a.max(cov);
                    }
                }
            }

            buf.push(r.round().clamp(0.0, 255.0) as u8);
            buf.push(g.round().clamp(0.0, 255.0) as u8);
            buf.push(b.round().clamp(0.0, 255.0) as u8);
            buf.push((a * 255.0).round().clamp(0.0, 255.0) as u8);
        }
    }
    let path = file.into_temp_path();
    std::fs::write(&path, buf)?;
    Ok(path)
}

/// 生成 FFmpeg `perspective` 3D 透视倾斜滤镜参数（支持 Rx/Ry/Rz 真实 3D 旋转投影、透视深度与呼吸动画）
fn build_perspective_filter(
    w: u32,
    h: u32,
    tilt_x: f32,
    tilt_y: f32,
    tilt_z: f32,
    perspective_depth: f32,
    breathing: bool,
) -> Option<String> {
    if !breathing && tilt_x.abs() < 0.2 && tilt_y.abs() < 0.2 && tilt_z.abs() < 0.2 {
        return None;
    }
    let wf = w.max(16) as f64;
    let hf = h.max(16) as f64;
    let ry = (tilt_x.clamp(-12.0, 12.0) as f64).to_radians();
    let rx = (-(tilt_y.clamp(-12.0, 12.0) as f64)).to_radians();
    let rz = (tilt_z.clamp(-15.0, 15.0) as f64).to_radians();
    let depth = (perspective_depth.clamp(600.0, 2000.0) as f64) * (wf / 1280.0).max(0.5);

    let (srx, crx) = rx.sin_cos();
    let (sry, cry) = ry.sin_cos();
    let (srz, crz) = rz.sin_cos();

    let hw = wf * 0.5 * 0.93;
    let hh = hf * 0.5 * 0.93;
    let corners = [(-hw, -hh), (hw, -hh), (-hw, hh), (hw, hh)];
    let project = |cx: f64, cy: f64| -> (f64, f64) {
        // 匹配 CSS transform 顺序: rotateY(ry) -> rotateX(rx) -> rotateZ(rz)
        let x1 = cx * crz - cy * srz;
        let y1 = cx * srz + cy * crz;
        let y2 = y1 * crx;
        let z2 = y1 * srx;
        let x3 = x1 * cry + z2 * sry;
        let z3 = -x1 * sry + z2 * cry;
        let persp = depth / (depth - z3).max(depth * 0.25);
        (
            (wf * 0.5 + x3 * persp).clamp(1.0, wf - 2.0),
            (hf * 0.5 + y2 * persp).clamp(1.0, hf - 2.0),
        )
    };
    let (x0, y0) = project(corners[0].0, corners[0].1);
    let (x1, y1) = project(corners[1].0, corners[1].1);
    let (x2, y2) = project(corners[2].0, corners[2].1);
    let (x3, y3) = project(corners[3].0, corners[3].1);

    if breathing {
        // 呼吸预设使用 eval=frame 在导出端产生平滑缓慢的 3D 微摆（使用 FFmpeg perspective 支持的 `in` 帧索引）
        let ax = (wf * 0.012).clamp(4.0, 22.0);
        let ay = (hf * 0.010).clamp(3.0, 14.0);
        let mx = wf - 2.0;
        let my = hf - 2.0;
        return Some(format!(
            "perspective=\
             x0='clip({x0:.1}+{ax:.1}*sin(in*0.045),1,{mx:.1})':\
             y0='clip({y0:.1}+{ay:.1}*cos(in*0.045),1,{my:.1})':\
             x1='clip({x1:.1}-{ax:.1}*sin(in*0.045),1,{mx:.1})':\
             y1='clip({y1:.1}-{ay:.1}*cos(in*0.045),1,{my:.1})':\
             x2='clip({x2:.1}-{ax:.1}*sin(in*0.045),1,{mx:.1})':\
             y2='clip({y2:.1}+{ay:.1}*cos(in*0.045),1,{my:.1})':\
             x3='clip({x3:.1}+{ax:.1}*sin(in*0.045),1,{mx:.1})':\
             y3='clip({y3:.1}-{ay:.1}*cos(in*0.045),1,{my:.1})':\
             sense=destination:eval=frame:interpolation=linear"
        ));
    }

    Some(format!(
        "perspective=x0={x0:.1}:y0={y0:.1}:x1={x1:.1}:y1={y1:.1}:x2={x2:.1}:y2={y2:.1}:x3={x3:.1}:y3={y3:.1}:sense=destination:eval=init:interpolation=linear"
    ))
}

/// 生成支持单片段 `screen_3d` 覆盖的 FFmpeg `perspective` 滤镜链（无覆盖时退回零额外开销的单滤镜）
fn build_clip_perspective_chain(
    project: &Project,
    w: u32,
    h: u32,
    global_cs: &CanvasStyleConfig,
    range_start_ms: Option<u64>,
    range_end_ms: Option<u64>,
    fps: u32,
) -> Option<String> {
    let any_override = project.timeline.main_track.iter().any(|c| c.screen_3d.is_some());
    if !any_override {
        let breathing = global_cs.screen_3d_preset.as_deref() == Some("breath");
        return build_perspective_filter(
            w,
            h,
            global_cs.tilt_x,
            global_cs.tilt_y,
            global_cs.tilt_z,
            global_cs.perspective_depth,
            breathing,
        );
    }

    let r_start = range_start_ms.unwrap_or(0);
    let r_end = range_end_ms.unwrap_or(u64::MAX);
    let mut cursor = if project.cover.asset_id.is_some() {
        project.cover.intro_duration_ms
    } else {
        0
    };
    let fps_f = (fps.max(1)) as f64;
    let wf = w.max(16) as f64;
    let hf = h.max(16) as f64;
    let ease_frames = (0.35 * fps_f).max(1.0);
    let mut parts: Vec<String> = Vec::new();
    for clip in &project.timeline.main_track {
        let clip_end = cursor.saturating_add(clip.duration_ms);
        if clip_end > r_start && cursor < r_end {
            let s_ms = cursor.max(r_start) - r_start;
            let e_ms = clip_end.min(r_end) - r_start;
            if e_ms > s_ms {
                let (tx, ty, tz, depth, breath, has_ov) = if let Some(ov) = &clip.screen_3d {
                    (
                        ov.tilt_x,
                        ov.tilt_y,
                        ov.tilt_z,
                        ov.perspective_depth,
                        ov.preset.as_deref() == Some("breath"),
                        true,
                    )
                } else {
                    (
                        global_cs.tilt_x,
                        global_cs.tilt_y,
                        global_cs.tilt_z,
                        global_cs.perspective_depth,
                        global_cs.screen_3d_preset.as_deref() == Some("breath"),
                        false,
                    )
                };
                if let Some(p) = build_perspective_filter(w, h, tx, ty, tz, depth, breath) {
                    let s = s_ms as f64 / 1000.0;
                    let e = e_ms as f64 / 1000.0;
                    if has_ov && !breath && e_ms.saturating_sub(s_ms) >= 450 {
                        // 对单片段非呼吸 3D 覆盖在入场 0.35s 做平滑淡入透视（eval=frame 使用 `in` 帧索引）
                        let ry = (tx.clamp(-12.0, 12.0) as f64).to_radians();
                        let rx = (-(ty.clamp(-12.0, 12.0) as f64)).to_radians();
                        let rz = (tz.clamp(-15.0, 15.0) as f64).to_radians();
                        let d = (depth.clamp(600.0, 2000.0) as f64) * (wf / 1280.0).max(0.5);
                        let (srx, crx) = rx.sin_cos();
                        let (sry, cry) = ry.sin_cos();
                        let (srz, crz) = rz.sin_cos();
                        let hw = wf * 0.5 * 0.93;
                        let hh = hf * 0.5 * 0.93;
                        let proj = |cx: f64, cy: f64| -> (f64, f64) {
                            let x1 = cx * crz - cy * srz;
                            let y1 = cx * srz + cy * crz;
                            let y2 = y1 * crx;
                            let z2 = y1 * srx;
                            let x3 = x1 * cry + z2 * sry;
                            let z3 = -x1 * sry + z2 * cry;
                            let persp = d / (d - z3).max(d * 0.25);
                            (
                                (wf * 0.5 + x3 * persp).clamp(1.0, wf - 2.0),
                                (hf * 0.5 + y2 * persp).clamp(1.0, hf - 2.0),
                            )
                        };
                        let (tx0, ty0) = proj(-hw, -hh);
                        let (tx1, ty1) = proj(hw, -hh);
                        let (tx2, ty2) = proj(-hw, hh);
                        let (tx3, ty3) = proj(hw, hh);
                        let s_f = s * fps_f;
                        let mx = wf - 2.0;
                        let my = hf - 2.0;
                        let k = format!("clip((in-{s_f:.1})/{ease_frames:.1},0,1)");
                        parts.push(format!(
                            "perspective=\
                             x0='clip(1+({tx0:.1}-1)*{k},1,{mx:.1})':\
                             y0='clip(1+({ty0:.1}-1)*{k},1,{my:.1})':\
                             x1='clip({mx:.1}+({tx1:.1}-{mx:.1})*{k},1,{mx:.1})':\
                             y1='clip(1+({ty1:.1}-1)*{k},1,{my:.1})':\
                             x2='clip(1+({tx2:.1}-1)*{k},1,{mx:.1})':\
                             y2='clip({my:.1}+({ty2:.1}-{my:.1})*{k},1,{my:.1})':\
                             x3='clip({mx:.1}+({tx3:.1}-{mx:.1})*{k},1,{mx:.1})':\
                             y3='clip({my:.1}+({ty3:.1}-{my:.1})*{k},1,{my:.1})':\
                             sense=destination:eval=frame:interpolation=linear:enable='between(t,{s:.3},{e:.3})'"
                        ));
                    } else {
                        parts.push(format!("{p}:enable='between(t,{s:.3},{e:.3})'"));
                    }
                }
            }
        }
        cursor = clip_end;
    }

    if parts.is_empty() {
        None
    } else {
        Some(parts.join(","))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_atempo_chain_normal_and_extremes() {
        assert_eq!(build_atempo_chain(1.0), "");
        assert_eq!(build_atempo_chain(1.5), "atempo=1.5000");
        assert!(build_atempo_chain(4.0).contains("atempo=2.0"));
        assert!(build_atempo_chain(0.25).contains("atempo=0.5"));
    }

    #[test]
    fn test_parse_hex_rgb_and_shape_sdf() {
        assert_eq!(parse_hex_rgb("#38bdf8"), (56, 189, 248));
        assert_eq!(parse_hex_rgb("invalid"), (255, 255, 255));
        assert!(shape_sdf(50.0, 50.0, 100.0, 100.0, OverlayShape::Circle, 0.0) < 0.0);
        assert!(shape_sdf(0.0, 0.0, 100.0, 100.0, OverlayShape::Circle, 0.0) > 0.0);
    }

    #[test]
    fn test_map_xfade_new_transitions() {
        assert_eq!(map_xfade_name(&TransitionType::SlideUp), Some("slideup"));
        assert_eq!(
            map_xfade_name(&TransitionType::SmoothLeft),
            Some("smoothleft")
        );
        assert_eq!(
            map_xfade_name(&TransitionType::CircleOpen),
            Some("circleopen")
        );
        assert_eq!(map_xfade_name(&TransitionType::Pixelize), Some("pixelize"));
        assert_eq!(map_xfade_name(&TransitionType::WhipPan), Some("smoothright"));
        assert_eq!(map_xfade_name(&TransitionType::FlashWhite), Some("fadewhite"));
        assert_eq!(map_xfade_name(&TransitionType::Glitch), Some("pixelize"));
    }

    #[test]
    fn test_speed_ramp_and_volume_envelope_helpers() {
        assert!(build_speed_ramp_setpts(None, 1.0, 4.0).is_none());
        assert!(build_speed_ramp_setpts(Some("none"), 1.0, 4.0).is_none());
        let montage = build_speed_ramp_setpts(Some("montage"), 1.0, 5.0).unwrap();
        assert!(montage.starts_with("setpts='("));
        assert!(montage.contains("sin(2*PI*"));
        let hero = build_speed_ramp_setpts(Some("hero"), 1.0, 4.0).unwrap();
        assert!(hero.contains("sin(PI*"));

        assert!(build_volume_envelope_expr(&[], 1.0).is_none());
        let env = build_volume_envelope_expr(
            &[
                VolumeKeyframe { time_ms: 0, volume: 1.0 },
                VolumeKeyframe { time_ms: 2000, volume: 0.2 },
                VolumeKeyframe { time_ms: 4000, volume: 0.8 },
            ],
            1.0,
        )
        .unwrap();
        assert!(env.contains("if(lt(t,"));
        assert!(env.contains("0.200"));
        assert!(env.contains("0.800"));
    }

    #[test]
    fn test_build_prerender_args_sets_threads_and_speed() {
        let seg = RenderVideoSegment {
            path: "/tmp/in.mp4".into(),
            is_video: true,
            trim_in_ms: 1500,
            motion: MotionPreset::None,
            speed: 1.5,
            speed_ramp_preset: None,
            zoom_keyframes: Vec::new(),
            duration_ms: 4000,
            transition_type: TransitionType::None,
            transition_ms: 500,
            transition_sfx: None,
        };
        let args = build_prerender_args(&seg, 1920, 1080, 30, 2, Path::new("/tmp/out.mp4"));
        assert!(args.windows(2).any(|w| w == ["-threads", "2"]));
        assert!(args.windows(2).any(|w| w == ["-ss", "1.500"]));
        assert!(args.windows(2).any(|w| w == ["-t", "4.500"]));
        let vf = args
            .windows(2)
            .find(|w| w[0] == "-vf")
            .map(|w| w[1].as_str())
            .unwrap();
        assert!(vf.contains("setpts=PTS/1.5000"));
        assert!(vf.contains("fps=30,format=yuv420p"));
    }

    #[test]
    fn test_build_companion_filter_modes_and_fallback() {
        let kfs = vec![(0.0, 0.2), (2.0, 0.8)];
        let (flt, eff) = build_companion_filter(1920, 1080, 1080, 1920, "followPointer", &kfs);
        assert_eq!(eff, "followPointer");
        assert!(flt.contains("crop=1080:1920:x='clip("));
        assert!(flt.contains("if(lt(t\\,2.00)"));

        // 无鼠标轨迹时安全回退毛玻璃模式，避免切掉 PPT 两侧文字
        let (fb, fb_eff) = build_companion_filter(1920, 1080, 1080, 1920, "followPointer", &[]);
        assert_eq!(fb_eff, "blur");
        assert!(fb.contains("boxblur=28:3"));

        let (ctr, ctr_eff) = build_companion_filter(1920, 1080, 1080, 1080, "center", &[]);
        assert_eq!(ctr_eff, "center");
        assert!(ctr.contains("crop=1080:1080:(iw-ow)/2:(ih-oh)/2"));
    }

    #[test]
    fn test_canvas_framing_rect_and_rasterizers() {
        let def = CanvasStyleConfig::default();
        assert!(!def.has_framing());

        let style = CanvasStyleConfig {
            background_type: "gradient".into(),
            background_start: "#0f172a".into(),
            background_end: "#312e81".into(),
            padding: 0.06,
            corner_radius: 20,
            shadow: true,
            frame_style: "browser".into(),
            ..CanvasStyleConfig::default()
        };
        assert!(style.has_framing());
        let rect = compute_canvas_frame_rect(1920, 1080, &style);
        assert_eq!(rect.inner_w % 2, 0);
        assert_eq!(rect.inner_h % 2, 0);
        assert!(rect.chrome_h > 0);
        assert!(rect.inner_x > 0 && rect.inner_y > rect.chrome_h);
        assert!(rect.outer_w <= 1920 && rect.outer_h <= 1080);

        // 小尺寸下也不能发生 clamp panic，且生成的 PPM/PGM/PAM 字节长度准确
        let small = compute_canvas_frame_rect(200, 120, &style);
        let bg = write_canvas_backdrop_ppm(200, 120, &small, &style).unwrap();
        let bg_bytes = std::fs::read(&bg).unwrap();
        let bg_hdr = b"P6\n200 120\n255\n";
        assert!(bg_bytes.starts_with(bg_hdr));
        assert_eq!(bg_bytes.len(), bg_hdr.len() + 200 * 120 * 3);

        let mask = write_main_frame_mask_pgm(small.inner_w, small.inner_h, small.radius as f32, false)
            .unwrap();
        let mask_bytes = std::fs::read(&mask).unwrap();
        assert!(mask_bytes.starts_with(b"P5\n"));

        let rip = write_click_ripple_pam(64, "#38bdf8").unwrap();
        let rip_bytes = std::fs::read(&rip).unwrap();
        assert!(rip_bytes.starts_with(b"P7\n"));

        for st in ["default", "highlight", "pointer", "ibeam", "crosshair", "touch"] {
            let cur = write_cursor_pam(48, st).unwrap();
            let cur_bytes = std::fs::read(&cur).unwrap();
            assert!(cur_bytes.starts_with(b"P7\nWIDTH 48\nHEIGHT 48\n"), "bad header for {st}");
            assert!(cur_bytes.iter().skip(cur_bytes.len() - 48 * 48 * 4).skip(3).step_by(4).any(|&a| a > 0), "empty alpha for {st}");
        }

        let expr = build_piecewise_axis_expr(&[(0.0, 0.2, 0.3), (2.0, 0.8, 0.7)], false, 1920.0, 12.0);
        assert!(expr.contains("max(0\\,t-"));
        assert!(!expr.contains("if(lt("));

    }

    #[test]
    fn test_cursor_overlay_chain_windows_respect_expr_node_limit() {
        // 构造 600 个关键点的长轨迹：必须拆成多个窗口，且每个窗口表达式内 max( 项数不超过 28（远低于 av_expr 容量上限）
        let kfs: Vec<(f64, f64, f64)> = (0..600)
            .map(|i| (i as f64 * 0.18, (i % 37) as f64 / 37.0, (i % 23) as f64 / 23.0))
            .collect();
        let mut filters = Vec::new();
        let final_lbl = append_cursor_overlay_chain(
            &mut filters,
            "[vbase]",
            1,
            None,
            &kfs,
            1920,
            1080,
            12.0,
            12.0,
            "vc_test",
        );
        assert_ne!(final_lbl, "[vbase]");
        // 首条为 split 语句，其余每条对应一个 overlay 窗口
        assert!(filters[0].contains("split="));
        assert!(filters.len() > 10);
        for stage in &filters[1..] {
            assert!(stage.contains("overlay="));
            // 每条 stage 包含 x 与 y 两个表达式，总 max( 项数不应超过 2 * 28
            let max_terms = stage.matches("max(0").count();
            assert!(max_terms <= 56, "单窗口表达式项数超限: {max_terms}");
        }
    }

    #[test]
    fn test_focus_transform_at_tracks_preview_zoom_and_bounds() {
        // 构造带一段局部放大关键帧的工程 JSON，校验放大中点与边界钳制变换数值
        let raw = serde_json::json!({
            "version": "1.0",
            "meta": {
                "name": "test",
                "aspectRatio": "16:9",
                "width": 1920,
                "height": 1080,
                "fps": 30,
                "createdAt": "",
                "updatedAt": ""
            },
            "cover": {
                "assetId": null,
                "introDurationMs": 0,
                "transition": { "type": "none", "durationMs": 0 },
                "embedAsThumbnail": false
            },
            "assets": [],
            "timeline": {
                "voiceTrack": [],
                "bgmTrack": [],
                "overlayTrack": [],
                "subtitleTrack": [],
                "mainTrack": [{
                    "id": "m1",
                    "assetId": "a1",
                    "label": "rec.mp4",
                    "clipType": "video",
                    "durationMs": 10000,
                    "trimInMs": 0,
                    "trimOutMs": 10000,
                    "transitionOut": { "type": "none", "durationMs": 0 },
                    "motion": "none",
                    "zoomKeyframes": [{
                        "id": "kf1",
                        "startMs": 2000,
                        "endMs": 5000,
                        "centerX": 0.85,
                        "centerY": 0.8,
                        "zoom": 2.0,
                        "transitionMs": 500
                    }]
                }]
            }
        });
        let project: Project = serde_json::from_value(raw).unwrap();

        // 放大窗口外：恒等变换
        assert_eq!(focus_transform_at(&project, 1000, 1920.0, 1080.0), (1.0, 0.0, 0.0));
        // 放大平台期（t=3.5s）：scale=2.0，中心 (0.85, 0.8) 对应平移受画布边缘约束
        let (sc, tx, ty) = focus_transform_at(&project, 3500, 1920.0, 1080.0);
        assert!((sc - 2.0).abs() < 1e-6);
        assert!((tx - (-1920.0)).abs() < 1e-6, "tx={tx} 应钳制到画布左边界偏移 -1920");
        assert!((ty - (1080.0 - 1080.0 * 2.0)).abs() < 1e-6, "ty={ty} 应钳制到底部边界");
        // 放大后光标映射与主画面缩放严格一致：原点在 tx/ty，画布右边界点映射后不超过画布宽
        let nx = 0.95;
        let px_mapped = nx * sc + tx / 1920.0;
        assert!(px_mapped <= 1.0 && px_mapped >= 0.0);
    }

    #[test]
    fn test_build_perspective_filter_corners_and_noop() {
        assert!(build_perspective_filter(1920, 1080, 0.0, 0.0, 0.0, 1200.0, false).is_none());
        let p = build_perspective_filter(1920, 1080, 8.0, 4.0, 0.0, 1200.0, false).unwrap();
        assert!(p.starts_with("perspective=x0="));
        assert!(p.contains("sense=destination"));
        assert!(p.contains("interpolation=linear"));
        let p_neg = build_perspective_filter(1920, 1080, -12.0, -12.0, 5.0, 900.0, false).unwrap();
        assert_ne!(p, p_neg);
        let p_roll = build_perspective_filter(1920, 1080, 0.0, 0.0, 8.0, 1200.0, false).unwrap();
        assert!(p_roll.starts_with("perspective=x0="));
        let p_breath = build_perspective_filter(1920, 1080, 0.0, 0.0, 0.0, 1200.0, true).unwrap();
        assert!(p_breath.contains("eval=frame"));
        assert!(p_breath.contains("sin(in*"));
    }

    #[test]
    fn test_generate_ass_styled_subtitles() {
        let subs = vec![
            SubtitleItem {
                id: "s1".into(),
                start_ms: 0,
                end_ms: 2000,
                text: "你好世界".into(),
                secondary_text: None,
                font_size: 42,
                color: "#ffffff".into(),
                background_opacity: 0.6,
                style_preset: Some("karaoke".into()),
                highlight_color: Some("#facc15".into()),
            },
            SubtitleItem {
                id: "s2".into(),
                start_ms: 2000,
                end_ms: 4000,
                text: "Pill style".into(),
                secondary_text: None,
                font_size: 40,
                color: "#ffffff".into(),
                background_opacity: 0.7,
                style_preset: Some("pill".into()),
                highlight_color: None,
            },
        ];
        let ass = generate_ass_content(&subs, &[], 1920, 1080);
        assert!(ass.contains("\\kf"));
        assert!(ass.contains("\\bord14"));
    }

    #[test]
    fn test_write_pure_bg_and_window_chrome_helpers() {
        let style = CanvasStyleConfig {
            background_type: "gradient".into(),
            background_start: "#0f172a".into(),
            background_end: "#312e81".into(),
            background_angle: 135.0,
            padding: 0.08,
            corner_radius: 16,
            frame_style: "browser".into(),
            shadow: true,
            shadow_opacity: 0.5,
            tilt_x: 6.0,
            tilt_y: -4.0,
            ..Default::default()
        };
        let rect = compute_canvas_frame_rect(200, 120, &style);
        let pure = write_canvas_pure_bg_ppm(200, 120, &style).unwrap();
        let pure_bytes = std::fs::read(&pure).unwrap();
        let pure_hdr = b"P6\n200 120\n255\n";
        assert!(pure_bytes.starts_with(pure_hdr));
        assert_eq!(pure_bytes.len(), pure_hdr.len() + 200 * 120 * 3);

        let chrome = write_window_chrome_pam(&rect, &style).unwrap();
        let chrome_bytes = std::fs::read(&chrome).unwrap();
        let chrome_hdr = format!(
            "P7\nWIDTH {}\nHEIGHT {}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n",
            rect.outer_w, rect.outer_h
        );
        assert!(chrome_bytes.starts_with(chrome_hdr.as_bytes()));
        assert_eq!(
            chrome_bytes.len(),
            chrome_hdr.len() + (rect.outer_w * rect.outer_h * 4) as usize
        );
        let px_data = &chrome_bytes[chrome_hdr.len()..];
        let body_y = (rect.chrome_h + rect.inner_h / 2) as usize;
        let body_x = (rect.outer_w / 2) as usize;
        let body_alpha = px_data[(body_y * rect.outer_w as usize + body_x) * 4 + 3];
        assert_eq!(body_alpha, 0, "video body area in chrome PAM must be transparent");
        let bar_y = (rect.chrome_h / 2) as usize;
        let bar_alpha = px_data[(bar_y * rect.outer_w as usize + body_x) * 4 + 3];
        assert_eq!(bar_alpha, 255, "chrome bar interior must be opaque");

        // 极光壁纸（wallpaper）应与普通渐变像素有显著差异
        let mut wp_style = style.clone();
        wp_style.background_type = "wallpaper".into();
        let wp = write_canvas_pure_bg_ppm(200, 120, &wp_style).unwrap();
        let wp_bytes = std::fs::read(&wp).unwrap();
        assert!(wp_bytes.starts_with(pure_hdr));
        assert_eq!(wp_bytes.len(), pure_hdr.len() + 200 * 120 * 3);
        assert_ne!(&wp_bytes[pure_hdr.len()..], &pure_bytes[pure_hdr.len()..]);
    }
}
