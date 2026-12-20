/**
 * LouisFlow 前端统一工程数据模型
 * 与 Rust 后端 src-tauri/src/models.rs 保持字段命名（camelCase）严格一致。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

export type AspectRatio = '16:9' | '4:3' | '3:4' | '9:16' | 'custom';

export interface ProjectMeta {
  name: string;
  aspectRatio: AspectRatio;
  width: number;
  height: number;
  fps: number;
  createdAt: string;
  updatedAt: string;
}

export type TransitionType =
  | 'none'
  | 'fade'
  | 'dissolve'
  | 'wipeLeft'
  | 'wipeRight'
  | 'slideLeft'
  | 'zoomIn';

export interface TransitionConfig {
  type: TransitionType;
  durationMs: number;
}

export interface CoverConfig {
  assetId: string | null;
  introDurationMs: number;
  transition: TransitionConfig;
  embedAsThumbnail: boolean;
}

export type AssetKind = 'image' | 'video' | 'audio' | 'pptDeck';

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
}

export type MotionPreset =
  | 'none'
  | 'zoomInSlow'
  | 'zoomOutSlow'
  | 'panLeft'
  | 'panRight';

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
}

export type RecordingMode = 'screen_cam_mic' | 'cam_only' | 'screen_mic';

export interface RecordSessionInfo {
  sessionId: string;
  sessionDir: string;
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
}

export interface SubtitleItem {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  fontSize: number;
  color: string;
  backgroundOpacity: number;
}

export interface Timeline {
  mainTrack: MainClip[];
  voiceTrack: AudioClip[];
  bgmTrack: AudioClip[];
  overlayTrack: OverlayClip[];
  subtitleTrack: SubtitleItem[];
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
}

/** 选中项类型（驱动右侧属性面板） */
export type Selection =
  | { kind: 'none' }
  | { kind: 'cover' }
  | { kind: 'main'; id: string }
  | { kind: 'overlay'; id: string }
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
  zoomIn: '缩放切入',
};

/** 运镜预设中文显示名称映射 */
export const MOTION_LABELS: Record<MotionPreset, string> = {
  none: '静止画面',
  zoomInSlow: '缓慢推进',
  zoomOutSlow: '缓慢拉远',
  panLeft: '缓慢左移',
  panRight: '缓慢右移',
};
