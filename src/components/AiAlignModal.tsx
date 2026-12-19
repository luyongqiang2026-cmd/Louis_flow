import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Loader2,
  Sparkles,
  Subtitles,
  X,
} from 'lucide-react';

import { backend, onProgress } from '../lib/tauri';
import { audioClipDuration, formatTimecode } from '../lib/time';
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
      showToast('error', '请先在时间轴配音轨中导入音频');
      return;
    }
    const asset = assetMap.get(targetClip.assetId);
    if (!asset) {
      showToast('error', '找不到对应的音频素材文件');
      return;
    }

    const slideTexts = project.timeline.mainTrack.map((c) => {
      const slideAsset = assetMap.get(c.assetId);
      const body = slideAsset?.slideText ?? '';
      const notes = slideAsset?.slideNotes ?? c.notes ?? '';
      return `${body}\n${notes}`.trim() || c.label;
    });

    setRunning(true);
    setProgress({ task: 'asr', percent: 3, message: '正在初始化识别任务...', done: false });
    try {
      const res = await backend.transcribeAndAlign({
        audioPath: asset.path,
        startOffsetMs: targetClip.startMs,
        trimInMs: targetClip.trimInMs,
        trimOutMs: targetClip.trimOutMs,
        language,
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
        `已生成 ${res.subtitles.length} 条字幕${
          res.alignments.length > 0 ? `并自动重排 ${res.alignments.length} 页 PPT 时长` : ''
        }`
      );
      onClose();
    } catch (err) {
      showToast('error', `识别失败：${String(err)}`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-[#161922] border border-[#2a3140] rounded-xl shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#252a35] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Subtitles className="w-4 h-4 text-teal-400" />
            <h2 className="text-sm font-semibold text-white">
              智能字幕识别与 PPT 翻页对齐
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
                离线语音识别还需要：
                {!ffmpegReady && ' FFmpeg'}
                {!hasWhisperCli && ' whisper.cpp 运行时'}
                {!hasAnyModel && ' 语音模型（推荐 Large V3 Turbo）'}。
                点击下方按钮可直接跳转设置页一键下载。
              </div>
            </div>
          )}

          {/* 选择配音片段 */}
          <div className="space-y-1.5">
            <label className="text-[11px] text-zinc-400 block">选择要识别的配音片段</label>
            {voiceClips.length === 0 ? (
              <div className="p-2.5 rounded-md bg-[#11131a] border border-[#252a35] text-zinc-500">
                配音轨道为空，请先导入语音文件后再执行识别。
              </div>
            ) : (
              <select
                value={selectedVoiceClipId}
                disabled={running}
                onChange={(e) => setSelectedVoiceClipId(e.target.value)}
                className="w-full bg-[#0e1014] border border-[#2a303d] rounded-md px-2.5 py-2 outline-none"
              >
                {voiceClips.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}（{formatTimecode(audioClipDuration(c))}，起点 {formatTimecode(c.startMs)}）
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* 识别语言 */}
          <div className="space-y-1.5">
            <label className="text-[11px] text-zinc-400 block">识别语言</label>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { key: 'auto' as const, label: '中英混合（推荐）' },
                { key: 'zh' as const, label: '纯中文' },
                { key: 'en' as const, label: '纯英文' },
              ].map((item) => (
                <button
                  key={item.key}
                  disabled={running}
                  onClick={() => setLanguage(item.key)}
                  className={`py-1.5 rounded-md border text-[11px] transition ${
                    language === item.key
                      ? 'bg-teal-500/20 border-teal-500/50 text-teal-200'
                      : 'bg-[#0e1014] border-[#2a303d] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* 翻页对齐选项 */}
          <div className="p-3 rounded-lg bg-[#11131a] border border-[#252a35] space-y-2.5">
            <label className="flex items-center gap-2 text-zinc-100 cursor-pointer">
              <input
                type="checkbox"
                checked={computeAlignment}
                disabled={running}
                onChange={(e) => setComputeAlignment(e.target.checked)}
                className="rounded accent-violet-500"
              />
              <span>识别完成后自动对照 PPT 文字重排每页翻页时长</span>
            </label>

            {computeAlignment && (
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  disabled={running}
                  onClick={() => setAlignMode('local')}
                  className={`py-1.5 px-2 rounded-md border text-[11px] transition ${
                    alignMode === 'local'
                      ? 'bg-violet-500/20 border-violet-500/50 text-violet-200'
                      : 'bg-[#0e1014] border-[#2a303d] text-zinc-400'
                  }`}
                >
                  本地双语 DP 算法（离线）
                </button>
                <button
                  disabled={running || !cloudReady}
                  onClick={() => setAlignMode('cloud')}
                  title={cloudReady ? '使用已配置的云端 API 做语义对齐' : '请先在设置页配置云端 API Key'}
                  className={`py-1.5 px-2 rounded-md border text-[11px] transition disabled:opacity-40 ${
                    alignMode === 'cloud'
                      ? 'bg-indigo-500/20 border-indigo-500/50 text-indigo-200'
                      : 'bg-[#0e1014] border-[#2a303d] text-zinc-400'
                  }`}
                >
                  云端语义 API（{cloudReady ? '已就绪' : '未配置'}）
                </button>
              </div>
            )}

            <label className="flex items-center gap-2 text-[11px] text-zinc-400 cursor-pointer">
              <input
                type="checkbox"
                checked={replaceExisting}
                disabled={running}
                onChange={(e) => setReplaceExisting(e.target.checked)}
                className="rounded accent-violet-500"
              />
              <span>替换现有字幕轨道（取消勾选则追加合并）</span>
            </label>
          </div>

          {progress && (
            <div className="space-y-1">
              <div className="flex justify-between text-[11px] text-zinc-300">
                <span className="truncate">{progress.message}</span>
                <span className="tabular-nums">{progress.percent.toFixed(0)}%</span>
              </div>
              <div className="h-2 rounded-full bg-[#242936] overflow-hidden">
                <div
                  style={{ width: `${Math.min(100, progress.percent)}%` }}
                  className="h-full bg-gradient-to-r from-teal-400 to-violet-500 transition-all"
                />
              </div>
            </div>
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
                ? '正在离线识别与对齐...'
                : !envReady
                  ? '前往配置 Whisper 与模型'
                  : '开始生成字幕与翻页对齐'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
