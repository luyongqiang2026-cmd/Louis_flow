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
    #[serde(rename = "4:3")]
    Standard4x3,
    #[serde(rename = "3:4")]
    Portrait3x4,
    #[serde(rename = "9:16")]
    Vertical,
    #[serde(rename = "custom")]
    Custom,
}

/// 工程元信息与输出画幅规格
/// 画布包装与录屏演示外观配置（背景 / 留白 / 圆角 / 阴影 / 样机外框 / 光标与点击波纹）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasStyleConfig {
    /// 背景类型："none" | "solid" | "gradient" | "wallpaper"
    #[serde(default = "default_bg_type")]
    pub background_type: String,
    /// 主背景色（#RRGGBB）
    #[serde(default = "default_bg_start")]
    pub background_start: String,
    /// 渐变副色（#RRGGBB，background_type == "gradient" | "wallpaper" 时生效）
    #[serde(default = "default_bg_end")]
    pub background_end: String,
    /// 渐变角度（度，0..360）
    #[serde(default = "default_bg_angle")]
    pub background_angle: f32,
    /// 可选自定义壁纸图片路径（background_type == "wallpaper" 时生效，为空则使用内置柔和极光壁纸）
    #[serde(default)]
    pub wallpaper_path: Option<String>,
    /// 四周留白比例（0.0 ~ 0.16）
    #[serde(default)]
    pub padding: f32,
    /// 主画面圆角像素（0 ~ 48，基于 1920 宽按比例缩放）
    #[serde(default)]
    pub corner_radius: u32,
    /// 是否绘制柔和外阴影
    #[serde(default)]
    pub shadow: bool,
    /// 阴影强度（0.0 ~ 1.0）
    #[serde(default = "default_shadow_opacity")]
    pub shadow_opacity: f32,
    /// 设备/窗口样机外框："none" | "macos" | "browser"
    #[serde(default = "default_frame_style")]
    pub frame_style: String,
    /// 样机窗口标题（如 "LouisFlow Demo"）
    #[serde(default)]
    pub frame_title: Option<String>,
    /// 光标显示模式："hidden" | "default" | "highlight" | "pointer" | "ibeam" | "crosshair" | "touch"
    #[serde(default = "default_cursor_style")]
    pub cursor_style: String,
    /// 光标缩放倍率（0.7 ~ 2.2，默认 1.0）
    #[serde(default = "default_cursor_size")]
    pub cursor_size: f32,
    /// 光标轨迹平滑系数（0.08 ~ 0.85，越小越柔和，默认 0.32）
    #[serde(default = "default_cursor_smoothing")]
    pub cursor_smoothing: f32,
    /// 是否绘制点击波纹扩散动画
    #[serde(default)]
    pub click_ripple: bool,
    /// 暗角强度（0.0 ~ 1.0）
    #[serde(default)]
    pub vignette: f32,
    /// 胶片质感颗粒强度（0.0 ~ 1.0）
    #[serde(default)]
    pub grain: f32,
    /// 导出时按点击时刻合成鼠标点击音效
    #[serde(default)]
    pub click_sfx: bool,
    /// 点击音效音色："crisp" | "soft" | "mechanical"
    #[serde(default = "default_click_sfx_variant")]
    pub click_sfx_variant: String,
    /// 点击音效音量（0.0 ~ 1.0）
    #[serde(default = "default_click_sfx_volume")]
    pub click_sfx_volume: f32,
    /// 导出时按按键提示时刻合成键盘敲击音效
    #[serde(default)]
    pub key_sfx: bool,
    /// 键盘音效音色："laptop" | "mechanical" | "typewriter" | "soft"
    #[serde(default = "default_key_sfx_variant")]
    pub key_sfx_variant: String,
    /// 键盘音效音量（0.0 ~ 1.0）
    #[serde(default = "default_key_sfx_volume")]
    pub key_sfx_volume: f32,
    /// 导出时在局部聚焦放大开始时合成运镜音效
    #[serde(default)]
    pub zoom_sfx: bool,
    /// 运镜音效音色："whoosh" | "air"
    #[serde(default = "default_zoom_sfx_variant")]
    pub zoom_sfx_variant: String,
    /// 运镜音效音量（0.0 ~ 1.0）
    #[serde(default = "default_zoom_sfx_volume")]
    pub zoom_sfx_volume: f32,
    /// 模拟景深（边缘轻虚化强度 0.0 ~ 1.0）
    #[serde(default)]
    pub depth_of_field: f32,
    /// 镜头缩放与过渡轻量运动模糊
    #[serde(default)]
    pub motion_blur: bool,
    /// 2.5D/3D 屏幕水平透视倾斜角度（-12.0 ~ 12.0 度）
    #[serde(default)]
    pub tilt_x: f32,
    /// 2.5D/3D 屏幕垂直透视倾斜角度（-12.0 ~ 12.0 度）
    #[serde(default)]
    pub tilt_y: f32,
    /// 3D 平面旋转角度（-15.0 ~ 15.0 度）
    #[serde(default)]
    pub tilt_z: f32,
    /// 3D 透视深度（600.0 ~ 2000.0 px，默认 1200.0）
    #[serde(default = "default_perspective_depth")]
    pub perspective_depth: f32,
    /// 3D 屏幕预设："none" | "leftFloat" | "rightFloat" | "topShowcase" | "cinema" | "breath"
    #[serde(default)]
    pub screen_3d_preset: Option<String>,
    /// 是否启用光标动态拖尾
    #[serde(default)]
    pub cursor_trail: bool,
}

fn default_bg_type() -> String {
    "none".to_string()
}
fn default_bg_start() -> String {
    "#0f172a".to_string()
}
fn default_bg_end() -> String {
    "#1e1b4b".to_string()
}
fn default_bg_angle() -> f32 {
    135.0
}
fn default_shadow_opacity() -> f32 {
    0.45
}
fn default_frame_style() -> String {
    "none".to_string()
}
fn default_cursor_style() -> String {
    "hidden".to_string()
}
fn default_cursor_size() -> f32 {
    1.0
}
fn default_cursor_smoothing() -> f32 {
    0.32
}
fn default_click_sfx_variant() -> String {
    "crisp".to_string()
}
fn default_click_sfx_volume() -> f32 {
    0.7
}
fn default_key_sfx_variant() -> String {
    "laptop".to_string()
}
fn default_key_sfx_volume() -> f32 {
    0.55
}
fn default_zoom_sfx_variant() -> String {
    "whoosh".to_string()
}
fn default_zoom_sfx_volume() -> f32 {
    0.45
}
fn default_perspective_depth() -> f32 {
    1200.0
}

impl Default for CanvasStyleConfig {
    fn default() -> Self {
        Self {
            background_type: default_bg_type(),
            background_start: default_bg_start(),
            background_end: default_bg_end(),
            background_angle: default_bg_angle(),
            wallpaper_path: None,
            padding: 0.0,
            corner_radius: 0,
            shadow: false,
            shadow_opacity: default_shadow_opacity(),
            frame_style: default_frame_style(),
            frame_title: None,
            cursor_style: default_cursor_style(),
            cursor_size: default_cursor_size(),
            cursor_smoothing: default_cursor_smoothing(),
            click_ripple: false,
            vignette: 0.0,
            grain: 0.0,
            click_sfx: false,
            click_sfx_variant: default_click_sfx_variant(),
            click_sfx_volume: default_click_sfx_volume(),
            key_sfx: false,
            key_sfx_variant: default_key_sfx_variant(),
            key_sfx_volume: default_key_sfx_volume(),
            zoom_sfx: false,
            zoom_sfx_variant: default_zoom_sfx_variant(),
            zoom_sfx_volume: default_zoom_sfx_volume(),
            depth_of_field: 0.0,
            motion_blur: false,
            tilt_x: 0.0,
            tilt_y: 0.0,
            tilt_z: 0.0,
            perspective_depth: default_perspective_depth(),
            screen_3d_preset: None,
            cursor_trail: false,
        }
    }
}

impl CanvasStyleConfig {
    /// 是否启用了画布包装（留白 / 背景 / 圆角 / 阴影 / 样机框）；未启用时导出走零开销直通路径
    pub fn has_framing(&self) -> bool {
        self.background_type != "none"
            || self.padding > 0.002
            || self.corner_radius > 0
            || self.shadow
            || self.frame_style != "none"
    }
}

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
    /// 是否在视频顶部渲染章节进度条
    #[serde(default)]
    pub show_chapter_bar: bool,
    /// 可选画布包装与演示外观配置（缺省时不改变旧工程画面与导出）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canvas_style: Option<CanvasStyleConfig>,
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
    SlideRight,
    SlideUp,
    SlideDown,
    SmoothLeft,
    CircleOpen,
    Pixelize,
    ZoomIn,
    WhipPan,
    FlashWhite,
    Glitch,
}

/// 转场配置参数
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransitionConfig {
    #[serde(rename = "type")]
    pub kind: TransitionType,
    /// 转场时长（毫秒）
    pub duration_ms: u64,
    /// 可选翻页提示音效：none | whoosh | flip | pop
    #[serde(default)]
    pub sfx: Option<String>,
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

/// HTML 素材卡片可二次编辑元数据
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HtmlCardMeta {
    pub template_id: String,
    pub title: String,
    pub body: String,
    pub accent: String,
    #[serde(default)]
    pub transparent_bg: bool,
    #[serde(default)]
    pub custom_html: String,
    #[serde(default)]
    pub edit_code: bool,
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
    /// 若该素材由 HTML 素材卡片工坊生成，保留源参数支持双击二次编辑并原位替换
    #[serde(default)]
    pub html_meta: Option<HtmlCardMeta>,
}

/// 静态画面运镜模式（Ken Burns 运镜与上下长图摇镜）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MotionPreset {
    None,
    ZoomInSlow,
    ZoomOutSlow,
    PanLeft,
    PanRight,
    PanUp,
    PanDown,
}

fn default_speed() -> f32 {
    1.0
}

fn default_zoom_transition_ms() -> u64 {
    350
}

/// 录屏/画面局部放大聚焦关键帧（类似 Screen Studio 局部平滑放大）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusZoomKeyframe {
    pub id: String,
    /// 相对当前片段起点的开始时间（毫秒）
    pub start_ms: u64,
    /// 相对当前片段起点的结束时间（毫秒）
    pub end_ms: u64,
    /// 聚焦中心归一化 X（0.0 ~ 1.0）
    pub center_x: f32,
    /// 聚焦中心归一化 Y（0.0 ~ 1.0）
    pub center_y: f32,
    /// 放大倍率（1.2 ~ 3.0）
    pub zoom: f32,
    /// 放大/缩回平滑过渡时长（毫秒）
    #[serde(default = "default_zoom_transition_ms")]
    pub transition_ms: u64,
    /// 可选自定义贝塞尔缓动控制点 [p1x, p1y, p2x, p2y]
    #[serde(default)]
    pub bezier: Option<[f32; 4]>,
}

/// 单片段级 3D 屏幕倾斜覆盖参数
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipScreen3d {
    #[serde(default)]
    pub tilt_x: f32,
    #[serde(default)]
    pub tilt_y: f32,
    #[serde(default)]
    pub tilt_z: f32,
    #[serde(default = "default_perspective_depth")]
    pub perspective_depth: f32,
    /// "none" | "leftFloat" | "rightFloat" | "topShowcase" | "cinema" | "breath"
    #[serde(default)]
    pub preset: Option<String>,
    /// "linear" | "easeOut" | "spring"
    #[serde(default)]
    pub easing: Option<String>,
    /// 可选自定义贝塞尔缓动控制点 [p1x, p1y, p2x, p2y]
    #[serde(default)]
    pub bezier: Option<[f32; 4]>,
}

/// 录屏指针轨迹与点击事件记录（归一化坐标 0.0~1.0，仅记录坐标与时刻，不采集键盘字符）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PointerEventRecord {
    /// 相对录制/片段起点的毫秒时间戳
    pub time_ms: u64,
    pub x: f32,
    pub y: f32,
    /// 事件类型：move | leftClick | rightClick
    pub kind: String,
    /// 可选真实系统光标形态："default" | "pointer" | "ibeam" | "crosshair"
    #[serde(default)]
    pub cursor_shape: Option<String>,
}

/// 录屏快捷键提示事件（仅记录组合快捷键标签如 "Ctrl+C"，绝不记录普通打字字符）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyHintRecord {
    /// 相对录制/片段起点的毫秒时间戳
    pub time_ms: u64,
    pub label: String,
    /// 可选展示时长（毫秒，缺省时按 1400ms 展示）
    #[serde(default)]
    pub duration_ms: Option<u64>,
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
    /// 播放倍速（0.25 ~ 4.0，默认 1.0）
    #[serde(default = "default_speed")]
    pub speed: f32,
    /// 局部放大聚焦关键帧列表
    #[serde(default)]
    pub zoom_keyframes: Vec<FocusZoomKeyframe>,
    /// 可选录屏指针轨迹与点击事件（用于重新生成 AutoZoom 或点击音效）
    #[serde(default)]
    pub pointer_events: Vec<PointerEventRecord>,
    /// 可选快捷键提示记录（仅组合快捷键，不含输入文本）
    #[serde(default)]
    pub key_hints: Vec<KeyHintRecord>,
    /// 可选单片段级 3D 屏幕倾斜覆盖
    #[serde(default)]
    pub screen_3d: Option<ClipScreen3d>,
    /// 可选变速曲线预设："none" | "easeIn" | "easeOut" | "flashCut" | "montage"
    #[serde(default)]
    pub speed_ramp_preset: Option<String>,
}

/// 音频音量包络线关键帧（时间相对于片段起点）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeKeyframe {
    pub time_ms: u64,
    pub volume: f32,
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
    /// 播放倍速（0.5 ~ 4.0，默认 1.0）
    #[serde(default = "default_speed")]
    pub speed: f32,
    /// 是否启用 FFmpeg 人声降噪（highpass + afftdn）
    #[serde(default)]
    pub denoise_enabled: bool,
    /// 目标响度归一化 LUFS（如 -14.0 / -16.0，None 表示关闭）
    #[serde(default)]
    pub normalize_lufs: Option<f32>,
    /// 音画同步偏移微调（-500 ~ 500 毫秒）
    #[serde(default)]
    pub sync_offset_ms: i64,
    /// 音量包络线关键帧（Rubber-banding，空表示全程使用基础 volume）
    #[serde(default)]
    pub volume_keyframes: Vec<VolumeKeyframe>,
}

/// 覆盖轨画面形状（矩形 / 圆角矩形 / 圆形讲师头像）
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum OverlayShape {
    #[default]
    Rect,
    Rounded,
    Circle,
}

fn default_overlay_border_radius() -> f32 {
    0.12
}

fn default_overlay_border_color() -> String {
    "#ffffff".to_string()
}

/// 覆盖轨道片段（画中画 / 讲师头像 / 水印 Logo）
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
    #[serde(default)]
    pub shape: OverlayShape,
    #[serde(default = "default_overlay_border_radius")]
    pub border_radius: f32,
    #[serde(default)]
    pub border_width: u32,
    #[serde(default = "default_overlay_border_color")]
    pub border_color: String,
    /// 入场/出场动画：none | fade | pop | slideUp | slideLeft
    #[serde(default)]
    pub animation: Option<String>,
    /// 摄像头/覆盖层音画同步偏移微调（-500 ~ 500 毫秒）
    #[serde(default)]
    pub sync_offset_ms: i64,
}

/// 多路录制会话创建返回
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordSessionInfo {
    pub session_id: String,
    pub session_dir: String,
}

/// 录制全局快捷键注册状态
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordHotkeyStatus {
    pub pause_registered: bool,
    pub stop_registered: bool,
    pub pause_shortcut: String,
    pub stop_shortcut: String,
}

/// 录制结束转码与入轨请求
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FinalizeRecordingRequest {
    pub session_id: String,
    /// "screen_cam_mic" | "cam_only" | "screen_mic"
    pub mode: String,
    pub fps: u32,
    pub has_screen: bool,
    pub has_camera: bool,
    pub has_mic: bool,
    #[serde(default)]
    pub camera_shape: OverlayShape,
}

/// 录制转码完成返回的素材集合
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FinalizeRecordingResult {
    pub screen_asset: Option<Asset>,
    pub camera_asset: Option<Asset>,
    pub mic_asset: Option<Asset>,
    pub mode: String,
    pub camera_shape: OverlayShape,
    #[serde(default)]
    pub pointer_events: Vec<PointerEventRecord>,
    #[serde(default)]
    pub key_hints: Vec<KeyHintRecord>,
}

/// 字幕条目（支持双语副字幕与花字/卡拉 OK 样式预设）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleItem {
    pub id: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
    /// 可选双语副行字幕（如英文译文）
    #[serde(default)]
    pub secondary_text: Option<String>,
    pub font_size: u32,
    pub color: String,
    pub background_opacity: f32,
    /// 样式预设："classic" | "karaoke" | "pill" | "neon" | "outline"
    #[serde(default)]
    pub style_preset: Option<String>,
    /// 卡拉 OK / 强调高亮色（默认 #facc15）
    #[serde(default)]
    pub highlight_color: Option<String>,
}

/// 画面标注 / 隐私遮罩类型
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum AnnotationKind {
    #[default]
    Blur,
    Box,
    Arrow,
    Text,
    Spotlight,
    Highlight,
}

fn default_annotation_color() -> String {
    "#ef4444".to_string()
}

fn default_annotation_stroke() -> u32 {
    4
}

fn default_blur_strength() -> u32 {
    20
}

/// 标注与隐私打码片段（高斯模糊遮罩 / 红框高亮 / 箭头 / 步骤标签）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationClip {
    pub id: String,
    #[serde(default)]
    pub kind: AnnotationKind,
    pub label: String,
    pub start_ms: u64,
    pub duration_ms: u64,
    /// 归一化中心 X（0.0 ~ 1.0）
    pub x: f32,
    /// 归一化中心 Y（0.0 ~ 1.0）
    pub y: f32,
    /// 归一化宽度（0.02 ~ 1.0）
    pub width: f32,
    /// 归一化高度（0.02 ~ 1.0）
    pub height: f32,
    #[serde(default = "default_annotation_color")]
    pub color: String,
    #[serde(default = "default_annotation_stroke")]
    pub stroke_width: u32,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default = "default_blur_strength")]
    pub blur_strength: u32,
    /// 入场/出场动画：none | fade | pop | slideUp
    #[serde(default)]
    pub animation: Option<String>,
}

/// 时间轴打点/范围标记（支持点标记 M 与范围标记 Shift+M，兼容 DogSC 范围标记工作流）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineMarker {
    pub id: String,
    pub time_ms: u64,
    /// 可选结束时间（毫秒）；为 Some 且 > time_ms 时表示范围标记
    #[serde(default)]
    pub end_ms: Option<u64>,
    pub label: String,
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
    #[serde(default)]
    pub annotation_track: Vec<AnnotationClip>,
    #[serde(default)]
    pub markers: Vec<TimelineMarker>,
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
    /// whisper-cli.exe（或旧版 main.exe）路径
    pub whisper_cli_path: Option<String>,
    /// 当前选用的本地 Whisper 模型 ID（"small-q5_1" | "large-v3-turbo-q5_0" | "custom"）
    pub active_whisper_model: Option<String>,
    /// 自定义本地 Whisper 模型文件路径
    pub whisper_model_path: Option<String>,
    /// 可选云端语义对齐 / ASR API 配置
    pub cloud_api: CloudApiConfig,
}

/// 可选云端 API 配置（不填写完全不影响离线使用）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudApiConfig {
    /// 提供商："google-cloud-vertex" | "gemini" | "openai"
    pub provider: String,
    /// 鉴权方式："api-key" | "gcloud-adc" | "service-account" | "bearer-token"
    #[serde(default = "default_auth_mode")]
    pub auth_mode: String,
    #[serde(default)]
    pub api_key: String,
    /// Service Account JSON 密钥文件绝对路径（仅保存在本机配置中，绝不上传或写入代码）
    #[serde(default)]
    pub service_account_path: String,
    /// 手动粘贴的临时 OAuth 2.0 Bearer Token（如 ya29...）
    #[serde(default)]
    pub bearer_token: String,
    /// 自定义接口地址（留空使用官方默认地址，兼容 DeepSeek/SiliconFlow 等 OpenAI 格式）
    #[serde(default)]
    pub base_url: String,
    /// 模型名称
    #[serde(default)]
    pub model: String,
    /// Google Cloud 项目 ID（Vertex AI 标准端点使用；Express Mode API Key 可留空）
    #[serde(default)]
    pub gcp_project_id: String,
    /// Google Cloud 区域（如 global / us-central1 / asia-east1）
    #[serde(default = "default_gcp_location")]
    pub gcp_location: String,
    /// 是否启用云端语义对齐增强
    #[serde(default)]
    pub enabled: bool,
}

fn default_auth_mode() -> String {
    "api-key".to_string()
}

fn default_gcp_location() -> String {
    "global".to_string()
}

impl Default for CloudApiConfig {
    fn default() -> Self {
        Self {
            provider: "google-cloud-vertex".to_string(),
            auth_mode: "api-key".to_string(),
            api_key: String::new(),
            service_account_path: String::new(),
            bearer_token: String::new(),
            base_url: String::new(),
            model: "gemini-2.5-flash".to_string(),
            gcp_project_id: String::new(),
            gcp_location: "global".to_string(),
            enabled: false,
        }
    }
}

/// 本机 gcloud ADC 检测结果（仅返回状态与默认项目，绝不返回明文 Token）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GcloudStatus {
    pub cli_available: bool,
    pub adc_token_ready: bool,
    pub default_project: Option<String>,
    pub message: String,
}

/// 听音卡点打点记录条目
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CueEvent {
    /// 触发时的相对时间（毫秒）
    pub time_ms: u64,
    /// PowerPoint 当前页码（1-indexed）
    pub slide_index: u32,
    /// 动作类型："next" | "prev" | "start"
    pub action: String,
}

/// 听音卡点会话状态返回
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CueSessionState {
    pub active: bool,
    pub current_slide: u32,
    pub total_slides: u32,
    pub events: Vec<CueEvent>,
}

/// 内置 Whisper 模型文件状态
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperModelStatus {
    pub id: String,
    pub name: String,
    pub file_name: String,
    pub size_label: String,
    pub description: String,
    pub recommended: bool,
    pub downloaded: bool,
    pub path: Option<String>,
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
    pub whisper_cli_available: bool,
    pub whisper_cli_path: Option<String>,
    pub active_whisper_model: String,
    pub custom_whisper_model_path: Option<String>,
    pub whisper_models: Vec<WhisperModelStatus>,
    pub cloud_api: CloudApiConfig,
    pub available_encoders: Vec<String>,
    pub managed_dir: String,
}

/// 语音识别与翻页对齐请求参数
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeRequest {
    /// 目标音频文件路径
    pub audio_path: String,
    /// 音频在时间轴上的起始偏移（毫秒）
    pub start_offset_ms: u64,
    /// 音频入点裁切（毫秒）
    pub trim_in_ms: u64,
    /// 音频出点裁切（毫秒，0 表示整段）
    pub trim_out_ms: u64,
    /// 识别语言："auto"（中英混合推荐） | "zh" | "en"
    pub language: String,
    /// 音频片段播放倍速（0.25 ~ 4.0，默认 1.0）：字幕与翻页时间需按倍速换算到时间轴
    #[serde(default = "default_speed")]
    pub speed: f32,
    /// 可选任务取消标识（与前端 job_manager 协作）
    #[serde(default)]
    pub job_id: Option<String>,
    /// 指定使用的模型 ID（留空使用当前激活模型）
    pub model_id: Option<String>,
    /// 待对齐的 PPT 页面文本摘要（按主轨道顺序）
    pub slide_texts: Vec<String>,
    /// 是否同时计算 PPT 翻页时长建议
    pub compute_alignment: bool,
    /// 翻页对齐方式："local"（纯本地算法） | "cloud"（云端 API 语义增强）
    pub align_mode: String,
    /// 默认字幕样式参数
    pub subtitle_font_size: u32,
    pub subtitle_color: String,
    pub subtitle_bg_opacity: f32,
}

/// 单页翻页对齐建议
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlideAlignmentResult {
    /// 主轨道下标（0-indexed）
    pub slide_index: usize,
    /// 建议本页起始时间（相对于整段音频起点，毫秒）
    pub start_ms: u64,
    /// 建议本页停留时长（毫秒）
    pub duration_ms: u64,
    /// 匹配置信度（0.0 ~ 1.0）
    pub confidence: f32,
}

/// 语音识别与对齐返回结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeResult {
    pub subtitles: Vec<SubtitleItem>,
    pub alignments: Vec<SlideAlignmentResult>,
    pub used_engine: String,
    pub align_engine: String,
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
    /// 是否同时导出 9:16 竖屏伴随版（*_9x16.mp4，用于视频号/抖音）
    #[serde(default)]
    pub export_vertical_companion: bool,
    /// 批量导出额外画幅预设（支持 "9:16" | "1:1" | "4:5"）
    #[serde(default)]
    pub extra_aspects: Vec<String>,
    /// 伴随画幅适配模式："blur"（毛玻璃填充，默认）| "followPointer"（跟随鼠标智能裁切）| "center"（居中裁切）
    #[serde(default)]
    pub vertical_crop_mode: Option<String>,
    /// 可选任务取消标识（与前端 job_manager 协作）
    #[serde(default)]
    pub job_id: Option<String>,
    /// 可选局部区间试导出起点（毫秒）
    #[serde(default)]
    pub range_start_ms: Option<u64>,
    /// 可选局部区间试导出终点（毫秒）
    #[serde(default)]
    pub range_end_ms: Option<u64>,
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

/// 换脸引擎与硬件加速持久化配置
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceSwapConfig {
    /// 执行后端："auto" | "cuda" | "dml" | "cpu"
    #[serde(default = "default_faceswap_provider")]
    pub execution_provider: String,
    /// 可选 FaceFusion 入口路径（facefusion.py 或可执行文件）
    #[serde(default)]
    pub facefusion_path: Option<String>,
    /// 可选 Python 可执行文件路径（留空自动探测 python / py）
    #[serde(default)]
    pub python_path: Option<String>,
    /// 可选 inswapper_128.onnx 模型路径
    #[serde(default)]
    pub model_path: Option<String>,
    /// 是否在 FaceFusion 模式下启用面部增强（GFPGAN）
    #[serde(default)]
    pub enhance_face: bool,
}

fn default_faceswap_provider() -> String {
    "auto".to_string()
}

impl Default for FaceSwapConfig {
    fn default() -> Self {
        Self {
            execution_provider: default_faceswap_provider(),
            facefusion_path: None,
            python_path: None,
            model_path: None,
            enhance_face: false,
        }
    }
}

/// 本机硬件检测与换脸配置推荐报告
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceSwapHardwareReport {
    pub gpu_name: String,
    pub gpu_vendor: String,
    pub vram_mb: u64,
    pub cpu_cores: usize,
    /// 算力档位："high" | "medium" | "low"
    pub tier: String,
    /// 推荐推理后端："cuda" | "dml" | "cpu"
    pub recommended_provider: String,
    /// 推荐实时模式："vcam" | "avatar"
    pub recommended_realtime_mode: String,
    /// 中文推荐说明
    pub summary_zh: String,
    /// 英文推荐说明
    pub summary_en: String,
    /// 本地环境就绪状态
    pub python_available: bool,
    pub python_path: Option<String>,
    pub onnx_ready: bool,
    pub facefusion_ready: bool,
    pub model_ready: bool,
    pub detected_model_path: Option<String>,
    /// 根据本机显卡生成的推荐 pip 安装命令
    pub recommended_pip_cmd: String,
    pub config: FaceSwapConfig,
}

/// 离线照片换脸任务请求
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineFaceSwapRequest {
    /// 目标人脸照片路径（JPG/PNG/WEBP）
    pub source_face_path: String,
    /// 待替换人脸的原视频路径
    pub target_video_path: String,
    /// 可选覆写推理后端："auto" | "cuda" | "dml" | "cpu"
    #[serde(default)]
    pub execution_provider: Option<String>,
    /// 可选任务取消标识（与 job_manager 协作）
    #[serde(default)]
    pub job_id: Option<String>,
}

/// 静音气口区间（相对于原音频起点，毫秒）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SilenceRegion {
    pub start_ms: u64,
    pub end_ms: u64,
}

/// 单页 PPT 备注配音输入
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlideTtsItem {
    pub clip_id: String,
    pub label: String,
    pub text: String,
}

/// 本地 TTS 运行环境与模型状态
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsEnvStatus {
    pub venv_ready: bool,
    pub edge_tts_ready: bool,
    pub sherpa_ready: bool,
    pub sherpa_model_ready: bool,
    pub sherpa_kokoro_ready: bool,
    pub sherpa_model_name: String,
    pub python_path: Option<String>,
    pub model_dir: String,
}

/// 批量 PPT 备注 TTS 配音请求
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlidesTtsRequest {
    /// "sherpa-onnx" | "edge-tts" | "openai-api" | "windows-sapi"
    pub engine: String,
    /// 例如 "zh-CN-XiaoxiaoNeural" | "0" (Sherpa speaker id) | 自定义克隆音色名
    pub voice: String,
    /// 语速倍率（0.75 ~ 1.5，默认 1.0）
    #[serde(default = "default_speed")]
    pub rate: f32,
    /// 可选离线 Sherpa 模型 ID："melo-zh-en" | "kokoro-multi"
    #[serde(default)]
    pub sherpa_model_id: Option<String>,
    /// 本地语音克隆 / OpenAI 兼容 API 地址（仅 openai-api 引擎使用）
    #[serde(default)]
    pub api_base_url: Option<String>,
    /// 可选 API Key（本地服务通常可留空）
    #[serde(default)]
    pub api_key: Option<String>,
    /// 可选 API 模型名（例如 "tts-1" / "cosyvoice" / "fish-speech"）
    #[serde(default)]
    pub api_model: Option<String>,
    /// 可选任务取消标识
    #[serde(default)]
    pub job_id: Option<String>,
    pub items: Vec<SlideTtsItem>,
}

/// 单句 TTS 试听请求
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsPreviewRequest {
    pub engine: String,
    pub voice: String,
    #[serde(default = "default_speed")]
    pub rate: f32,
    #[serde(default)]
    pub sherpa_model_id: Option<String>,
    #[serde(default)]
    pub api_base_url: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub api_model: Option<String>,
    pub text: String,
}

/// 单页 TTS 合成输出
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlideTtsOutput {
    pub clip_id: String,
    pub asset: Asset,
    pub duration_ms: u64,
}

/// 批量 PPT 备注 TTS 合成结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlidesTtsResult {
    pub outputs: Vec<SlideTtsOutput>,
    pub used_engine: String,
}

/// 工程离线打包结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageBundleResult {
    pub project_file: String,
    pub media_dir: String,
    pub copied_assets: usize,
}

/// 系列视频工程模板摘要
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTemplateSummary {
    pub id: String,
    pub name: String,
    pub aspect_ratio: AspectRatio,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub created_at: String,
    pub has_cover: bool,
    pub overlay_count: usize,
    pub bgm_count: usize,
}

/// 可复用工程模板（保留画幅/封面/Logo水印/BGM/字幕默认风格）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTemplate {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub meta: ProjectMeta,
    pub cover: CoverConfig,
    pub assets: Vec<Asset>,
    pub overlay_track: Vec<OverlayClip>,
    pub bgm_track: Vec<AudioClip>,
    #[serde(default)]
    pub subtitle_font_size: Option<u32>,
    #[serde(default)]
    pub subtitle_color: Option<String>,
    #[serde(default)]
    pub subtitle_bg_opacity: Option<f32>,
}

/// 应用版本更新检查结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub has_update: bool,
    pub release_url: Option<String>,
    pub notes: Option<String>,
    pub message: String,
}

/// 丢失素材重新链接映射（旧绝对路径 → 新定位到的路径）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelinkPair {
    pub old_path: String,
    pub new_path: String,
}

/// 自动保存快照（应用数据目录下的 JSON，用于崩溃恢复）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutosaveSnapshot {
    /// 保存时间（本地时间字符串）
    pub saved_at: String,
    /// 对应工程文件路径（未保存过的新工程为空）
    pub project_path: Option<String>,
    pub project: Project,
}
