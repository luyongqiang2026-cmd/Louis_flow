use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use ring::digest::{Context, SHA256};
use serde::{Deserialize, Serialize};

use crate::deps_manager::app_data_dir;
use crate::error::AppResult;

/**
 * 导出片段级指纹缓存与后台预渲染存储（参考 DogSC PreparedVideoCache / PreparedVideoFingerprint）
 * 基于 ring::digest SHA-256 计算单个视频片段的确定性内容指纹，
 * 在反复调整音量、字幕或导出参数时跳过未变动片段的重编码，并支持 LRU 容量上限清理。
 */

const DEFAULT_MAX_CACHE_BYTES: u64 = 16 * 1024 * 1024 * 1024; // 16 GB

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportCacheEntry {
    pub fingerprint: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub last_used_ts: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ExportCacheIndex {
    entries: HashMap<String, ExportCacheEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportCacheStats {
    pub cache_dir: String,
    pub entry_count: usize,
    pub total_bytes: u64,
    pub max_bytes: u64,
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn cache_dir() -> AppResult<PathBuf> {
    let dir = app_data_dir()?.join("export_cache");
    if !dir.exists() {
        fs::create_dir_all(&dir)?;
    }
    Ok(dir)
}

fn index_path() -> AppResult<PathBuf> {
    Ok(cache_dir()?.join("index.json"))
}

fn load_index() -> ExportCacheIndex {
    let Ok(path) = index_path() else {
        return ExportCacheIndex::default();
    };
    if !path.is_file() {
        return ExportCacheIndex::default();
    }
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<ExportCacheIndex>(&s).ok())
        .unwrap_or_default()
}

fn save_index(index: &ExportCacheIndex) {
    if let Ok(path) = index_path() {
        if let Ok(json) = serde_json::to_string_pretty(index) {
            let _ = fs::write(path, json);
        }
    }
}

/// 根据片段源文件路径、文件元信息与渲染参数计算 SHA-256 指纹
pub fn compute_segment_fingerprint(
    source_path: &str,
    is_video: bool,
    trim_in_ms: u64,
    duration_ms: u64,
    speed: f32,
    motion_key: &str,
    zoom_json: &str,
    width: u32,
    height: u32,
    fps: u32,
    encoder: &str,
) -> String {
    let mut ctx = Context::new(&SHA256);
    ctx.update(b"louisflow-seg-v1|");
    ctx.update(source_path.as_bytes());
    ctx.update(b"|");

    // 加入源文件的大小与修改时间，确保原文件被替换后缓存自动失效
    if let Ok(meta) = fs::metadata(source_path) {
        ctx.update(meta.len().to_string().as_bytes());
        if let Ok(mtime) = meta.modified() {
            if let Ok(dur) = mtime.duration_since(UNIX_EPOCH) {
                ctx.update(b":");
                ctx.update(dur.as_secs().to_string().as_bytes());
            }
        }
    }

    let params = format!(
        "|{is_video}|{trim_in_ms}|{duration_ms}|{speed:.3}|{motion_key}|{zoom_json}|{width}x{height}@{fps}|{encoder}"
    );
    ctx.update(params.as_bytes());

    let digest = ctx.finish();
    let mut hex = String::with_capacity(digest.as_ref().len() * 2);
    for b in digest.as_ref().iter().take(16) {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

/// 查询缓存中是否存在指定指纹的片段文件
#[allow(dead_code)]
pub fn lookup_cached_segment(fingerprint: &str) -> Option<PathBuf> {
    let dir = cache_dir().ok()?;
    let mut index = load_index();
    let entry = index.entries.get_mut(fingerprint)?;
    let full = dir.join(&entry.file_name);
    if !full.is_file() {
        index.entries.remove(fingerprint);
        save_index(&index);
        return None;
    }
    entry.last_used_ts = now_unix_secs();
    save_index(&index);
    Some(full)
}

/// 将渲染好的片段 MP4 写入缓存并执行 LRU 容量清理
#[allow(dead_code)]
pub fn store_cached_segment(fingerprint: &str, src_mp4: &Path) -> AppResult<PathBuf> {
    let dir = cache_dir()?;
    let file_name = format!("seg_{fingerprint}.mp4");
    let dst = dir.join(&file_name);
    fs::copy(src_mp4, &dst)?;
    let size_bytes = fs::metadata(&dst).map(|m| m.len()).unwrap_or(0);

    let mut index = load_index();
    index.entries.insert(
        fingerprint.to_string(),
        ExportCacheEntry {
            fingerprint: fingerprint.to_string(),
            file_name,
            size_bytes,
            last_used_ts: now_unix_secs(),
        },
    );
    prune_index_lru(&dir, &mut index, DEFAULT_MAX_CACHE_BYTES);
    save_index(&index);
    Ok(dst)
}

fn prune_index_lru(dir: &Path, index: &mut ExportCacheIndex, max_bytes: u64) {
    let mut total: u64 = index.entries.values().map(|e| e.size_bytes).sum();
    if total <= max_bytes {
        return;
    }
    let mut ordered: Vec<(String, u64, u64, String)> = index
        .entries
        .values()
        .map(|e| {
            (
                e.fingerprint.clone(),
                e.last_used_ts,
                e.size_bytes,
                e.file_name.clone(),
            )
        })
        .collect();
    ordered.sort_by_key(|item| item.1);

    for (fp, _, sz, fname) in ordered {
        if total <= max_bytes {
            break;
        }
        let _ = fs::remove_file(dir.join(fname));
        index.entries.remove(&fp);
        total = total.saturating_sub(sz);
    }
}

/// 获取当前导出缓存统计信息
pub fn get_cache_stats() -> AppResult<ExportCacheStats> {
    let dir = cache_dir()?;
    let mut index = load_index();
    let mut changed = false;
    index.entries.retain(|_, entry| {
        let ok = dir.join(&entry.file_name).is_file();
        if !ok {
            changed = true;
        }
        ok
    });
    if changed {
        save_index(&index);
    }
    let total_bytes: u64 = index.entries.values().map(|e| e.size_bytes).sum();
    Ok(ExportCacheStats {
        cache_dir: dir.to_string_lossy().to_string(),
        entry_count: index.entries.len(),
        total_bytes,
        max_bytes: DEFAULT_MAX_CACHE_BYTES,
    })
}

/// 一键清空所有导出片段缓存，返回释放的字节数
pub fn clear_export_cache() -> AppResult<u64> {
    let dir = cache_dir()?;
    let index = load_index();
    let mut freed: u64 = 0;
    for entry in index.entries.values() {
        let p = dir.join(&entry.file_name);
        if p.is_file() {
            freed = freed.saturating_add(entry.size_bytes);
            let _ = fs::remove_file(p);
        }
    }
    save_index(&ExportCacheIndex::default());
    Ok(freed)
}
