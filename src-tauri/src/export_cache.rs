use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use ring::digest::{Context, SHA256};
use serde::{Deserialize, Serialize};

use crate::deps_manager::app_data_dir;
use crate::error::AppResult;

/**
 * 导出片段级指纹缓存与后台预渲染存储（参考 DogSC PreparedVideoCache / PreparedVideoFingerprint）
 * 基于 ring::digest SHA-256 计算单个视频片段的确定性内容指纹，
 * 在反复调整音量、字幕或导出参数时跳过未变动片段的重编码，并支持：
 * - 进程内互斥锁 + 原子写入 index.json（支持并发安全）；
 * - 批量查询/批量入库（单次导出仅读写一次索引）；
 * - 孤立临时文件/失效索引清理与 LRU 容量上限淘汰。
 */

const DEFAULT_MAX_CACHE_BYTES: u64 = 8 * 1024 * 1024 * 1024; // 8 GB

fn index_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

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

fn index_path_in(dir: &Path) -> PathBuf {
    dir.join("index.json")
}

fn load_index_in(dir: &Path) -> ExportCacheIndex {
    let path = index_path_in(dir);
    if !path.is_file() {
        return ExportCacheIndex::default();
    }
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<ExportCacheIndex>(&s).ok())
        .unwrap_or_default()
}

/// 原子写入 index.json（先写临时文件再 rename，避免崩溃导致索引损坏）
fn save_index_in(dir: &Path, index: &ExportCacheIndex) {
    let path = index_path_in(dir);
    let tmp = dir.join("index.json.tmp");
    if let Ok(json) = serde_json::to_string_pretty(index) {
        if fs::write(&tmp, json).is_ok() {
            if fs::rename(&tmp, &path).is_err() {
                let _ = fs::remove_file(&path);
                let _ = fs::rename(&tmp, &path);
            }
        }
    }
}

/// 尝试将临时渲染文件原子移入缓存目录；跨文件系统时回退到 copy（经由临时文件保证完整性）
fn move_or_copy_file(src: &Path, dst: &Path) -> AppResult<u64> {
    if fs::rename(src, dst).is_ok() {
        return Ok(fs::metadata(dst).map(|m| m.len()).unwrap_or(0));
    }
    let tmp_dst = dst.with_extension("mp4.tmp");
    fs::copy(src, &tmp_dst)?;
    if let Err(err) = fs::rename(&tmp_dst, dst) {
        let _ = fs::remove_file(&tmp_dst);
        return Err(err.into());
    }
    Ok(fs::metadata(dst).map(|m| m.len()).unwrap_or(0))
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
    let mut hex = String::with_capacity(32);
    for b in digest.as_ref().iter().take(16) {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

/// 查询缓存中是否存在指定指纹的片段文件
#[allow(dead_code)]
pub fn lookup_cached_segment(fingerprint: &str) -> Option<PathBuf> {
    let _guard = index_lock().lock().ok()?;
    let dir = cache_dir().ok()?;
    let mut index = load_index_in(&dir);
    let entry = index.entries.get_mut(fingerprint)?;
    let full = dir.join(&entry.file_name);
    if !full.is_file() {
        index.entries.remove(fingerprint);
        save_index_in(&dir, &index);
        return None;
    }
    entry.last_used_ts = now_unix_secs();
    save_index_in(&dir, &index);
    Some(full)
}

/// 批量查询缓存（整次导出仅读写一次 index.json）
pub fn lookup_cached_segments(fingerprints: &[String]) -> HashMap<String, PathBuf> {
    let mut hits = HashMap::new();
    let Ok(_guard) = index_lock().lock() else {
        return hits;
    };
    let Ok(dir) = cache_dir() else {
        return hits;
    };
    let mut index = load_index_in(&dir);
    let now = now_unix_secs();
    let mut dirty = false;

    for fp in fingerprints {
        if hits.contains_key(fp) {
            continue;
        }
        let Some(entry) = index.entries.get_mut(fp) else {
            continue;
        };
        let full = dir.join(&entry.file_name);
        if full.is_file() {
            entry.last_used_ts = now;
            dirty = true;
            hits.insert(fp.clone(), full);
        } else {
            index.entries.remove(fp);
            dirty = true;
        }
    }

    if dirty {
        save_index_in(&dir, &index);
    }
    hits
}

/// 将渲染好的片段 MP4 写入缓存并执行孤立文件与 LRU 容量清理
#[allow(dead_code)]
pub fn store_cached_segment(fingerprint: &str, src_mp4: &Path) -> AppResult<PathBuf> {
    let items = vec![(fingerprint.to_string(), src_mp4.to_path_buf())];
    let mut stored = store_cached_segments(&items)?;
    stored
        .remove(fingerprint)
        .ok_or_else(|| crate::error::AppError::Render("写入缓存片段失败".to_string()))
}

/// 批量写入渲染好的片段 MP4（优先 move，跨盘回退 copy），仅执行一次索引写盘和 LRU 清理
pub fn store_cached_segments(items: &[(String, PathBuf)]) -> AppResult<HashMap<String, PathBuf>> {
    let mut stored = HashMap::new();
    if items.is_empty() {
        return Ok(stored);
    }
    let _guard = index_lock()
        .lock()
        .map_err(|_| crate::error::AppError::Render("导出缓存索引锁异常".to_string()))?;
    let dir = cache_dir()?;
    let mut index = load_index_in(&dir);
    let now = now_unix_secs();

    for (fingerprint, src_mp4) in items {
        if !src_mp4.is_file() {
            continue;
        }
        let file_name = format!("seg_{fingerprint}.mp4");
        let dst = dir.join(&file_name);
        let size_bytes = match move_or_copy_file(src_mp4, &dst) {
            Ok(sz) => sz,
            Err(_) => continue,
        };
        index.entries.insert(
            fingerprint.clone(),
            ExportCacheEntry {
                fingerprint: fingerprint.clone(),
                file_name,
                size_bytes,
                last_used_ts: now,
            },
        );
        stored.insert(fingerprint.clone(), dst);
    }

    // 清理未登记的孤立文件 + 执行 LRU 容量淘汰
    let protected: HashSet<String> = stored.keys().cloned().collect();
    cleanup_orphans(&dir, &mut index);
    prune_index_lru_with_protected(&dir, &mut index, DEFAULT_MAX_CACHE_BYTES, &protected);
    save_index_in(&dir, &index);

    // 移除因超出容量上限被立即淘汰的返回项（理论上传入均在 protected 内不会被淘汰）
    stored.retain(|_, p| p.is_file());
    Ok(stored)
}

/// 删除磁盘上已不存在的索引项，以及未被索引追踪的孤立缓存/临时文件
fn cleanup_orphans(dir: &Path, index: &mut ExportCacheIndex) -> bool {
    let mut changed = false;
    index.entries.retain(|_, entry| {
        let ok = dir.join(&entry.file_name).is_file();
        if !ok {
            changed = true;
        }
        ok
    });

    let tracked: HashSet<&str> = index
        .entries
        .values()
        .map(|e| e.file_name.as_str())
        .collect();
    if let Ok(read_dir) = fs::read_dir(dir) {
        for item in read_dir.flatten() {
            let name = item.file_name();
            let Some(name_str) = name.to_str() else {
                continue;
            };
            let is_orphan_seg =
                name_str.starts_with("seg_") && name_str.ends_with(".mp4") && !tracked.contains(name_str);
            let is_stale_tmp = name_str.ends_with(".tmp");
            if is_orphan_seg || is_stale_tmp {
                let _ = fs::remove_file(item.path());
                changed = true;
            }
        }
    }
    changed
}

#[cfg(test)]
fn prune_index_lru(dir: &Path, index: &mut ExportCacheIndex, max_bytes: u64) {
    let empty = HashSet::new();
    prune_index_lru_with_protected(dir, index, max_bytes, &empty);
}

fn prune_index_lru_with_protected(
    dir: &Path,
    index: &mut ExportCacheIndex,
    max_bytes: u64,
    protected: &HashSet<String>,
) {
    let mut total: u64 = index.entries.values().map(|e| e.size_bytes).sum();
    if total <= max_bytes {
        return;
    }
    let mut ordered: Vec<(String, u64, u64, String)> = index
        .entries
        .values()
        .filter(|e| !protected.contains(&e.fingerprint))
        .map(|e| {
            (
                e.fingerprint.clone(),
                e.last_used_ts,
                e.size_bytes,
                e.file_name.clone(),
            )
        })
        .collect();
    ordered.sort_by_key(|item| (item.1, item.0.clone()));

    for (fp, _, sz, fname) in ordered {
        if total <= max_bytes {
            break;
        }
        let _ = fs::remove_file(dir.join(fname));
        index.entries.remove(&fp);
        total = total.saturating_sub(sz);
    }
}

/// 获取当前导出缓存统计信息（同时清理失效索引与孤立文件）
pub fn get_cache_stats() -> AppResult<ExportCacheStats> {
    let _guard = index_lock()
        .lock()
        .map_err(|_| crate::error::AppError::Render("导出缓存索引锁异常".to_string()))?;
    let dir = cache_dir()?;
    let mut index = load_index_in(&dir);
    if cleanup_orphans(&dir, &mut index) {
        save_index_in(&dir, &index);
    }
    let total_bytes: u64 = index.entries.values().map(|e| e.size_bytes).sum();
    Ok(ExportCacheStats {
        cache_dir: dir.to_string_lossy().to_string(),
        entry_count: index.entries.len(),
        total_bytes,
        max_bytes: DEFAULT_MAX_CACHE_BYTES,
    })
}

/// 一键清空所有导出片段缓存（含孤立文件与临时文件），返回释放的字节数
pub fn clear_export_cache() -> AppResult<u64> {
    let _guard = index_lock()
        .lock()
        .map_err(|_| crate::error::AppError::Render("导出缓存索引锁异常".to_string()))?;
    let dir = cache_dir()?;
    let mut freed: u64 = 0;
    if let Ok(read_dir) = fs::read_dir(&dir) {
        for item in read_dir.flatten() {
            let name = item.file_name();
            let Some(name_str) = name.to_str() else {
                continue;
            };
            if (name_str.starts_with("seg_") && name_str.ends_with(".mp4"))
                || name_str.ends_with(".tmp")
            {
                let sz = item.metadata().map(|m| m.len()).unwrap_or(0);
                if fs::remove_file(item.path()).is_ok() {
                    freed = freed.saturating_add(sz);
                }
            }
        }
    }
    save_index_in(&dir, &ExportCacheIndex::default());
    Ok(freed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_sized(path: &Path, len: usize) {
        fs::write(path, vec![0xAB; len]).unwrap();
    }

    #[test]
    fn lru_evicts_oldest_entries_until_under_limit() {
        let tmp = tempfile::tempdir().unwrap();
        let mut index = ExportCacheIndex::default();
        for (fp, ts, sz) in [("a", 10, 40), ("b", 30, 40), ("c", 20, 40)] {
            let fname = format!("seg_{fp}.mp4");
            write_sized(&tmp.path().join(&fname), sz);
            index.entries.insert(
                fp.to_string(),
                ExportCacheEntry {
                    fingerprint: fp.to_string(),
                    file_name: fname,
                    size_bytes: sz as u64,
                    last_used_ts: ts,
                },
            );
        }

        prune_index_lru(tmp.path(), &mut index, 80);
        assert_eq!(index.entries.len(), 2);
        assert!(!index.entries.contains_key("a"));
        assert!(!tmp.path().join("seg_a.mp4").exists());
        assert!(index.entries.contains_key("b"));
        assert!(index.entries.contains_key("c"));
    }

    #[test]
    fn lru_respects_protected_entries() {
        let tmp = tempfile::tempdir().unwrap();
        let mut index = ExportCacheIndex::default();
        for (fp, ts, sz) in [("new_cur", 5, 50), ("old_other", 10, 50), ("keep", 20, 50)] {
            let fname = format!("seg_{fp}.mp4");
            write_sized(&tmp.path().join(&fname), sz);
            index.entries.insert(
                fp.to_string(),
                ExportCacheEntry {
                    fingerprint: fp.to_string(),
                    file_name: fname,
                    size_bytes: sz as u64,
                    last_used_ts: ts,
                },
            );
        }
        let protected = HashSet::from(["new_cur".to_string()]);
        prune_index_lru_with_protected(tmp.path(), &mut index, 100, &protected);
        assert!(index.entries.contains_key("new_cur"));
        assert!(!index.entries.contains_key("old_other"));
        assert!(index.entries.contains_key("keep"));
    }

    #[test]
    fn cleanup_orphans_removes_untracked_and_tmp_files() {
        let tmp = tempfile::tempdir().unwrap();
        write_sized(&tmp.path().join("seg_kept.mp4"), 10);
        write_sized(&tmp.path().join("seg_orphan.mp4"), 10);
        write_sized(&tmp.path().join("index.json.tmp"), 5);

        let mut index = ExportCacheIndex::default();
        index.entries.insert(
            "kept".to_string(),
            ExportCacheEntry {
                fingerprint: "kept".to_string(),
                file_name: "seg_kept.mp4".to_string(),
                size_bytes: 10,
                last_used_ts: 1,
            },
        );
        index.entries.insert(
            "missing".to_string(),
            ExportCacheEntry {
                fingerprint: "missing".to_string(),
                file_name: "seg_missing.mp4".to_string(),
                size_bytes: 10,
                last_used_ts: 1,
            },
        );

        let changed = cleanup_orphans(tmp.path(), &mut index);
        assert!(changed);
        assert!(index.entries.contains_key("kept"));
        assert!(!index.entries.contains_key("missing"));
        assert!(tmp.path().join("seg_kept.mp4").is_file());
        assert!(!tmp.path().join("seg_orphan.mp4").exists());
        assert!(!tmp.path().join("index.json.tmp").exists());
    }

    #[test]
    fn fingerprint_changes_with_params_and_is_deterministic() {
        let f1 = compute_segment_fingerprint(
            "/nonexistent/a.mp4",
            true,
            0,
            5000,
            1.0,
            "None",
            "[]",
            1920,
            1080,
            30,
            "prerender-x264-crf18",
        );
        let f2 = compute_segment_fingerprint(
            "/nonexistent/a.mp4",
            true,
            0,
            5000,
            1.0,
            "None",
            "[]",
            1920,
            1080,
            30,
            "prerender-x264-crf18",
        );
        let f3 = compute_segment_fingerprint(
            "/nonexistent/a.mp4",
            true,
            0,
            5000,
            1.5,
            "None",
            "[]",
            1920,
            1080,
            30,
            "prerender-x264-crf18",
        );
        assert_eq!(f1, f2);
        assert_eq!(f1.len(), 32);
        assert_ne!(f1, f3);
    }
}
