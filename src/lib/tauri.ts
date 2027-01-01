import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';

import type {
  AgentBridgeStatus,
  AgentHealthItem,
  AiChatStreamEvent,
  AppUpdateInfo,
  Asset,
  AutosaveSnapshot,
  CloudApiConfig,
  CueSessionState,
  DepsStatus,
  ExportCacheStats,
  ExportRequest,
  ExtractFramesRequest,
  FaceSwapConfig,
  FaceSwapHardwareReport,
  FinalizeRecordingRequest,
  FinalizeRecordingResult,
  GcloudStatus,
  LlmChatRequest,
  LlmChatResponse,
  LocalAgentInfo,
  LocalAgentSendRequest,
  LocalAgentTurnResult,
  OfflineFaceSwapRequest,
  PackageBundleResult,
  PptImportResult,
  ProgressEvent,
  Project,
  ProjectTemplate,
  ProjectTemplateSummary,
  RecordHotkeyStatus,
  RecordSessionInfo,
  RelinkPair,
  ReviewFrame,
  ChapterRequest,
  ChapterResult,
  CoverPickRequest,
  CoverCandidate,
  SavedCoverFrame,
  SilenceRegion,
  SlidesTtsRequest,
  SlidesTtsResult,
  SpeechAnalysisReport,
  SpeechAnalysisRequest,
  SubtitleItem,
  TranscribeRequest,
  TranscribeResult,
  TtsEnvStatus,
  TtsPreviewRequest,
} from '../types/project';

/**
 * Tauri 桌面端 IPC 通信封装层
 * 统一处理文件路径转换、系统对话框调用与 Rust 后端命令调用。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

/** 判断当前是否运行在 Tauri 桌面容器内 */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * 将本地绝对文件路径转换为 WebView 可安全加载的资产 URL
 *
 * @param filePath 磁盘绝对路径
 */
export function toMediaUrl(filePath: string): string {
  if (!filePath) return '';
  if (!isTauriRuntime()) return filePath;
  return convertFileSrc(filePath);
}

/** 选择 PPT / PPTX / PDF 文件 */
export async function pickPresentationFile(): Promise<string | null> {
  const result = await open({
    title: '选择 PPT 或 PDF 演示文稿',
    multiple: false,
    filters: [
      { name: '演示文稿 (PPTX/PPT/PDF)', extensions: ['pptx', 'ppt', 'ppsx', 'pdf'] },
    ],
  });
  return typeof result === 'string' ? result : null;
}

/** 选择一张或多张图片文件（封面、幻灯片或 Logo 水印） */
export async function pickImageFiles(multiple = true): Promise<string[]> {
  const result = await open({
    title: multiple ? '选择图片素材' : '选择封面图片',
    multiple,
    filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
  });
  if (!result) return [];
  return Array.isArray(result) ? result : [result];
}

/** 选择一个或多个外部视频文件（插入主轨道或画中画覆盖轨） */
export async function pickVideoFiles(multiple = true): Promise<string[]> {
  const result = await open({
    title: '选择外部视频文件',
    multiple,
    filters: [{ name: '视频文件', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi'] }],
  });
  if (!result) return [];
  return Array.isArray(result) ? result : [result];
}

/** 选择一个或多个音频文件（配音或 BGM） */
export async function pickAudioFiles(multiple = true): Promise<string[]> {
  const result = await open({
    title: multiple ? '选择音频配音文件' : '选择音频文件',
    multiple,
    filters: [
      { name: '音频文件', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'] },
    ],
  });
  if (!result) return [];
  return Array.isArray(result) ? result : [result];
}

/** 选择 ffmpeg / whisper-cli 等可执行文件（兼容 Windows .exe 与 macOS/Linux 无后缀二进制） */
export async function pickExecutableFile(title = '选择 FFmpeg 可执行文件'): Promise<string | null> {
  const isWin = typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent);
  const result = await open({
    title,
    multiple: false,
    ...(isWin ? { filters: [{ name: '可执行文件', extensions: ['exe'] }] } : {}),
  });
  return typeof result === 'string' ? result : null;
}

/** 选择换脸模型 / 脚本 / 可执行文件 */
export async function pickCustomFile(
  title: string,
  filterName: string,
  extensions: string[]
): Promise<string | null> {
  const result = await open({
    title,
    multiple: false,
    filters: [{ name: filterName, extensions }],
  });
  return typeof result === 'string' ? result : null;
}

/** 选择自定义 Whisper 模型文件（.bin） */
export async function pickWhisperModelFile(): Promise<string | null> {
  const result = await open({
    title: '选择本地 Whisper 模型文件 (.bin)',
    multiple: false,
    filters: [{ name: 'GGML Whisper 模型 (*.bin)', extensions: ['bin'] }],
  });
  return typeof result === 'string' ? result : null;
}

/** 选择打开 .lflow 工程文件 */
export async function pickProjectOpenPath(): Promise<string | null> {
  const result = await open({
    title: '打开 LouisFlow 工程',
    multiple: false,
    filters: [{ name: 'LouisFlow 工程 (*.lflow)', extensions: ['lflow', 'json'] }],
  });
  return typeof result === 'string' ? result : null;
}

/** 选择保存 .lflow 工程文件路径 */
export async function pickProjectSavePath(defaultName: string): Promise<string | null> {
  const result = await save({
    title: '保存 LouisFlow 工程',
    defaultPath: `${defaultName}.lflow`,
    filters: [{ name: 'LouisFlow 工程 (*.lflow)', extensions: ['lflow'] }],
  });
  return typeof result === 'string' ? result : null;
}

/** 选择导出 MP4 视频路径 */
export async function pickExportVideoPath(defaultName: string): Promise<string | null> {
  const result = await save({
    title: '导出 MP4 视频',
    defaultPath: `${defaultName}.mp4`,
    filters: [{ name: 'MP4 视频 (*.mp4)', extensions: ['mp4'] }],
  });
  return typeof result === 'string' ? result : null;
}

/** 选择导出独立封面 PNG 路径 */
export async function pickImageSavePath(defaultName: string): Promise<string | null> {
  const result = await save({
    title: '导出封面 PNG 图片',
    defaultPath: `${defaultName}.png`,
    filters: [{ name: 'PNG 图片 (*.png)', extensions: ['png'] }],
  });
  return typeof result === 'string' ? result : null;
}

/** 选择本机 Google Cloud Service Account JSON 密钥文件 */
export async function pickServiceAccountJsonFile(): Promise<string | null> {
  const result = await open({
    title: '选择 Google Cloud Service Account JSON 密钥文件',
    multiple: false,
    filters: [{ name: 'JSON 密钥文件 (*.json)', extensions: ['json'] }],
  });
  return typeof result === 'string' ? result : null;
}

/** 选择导入外部 SRT 字幕文件 */
export async function pickSrtOpenPath(): Promise<string | null> {
  const result = await open({
    title: '导入 SRT 字幕文件',
    multiple: false,
    filters: [{ name: 'SRT 字幕 (*.srt)', extensions: ['srt'] }],
  });
  return typeof result === 'string' ? result : null;
}

/** 选择导出 SRT 字幕路径 */
export async function pickSrtSavePath(defaultName: string): Promise<string | null> {
  const result = await save({
    title: '导出 SRT 字幕文件',
    defaultPath: `${defaultName}.srt`,
    filters: [{ name: 'SRT 字幕 (*.srt)', extensions: ['srt'] }],
  });
  return typeof result === 'string' ? result : null;
}

/** 选择离线工程打包目标文件夹 */
export async function pickBundleTargetDir(): Promise<string | null> {
  const result = await open({
    title: '选择工程与素材离线打包目录',
    directory: true,
    multiple: false,
  });
  return typeof result === 'string' ? result : null;
}

/** 选择一个目录（用于丢失素材批量重新定位等场景） */
export async function pickDirectory(title: string): Promise<string | null> {
  const result = await open({
    title,
    directory: true,
    multiple: false,
  });
  return typeof result === 'string' ? result : null;
}

/** 后端 IPC 命令封装 */
export const backend = {
  checkDeps: () => invoke<DepsStatus>('cmd_check_deps'),
  downloadFfmpeg: () => invoke<DepsStatus>('cmd_download_ffmpeg'),
  setFfmpegPath: (path: string) => invoke<DepsStatus>('cmd_set_ffmpeg_path', { path }),
  downloadWhisperCli: () => invoke<DepsStatus>('cmd_download_whisper_cli'),
  setWhisperCliPath: (path: string) => invoke<DepsStatus>('cmd_set_whisper_cli_path', { path }),
  downloadWhisperModel: (modelId: string, mirror: 'auto' | 'hf-mirror' | 'huggingface' = 'auto') =>
    invoke<DepsStatus>('cmd_download_whisper_model', { modelId, mirror }),
  openModelsDir: () => invoke<string>('cmd_open_models_dir'),
  setActiveWhisperModel: (modelId: string, customPath?: string | null) =>
    invoke<DepsStatus>('cmd_set_active_whisper_model', {
      modelId,
      customPath: customPath ?? null,
    }),
  saveCloudApiConfig: (cloudApi: CloudApiConfig) =>
    invoke<DepsStatus>('cmd_save_cloud_api_config', { cloudApi }),
  checkGcloud: () => invoke<GcloudStatus>('cmd_check_gcloud'),
  testCloudApi: (cloudApi: CloudApiConfig) =>
    invoke<string>('cmd_test_cloud_api', { cloudApi }),
  transcribeAndAlign: (request: TranscribeRequest) =>
    invoke<TranscribeResult>('cmd_transcribe_and_align', { request }),
  importPpt: (sourcePath: string, targetWidth: number, targetHeight: number) =>
    invoke<PptImportResult>('cmd_import_ppt', { sourcePath, targetWidth, targetHeight }),
  importAnimatedPpt: (sourcePath: string, targetHeight: number, fps: number) =>
    invoke<PptImportResult>('cmd_import_animated_ppt', { sourcePath, targetHeight, fps }),
  startCueSession: (pptPath: string) =>
    invoke<CueSessionState>('cmd_start_cue_session', { pptPath }),
  cueAction: (action: 'next' | 'prev', clientTimeMs: number) =>
    invoke<CueSessionState>('cmd_cue_action', { action, clientTimeMs }),
  finishCueSession: () => invoke<CueSessionState>('cmd_finish_cue_session'),
  importImages: (paths: string[]) => invoke<Asset[]>('cmd_import_images', { paths }),
  importVideos: (paths: string[]) => invoke<Asset[]>('cmd_import_videos', { paths }),
  importAudio: (paths: string[]) => invoke<Asset[]>('cmd_import_audio', { paths }),
  importImageDataUrl: (dataUrl: string, label?: string | null) =>
    invoke<Asset>('cmd_import_image_data_url', { dataUrl, label: label ?? null }),
  saveDataUrlFile: (dataUrl: string, targetPath: string) =>
    invoke<string>('cmd_save_data_url_file', { dataUrl, targetPath }),
  encodePngFramesToMp4: (frames: string[], fps: number, label?: string | null) =>
    invoke<Asset>('cmd_encode_png_frames_to_mp4', { frames, fps, label: label ?? null }),
  listBuiltinVideos: () => invoke<Asset[]>('cmd_list_builtin_videos'),
  addBuiltinVideos: (paths: string[]) => invoke<Asset[]>('cmd_add_builtin_videos', { paths }),
  generateSfxAsset: (
    sfxKind:
      | 'whoosh'
      | 'flip'
      | 'ding'
      | 'pop'
      | 'intro_tech'
      | 'intro_warm'
      | 'intro_cinematic'
      | 'intro_minimal'
      | 'outro_resolve'
      | 'outro_upbeat'
  ) =>
    invoke<Asset>('cmd_generate_sfx_asset', { sfxKind }),
  saveProject: (project: Project, path: string) =>
    invoke<string>('cmd_save_project', { project, path }),
  loadProject: (path: string) => invoke<Project>('cmd_load_project', { path }),
  recordStartSession: () => invoke<RecordSessionInfo>('cmd_record_start_session'),
  recordAppendChunk: (sessionId: string, stream: 'screen' | 'cam' | 'mic', data: Uint8Array) =>
    invoke<number>('cmd_record_append_chunk', { sessionId, stream, data }),
  recordDiscardSession: (sessionId: string) =>
    invoke<void>('cmd_record_discard_session', { sessionId }),
  recordFinalize: (request: FinalizeRecordingRequest) =>
    invoke<FinalizeRecordingResult>('cmd_record_finalize', { request }),
  recordSetHotkeys: (enabled: boolean) =>
    invoke<RecordHotkeyStatus>('cmd_record_set_hotkeys', { enabled }),
  recordPointerControl: (sessionId: string, start: boolean) =>
    invoke<boolean>('cmd_record_pointer_control', { sessionId, start }),
  recordKeyHintsControl: (sessionId: string, start: boolean) =>
    invoke<boolean>('cmd_record_key_hints_control', { sessionId, start }),
  getExportCacheStats: () =>
    invoke<ExportCacheStats>('cmd_get_export_cache_stats'),
  clearExportCache: () =>
    invoke<number>('cmd_clear_export_cache'),
  prerenderHeavySegments: (project: Project) =>
    invoke<{ totalHeavy: number; cacheHits: number; newlyRendered: number }>(
      'cmd_prerender_heavy_segments',
      { project }
    ),
  getPrerenderReadiness: (project: Project) =>
    invoke<{ totalHeavy: number; cacheHits: number; newlyRendered: number }>(
      'cmd_get_prerender_readiness',
      { project }
    ),
  cancelPrerender: () => invoke<void>('cmd_cancel_prerender'),
  getCaptureWarning: () => invoke<string | null>('cmd_get_capture_warning'),
  getAgentBridgeStatus: () =>
    invoke<AgentBridgeStatus>('cmd_agent_bridge_status'),
  toggleAgentBridge: (enabled: boolean, port?: number) =>
    invoke<AgentBridgeStatus>('cmd_agent_bridge_toggle', { enabled, port }),
  replyAgentCommand: (requestId: string, result: unknown) =>
    invoke<boolean>('cmd_agent_bridge_reply', { requestId, result }),
  detectLocalAgents: () => invoke<LocalAgentInfo[]>('cmd_detect_local_agents'),
  checkAgentHealth: () => invoke<AgentHealthItem[]>('cmd_agent_health_check'),
  sendLocalAgentTurn: (request: LocalAgentSendRequest) =>
    invoke<LocalAgentTurnResult>('cmd_ai_local_agent_send', { request }),
  cancelLocalAgentTurn: (requestId: string) =>
    invoke<boolean>('cmd_ai_local_agent_cancel', { requestId }),
  sendLlmApiChat: (request: LlmChatRequest) =>
    invoke<LlmChatResponse>('cmd_ai_llm_chat', { request }),
  analyzeTimelineSpeech: (request: SpeechAnalysisRequest) =>
    invoke<SpeechAnalysisReport>('cmd_ai_analyze_timeline_speech', { request }),
  extractReviewFrames: (request: ExtractFramesRequest) =>
    invoke<ReviewFrame[]>('cmd_ai_extract_review_frames', { request }),
  generateChapters: (request: ChapterRequest) =>
    invoke<ChapterResult>('cmd_ai_generate_chapters', { request }),
  pickCoverFrames: (request: CoverPickRequest) =>
    invoke<CoverCandidate[]>('cmd_ai_pick_cover_frames', { request }),
  saveCoverFrame: (mediaPath: string, timeMs: number) =>
    invoke<SavedCoverFrame>('cmd_ai_save_cover_frame', { request: { mediaPath, timeMs } }),
  exportBuiltinSkills: () => invoke<string>('cmd_ai_export_builtin_skills'),
  detectFaceSwapHardware: () =>
    invoke<FaceSwapHardwareReport>('cmd_detect_faceswap_hardware'),
  getFaceSwapConfig: () => invoke<FaceSwapConfig>('cmd_get_faceswap_config'),
  saveFaceSwapConfig: (config: FaceSwapConfig) =>
    invoke<FaceSwapConfig>('cmd_save_faceswap_config', { config }),
  runOfflineFaceSwap: (request: OfflineFaceSwapRequest) =>
    invoke<Asset>('cmd_run_offline_face_swap', { request }),
  installOfflineFaceSwapEnv: (mirror: 'auto' | 'hf-mirror' | 'huggingface' = 'auto') =>
    invoke<FaceSwapHardwareReport>('cmd_install_offline_faceswap_env', { mirror }),
  detectAudioSilences: (
    path: string,
    thresholdDb = -34,
    minDurationMs = 450,
    paddingMs = 80
  ) =>
    invoke<SilenceRegion[]>('cmd_detect_audio_silences', {
      path,
      thresholdDb,
      minDurationMs,
      paddingMs,
    }),
  importSrt: (path: string) => invoke<SubtitleItem[]>('cmd_import_srt', { path }),
  exportSrt: (path: string, subtitles: SubtitleItem[]) =>
    invoke<string>('cmd_export_srt', { path, subtitles }),
  packageProjectBundle: (project: Project, targetDir: string) =>
    invoke<PackageBundleResult>('cmd_package_project_bundle', { project, targetDir }),
  scanMissingAssets: (paths: string[]) =>
    invoke<string[]>('cmd_scan_missing_assets', { paths }),
  relinkMissingAssets: (missing: string[], searchDir: string) =>
    invoke<RelinkPair[]>('cmd_relink_missing_assets', { missing, searchDir }),
  revealPath: (path: string) => invoke<string>('cmd_reveal_path', { path }),
  saveAutosave: (project: Project, projectPath: string | null) =>
    invoke<string>('cmd_save_autosave', { project, projectPath }),
  loadAutosave: () => invoke<AutosaveSnapshot | null>('cmd_load_autosave'),
  clearAutosave: () => invoke<void>('cmd_clear_autosave'),
  checkTtsEnv: () => invoke<TtsEnvStatus>('cmd_check_tts_env'),
  installTtsRuntime: (
    target: 'sherpa' | 'sherpa-kokoro' | 'edge' | 'all',
    mirror = '',
    jobId?: string | null
  ) => invoke<TtsEnvStatus>('cmd_install_tts_runtime', { target, mirror, jobId: jobId ?? null }),
  previewTtsLine: (request: TtsPreviewRequest) =>
    invoke<string>('cmd_preview_tts_line', { request }),
  synthesizeSlidesTts: (request: SlidesTtsRequest) =>
    invoke<SlidesTtsResult>('cmd_synthesize_slides_tts', { request }),
  saveProjectTemplate: (name: string, project: Project) =>
    invoke<ProjectTemplateSummary>('cmd_save_project_template', { name, project }),
  listProjectTemplates: () => invoke<ProjectTemplateSummary[]>('cmd_list_project_templates'),
  loadProjectTemplate: (id: string) =>
    invoke<ProjectTemplate>('cmd_load_project_template', { id }),
  deleteProjectTemplate: (id: string) => invoke<void>('cmd_delete_project_template', { id }),
  checkAppUpdate: (repo?: string | null) =>
    invoke<AppUpdateInfo>('cmd_check_app_update', { repo: repo ?? null }),
  exportVideo: (request: ExportRequest) =>
    invoke<string>('cmd_export_video', { request }),
  cancelJob: (jobId: string) => invoke<boolean>('cmd_cancel_job', { jobId }),
};

/** 监听后端进度事件 */
export async function onProgress(
  eventName:
    | 'deps-progress'
    | 'import-progress'
    | 'export-progress'
    | 'asr-progress'
    | 'record-progress'
    | 'faceswap-progress'
    | 'tts-progress'
    | 'tts-install-progress',
  handler: (payload: ProgressEvent) => void
): Promise<UnlistenFn> {
  return listen<ProgressEvent>(eventName, (event) => handler(event.payload));
}

/** 监听后端触发的录制全局快捷键事件（最小化时也可响应） */
export async function onRecordHotkey(
  handler: (action: 'toggle-pause' | 'stop') => void
): Promise<UnlistenFn> {
  return listen<string>('record-hotkey', (event) => {
    if (event.payload === 'toggle-pause' || event.payload === 'stop') {
      handler(event.payload);
    }
  });
}

/** 监听本地智能体 CLI 的实时流式对话事件 */
export async function onAiChatStream(
  handler: (payload: AiChatStreamEvent) => void
): Promise<UnlistenFn> {
  return listen<AiChatStreamEvent>('ai-chat-stream', (event) => handler(event.payload));
}

