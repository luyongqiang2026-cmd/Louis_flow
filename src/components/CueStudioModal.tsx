import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Play,
  Presentation,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { backend, pickPresentationFile, toMediaUrl } from '../lib/tauri';
import { audioClipDuration, formatTimecode } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import type { CueEvent } from '../types/project';

/**
 * 听音按空格实时卡点录制台
 * 支持两种模式：
 * 1. 内置预览快录模式：边听配音边按空格切换时间轴主画面，实时记录每页精准停留时长；
 * 2. PowerPoint 同步放映模式：通过受管 PowerPoint 放映窗口实时响应空格推进原生动画/翻页！
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

interface CueStudioModalProps {
  open: boolean;
  onClose: () => void;
}

export function CueStudioModal({ open, onClose }: CueStudioModalProps) {
  const { bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const applyTranscribeResult = useProjectStore((s) => s.applyTranscribeResult);
  const showToast = useProjectStore((s) => s.showToast);

  const [mode, setMode] = useState<'preview' | 'powerpoint'>('preview');
  const [selectedVoiceId, setSelectedVoiceId] = useState('');
  const [pptPath, setPptPath] = useState('');
  const [recording, setRecording] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [currentSlide, setCurrentSlide] = useState(1);
  const [events, setEvents] = useState<CueEvent[]>([]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const startWallRef = useRef<number>(0);

  const assetMap = useMemo(
    () => new Map(project.assets.map((a) => [a.id, a])),
    [project.assets]
  );
  const voiceClips = project.timeline.voiceTrack;
  const totalSlides = project.timeline.mainTrack.length;
  const selectedClip = voiceClips.find((c) => c.id === selectedVoiceId);
  const selectedAudioAsset = selectedClip ? assetMap.get(selectedClip.assetId) : undefined;
  const totalAudioMs = selectedClip ? audioClipDuration(selectedClip) : 0;

  useEffect(() => {
    if (!open) return;
    setEvents([]);
    setElapsedMs(0);
    setCurrentSlide(1);
    setRecording(false);
    if (voiceClips.length > 0) {
      setSelectedVoiceId(voiceClips[0].id);
    }
    return () => {
      stopAll(false);
    };
  }, [open]);

  const stopAll = async (notify = true) => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
    }
    setRecording(false);
    if (mode === 'powerpoint') {
      try {
        await backend.finishCueSession();
      } catch {
        // 忽略关闭空会话的异常
      }
    }
    if (notify) {
      showToast('info', '已结束听音卡点录制，可检查下方时间点并点击「应用到时间轴」');
    }
  };

  const handleStart = async () => {
    if (!selectedClip || !selectedAudioAsset) {
      showToast('error', '请先在配音轨导入语音文件');
      return;
    }
    if (totalSlides === 0) {
      showToast('error', '请先在主轨道导入 PPT 页面');
      return;
    }
    if (mode === 'powerpoint' && !pptPath) {
      showToast('error', '请先选择要同步放映的 .pptx / .ppt 文件');
      return;
    }

    try {
      if (mode === 'powerpoint') {
        await backend.startCueSession(pptPath);
      }

      const audio = new Audio(toMediaUrl(selectedAudioAsset.path));
      audio.currentTime = selectedClip.trimInMs / 1000;
      audioRef.current = audio;

      setEvents([{ timeMs: 0, slideIndex: 1, action: 'start' }]);
      setCurrentSlide(1);
      setElapsedMs(0);
      startWallRef.current = performance.now();
      setRecording(true);
      await audio.play();

      const tick = () => {
        const nowRel = Math.max(0, performance.now() - startWallRef.current);
        setElapsedMs(Math.min(totalAudioMs, nowRel));
        if (totalAudioMs > 0 && nowRel >= totalAudioMs) {
          stopAll(true);
          return;
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      setRecording(false);
      showToast('error', `启动卡点录制失败：${String(err)}`);
    }
  };

  const triggerCue = async (action: 'next' | 'prev') => {
    if (!recording) return;
    const t = Math.round(Math.max(0, performance.now() - startWallRef.current));

    if (mode === 'powerpoint') {
      try {
        const state = await backend.cueAction(action, t);
        setCurrentSlide(state.currentSlide);
        setEvents(state.events);
      } catch (err) {
        showToast('error', `控制 PowerPoint 失败：${String(err)}`);
      }
    } else {
      setCurrentSlide((prev) => {
        const nextIdx =
          action === 'next' ? Math.min(totalSlides, prev + 1) : Math.max(1, prev - 1);
        setEvents((list) => [...list, { timeMs: t, slideIndex: nextIdx, action }]);
        return nextIdx;
      });
    }
  };

  // 监听空格与左右方向键实时卡点
  useEffect(() => {
    if (!open || !recording) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.code === 'ArrowRight') {
        e.preventDefault();
        triggerCue('next');
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        triggerCue('prev');
      } else if (e.code === 'Escape') {
        e.preventDefault();
        stopAll(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, recording, mode, totalSlides]);

  // 将卡点记录汇总为每页的起止与持续时长并写入时间轴
  const handleApplyToTimeline = () => {
    if (events.length === 0 || totalSlides === 0 || totalAudioMs <= 0) {
      showToast('error', '尚无有效的打点记录');
      return;
    }

    // 找出每一页首次切入的时间戳（按页码 1..totalSlides）
    const firstTimeBySlide = new Map<number, number>();
    firstTimeBySlide.set(1, 0);
    for (const ev of events) {
      if (ev.slideIndex >= 1 && ev.slideIndex <= totalSlides && !firstTimeBySlide.has(ev.slideIndex)) {
        firstTimeBySlide.set(ev.slideIndex, ev.timeMs);
      }
    }

    const alignments = [];
    for (let i = 0; i < totalSlides; i++) {
      const slideNum = i + 1;
      const startMs = firstTimeBySlide.get(slideNum) ?? Math.round((totalAudioMs * i) / totalSlides);
      let nextStart = totalAudioMs;
      for (let k = slideNum + 1; k <= totalSlides; k++) {
        if (firstTimeBySlide.has(k)) {
          nextStart = firstTimeBySlide.get(k)!;
          break;
        }
      }
      alignments.push({
        slideIndex: i,
        startMs,
        durationMs: Math.max(500, nextStart - startMs),
        confidence: 1.0,
      });
    }

    applyTranscribeResult([], alignments, false);
    showToast(
      'success',
      bi(
        `已按打点结果更新 ${alignments.length} 页 PPT 的精确时长！`,
        `Updated exact durations for ${alignments.length} slides!`
      )
    );
    onClose();
  };

  if (!open) return null;

  const activeClip = project.timeline.mainTrack[Math.max(0, Math.min(totalSlides - 1, currentSlide - 1))];
  const activeAsset = activeClip ? assetMap.get(activeClip.assetId) : undefined;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-3xl bg-[#161618] border border-[#2e2e34] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-5 py-3.5 border-b border-[#252529] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Presentation className="w-4 h-4 text-zinc-400" />
            <h2 className="text-sm font-semibold text-white">
              {bi('听音按空格卡点录制台', 'Audio-Sync Spacebar Cue Studio')}
            </h2>
          </div>
          <button
            onClick={() => {
              stopAll(false);
              onClose();
            }}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
          {/* 模式切换与素材选择 */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400 block">
                {bi('卡点控制模式', 'Cue Control Mode')}
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  disabled={recording}
                  onClick={() => setMode('preview')}
                  className={`py-1.5 rounded-md border text-[11px] transition ${
                    mode === 'preview'
                      ? 'bg-[#2a2a30] border-zinc-500 text-zinc-100'
                      : 'bg-[#111113] border-[#2e2e34] text-zinc-400'
                  }`}
                >
                  {bi('内置画面快录', 'Built-in Preview')}
                </button>
                <button
                  disabled={recording}
                  onClick={() => setMode('powerpoint')}
                  className={`py-1.5 rounded-md border text-[11px] transition ${
                    mode === 'powerpoint'
                      ? 'bg-[#2a2a30] border-zinc-500 text-zinc-100'
                      : 'bg-[#111113] border-[#2e2e34] text-zinc-400'
                  }`}
                >
                  {bi('联动 PowerPoint 动画', 'Sync PowerPoint')}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400 block">
                {bi('监听配音片段', 'Voiceover Track')}
              </label>
              <select
                value={selectedVoiceId}
                disabled={recording}
                onChange={(e) => setSelectedVoiceId(e.target.value)}
                className="w-full bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 outline-none"
              >
                {voiceClips.length === 0 ? (
                  <option value="">{bi('（配音轨为空）', '(No voiceover clips)')}</option>
                ) : (
                  voiceClips.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label} ({formatTimecode(audioClipDuration(c))})
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          {mode === 'powerpoint' && (
            <div className="flex items-center gap-2 p-2.5 rounded-lg bg-[#131315] border border-teal-500/25">
              <input
                value={pptPath}
                readOnly
                placeholder={bi(
                  '选择原 .pptx / .ppt 文件（录制时将自动以窗口放映模式同步响应空格键）',
                  'Select original .pptx / .ppt file (syncs spacebar in windowed slideshow)'
                )}
                className="flex-1 bg-transparent text-[11px] text-zinc-200 outline-none truncate"
              />
              <button
                disabled={recording}
                onClick={async () => {
                  const picked = await pickPresentationFile();
                  if (picked) setPptPath(picked);
                }}
                className="px-3 py-1 rounded bg-teal-500/20 hover:bg-teal-500/30 text-zinc-300 text-[11px] shrink-0"
              >
                {bi('选择 PPT', 'Select PPT')}
              </button>
            </div>
          )}

          {/* 实时监视舞台 */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div
              data-keep-dark
              className="md:col-span-2 rounded-lg bg-[#09090b] border border-[#2e2e34] overflow-hidden relative aspect-video flex items-center justify-center"
            >
              {activeAsset ? (
                activeAsset.kind === 'video' ? (
                  <video
                    key={activeAsset.id}
                    src={toMediaUrl(activeAsset.path)}
                    autoPlay
                    muted
                    playsInline
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <img
                    src={toMediaUrl(activeAsset.path)}
                    alt={activeAsset.name}
                    className="w-full h-full object-contain"
                  />
                )
              ) : (
                <span className="text-zinc-300">
                  {bi('请先导入 PPT 页面到主轨道', 'Import PPT slides to the main track first')}
                </span>
              )}

              <div className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/70 text-[11px] text-white tabular-nums">
                {bi(
                  `第 ${currentSlide} / ${Math.max(1, totalSlides)} 页`,
                  `Slide ${currentSlide} / ${Math.max(1, totalSlides)}`
                )}
              </div>
              {recording && (
                <div className="absolute top-2 right-2 px-2 py-0.5 rounded bg-rose-600/90 text-[10px] text-white flex items-center gap-1 animate-pulse">
                  <Circle className="w-2 h-2 fill-current" />{' '}
                  {bi('录制中 · 按空格翻页', 'Recording · Press Space')}
                </div>
              )}
            </div>

            {/* 打点记录列表 */}
            <div className="bg-[#131315] border border-[#252529] rounded-lg p-2.5 flex flex-col min-h-[160px] max-h-[240px]">
              <div className="text-[11px] font-medium text-zinc-300 mb-2 flex justify-between">
                <span>{bi('实时打点记录', 'Cue Markers')}</span>
                <span className="tabular-nums text-zinc-500">
                  {bi(`${events.length} 个点`, `${events.length} cues`)}
                </span>
              </div>
              <div className="flex-1 overflow-y-auto space-y-1 text-[11px]">
                {events.length === 0 ? (
                  <div className="text-zinc-500 text-center py-6">
                    {bi(
                      '点击「开始听音卡点」后按空格键记录每次动画/翻页时间',
                      'Click Start and press Spacebar to mark each slide transition'
                    )}
                  </div>
                ) : (
                  events.map((ev, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between px-2 py-1 rounded bg-[#1c1c1f] text-zinc-200"
                    >
                      <span>{bi(`第 ${ev.slideIndex} 页`, `Slide ${ev.slideIndex}`)}</span>
                      <span className="tabular-nums text-zinc-300">
                        {formatTimecode(ev.timeMs)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* 进度条 */}
          <div className="space-y-1">
            <div className="flex justify-between text-[11px] tabular-nums text-zinc-400">
              <span>{formatTimecode(elapsedMs)}</span>
              <span>{formatTimecode(totalAudioMs)}</span>
            </div>
            <div className="h-2 rounded-full bg-[#26262b] overflow-hidden">
              <div
                style={{
                  width: `${totalAudioMs > 0 ? Math.min(100, (elapsedMs / totalAudioMs) * 100) : 0}%`,
                }}
                className="h-full bg-zinc-200"
              />
            </div>
          </div>

          {/* 控制按钮组 */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              {!recording ? (
                <button
                  onClick={handleStart}
                  className="px-4 py-2 rounded-lg bg-zinc-100 hover:bg-white text-[#09090b] font-medium flex items-center gap-1.5"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>{bi('开始听音卡点', 'Start Cueing')}</span>
                </button>
              ) : (
                <>
                  <button
                    onClick={() => triggerCue('prev')}
                    className="px-3 py-2 rounded-lg bg-[#222226] hover:bg-[#2e2e34] text-zinc-100 flex items-center gap-1"
                  >
                    <ChevronLeft className="w-4 h-4" /> {bi('上一步', 'Prev')}
                  </button>
                  <button
                    onClick={() => triggerCue('next')}
                    className="px-4 py-2 rounded-lg bg-teal-500 hover:bg-teal-400 text-[#111113] font-semibold flex items-center gap-1"
                  >
                    {bi('下一步 / 翻页 (Space)', 'Next Slide (Space)')}{' '}
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => stopAll(true)}
                    className="px-3 py-2 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 flex items-center gap-1"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" /> {bi('停止', 'Stop')}
                  </button>
                </>
              )}
              {!recording && events.length > 0 && (
                <button
                  onClick={() => {
                    setEvents([]);
                    setElapsedMs(0);
                    setCurrentSlide(1);
                  }}
                  className="px-3 py-2 rounded-lg bg-[#222226] hover:bg-[#2e2e34] text-zinc-300 flex items-center gap-1"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> {bi('清空重录', 'Reset')}
                </button>
              )}
            </div>

            <button
              onClick={handleApplyToTimeline}
              disabled={recording || events.length === 0}
              className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-[#0a120f] font-semibold flex items-center gap-1.5"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{bi('应用打点到时间轴', 'Apply to Timeline')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
