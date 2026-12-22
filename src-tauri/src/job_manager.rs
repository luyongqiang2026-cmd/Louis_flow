use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

/**
 * 后台任务取消注册表
 * 为视频导出、离线语音识别等长耗时任务提供统一的协作式取消通道：
 * 前端在发起任务前生成唯一 job_id 并随请求传入，随后可随时调用取消命令置位取消标记；
 * 后端在进度循环与阶段边界轮询该标记，及时终止 FFmpeg / whisper 子进程并返回取消结果。
 *
 * @author luyongqiang
 * @date 2026-12-22
 */

/// 全局任务注册表：job_id -> 取消标记
static REGISTRY: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();

fn registry() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 为任务注册取消标记（重复注册幂等，返回共享标记）
pub fn register(job_id: &str) -> Arc<AtomicBool> {
    let mut reg = registry().lock().unwrap();
    reg.entry(job_id.to_string())
        .or_insert_with(|| Arc::new(AtomicBool::new(false)))
        .clone()
}

/// 查询任务是否已被取消（空 job_id 永不取消，兼容旧版前端）
pub fn is_cancelled(job_id: &str) -> bool {
    if job_id.is_empty() {
        return false;
    }
    registry()
        .lock()
        .unwrap()
        .get(job_id)
        .map(|flag| flag.load(Ordering::Relaxed))
        .unwrap_or(false)
}

/// 置位取消标记；返回该任务此前是否已注册
pub fn cancel(job_id: &str) -> bool {
    if job_id.is_empty() {
        return false;
    }
    let mut reg = registry().lock().unwrap();
    match reg.get(job_id) {
        Some(flag) => {
            flag.store(true, Ordering::Relaxed);
            true
        }
        None => {
            // 任务尚未注册（可能尚未启动）：先预置取消标记，注册时会继承该状态
            reg.insert(job_id.to_string(), Arc::new(AtomicBool::new(true)));
            false
        }
    }
}

/// 任务结束后注销标记，防止注册表长期占用内存
pub fn finish(job_id: &str) {
    if job_id.is_empty() {
        return;
    }
    registry().lock().unwrap().remove(job_id);
}
