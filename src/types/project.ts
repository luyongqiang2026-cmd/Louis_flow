/**
 * LouisFlow 前端统一工程数据模型
 * 与 Rust 后端 src-tauri/src/models.rs 保持字段命名（camelCase）严格一致。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

export type AspectRatio = '16:9' | '4:3' | '3:4' | '9:16' | 'custom';

export interface CanvasStyleConfig {
  backgroundType: 'none' | 'solid' | 'gradient' | 'wallpaper';
  backgroundStart: string;
  backgroundEnd: string;
  backgroundAngle: number;
  /** 可选自定义壁纸图片路径（backgroundType === 'wallpaper' 时生效，空值使用内置模糊极光壁纸） */
  wallpaperPath?: string | null;
  /** 四周留白比例（0 ~ 0.16） */
  padding: number;
  /** 主画面圆角像素（基于 1920 宽按比例缩放） */
  cornerRadius: number;
  shadow: boolean;
  shadowOpacity: number;
  frameStyle: 'none' | 'macos' | 'browser';
  frameTitle?: string | null;
  cursorStyle:
    | 'hidden'
    | 'auto'
    | 'default'
    | 'highlight'
    | 'pointer'
    | 'ibeam'
    | 'crosshair'
    | 'touch';
  /** 光标缩放倍率（0.7 ~ 2.2，默认 1.0） */
  cursorSize?: number;
  /** 光标轨迹平滑系数（0.08 ~ 0.85，默认 0.32） */
  cursorSmoothing?: number;
  clickRipple: boolean;
  /** 暗角强度（0 ~ 1） */
  vignette?: number;
  /** 胶片颗粒强度（0 ~ 1） */
  grain?: number;
  /** 导出时按点击时刻合成鼠标点击音效 */
  clickSfx?: boolean;
  /** 点击音效音色 */
  clickSfxVariant?: 'crisp' | 'soft' | 'mechanical';
  /** 点击音效音量（0 ~ 1） */
  clickSfxVolume?: number;
  /** 导出时按按键提示时刻合成键盘敲击音效 */
  keySfx?: boolean;
  /** 键盘音效音色 */
  keySfxVariant?: 'laptop' | 'mechanical' | 'typewriter' | 'soft';
  /** 键盘音效音量（0 ~ 1） */
  keySfxVolume?: number;
  /** 导出时在局部聚焦放大开始时合成运镜音效 */
  zoomSfx?: boolean;
  /** 运镜音效音色 */
  zoomSfxVariant?: 'whoosh' | 'air';
  /** 运镜音效音量（0 ~ 1） */
  zoomSfxVolume?: number;
  /** 模拟景深（边缘轻虚化强度 0 ~ 1） */
  depthOfField?: number;
  /** 镜头缩放与过渡轻量运动模糊 */
  motionBlur?: boolean;
  /** 2.5D/3D 水平透视倾斜角度（-12 ~ 12 度） */
  tiltX?: number;
  /** 2.5D/3D 垂直透视倾斜角度（-12 ~ 12 度） */
  tiltY?: number;
  /** 3D 平面旋转角度（-15 ~ 15 度） */
  tiltZ?: number;
  /** 3D 透视深度（600 ~ 2000 px，默认 1200） */
  perspectiveDepth?: number;
  /** 3D 屏幕预设 */
  screen3dPreset?: 'none' | 'leftFloat' | 'rightFloat' | 'topShowcase' | 'cinema' | 'breath' | null;
  /** 是否启用光标动态拖尾 */
  cursorTrail?: boolean;
}

export interface ProjectMeta {
  name: string;
  aspectRatio: AspectRatio;
  width: number;
  height: number;
  fps: number;
  createdAt: string;
  updatedAt: string;
  /** 是否在顶部渲染章节进度条 */
  showChapterBar?: boolean;
  /** 可选画布包装与演示外观配置（缺省时不改变旧工程画面与导出） */
  canvasStyle?: CanvasStyleConfig | null;
}

export type TransitionType =
  | 'none'
  | 'fade'
  | 'dissolve'
  | 'wipeLeft'
  | 'wipeRight'
  | 'slideLeft'
  | 'slideRight'
  | 'slideUp'
  | 'slideDown'
  | 'smoothLeft'
  | 'circleOpen'
  | 'pixelize'
  | 'zoomIn'
  | 'whipPan'
  | 'flashWhite'
  | 'glitch';

export type TransitionSfxType = 'none' | 'whoosh' | 'flip' | 'pop';

export interface TransitionConfig {
  type: TransitionType;
  durationMs: number;
  sfx?: TransitionSfxType | null;
}

export interface CoverConfig {
  assetId: string | null;
  introDurationMs: number;
  transition: TransitionConfig;
  embedAsThumbnail: boolean;
}

export type AssetKind = 'image' | 'video' | 'audio' | 'pptDeck';

export interface HtmlCardMeta {
  templateId: string;
  title: string;
  body: string;
  accent: string;
  transparentBg?: boolean;
  customHtml?: string;
  editCode?: boolean;
}

export interface Asset {
  id: string;
  name: string;
  kind: AssetKind;
  path: string;
  durationMs?: number | null;
  width?: number | null;
  height?: number | null;
  waveform?: number[] | null;
  slideIndex?: number | null;
  slideText?: string | null;
  slideNotes?: string | null;
  sourceDeckId?: string | null;
  /** 若由 HTML 素材卡片工坊生成，保留源参数支持二次编辑 */
  htmlMeta?: HtmlCardMeta | null;
}

export type MotionPreset =
  | 'none'
  | 'zoomInSlow'
  | 'zoomOutSlow'
  | 'panLeft'
  | 'panRight'
  | 'panUp'
  | 'panDown';

export interface FocusZoomKeyframe {
  id: string;
  startMs: number;
  endMs: number;
  centerX: number;
  centerY: number;
  zoom: number;
  transitionMs: number;
  bezier?: [number, number, number, number] | null;
}

export interface ClipScreen3d {
  tiltX: number;
  tiltY: number;
  tiltZ: number;
  perspectiveDepth: number;
  preset?: 'none' | 'leftFloat' | 'rightFloat' | 'topShowcase' | 'cinema' | 'breath' | null;
  easing?: 'linear' | 'easeOut' | 'spring' | null;
  bezier?: [number, number, number, number] | null;
}

export interface PointerEventRecord {
  timeMs: number;
  x: number;
  y: number;
  kind: 'move' | 'leftClick' | 'rightClick';
  /** 录制时自动识别的系统光标形态 */
  cursorShape?: 'default' | 'pointer' | 'ibeam' | 'crosshair' | null;
}

export interface KeyHintRecord {
  timeMs: number;
  label: string;
  durationMs?: number;
}

export interface ExportCacheStats {
  cacheDir: string;
  entryCount: number;
  totalBytes: number;
  maxBytes: number;
}

export interface AgentBridgeStatus {
  running: boolean;
  endpoint: string;
  port: number;
  protocol: string;
}

export type SpeedRampPreset = 'none' | 'montage' | 'hero' | 'flash' | 'bullet';

export interface MainClip {
  id: string;
  assetId: string;
  label: string;
  clipType: 'slide' | 'cover' | 'video' | 'animatedSlide';
  durationMs: number;
  trimInMs: number;
  trimOutMs: number;
  transitionOut: TransitionConfig;
  motion: MotionPreset;
  linkedAudioClipId?: string | null;
  notes?: string | null;
  speed?: number;
  zoomKeyframes?: FocusZoomKeyframe[];
  pointerEvents?: PointerEventRecord[];
  keyHints?: KeyHintRecord[];
  /** 可选单片段级 3D 屏幕倾斜覆盖 */
  screen3d?: ClipScreen3d | null;
  /** 可选变速曲线预设 */
  speedRampPreset?: SpeedRampPreset | null;
}

export interface VolumeKeyframe {
  timeMs: number;
  volume: number;
}

export interface AudioClip {
  id: string;
  assetId: string;
  label: string;
  startMs: number;
  trimInMs: number;
  trimOutMs: number;
  volume: number;
  muted: boolean;
  fadeInMs: number;
  fadeOutMs: number;
  loopEnabled: boolean;
  duckingEnabled: boolean;
  speed?: number;
  denoiseEnabled?: boolean;
  normalizeLufs?: number | null;
  /** 音画同步偏移微调（-500 ~ 500 毫秒） */
  syncOffsetMs?: number;
  /** 音量包络线关键帧（时间相对片段起点） */
  volumeKeyframes?: VolumeKeyframe[];
}

export type OverlayShape = 'rect' | 'rounded' | 'circle';

export interface OverlayClip {
  id: string;
  assetId: string;
  label: string;
  startMs: number;
  durationMs: number;
  x: number;
  y: number;
  scale: number;
  opacity: number;
  shape?: OverlayShape;
  borderRadius?: number;
  borderWidth?: number;
  borderColor?: string;
  animation?: 'none' | 'fade' | 'pop' | 'slideUp' | 'slideLeft';
  /** 摄像头/覆盖层音画同步偏移微调（-500 ~ 500 毫秒） */
  syncOffsetMs?: number;
}

export type RecordingMode = 'screen_cam_mic' | 'cam_only' | 'screen_mic';

export interface RecordSessionInfo {
  sessionId: string;
  sessionDir: string;
}

export interface RecordHotkeyStatus {
  pauseRegistered: boolean;
  stopRegistered: boolean;
  pauseShortcut: string;
  stopShortcut: string;
}

export interface FinalizeRecordingRequest {
  sessionId: string;
  mode: RecordingMode;
  fps: number;
  hasScreen: boolean;
  hasCamera: boolean;
  hasMic: boolean;
  cameraShape?: OverlayShape;
}

export interface FinalizeRecordingResult {
  screenAsset?: Asset | null;
  cameraAsset?: Asset | null;
  micAsset?: Asset | null;
  mode: RecordingMode;
  cameraShape: OverlayShape;
  pointerEvents?: PointerEventRecord[];
  keyHints?: KeyHintRecord[];
}

export type SubtitleStylePreset = 'classic' | 'karaoke' | 'pill' | 'neon' | 'outline';

export interface SubtitleItem {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  secondaryText?: string | null;
  fontSize: number;
  color: string;
  backgroundOpacity: number;
  stylePreset?: SubtitleStylePreset | null;
  highlightColor?: string | null;
}

export type AnnotationKind = 'blur' | 'box' | 'arrow' | 'text' | 'spotlight' | 'highlight';

export interface AnnotationClip {
  id: string;
  kind: AnnotationKind;
  label: string;
  startMs: number;
  durationMs: number;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  strokeWidth: number;
  text?: string | null;
  blurStrength: number;
  animation?: 'none' | 'fade' | 'pop' | 'slideUp';
}

export interface TimelineMarker {
  id: string;
  timeMs: number;
  /** 可选结束时间（毫秒），存在且大于 timeMs 时为范围标记 */
  endMs?: number | null;
  label: string;
}

export interface Timeline {
  mainTrack: MainClip[];
  voiceTrack: AudioClip[];
  bgmTrack: AudioClip[];
  overlayTrack: OverlayClip[];
  subtitleTrack: SubtitleItem[];
  annotationTrack?: AnnotationClip[];
  markers?: TimelineMarker[];
}

export interface Project {
  version: string;
  meta: ProjectMeta;
  cover: CoverConfig;
  assets: Asset[];
  timeline: Timeline;
}

export type CloudAuthMode = 'api-key' | 'gcloud-adc' | 'service-account' | 'bearer-token';

export interface CloudApiConfig {
  provider: 'google-cloud-vertex' | 'gemini' | 'openai';
  authMode: CloudAuthMode;
  apiKey: string;
  serviceAccountPath: string;
  bearerToken: string;
  baseUrl: string;
  model: string;
  gcpProjectId: string;
  gcpLocation: string;
  enabled: boolean;
}

export interface GcloudStatus {
  cliAvailable: boolean;
  adcTokenReady: boolean;
  defaultProject?: string | null;
  message: string;
}

export interface CueEvent {
  timeMs: number;
  slideIndex: number;
  action: 'next' | 'prev' | 'start';
}

export interface CueSessionState {
  active: boolean;
  currentSlide: number;
  totalSlides: number;
  events: CueEvent[];
}

export interface WhisperModelStatus {
  id: string;
  name: string;
  fileName: string;
  sizeLabel: string;
  description: string;
  recommended: boolean;
  downloaded: boolean;
  path?: string | null;
}

export interface DepsStatus {
  ffmpegAvailable: boolean;
  ffmpegPath?: string | null;
  ffmpegVersion?: string | null;
  ffprobeAvailable: boolean;
  ffprobePath?: string | null;
  powerpointAvailable: boolean;
  powerpointVersion?: string | null;
  whisperCliAvailable: boolean;
  whisperCliPath?: string | null;
  activeWhisperModel: string;
  customWhisperModelPath?: string | null;
  whisperModels: WhisperModelStatus[];
  cloudApi: CloudApiConfig;
  availableEncoders: string[];
  managedDir: string;
}

export interface TranscribeRequest {
  audioPath: string;
  startOffsetMs: number;
  trimInMs: number;
  trimOutMs: number;
  language: 'auto' | 'zh' | 'en';
  modelId?: string | null;
  slideTexts: string[];
  computeAlignment: boolean;
  alignMode: 'local' | 'cloud';
  subtitleFontSize: number;
  subtitleColor: string;
  subtitleBgOpacity: number;
  /** 音频倍速（默认 1.0） */
  speed?: number;
  /** 可选任务取消标识 */
  jobId?: string | null;
}

export interface SlideAlignmentResult {
  slideIndex: number;
  startMs: number;
  durationMs: number;
  confidence: number;
}

export interface TranscribeResult {
  subtitles: SubtitleItem[];
  alignments: SlideAlignmentResult[];
  usedEngine: string;
  alignEngine: string;
}

export interface ExportRequest {
  project: Project;
  outputPath: string;
  encoder: string;
  quality: number;
  exportVerticalCompanion?: boolean;
  /** 批量导出额外画幅预设（"9:16" | "1:1" | "4:5"） */
  extraAspects?: Array<'9:16' | '1:1' | '4:5'>;
  /** 伴随画幅适配模式 */
  verticalCropMode?: 'blur' | 'followPointer' | 'center';
  /** 可选任务取消标识（供「取消导出」按钮调用 cmd_cancel_job） */
  jobId?: string | null;
  /** 可选局部区间试导出起止毫秒 */
  rangeStartMs?: number | null;
  rangeEndMs?: number | null;
}

export interface ProgressEvent {
  task: string;
  percent: number;
  message: string;
  done: boolean;
}

export interface PptImportResult {
  deckName: string;
  sourcePath: string;
  slideAssets: Asset[];
  usedEngine: string;
}

export type FaceSwapProvider = 'auto' | 'cuda' | 'dml' | 'cpu';

export interface FaceSwapConfig {
  executionProvider: FaceSwapProvider;
  facefusionPath?: string | null;
  pythonPath?: string | null;
  modelPath?: string | null;
  enhanceFace: boolean;
}

export interface FaceSwapHardwareReport {
  gpuName: string;
  gpuVendor: string;
  vramMb: number;
  cpuCores: number;
  tier: 'high' | 'medium' | 'low';
  recommendedProvider: 'cuda' | 'dml' | 'cpu';
  recommendedRealtimeMode: 'vcam' | 'avatar';
  summaryZh: string;
  summaryEn: string;
  pythonAvailable: boolean;
  pythonPath?: string | null;
  onnxReady: boolean;
  facefusionReady: boolean;
  modelReady: boolean;
  detectedModelPath?: string | null;
  recommendedPipCmd: string;
  config: FaceSwapConfig;
}

export interface OfflineFaceSwapRequest {
  sourceFacePath: string;
  targetVideoPath: string;
  executionProvider?: FaceSwapProvider | null;
  jobId?: string | null;
}

export interface SilenceRegion {
  startMs: number;
  endMs: number;
}

export interface SlideTtsItem {
  clipId: string;
  label: string;
  text: string;
}

export type TtsEngineType = 'sherpa-onnx' | 'edge-tts' | 'openai-api' | 'windows-sapi';
export type SherpaModelId = 'melo-zh-en' | 'kokoro-multi';

export interface TtsEnvStatus {
  venvReady: boolean;
  edgeTtsReady: boolean;
  sherpaReady: boolean;
  sherpaModelReady: boolean;
  sherpaKokoroReady: boolean;
  sherpaModelName: string;
  pythonPath?: string | null;
  modelDir: string;
}

export interface SlidesTtsRequest {
  engine: TtsEngineType;
  voice: string;
  rate: number;
  sherpaModelId?: SherpaModelId | null;
  apiBaseUrl?: string | null;
  apiKey?: string | null;
  apiModel?: string | null;
  jobId?: string | null;
  items: SlideTtsItem[];
}

export interface TtsPreviewRequest {
  engine: TtsEngineType;
  voice: string;
  rate: number;
  sherpaModelId?: SherpaModelId | null;
  apiBaseUrl?: string | null;
  apiKey?: string | null;
  apiModel?: string | null;
  text: string;
}

export interface SlideTtsOutput {
  clipId: string;
  asset: Asset;
  durationMs: number;
}

export interface SlidesTtsResult {
  outputs: SlideTtsOutput[];
  usedEngine: string;
}

export interface PackageBundleResult {
  projectFile: string;
  mediaDir: string;
  copiedAssets: number;
}

export interface ProjectTemplateSummary {
  id: string;
  name: string;
  aspectRatio: AspectRatio;
  width: number;
  height: number;
  fps: number;
  createdAt: string;
  hasCover: boolean;
  overlayCount: number;
  bgmCount: number;
}

export interface ProjectTemplate {
  id: string;
  name: string;
  createdAt: string;
  meta: ProjectMeta;
  cover: CoverConfig;
  assets: Asset[];
  overlayTrack: OverlayClip[];
  bgmTrack: AudioClip[];
  subtitleFontSize?: number | null;
  subtitleColor?: string | null;
  subtitleBgOpacity?: number | null;
}

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion?: string | null;
  hasUpdate: boolean;
  releaseUrl?: string | null;
  notes?: string | null;
  message: string;
}

/** 丢失素材重新链接映射（旧路径 → 新定位路径） */
export interface RelinkPair {
  oldPath: string;
  newPath: string;
}

/** 自动保存快照（后端应用数据目录 JSON，用于崩溃恢复） */
export interface AutosaveSnapshot {
  savedAt: string;
  projectPath?: string | null;
  project: Project;
}

/** 选中项类型（驱动右侧属性面板） */
export type Selection =
  | { kind: 'none' }
  | { kind: 'cover' }
  | { kind: 'main'; id: string }
  | { kind: 'overlay'; id: string }
  | { kind: 'annotation'; id: string }
  | { kind: 'voice'; id: string }
  | { kind: 'bgm'; id: string }
  | { kind: 'subtitle'; id: string };

/** 转场类型中文显示名称映射 */
export const TRANSITION_LABELS: Record<TransitionType, string> = {
  none: '无转场',
  fade: '黑场淡入淡出',
  dissolve: '叠化溶解',
  wipeLeft: '向左擦除',
  wipeRight: '向右擦除',
  slideLeft: '向左推移',
  slideRight: '向右推移',
  slideUp: '向上翻页',
  slideDown: '向下翻页',
  smoothLeft: '丝滑推镜',
  circleOpen: '圆形展开',
  pixelize: '像素溶解',
  zoomIn: '缩放切入',
  whipPan: '甩镜横移',
  flashWhite: '闪白过渡',
  glitch: '故障风',
};

/** 运镜预设中文显示名称映射 */
export const MOTION_LABELS: Record<MotionPreset, string> = {
  none: '静止画面',
  zoomInSlow: '缓慢推进',
  zoomOutSlow: '缓慢拉远',
  panLeft: '缓慢左移',
  panRight: '缓慢右移',
  panUp: '向上摇镜',
  panDown: '向下摇镜',
};

/** 本机已安装的官方智能体 CLI 探测结果 */
export interface LocalAgentInfo {
  id: 'agy' | 'claude' | 'codex' | 'opencode' | 'gemini' | string;
  name: string;
  command: string;
  found: boolean;
  resolvedPath?: string | null;
  version?: string | null;
  supportsMcp: boolean;
  noteZh: string;
  noteEn: string;
}

/** 本地 CLI 环境体检结果项（不读取任何账号凭证） */
export interface AgentHealthItem {
  id: string;
  name: string;
  command: string;
  found: boolean;
  resolvedPath?: string | null;
  version?: string | null;
  probeMs: number;
  ok: boolean;
  statusZh: string;
  statusEn: string;
  installCmd: string;
  loginHintZh: string;
  loginHintEn: string;
}

/** 调用本机智能体 CLI 单轮对话请求 */
export interface LocalAgentSendRequest {
  requestId: string;
  agentId: string;
  prompt: string;
  conversationId?: string | null;
  model?: string | null;
  customPath?: string | null;
  projectContext: string;
  skillInstructions?: string | null;
}

/** 本机智能体单轮对话返回结果 */
export interface LocalAgentTurnResult {
  ok: boolean;
  reply: string;
  conversationId?: string | null;
  error?: string | null;
  mcpAttached: boolean;
}

/** 后端推送的流式聊天增量事件 */
export interface AiChatStreamEvent {
  requestId: string;
  delta?: string | null;
  toolName?: string | null;
  conversationId?: string | null;
  done: boolean;
  error?: string | null;
}

/** OpenAI 兼容大模型 API 单轮请求 */
export interface LlmChatRequest {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: Array<Record<string, unknown>>;
  tools?: Array<Record<string, unknown>>;
  temperature?: number;
}

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface LlmChatResponse {
  content: string;
  reasoning?: string | null;
  toolCalls: LlmToolCall[];
  model: string;
}

/** AI 词级时间戳条目（全局编号 0..N，供剪辑与字幕精准引用） */
export interface SpeechWord {
  id: number;
  text: string;
  startMs: number;
  endMs: number;
}

/** AI 静音气口分组（p1, p2...） */
export interface SpeechPauseGroup {
  id: string;
  startMs: number;
  endMs: number;
  durationMs: number;
}

/** AI 口头禅/填充词候选 */
export interface SpeechFillerCandidate {
  wordId: number;
  endWordId?: number | null;
  text: string;
  startMs: number;
  endMs: number;
  reason?: string | null;
}

/** AI 重复重录候选区间 */
export interface SpeechRepeatCandidate {
  firstFrom: number;
  firstTo: number;
  secondFrom: number;
  secondTo: number;
  preview: string;
  kind?: 'repeat' | 'stutter' | 'retake' | null;
}

/** 请求 Rust 后端执行口播声学 + Whisper 词级分析 */
export interface SpeechAnalysisRequest {
  mediaPath: string;
  trimInMs?: number | null;
  trimOutMs?: number | null;
  timelineOffsetMs?: number | null;
  language?: string | null;
  silenceThresholdDb?: number | null;
  minSilenceMs?: number | null;
  runWhisper?: boolean | null;
}

/** Rust 后端返回的口播分析证据包 */
export interface SpeechAnalysisReport {
  analysisId: string;
  mediaPath: string;
  whisperUsed: boolean;
  whisperNote?: string | null;
  words: SpeechWord[];
  pauseGroups: SpeechPauseGroup[];
  fillerCandidates: SpeechFillerCandidate[];
  repeatCandidates: SpeechRepeatCandidate[];
}

/** 按需抽帧请求 */
export interface ExtractFramesRequest {
  mediaPath: string;
  timesMs: number[];
  width?: number | null;
}

/** 抽取的紧凑 JPEG Base64 预览帧 */
export interface ReviewFrame {
  timeMs: number;
  dataUrl: string;
}



/** 自动章节：输入的字幕文本单元 */
export interface ChapterTextUnit {
  startMs: number;
  endMs: number;
  text: string;
}

export interface ChapterRequest {
  units: ChapterTextUnit[];
  totalDurationMs: number;
  targetChapters?: number | null;
  minChapterMs?: number | null;
  maxChapters?: number | null;
}

export interface GeneratedChapter {
  startMs: number;
  endMs: number;
  title: string;
  keywords: string[];
}

export interface ChapterResult {
  chapters: GeneratedChapter[];
  timestampsText: string;
}

/** 智能封面：主轨视频采样源 */
export interface CoverSource {
  mediaPath: string;
  trimInMs: number;
  trimOutMs: number;
  timelineOffsetMs: number;
}

export interface CoverPickRequest {
  sources: CoverSource[];
  candidateCount?: number | null;
  topK?: number | null;
  width?: number | null;
}

export interface CoverCandidate {
  mediaPath: string;
  sourceTimeMs: number;
  timelineMs: number;
  score: number;
  sharpness: number;
  brightness: number;
  contrast: number;
  dataUrl: string;
}

export interface SavedCoverFrame {
  path: string;
  width?: number | null;
  height?: number | null;
}
