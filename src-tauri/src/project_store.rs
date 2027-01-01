use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::models::{Asset, AssetKind, Project};

/**
 * 工程持久化与图片素材探测模块
 * 负责 .lflow 工程 JSON 的保存/加载，以及快速解析 PNG/JPEG/WEBP 图像尺寸（无额外重依赖）。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

/// 解析常见图片格式的像素宽高（PNG / JPEG / BMP）
pub fn probe_image_dimensions(path: &Path) -> Option<(u32, u32)> {
    let mut file = File::open(path).ok()?;
    let mut header = [0u8; 32];
    let n = file.read(&mut header).ok()?;
    if n < 24 {
        return None;
    }

    // PNG 文件头：8 字节签名 + IHDR 块中的 4 字节宽高（大端）
    if &header[0..8] == b"\x89PNG\r\n\x1a\n" {
        let w = u32::from_be_bytes([header[16], header[17], header[18], header[19]]);
        let h = u32::from_be_bytes([header[20], header[21], header[22], header[23]]);
        return (w > 0 && h > 0).then_some((w, h));
    }

    // BMP 文件头
    if &header[0..2] == b"BM" && n >= 26 {
        let w = i32::from_le_bytes([header[18], header[19], header[20], header[21]]).unsigned_abs();
        let h = i32::from_le_bytes([header[22], header[23], header[24], header[25]]).unsigned_abs();
        return (w > 0 && h > 0).then_some((w, h));
    }

    // JPEG 扫描 SOF0/SOF1/SOF2 段提取宽高
    if header[0] == 0xFF && header[1] == 0xD8 {
        let mut all = Vec::new();
        let mut f = File::open(path).ok()?;
        f.read_to_end(&mut all).ok()?;
        let mut i = 2usize;
        while i + 9 < all.len() {
            if all[i] != 0xFF {
                i += 1;
                continue;
            }
            let marker = all[i + 1];
            if marker == 0xC0 || marker == 0xC1 || marker == 0xC2 {
                let h = u16::from_be_bytes([all[i + 5], all[i + 6]]) as u32;
                let w = u16::from_be_bytes([all[i + 7], all[i + 8]]) as u32;
                return (w > 0 && h > 0).then_some((w, h));
            }
            let seg_len = u16::from_be_bytes([all[i + 2], all[i + 3]]) as usize;
            if seg_len < 2 {
                break;
            }
            i += 2 + seg_len;
        }
    }

    // WebP（RIFF 容器）：区分 VP8X 扩展 / VP8L 无损 / VP8 有损三种块解析宽高
    if header[0..4] == *b"RIFF" && n >= 30 && header[8..12] == *b"WEBP" {
        match &header[12..16] {
            b"VP8X" => {
                // 扩展格式：24..27 为画布宽-1、27..30 为画布高-1（24 位小端）
                let w = 1u32
                    + (header[24] as u32)
                    + ((header[25] as u32) << 8)
                    + ((header[26] as u32) << 16);
                let h = 1u32
                    + (header[27] as u32)
                    + ((header[28] as u32) << 8)
                    + ((header[29] as u32) << 16);
                return (w > 0 && h > 0).then_some((w, h));
            }
            b"VP8L" => {
                // 无损格式：载荷第 2 字节起 14 位宽-1 + 14 位高-1（共享 32 位小端位流）
                let bits = u32::from_le_bytes([header[21], header[22], header[23], header[24]]);
                let w = (bits & 0x3FFF) + 1;
                let h = ((bits >> 14) & 0x3FFF) + 1;
                return (w > 0 && h > 0).then_some((w, h));
            }
            b"VP8 " => {
                // 有损格式：帧标记 3 字节后紧跟 0x9D 0x01 0x2A 起始码，随后 14 位宽 / 14 位高
                if header[23] == 0x9D && header[24] == 0x01 && header[25] == 0x2A {
                    let w = (u16::from_le_bytes([header[26], header[27]]) as u32) & 0x3FFF;
                    let h = (u16::from_le_bytes([header[28], header[29]]) as u32) & 0x3FFF;
                    return (w > 0 && h > 0).then_some((w, h));
                }
            }
            _ => {}
        }
    }

    None
}

/// 批量导入图片文件（可用于封面图、幻灯片图片或 Logo 水印）
pub fn import_image_files(paths: Vec<String>) -> AppResult<Vec<Asset>> {
    let mut assets = Vec::with_capacity(paths.len());
    for p in paths {
        let path_buf = PathBuf::from(&p);
        if !path_buf.is_file() {
            return Err(AppError::InvalidInput(format!("图片文件不存在：{p}")));
        }
        let name = path_buf
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("未命名图片")
            .to_string();
        let dims = probe_image_dimensions(&path_buf);
        assets.push(Asset {
            id: Uuid::new_v4().to_string(),
            name,
            kind: AssetKind::Image,
            path: p,
            duration_ms: None,
            width: dims.map(|(w, _)| w),
            height: dims.map(|(_, h)| h),
            waveform: None,
            slide_index: None,
            slide_text: None,
            slide_notes: None,
            source_deck_id: None,
            html_meta: None,
        });
    }
    Ok(assets)
}

/// 批量导入外部视频文件（可用于主轨道插播或画中画覆盖轨）
pub fn import_video_files(paths: Vec<String>) -> AppResult<Vec<Asset>> {
    let mut assets = Vec::with_capacity(paths.len());
    for p in paths {
        let path_buf = PathBuf::from(&p);
        if !path_buf.is_file() {
            return Err(AppError::InvalidInput(format!("视频文件不存在：{p}")));
        }
        let name = path_buf
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("未命名视频")
            .to_string();
        let duration_ms = crate::ppt_engine::probe_video_duration_ms(&path_buf);
        assets.push(Asset {
            id: Uuid::new_v4().to_string(),
            name,
            kind: AssetKind::Video,
            path: p,
            duration_ms: Some(duration_ms),
            width: None,
            height: None,
            waveform: None,
            slide_index: None,
            slide_text: None,
            slide_notes: None,
            source_deck_id: None,
            html_meta: None,
        });
    }
    Ok(assets)
}

/// 保存工程文档到 .lflow JSON 文件
/// 采用「写临时文件 + 原子替换」策略，避免保存中途崩溃或断电导致工程文件损坏
pub fn save_project(mut project: Project, path: String) -> AppResult<String> {
    let target = PathBuf::from(&path);
    if let Some(parent) = target.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent)?;
        }
    }
    project.meta.updated_at = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let json = serde_json::to_string_pretty(&project)?;

    // 先写同目录临时文件（保证同一分区，rename 才是原子操作），成功后再替换目标
    let tmp = target.with_extension("lflow.tmp");
    fs::write(&tmp, &json)?;
    if target.exists() {
        // Windows 下 rename 不允许覆盖已存在文件，先移除旧文件（此时新文件已完整写好）
        let _ = fs::remove_file(&target);
    }
    fs::rename(&tmp, &target)?;
    Ok(target.to_string_lossy().to_string())
}

/// 从 .lflow JSON 文件加载工程文档
pub fn load_project(path: String) -> AppResult<Project> {
    let target = PathBuf::from(&path);
    if !target.is_file() {
        return Err(AppError::InvalidInput(format!("工程文件不存在：{path}")));
    }
    let content = fs::read_to_string(&target)?;
    let mut project: Project = serde_json::from_str(&content)?;
    // 离线打包工程中的素材为相对路径 media/xxx：统一解析为相对工程文件所在目录的绝对路径，
    // 否则换机/换目录打开后素材全部断链
    if let Some(dir) = target.parent() {
        for asset in project.assets.iter_mut() {
            let p = PathBuf::from(&asset.path);
            if p.is_relative() && !asset.path.trim().is_empty() {
                asset.path = dir.join(p).to_string_lossy().to_string();
            }
        }
    }
    Ok(project)
}

/// 扫描素材路径，返回已丢失（文件不存在）的路径列表
pub fn scan_missing_assets(paths: Vec<String>) -> Vec<String> {
    paths
        .into_iter()
        .filter(|p| !p.trim().is_empty() && !Path::new(p).is_file())
        .collect()
}

/// 在指定目录（或单个文件）下按文件名匹配丢失素材，返回「旧路径 → 新路径」映射
pub fn relink_missing_assets(
    missing: Vec<String>,
    search_dir: String,
) -> Vec<crate::models::RelinkPair> {
    use std::collections::HashMap;

    if missing.is_empty() {
        return Vec::new();
    }
    // 以不区分大小写的文件名作为匹配键（同一文件可能被多个素材引用）
    let mut wanted: HashMap<String, Vec<String>> = HashMap::new();
    for old in missing {
        if let Some(name) = Path::new(&old).file_name().and_then(|n| n.to_str()) {
            wanted.entry(name.to_lowercase()).or_default().push(old);
        }
    }

    let root = PathBuf::from(&search_dir);
    let mut found: HashMap<String, String> = HashMap::new();
    if root.is_file() {
        if let Some(name) = root.file_name().and_then(|n| n.to_str()) {
            let key = name.to_lowercase();
            if wanted.contains_key(&key) {
                found.insert(key, root.to_string_lossy().to_string());
            }
        }
    } else if root.is_dir() {
        collect_matching_files(&root, &wanted, &mut found, 0);
    }

    let mut out = Vec::new();
    for (name, olds) in wanted {
        if let Some(new_path) = found.get(&name) {
            for old_path in olds {
                out.push(crate::models::RelinkPair {
                    old_path,
                    new_path: new_path.clone(),
                });
            }
        }
    }
    out.sort_by(|a, b| a.old_path.cmp(&b.old_path));
    out
}

/// 递归扫描目录（限制深度防失控），按文件名收集命中项
fn collect_matching_files(
    dir: &Path,
    wanted: &std::collections::HashMap<String, Vec<String>>,
    found: &mut std::collections::HashMap<String, String>,
    depth: usize,
) {
    if depth > 12 || found.len() >= wanted.len() {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            collect_matching_files(&path, wanted, found, depth + 1);
            if found.len() >= wanted.len() {
                return;
            }
        } else if file_type.is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                let key = name.to_lowercase();
                if wanted.contains_key(&key) && !found.contains_key(&key) {
                    found.insert(key, path.to_string_lossy().to_string());
                }
            }
        }
    }
}

/// 将工程及其全部引用素材离线打包到指定目录（防移动/换机断链）
pub fn package_project_bundle(
    mut project: Project,
    target_dir: String,
) -> AppResult<crate::models::PackageBundleResult> {
    let root = PathBuf::from(&target_dir);
    let media_dir = root.join("media");
    fs::create_dir_all(&media_dir)?;

    let mut copied_assets = 0usize;
    let mut path_map = std::collections::HashMap::<String, String>::new();

    for (idx, asset) in project.assets.iter_mut().enumerate() {
        let src = PathBuf::from(&asset.path);
        if !src.is_file() {
            continue;
        }
        if let Some(existing) = path_map.get(&asset.path) {
            asset.path = existing.clone();
            continue;
        }
        let raw_name = src
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("media.bin");
        let safe_name: String = raw_name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' })
            .collect();
        let file_name = format!("{:03}_{safe_name}", idx + 1);
        let dest = media_dir.join(&file_name);
        fs::copy(&src, &dest)?;
        // 修复：此前写入目标机器的绝对路径，换一台电脑（或换盘符）后素材全部断链；
        // 改为相对路径 media/xxx，只要保持打包目录结构即可在任何机器直接打开
        let rel_path = format!("media/{file_name}");
        path_map.insert(asset.path.clone(), rel_path.clone());
        asset.path = rel_path;
        copied_assets += 1;
    }

    let safe_proj: String = project
        .meta
        .name
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let proj_file_name = if safe_proj.trim_matches('_').is_empty() {
        "project.lflow".to_string()
    } else {
        format!("{}.lflow", safe_proj.trim_matches('_'))
    };
    let proj_path = root.join(proj_file_name);
    let saved = save_project(project, proj_path.to_string_lossy().to_string())?;

    Ok(crate::models::PackageBundleResult {
        project_file: saved,
        media_dir: media_dir.to_string_lossy().to_string(),
        copied_assets,
    })
}

/// 自动保存快照文件路径（应用数据目录，避免 WebView localStorage 5MB 配额限制）
fn autosave_file_path() -> AppResult<PathBuf> {
    Ok(crate::deps_manager::app_data_dir()?.join("autosave").join("autosave.json"))
}

/// 写入自动保存快照（原子替换）
pub fn save_autosave(project: Project, project_path: Option<String>) -> AppResult<String> {
    let path = autosave_file_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let snapshot = crate::models::AutosaveSnapshot {
        saved_at: chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        project_path,
        project,
    };
    let json = serde_json::to_string(&snapshot)?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json)?;
    if path.exists() {
        let _ = fs::remove_file(&path);
    }
    fs::rename(&tmp, &path)?;
    Ok(path.to_string_lossy().to_string())
}

/// 读取自动保存快照（不存在或损坏时返回 None）
pub fn load_autosave() -> AppResult<Option<crate::models::AutosaveSnapshot>> {
    let path = autosave_file_path()?;
    if !path.is_file() {
        return Ok(None);
    }
    let content = fs::read_to_string(&path)?;
    Ok(serde_json::from_str(&content).ok())
}

/// 删除自动保存快照
pub fn clear_autosave() -> AppResult<()> {
    let path = autosave_file_path()?;
    if path.exists() {
        fs::remove_file(&path)?;
    }
    Ok(())
}

/// 系列视频工程模板存储目录
fn templates_dir() -> AppResult<PathBuf> {
    let dir = crate::deps_manager::app_data_dir()?.join("templates");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// 将当前工程的画幅/封面/Logo水印/BGM/字幕默认样式保存为可复用模板
pub fn save_project_template(
    name: String,
    project: Project,
) -> AppResult<crate::models::ProjectTemplateSummary> {
    let dir = templates_dir()?;
    let id = uuid::Uuid::new_v4().to_string();
    let created_at = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

    // 仅收集封面、覆盖轨和 BGM 引用到的素材，避免把正片 PPT/口播素材带入模板
    let mut keep_ids = std::collections::HashSet::new();
    if let Some(cid) = &project.cover.asset_id {
        keep_ids.insert(cid.clone());
    }
    for ov in &project.timeline.overlay_track {
        keep_ids.insert(ov.asset_id.clone());
    }
    for bgm in &project.timeline.bgm_track {
        keep_ids.insert(bgm.asset_id.clone());
    }
    let kept_assets: Vec<crate::models::Asset> = project
        .assets
        .iter()
        .filter(|a| keep_ids.contains(&a.id))
        .cloned()
        .collect();

    let first_sub = project.timeline.subtitle_track.first();
    let clean_name = if name.trim().is_empty() {
        project.meta.name.clone()
    } else {
        name.trim().to_string()
    };

    let tpl = crate::models::ProjectTemplate {
        id: id.clone(),
        name: clean_name.clone(),
        created_at: created_at.clone(),
        meta: project.meta.clone(),
        cover: project.cover.clone(),
        assets: kept_assets,
        overlay_track: project.timeline.overlay_track.clone(),
        bgm_track: project.timeline.bgm_track.clone(),
        subtitle_font_size: first_sub.map(|s| s.font_size),
        subtitle_color: first_sub.map(|s| s.color.clone()),
        subtitle_bg_opacity: first_sub.map(|s| s.background_opacity),
    };

    let file_path = dir.join(format!("{id}.json"));
    fs::write(&file_path, serde_json::to_string_pretty(&tpl)?)?;

    Ok(crate::models::ProjectTemplateSummary {
        id,
        name: clean_name,
        aspect_ratio: tpl.meta.aspect_ratio,
        width: tpl.meta.width,
        height: tpl.meta.height,
        fps: tpl.meta.fps,
        created_at,
        has_cover: tpl.cover.asset_id.is_some(),
        overlay_count: tpl.overlay_track.len(),
        bgm_count: tpl.bgm_track.len(),
    })
}

/// 列出所有已保存的工程模板摘要
pub fn list_project_templates() -> AppResult<Vec<crate::models::ProjectTemplateSummary>> {
    let dir = templates_dir()?;
    let mut out = Vec::new();
    for entry in fs::read_dir(&dir)?.flatten() {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Ok(content) = fs::read_to_string(&p) {
            if let Ok(tpl) = serde_json::from_str::<crate::models::ProjectTemplate>(&content) {
                out.push(crate::models::ProjectTemplateSummary {
                    id: tpl.id,
                    name: tpl.name,
                    aspect_ratio: tpl.meta.aspect_ratio,
                    width: tpl.meta.width,
                    height: tpl.meta.height,
                    fps: tpl.meta.fps,
                    created_at: tpl.created_at,
                    has_cover: tpl.cover.asset_id.is_some(),
                    overlay_count: tpl.overlay_track.len(),
                    bgm_count: tpl.bgm_track.len(),
                });
            }
        }
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(out)
}

/// 按 ID 读取完整工程模板
pub fn load_project_template(id: String) -> AppResult<crate::models::ProjectTemplate> {
    let safe_id: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let file_path = templates_dir()?.join(format!("{safe_id}.json"));
    let content = fs::read_to_string(&file_path)?;
    let tpl: crate::models::ProjectTemplate = serde_json::from_str(&content)?;
    Ok(tpl)
}

/// 按 ID 删除工程模板
pub fn delete_project_template(id: String) -> AppResult<()> {
    let safe_id: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let file_path = templates_dir()?.join(format!("{safe_id}.json"));
    if file_path.exists() {
        fs::remove_file(file_path)?;
    }
    Ok(())
}
