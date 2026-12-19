use thiserror::Error;

/**
 * LouisFlow 统一后端错误类型定义
 * 将底层 IO、COM 调用、音频解码与 FFmpeg 渲染错误映射为清晰可读的中文提示。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */
#[derive(Debug, Error)]
pub enum AppError {
    #[error("文件读写失败：{0}")]
    Io(#[from] std::io::Error),

    #[error("JSON 序列化或解析失败：{0}")]
    Json(#[from] serde_json::Error),

    #[error("网络请求失败：{0}")]
    Network(#[from] reqwest::Error),

    #[error("压缩包解析失败：{0}")]
    Zip(String),

    #[error("PPT 处理失败：{0}")]
    Ppt(String),

    #[error("音频处理失败：{0}")]
    Audio(String),

    #[error("依赖工具缺失或配置无效：{0}")]
    Dependency(String),

    #[error("视频渲染失败：{0}")]
    Render(String),

    #[error("参数无效：{0}")]
    InvalidInput(String),
}

// 实现向 Tauri IPC 可序列化字符串的转换
impl serde::Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
