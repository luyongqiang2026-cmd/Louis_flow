import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Loader2,
  Sparkles,
  Subtitles,
  X,
} from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { backend, onProgress } from '../lib/tauri';
import { audioClipDuration, formatTimecode, uid } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import type { ProgressEvent } from '../types/project';

/**
 * 智能语音识别（字幕生成）与长音频 PPT 翻页对齐弹窗
 * 基于 whisper.cpp 离线识别中英混合配音，并可同步通过本地双语 DP 算法
 * 或可选云端 API 自动估算每页 PPT 的翻页时间点。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

interface AiAlignModalProps {
  open: boolean;
  onClose: () => void;
  onOpenWhisperSettings: () => void;
}

export function AiAlignModal({
  open,
  onClose,
  onOpenWhisperSettings,
}: AiAlignModalProps) {
  const { bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const depsStatus = useProjectStore((s) => s.depsStatus);
  const applyTranscribeResult = useProjectStore((s) => s.applyTranscribeResult);
  const showToast = useProjectStore((s) => s.showToast);

  const [selectedVoiceClipId, setSelectedVoiceClipId] = useState<string>('');
  const [language, setLanguage] = useState<'auto' | 'zh' | 'en'>('auto');
  const [computeAlignment, setComputeAlignment] = useState(true);
  const [alignMode, setAlignMode] = useState<'local' | 'cloud'>('local');
  const [replaceExisting, setReplaceExisting] = useState(true);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  /** 已点击取消，禁用按钮避免重复请求 */
  const [cancelRequested, setCancelRequested] = useState(false);

  useEffect(() => {
    if (!open) return;
    setProgress(null);
    if (project.timeline.voiceTrack.length > 0) {
      setSelectedVoiceClipId(project.timeline.voiceTrack[0].id);
    }
    // 若用户已经开启云端 API 且凭据完整，默认切到云端对齐
    const c = depsStatus?.cloudApi;
    const ready = Boolean(
      c?.enabled &&
        (c.authMode === 'gcloud-adc' ||
          (c.authMode === 'service-account' && c.serviceAccountPath?.trim()) ||
          (c.authMode === 'bearer-token' && c.bearerToken?.trim()) ||
          (c.authMode === 'api-key' && c.apiKey?.trim()))
    );
    setAlignMode(ready ? 'cloud' : 'local');

    let unlisten: (() => void) | undefined;
    onProgress('asr-progress', (evt) => {
      // percent 为 0 时表示stdout 实时识别文本更新，保留当前进度条百分比不回跳
      setProgress((prev) =>
        evt.percent <= 0 && prev ? { ...prev, message: evt.message } : evt
      );
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [open]);

  if (!open) return null;

  const hasWhisperCli = depsStatus?.whisperCliAvailable ?? false;
  const hasAnyModel =
    (depsStatus?.whisperModels ?? []).some((m) => m.downloaded) ||
    Boolean(depsStatus?.customWhisperModelPath);
  const ffmpegReady = depsStatus?.ffmpegAvailable ?? false;
  const envReady = hasWhisperCli && hasAnyModel && ffmpegReady;

  const voiceClips = project.timeline.voiceTrack;
  const assetMap = new Map(project.assets.map((a) => [a.id, a]));
  const cloudCfg = depsStatus?.cloudApi;
  const cloudReady = Boolean(
    cloudCfg?.enabled &&
      (cloudCfg.authMode === 'gcloud-adc' ||
        (cloudCfg.authMode === 'service-account' && cloudCfg.serviceAccountPath?.trim()) ||
        (cloudCfg.authMode === 'bearer-token' && cloudCfg.bearerToken?.trim()) ||
        (cloudCfg.authMode === 'api-key' && cloudCfg.apiKey?.trim()))
  );

  const handleStart = async () => {
    if (!envReady) {
      onClose();
      onOpenWhisperSettings();
      return;
    }
    const targetClip = voiceClips.find((c) => c.id === selectedVoiceClipId);
    if (!targetClip) {
      showToast('error', bi('请先在时间轴配音轨中导入音频', 'Please import voice audio to the voice track first'));
      return;
    }
    const asset = assetMap.get(targetClip.assetId);
    if (!asset) {
      showToast('error', bi('找不到对应的音频素材文件', 'Audio asset file not found'));
      return;
    }

    const slideTexts = project.timeline.mainTrack.map((c) => {
      const slideAsset = assetMap.get(c.assetId);
      const body = slideAsset?.slideText ?? '';
      const notes = slideAsset?.slideNotes ?? c.notes ?? '';
      return `${body}\n${notes}`.trim() || c.label;
    });

    setRunning(true);
    setCancelRequested(false);
    const jobId = uid('asrjob');
    setActiveJobId(jobId);
    setProgress({ task: 'asr', percent: 3, message: bi('正在初始化识别任务...', 'Initializing transcription...'), done: false });
    try {
      const res = await backend.transcribeAndAlign({
        audioPath: asset.path,
        startOffsetMs: targetClip.startMs,
        trimInMs: targetClip.trimInMs,
        trimOutMs: targetClip.trimOutMs,
        language,
        speed: targetClip.speed ?? 1,
        jobId,
        modelId: depsStatus?.activeWhisperModel ?? null,
        slideTexts,
        computeAlignment: computeAlignment && slideTexts.length > 0,
        alignMode,
        subtitleFontSize: project.meta.aspectRatio === '9:16' ? 40 : 44,
        subtitleColor: '#ffffff',
        subtitleBgOpacity: 0.58,
      });

      applyTranscribeResult(
        res.subtitles,
        computeAlignment ? res.alignments : [],
        replaceExisting
      );

      showToast(
        'success',
        bi(
          `已生成 ${res.subtitles.length} 条字幕${res.alignments.length > 0 ? `并自动重排 ${res.alignments.length} 页 PPT 时长` : ''}`,
          `Generated ${res.subtitles.length} subtitles${res.alignments.length > 0 ? ` and aligned ${res.alignments.length} slides` : ''}`
        )
      );
      onClose();
    } catch (err) {
      if (String(err).includes('取消')) {
        showToast('info', bi('已取消识别任务', 'Transcription cancelled'));
      } else {
        showToast('error', bi(`识别失败：${String(err)}`, `Transcription failed: ${String(err)}`));
      }
    } finally {
      setRunning(false);
      setActiveJobId(null);
    }
  };

  const handleCancel = async () => {
    if (!activeJobId || cancelRequested) return;
    try {
      setCancelRequested(true);
      await backend.cancelJob(activeJobId);
      setProgress((prev) =>
        prev
          ? { ...prev, message: bi('正在取消识别任务...', 'Cancelling transcription...') }
          : prev
      );
    } catch (err) {
      setCancelRequested(false);
      showToast('error', bi(`取消失败：${String(err)}`, `Cancel failed: ${String(err)}`));
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-[#161618] border border-[#2e2e34] rounded-xl shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#252529] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Subtitles className="w-4 h-4 text-zinc-400" />
            <h2 className="text-sm font-semibold text-white">
              {bi('智能字幕识别与 PPT 翻页对齐', 'AI Subtitles & Slide Alignment')}
            </h2>
          </div>
          <button
            onClick={onClose}
            disabled={running}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/10 disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          {!envReady && (
            <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/35 text-[11px] text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                {bi('离线语音识别还需要：', 'Offline speech recognition requires:')}
                {!ffmpegReady && ' FFmpeg'}
                {!hasWhisperCli && bi(' whisper.cpp 运行时', ' whisper.cpp runtime')}
                {!hasAnyModel && bi(' 语音模型（推荐 Large V3 Turbo）', ' Whisper model (Large V3 Turbo recommended)')}
                {bi('。点击下方按钮可直接跳转设置页一键下载。', '. Click below to download in Settings.')}
              </div>
            </div>
          )}

          {/* 选择配音片段 */}
          <div className="space-y-1.5">
            <label className="text-[11px] text-zinc-400 block">
              {bi('选择要识别的配音片段', 'Select Voice Clip')}
            </label>
            {voiceClips.length === 0 ? (
              <div className="p-2.5 rounded-md bg-[#131315] border border-[#252529] text-zinc-500">
                {bi('配音轨道为空，请先导入语音文件后再执行识别。', 'Voice track is empty. Please import audio first.')}
              </div>
            ) : (
              <select
                value={selectedVoiceClipId}
                disabled={running}
                onChange={(e) => setSelectedVoiceClipId(e.target.value)}
                className="w-full bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-2 outline-none"
              >
                {voiceClips.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label} ({formatTimecode(audioClipDuration(c))}, {bi('起点', 'Start')} {formatTimecode(c.startMs)})
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* 识别语言 */}
          <div className="space-y-1.5">
            <label className="text-[11px] text-zinc-400 block">{bi('识别语言', 'Language')}</label>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { key: 'auto' as const, label: bi('中英混合（推荐）', 'Auto / Mixed') },
                { key: 'zh' as const, label: bi('纯中文', 'Chinese') },
                { key: 'en' as const, label: bi('纯英文', 'English') },
              ].map((item) => (
                <button
                  key={item.key}
                  disabled={running}
                  onClick={() => setLanguage(item.key)}
                  className={`py-1.5 rounded-md border text-[11px] transition ${
                    language === item.key
                      ? 'bg-[#2a2a30] border-zinc-500 text-zinc-100'
                      : 'bg-[#111113] border-[#2e2e34] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* 翻页对齐选项 */}
          <div className="p-3 rounded-lg bg-[#131315] border border-[#252529] space-y-2.5">
            <label className="flex items-center gap-2 text-zinc-100 cursor-pointer">
              <input
                type="checkbox"
                checked={computeAlignment}
                disabled={running}
                onChange={(e) => setComputeAlignment(e.target.checked)}
                className="rounded accent-zinc-200"
              />
              <span>{bi('识别完成后自动对照 PPT 文字重排每页翻页时长', 'Auto-align slide durations using PPT text after transcription')}</span>
            </label>

            {computeAlignment && (
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  disabled={running}
                  onClick={() => setAlignMode('local')}
                  className={`py-1.5 px-2 rounded-md border text-[11px] transition ${
                    alignMode === 'local'
                      ? 'bg-[#2a2a30] border-zinc-500 text-zinc-100'
                      : 'bg-[#111113] border-[#2e2e34] text-zinc-400'
                  }`}
                >
                  {bi('本地双语 DP 算法（离线）', 'Local Bilingual DP (Offline)')}
                </button>
                <button
                  disabled={running || !cloudReady}
                  onClick={() => setAlignMode('cloud')}
                  title={cloudReady ? bi('使用已配置的云端 API 做语义对齐', 'Use configured Cloud API for semantic alignment') : bi('请先在设置页配置云端 API Key', 'Configure Cloud API in Settings first')}
                  className={`py-1.5 px-2 rounded-md border text-[11px] transition disabled:opacity-40 ${
                    alignMode === 'cloud'
                      ? 'bg-indigo-500/20 border-indigo-500/50 text-indigo-200'
                      : 'bg-[#111113] border-[#2e2e34] text-zinc-400'
                  }`}
                >
                  {bi('云端语义 API', 'Cloud Semantic API')} ({cloudReady ? bi('已就绪', 'Ready') : bi('未配置', 'Not Configured')})
                </button>
              </div>
            )}

            <label className="flex items-center gap-2 text-[11px] text-zinc-400 cursor-pointer">
              <input
                type="checkbox"
                checked={replaceExisting}
                disabled={running}
                onChange={(e) => setReplaceExisting(e.target.checked)}
                className="rounded accent-zinc-200"
              />
              <span>{bi('替换现有字幕轨道（取消勾选则追加合并）', 'Replace existing subtitle track (uncheck to append)')}</span>
            </label>
          </div>

          {progress && (
            <div className="space-y-1">
              <div className="flex justify-between text-[11px] text-zinc-300">
                <span className="truncate">{progress.message}</span>
                <span className="tabular-nums">{progress.percent.toFixed(0)}%</span>
              </div>
              <div className="h-2 rounded-full bg-[#26262b] overflow-hidden">
                <div
                  style={{ width: `${Math.min(100, progress.percent)}%` }}
                  className="h-full bg-gradient-to-r from-teal-400 to-violet-500 transition-all"
                />
              </div>
            </div>
          )}

          {running && (
            <button
              onClick={handleCancel}
              disabled={cancelRequested}
              className="w-full py-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-50 border border-rose-500/35 text-rose-200 text-xs font-medium flex items-center justify-center gap-1.5 transition"
            >
              <X className="w-3.5 h-3.5" />
              <span>
                {cancelRequested
                  ? bi('正在取消...', 'Cancelling...')
                  : bi('取消识别', 'Cancel Transcription')}
              </span>
            </button>
          )}

          <button
            onClick={handleStart}
            disabled={running || (envReady && voiceClips.length === 0)}
            className="w-full py-2.5 rounded-lg bg-gradient-to-r from-teal-500 to-violet-500 hover:from-teal-400 hover:to-violet-400 disabled:opacity-50 text-white font-medium flex items-center justify-center gap-2 transition"
          >
            {running ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            <span>
              {running
                ? bi('正在离线识别与对齐...', 'Transcribing & Aligning...')
                : !envReady
                  ? bi('前往配置 Whisper 与模型', 'Configure Whisper & Models')
                  : bi('开始生成字幕与翻页对齐', 'Start Transcription & Alignment')}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
