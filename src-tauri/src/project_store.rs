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
        });
    }
    Ok(assets)
}

/// 保存工程文档到 .lflow JSON 文件
pub fn save_project(mut project: Project, path: String) -> AppResult<String> {
    let target = PathBuf::from(&path);
    if let Some(parent) = target.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent)?;
        }
    }
    project.meta.updated_at = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let json = serde_json::to_string_pretty(&project)?;
    fs::write(&target, json)?;
    Ok(target.to_string_lossy().to_string())
}

/// 从 .lflow JSON 文件加载工程文档
pub fn load_project(path: String) -> AppResult<Project> {
    let target = PathBuf::from(&path);
    if !target.is_file() {
        return Err(AppError::InvalidInput(format!("工程文件不存在：{path}")));
    }
    let content = fs::read_to_string(&target)?;
    let project: Project = serde_json::from_str(&content)?;
    Ok(project)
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
        let dest = media_dir.join(format!("{:03}_{safe_name}", idx + 1));
        fs::copy(&src, &dest)?;
        let dest_str = dest.to_string_lossy().to_string();
        path_map.insert(asset.path.clone(), dest_str.clone());
        asset.path = dest_str;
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
