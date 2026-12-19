use serde::{Deserialize, Serialize};

/**
 * LouisFlow 统一工程数据模型（前后端共享协议）
 * 对应 .lflow 工程 JSON 文件结构，覆盖 Milestone 1 核心闭环并为后续多轨进阶功能预留字段。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

/// 工程画幅比例预设
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AspectRatio {
    #[serde(rename = "16:9")]
    Widescreen,
    #[serde(rename = "9:16")]
    Vertical,
    #[serde(rename = "custom")]
    Custom,
}

/// 工程元信息与输出画幅规格
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMeta {
    pub name: String,
    pub aspect_ratio: AspectRatio,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub created_at: String,
    pub updated_at: String,
}

/// 页间转场效果类型
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TransitionType {
    None,
    Fade,
    Dissolve,
    WipeLeft,
    WipeRight,
    SlideLeft,
    ZoomIn,
}

/// 转场配置参数
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransitionConfig {
    #[serde(rename = "type")]
    pub kind: TransitionType,
    /// 转场时长（毫秒）
    pub duration_ms: u64,
}

/// 封面设置（支持作为片头展示与嵌入 MP4 缩略图元数据）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverConfig {
    pub asset_id: Option<String>,
    /// 片头展示时长（毫秒），为 0 时仅作首帧/封面元数据而不额外占片头时长
    pub intro_duration_ms: u64,
    pub transition: TransitionConfig,
    /// 是否嵌入为 MP4 文件封面缩略图元数据
    pub embed_as_thumbnail: bool,
}

/// 素材资源类型
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AssetKind {
    Image,
    Video,
    Audio,
    PptDeck,
}

/// 工程素材定义
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    pub name: String,
    pub kind: AssetKind,
    /// 磁盘绝对路径
    pub path: String,
    /// 时长（毫秒，图片素材为空）
    pub duration_ms: Option<u64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// 音频波形归一化峰值（0.0 ~ 1.0），用于前端快速绘制波形
    pub waveform: Option<Vec<f32>>,
    /// 若该素材来源于 PPT，则记录页码与提取的文字内容（供后续 ASR 对齐使用）
    pub slide_index: Option<u32>,
    pub slide_text: Option<String>,
    pub slide_notes: Option<String>,
    pub source_deck_id: Option<String>,
}

/// 静态画面运镜模式（为 Milestone 4 Ken Burns 预留）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MotionPreset {
    None,
    ZoomInSlow,
    ZoomOutSlow,
    PanLeft,
    PanRight,
}

/// 主轨道片段（PPT 页面、封面片头或外部视频）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MainClip {
    pub id: String,
    pub asset_id: String,
    pub label: String,
    /// 片段类型：slide | cover | video | animatedSlide
    pub clip_type: String,
    /// 片段持续时长（毫秒）
    pub duration_ms: u64,
    /// 视频入点裁切（毫秒）
    pub trim_in_ms: u64,
    /// 视频出点裁切（毫秒）
    pub trim_out_ms: u64,
    /// 进入下一个片段的转场效果
    pub transition_out: TransitionConfig,
    /// 运镜预设
    pub motion: MotionPreset,
    /// 关联的配音片段 ID（用于 1 对 1 同步）
    pub linked_audio_clip_id: Option<String>,
    /// 备注/演讲词摘要
    pub notes: Option<String>,
}

/// 音频轨道片段（配音轨 / BGM 轨）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioClip {
    pub id: String,
    pub asset_id: String,
    pub label: String,
    /// 在时间轴上的起始时间（毫秒）
    pub start_ms: u64,
    /// 原音频入点（毫秒）
    pub trim_in_ms: u64,
    /// 原音频出点（毫秒）
    pub trim_out_ms: u64,
    /// 音量增益（0.0 ~ 2.0，1.0 为原始音量）
    pub volume: f32,
    pub muted: bool,
    pub fade_in_ms: u64,
    pub fade_out_ms: u64,
    pub loop_enabled: bool,
    pub ducking_enabled: bool,
}

/// 覆盖轨道片段（为画中画 / 水印 Logo 预留）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayClip {
    pub id: String,
    pub asset_id: String,
    pub label: String,
    pub start_ms: u64,
    pub duration_ms: u64,
    pub x: f32,
    pub y: f32,
    pub scale: f32,
    pub opacity: f32,
}

/// 字幕条目（为 Milestone 2 ASR 字幕轨预留）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleItem {
    pub id: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
    pub font_size: u32,
    pub color: String,
    pub background_opacity: f32,
}

/// 多轨道时间轴集合
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Timeline {
    pub main_track: Vec<MainClip>,
    pub voice_track: Vec<AudioClip>,
    pub bgm_track: Vec<AudioClip>,
    pub overlay_track: Vec<OverlayClip>,
    pub subtitle_track: Vec<SubtitleItem>,
}

/// 完整工程文档（持久化为 .lflow JSON）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub version: String,
    pub meta: ProjectMeta,
    pub cover: CoverConfig,
    pub assets: Vec<Asset>,
    pub timeline: Timeline,
}

/// 外部依赖配置（持久化到应用配置目录）
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DepsConfig {
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
    pub whisper_model_path: Option<String>,
}

/// 外部依赖状态返回体
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DepsStatus {
    pub ffmpeg_available: bool,
    pub ffmpeg_path: Option<String>,
    pub ffmpeg_version: Option<String>,
    pub ffprobe_available: bool,
    pub ffprobe_path: Option<String>,
    pub powerpoint_available: bool,
    pub powerpoint_version: Option<String>,
    pub available_encoders: Vec<String>,
    pub managed_dir: String,
}

/// 导出参数请求
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub project: Project,
    pub output_path: String,
    /// 指定视频编码器，例如 "auto" | "h264_nvenc" | "h264_qsv" | "h264_amf" | "libx264"
    pub encoder: String,
    /// 视频质量 CRF/CQ（18 高画质 / 23 均衡 / 28 小体积）
    pub quality: u32,
}

/// 导出进度事件载荷
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressEvent {
    pub task: String,
    pub percent: f32,
    pub message: String,
    pub done: bool,
}

/// PPT 导入结果（返回每页图片素材及提取的正文备注）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PptImportResult {
    pub deck_name: String,
    pub source_path: String,
    pub slide_assets: Vec<Asset>,
    pub used_engine: String,
}
