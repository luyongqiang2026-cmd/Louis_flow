import { useMemo, useRef, useState } from 'react';
import {
  Captions,
  Film,
  Mic,
  Music,
  PictureInPicture2,
  Plus,
  Scissors,
  Sparkles,
  Trash2,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

import { toMediaUrl } from '../lib/tauri';
import {
  audioClipDuration,
  buildMainSpans,
  formatRulerTick,
} from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import { WaveformView } from './WaveformView';

/**
 * 底部多轨非线性时间轴组件
 * 支持：
 * 1. 点击/拖动标尺自由跳转播放指针
 * 2. 主轨道 PPT 页面拖拽左右调时长、拖拽排序、转场标记指示
 * 3. 配音轨与 BGM 轨波形可视化、拖动移动位置、在指针处分割切剪
 * 4. 字幕轨道预留位（将在 Milestone 2 接入 ASR 自动生成与编辑）
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

const TRACK_HEADER_W = 104;

interface TimelineProps {
  onOpenAiAlign: () => void;
}

export function Timeline({ onOpenAiAlign }: TimelineProps) {
  const project = useProjectStore((s) => s.project);
  const playheadMs = useProjectStore((s) => s.playheadMs);
  const pxPerSecond = useProjectStore((s) => s.pxPerSecond);
  const selection = useProjectStore((s) => s.selection);

  const setPlayheadMs = useProjectStore((s) => s.setPlayheadMs);
  const setPxPerSecond = useProjectStore((s) => s.setPxPerSecond);
  const setSelection = useProjectStore((s) => s.setSelection);
  const updateMainClip = useProjectStore((s) => s.updateMainClip);
  const moveMainClip = useProjectStore((s) => s.moveMainClip);
  const deleteMainClip = useProjectStore((s) => s.deleteMainClip);
  const updateOverlayClip = useProjectStore((s) => s.updateOverlayClip);
  const deleteOverlayClip = useProjectStore((s) => s.deleteOverlayClip);
  const updateAudioClip = useProjectStore((s) => s.updateAudioClip);
  const deleteAudioClip = useProjectStore((s) => s.deleteAudioClip);
  const addSubtitleAtPlayhead = useProjectStore((s) => s.addSubtitleAtPlayhead);
  const updateSubtitle = useProjectStore((s) => s.updateSubtitle);
  const deleteSubtitle = useProjectStore((s) => s.deleteSubtitle);
  const splitSelectedAudioAtPlayhead = useProjectStore(
    (s) => s.splitSelectedAudioAtPlayhead
  );
  const autoMatchAllVoiceToSlides = useProjectStore(
    (s) => s.autoMatchAllVoiceToSlides
  );
  const getTotalDurationMs = useProjectStore((s) => s.getTotalDurationMs);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [dragMainIdx, setDragMainIdx] = useState<number | null>(null);
  const [dropMainIdx, setDropMainIdx] = useState<number | null>(null);

  const spans = useMemo(
    () => buildMainSpans(project.cover, project.timeline.mainTrack),
    [project.cover, project.timeline.mainTrack]
  );

  const assetMap = useMemo(
    () => new Map(project.assets.map((a) => [a.id, a])),
    [project.assets]
  );

  const totalMs = Math.max(30_000, getTotalDurationMs() + 10_000);
  const msToPx = (ms: number) => (ms / 1000) * pxPerSecond;
  const pxToMs = (px: number) => (px / pxPerSecond) * 1000;
  const timelineWidth = Math.max(800, msToPx(totalMs));

  // 计算标尺刻度间隔（随缩放自适应）
  const tickStepSec =
    pxPerSecond >= 110 ? 1 : pxPerSecond >= 60 ? 2 : pxPerSecond >= 30 ? 5 : 10;
  const ticks = useMemo(() => {
    const out: number[] = [];
    const maxSec = Math.ceil(totalMs / 1000);
    for (let s = 0; s <= maxSec; s += tickStepSec) {
      out.push(s * 1000);
    }
    return out;
  }, [totalMs, tickStepSec]);

  // 指针拖拽定位（标尺区域）
  const seekFromClientX = (clientX: number) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const rect = scroller.getBoundingClientRect();
    const x = clientX - rect.left + scroller.scrollLeft;
    setPlayheadMs(Math.max(0, pxToMs(x)));
  };

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    seekFromClientX(e.clientX);
  };

  const handleRulerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 1) return;
    seekFromClientX(e.clientX);
  };

  // 主轨片段右边缘拖拽调整时长
  const startResizeMainClip = (
    e: React.PointerEvent,
    clipId: string,
    initialDurationMs: number
  ) => {
    e.stopPropagation();
    const startX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const nextDur = Math.max(500, Math.round(initialDurationMs + pxToMs(dx)));
      updateMainClip(clipId, { durationMs: nextDur }, false);
    };
    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  // 音频片段水平拖拽移动起始位置
  const startDragAudioClip = (
    e: React.PointerEvent,
    track: 'voice' | 'bgm',
    clipId: string,
    initialStartMs: number
  ) => {
    e.stopPropagation();
    setSelection({ kind: track, id: clipId });
    const startX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const nextStart = Math.max(0, Math.round(initialStartMs + pxToMs(dx)));
      updateAudioClip(track, clipId, { startMs: nextStart }, false);
    };
    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  // 字幕块水平拖拽平移时间
  const startDragSubtitle = (
    e: React.PointerEvent,
    subId: string,
    initialStartMs: number,
    durationMs: number
  ) => {
    e.stopPropagation();
    setSelection({ kind: 'subtitle', id: subId });
    const startX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const nextStart = Math.max(0, Math.round(initialStartMs + pxToMs(dx)));
      updateSubtitle(subId, { startMs: nextStart, endMs: nextStart + durationMs }, false);
    };
    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  // 覆盖轨片段水平移动与右边缘调时长
  const startDragOverlayClip = (
    e: React.PointerEvent,
    clipId: string,
    initialStartMs: number
  ) => {
    e.stopPropagation();
    setSelection({ kind: 'overlay', id: clipId });
    const startX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const nextStart = Math.max(0, Math.round(initialStartMs + pxToMs(dx)));
      updateOverlayClip(clipId, { startMs: nextStart }, false);
    };
    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const startResizeOverlayClip = (
    e: React.PointerEvent,
    clipId: string,
    initialDurationMs: number
  ) => {
    e.stopPropagation();
    const startX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const nextDur = Math.max(300, Math.round(initialDurationMs + pxToMs(dx)));
      updateOverlayClip(clipId, { durationMs: nextDur }, false);
    };
    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  // 删除当前选中片段
  const handleDeleteSelected = () => {
    if (selection.kind === 'main') {
      deleteMainClip(selection.id);
    } else if (selection.kind === 'overlay') {
      deleteOverlayClip(selection.id);
    } else if (selection.kind === 'voice' || selection.kind === 'bgm') {
      deleteAudioClip(selection.kind, selection.id);
    } else if (selection.kind === 'subtitle') {
      deleteSubtitle(selection.id);
    }
  };

  // 计算主轨中纯 PPT 片段的索引（跳过封面）
  const mainIndexById = new Map(
    project.timeline.mainTrack.map((c, idx) => [c.id, idx])
  );

  return (
    <section className="h-[314px] shrink-0 bg-[#12151b] border-t border-[#252a35] flex flex-col select-none">
      {/* 时间轴工具栏 */}
      <div className="h-9 shrink-0 px-3 bg-[#161922] border-b border-[#252a35] flex items-center justify-between gap-3">
        <div className="flex items-center gap-1.5">
          <button
            onClick={splitSelectedAudioAtPlayhead}
            className="px-2 py-1 rounded text-[11px] text-zinc-200 hover:bg-white/10 flex items-center gap-1 transition"
            title="在播放指针处分割选中的音频片段"
          >
            <Scissors className="w-3.5 h-3.5" />
            <span>分割</span>
          </button>
          <button
            onClick={handleDeleteSelected}
            disabled={selection.kind === 'none' || selection.kind === 'cover'}
            className="px-2 py-1 rounded text-[11px] text-zinc-200 hover:text-rose-300 hover:bg-rose-500/10 disabled:opacity-30 disabled:pointer-events-none flex items-center gap-1 transition"
            title="删除选中片段 (Delete)"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>删除</span>
          </button>
          <div className="h-3.5 w-px bg-[#2c3342] mx-1" />
          <button
            onClick={autoMatchAllVoiceToSlides}
            className="px-2 py-1 rounded text-[11px] text-teal-300 hover:bg-teal-500/15 flex items-center gap-1 transition"
            title="一键按顺序将多段配音与 PPT 每页 1 对 1 贴合时长"
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>1对1配音对齐</span>
          </button>
          <button
            onClick={onOpenAiAlign}
            className="px-2 py-1 rounded text-[11px] text-violet-200 bg-violet-500/15 hover:bg-violet-500/25 border border-violet-500/30 flex items-center gap-1 transition"
            title="使用 whisper.cpp 识别字幕并自动估算长音频 PPT 翻页点"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>智能字幕与翻页对齐</span>
          </button>
          <button
            onClick={addSubtitleAtPlayhead}
            className="px-2 py-1 rounded text-[11px] text-zinc-300 hover:bg-white/10 flex items-center gap-1 transition"
            title="在当前播放指针位置手动插入一条字幕"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>加字幕</span>
          </button>
        </div>

        {/* 右侧缩放控制 */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => setPxPerSecond(pxPerSecond - 12)}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/5"
            title="缩小时间轴"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            min={16}
            max={160}
            step={4}
            value={pxPerSecond}
            onChange={(e) => setPxPerSecond(Number(e.target.value))}
            className="w-24"
          />
          <button
            onClick={() => setPxPerSecond(pxPerSecond + 12)}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/5"
            title="放大时间轴"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 轨道主体：左侧固定轨道头 + 右侧可横向滚动轨道区 */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* 左侧轨道标签头 */}
        <div
          style={{ width: TRACK_HEADER_W }}
          className="shrink-0 bg-[#14171e] border-r border-[#252a35] flex flex-col"
        >
          {/* 标尺占位 */}
          <div className="h-6 border-b border-[#252a35]" />
          <div className="h-[34px] border-b border-[#1f2430] px-2.5 flex items-center gap-1.5 text-[11px] text-sky-200">
            <Captions className="w-3.5 h-3.5 text-sky-400" />
            <span>字幕轨</span>
          </div>
          <div className="h-[34px] border-b border-[#1f2430] px-2.5 flex items-center gap-1.5 text-[11px] text-fuchsia-200">
            <PictureInPicture2 className="w-3.5 h-3.5 text-fuchsia-400" />
            <span>覆盖轨</span>
          </div>
          <div className="h-[68px] border-b border-[#1f2430] px-2.5 flex items-center gap-1.5 text-[11px] text-zinc-200 font-medium">
            <Film className="w-3.5 h-3.5 text-violet-400" />
            <span>主画面</span>
          </div>
          <div className="h-[52px] border-b border-[#1f2430] px-2.5 flex items-center gap-1.5 text-[11px] text-teal-200">
            <Mic className="w-3.5 h-3.5 text-teal-400" />
            <span>配音轨</span>
          </div>
          <div className="h-[46px] px-2.5 flex items-center gap-1.5 text-[11px] text-amber-200">
            <Music className="w-3.5 h-3.5 text-amber-400" />
            <span>BGM 轨</span>
          </div>
        </div>

        {/* 右侧滚动时间轴 */}
        <div ref={scrollRef} className="flex-1 overflow-x-auto overflow-y-hidden relative">
          <div style={{ width: timelineWidth }} className="relative min-h-full flex flex-col">
            {/* 时间标尺 */}
            <div
              onPointerDown={handleRulerPointerDown}
              onPointerMove={handleRulerPointerMove}
              className="h-6 border-b border-[#252a35] bg-[#14171e] relative cursor-ew-resize"
            >
              {ticks.map((ms) => (
                <div
                  key={ms}
                  style={{ left: msToPx(ms) }}
                  className="absolute top-0 bottom-0 border-l border-[#2e3545] pl-1 text-[10px] text-zinc-500 tabular-nums pt-0.5 pointer-events-none"
                >
                  {formatRulerTick(ms)}
                </div>
              ))}
            </div>

            {/* 字幕轨道（可交互拖拽/选中编辑） */}
            <div
              onClick={() => setSelection({ kind: 'none' })}
              className="h-[34px] border-b border-[#1d212b] relative bg-[#101319]"
            >
              {project.timeline.subtitleTrack.length === 0 ? (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenAiAlign();
                  }}
                  className="h-full px-3 text-[10px] text-zinc-500 hover:text-sky-300 flex items-center gap-1 transition"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>点击此处用 whisper.cpp 一键生成中英字幕与翻页点，或点上方「+ 加字幕」手动添加</span>
                </button>
              ) : (
                project.timeline.subtitleTrack.map((sub) => {
                  const dur = Math.max(250, sub.endMs - sub.startMs);
                  const left = msToPx(sub.startMs);
                  const width = Math.max(24, msToPx(dur));
                  const isSelected =
                    selection.kind === 'subtitle' && selection.id === sub.id;
                  return (
                    <div
                      key={sub.id}
                      onPointerDown={(e) =>
                        startDragSubtitle(e, sub.id, sub.startMs, dur)
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelection({ kind: 'subtitle', id: sub.id });
                        setPlayheadMs(sub.startMs);
                      }}
                      style={{ left, width }}
                      title={sub.text}
                      className={`absolute top-1 bottom-1 rounded px-1.5 flex items-center text-[10px] truncate cursor-grab active:cursor-grabbing border transition ${
                        isSelected
                          ? 'bg-sky-500/35 border-sky-300 text-white ring-1 ring-sky-300/70'
                          : 'bg-sky-900/45 border-sky-500/45 text-sky-100 hover:border-sky-300/70'
                      }`}
                    >
                      <span className="truncate">{sub.text}</span>
                    </div>
                  );
                })
              )}
            </div>

            {/* 覆盖轨道（Logo 水印 / 图片叠加 / 外部视频画中画） */}
            <div
              onClick={() => setSelection({ kind: 'none' })}
              className="h-[34px] border-b border-[#1d212b] relative bg-[#12101a]"
            >
              {project.timeline.overlayTrack.length === 0 ? (
                <div className="h-full px-3 flex items-center text-[10px] text-zinc-600">
                  在左侧素材卡片悬停点击画中画图标，可叠加 Logo 水印或外部视频
                </div>
              ) : (
                project.timeline.overlayTrack.map((oc) => {
                  const left = msToPx(oc.startMs);
                  const width = Math.max(24, msToPx(oc.durationMs));
                  const isSelected =
                    selection.kind === 'overlay' && selection.id === oc.id;
                  return (
                    <div
                      key={oc.id}
                      onPointerDown={(e) =>
                        startDragOverlayClip(e, oc.id, oc.startMs)
                      }
                      onClick={(e) => e.stopPropagation()}
                      style={{ left, width }}
                      className={`absolute top-1 bottom-1 rounded px-1.5 flex items-center text-[10px] truncate cursor-grab active:cursor-grabbing border transition ${
                        isSelected
                          ? 'bg-fuchsia-500/35 border-fuchsia-300 text-white ring-1 ring-fuchsia-300/70'
                          : 'bg-fuchsia-950/60 border-fuchsia-500/45 text-fuchsia-100 hover:border-fuchsia-300/70'
                      }`}
                    >
                      <span className="truncate pr-2">{oc.label}</span>
                      <div
                        onPointerDown={(e) =>
                          startResizeOverlayClip(e, oc.id, oc.durationMs)
                        }
                        title="拖动调整水印/画中画持续时长"
                        className="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-fuchsia-300/70"
                      />
                    </div>
                  );
                })
              )}
            </div>

            {/* 主画面轨道（封面片头 + PPT 页面） */}
            <div
              onClick={() => setSelection({ kind: 'none' })}
              className="h-[68px] border-b border-[#1d212b] relative bg-[#0f1217]"
            >
              {spans.map((span) => {
                const asset = assetMap.get(span.assetId);
                const left = msToPx(span.startMs);
                const width = Math.max(24, msToPx(span.durationMs));
                const isSelected =
                  (span.kind === 'cover' && selection.kind === 'cover') ||
                  (span.kind === 'main' &&
                    selection.kind === 'main' &&
                    selection.id === span.id);
                const mainIdx =
                  span.kind === 'main' ? (mainIndexById.get(span.id) ?? -1) : -1;

                return (
                  <div
                    key={span.id}
                    draggable={span.kind === 'main'}
                    onDragStart={() => {
                      if (mainIdx >= 0) setDragMainIdx(mainIdx);
                    }}
                    onDragOver={(e) => {
                      if (span.kind === 'main' && dragMainIdx !== null) {
                        e.preventDefault();
                        setDropMainIdx(mainIdx);
                      }
                    }}
                    onDragLeave={() => {
                      if (dropMainIdx === mainIdx) setDropMainIdx(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragMainIdx !== null && mainIdx >= 0 && dragMainIdx !== mainIdx) {
                        moveMainClip(dragMainIdx, mainIdx);
                      }
                      setDragMainIdx(null);
                      setDropMainIdx(null);
                    }}
                    onDragEnd={() => {
                      setDragMainIdx(null);
                      setDropMainIdx(null);
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelection(
                        span.kind === 'cover'
                          ? { kind: 'cover' }
                          : { kind: 'main', id: span.id }
                      );
                    }}
                    style={{ left, width: width - 1 }}
                    className={`absolute top-1.5 bottom-1.5 rounded-md overflow-hidden border transition cursor-pointer group ${
                      span.kind === 'cover'
                        ? isSelected
                          ? 'border-amber-400 ring-1 ring-amber-400/70'
                          : 'border-amber-500/50'
                        : isSelected
                          ? 'border-violet-400 ring-1 ring-violet-400/80'
                          : dropMainIdx === mainIdx
                            ? 'border-teal-400 ring-2 ring-teal-400/60'
                            : 'border-[#323a4c] hover:border-violet-400/70'
                    } bg-[#1c202a]`}
                  >
                    {asset &&
                      (asset.kind === 'video' ? (
                        <video
                          src={`${toMediaUrl(asset.path)}#t=0.5`}
                          muted
                          preload="metadata"
                          className="absolute inset-0 w-full h-full object-cover opacity-55 pointer-events-none"
                        />
                      ) : (
                        <img
                          src={toMediaUrl(asset.path)}
                          alt={span.label}
                          className="absolute inset-0 w-full h-full object-cover opacity-55 pointer-events-none"
                          draggable={false}
                        />
                      ))}
                    <div className="relative z-10 h-full px-1.5 py-1 flex flex-col justify-between bg-gradient-to-t from-black/70 via-black/20 to-black/40">
                      <span className="text-[10px] font-medium text-white truncate drop-shadow">
                        {span.kind === 'cover' ? '封面' : span.label}
                      </span>
                      <span className="text-[9px] text-zinc-200/85 tabular-nums">
                        {(span.durationMs / 1000).toFixed(1)}s
                      </span>
                    </div>

                    {/* 右边缘拖拽缩放时长手柄 */}
                    {span.kind === 'main' && span.clip && (
                      <div
                        onPointerDown={(e) =>
                          startResizeMainClip(e, span.id, span.clip!.durationMs)
                        }
                        title="拖动调整该页停留时长"
                        className="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize bg-transparent hover:bg-violet-400/70 z-20"
                      />
                    )}
                  </div>
                );
              })}
            </div>

            {/* 配音波形轨道 */}
            <div
              onClick={() => setSelection({ kind: 'none' })}
              className="h-[52px] border-b border-[#1d212b] relative bg-[#0e1215]"
            >
              {project.timeline.voiceTrack.map((clip) => {
                const asset = assetMap.get(clip.assetId);
                const dur = audioClipDuration(clip);
                const left = msToPx(clip.startMs);
                const width = Math.max(18, msToPx(dur));
                const isSelected =
                  selection.kind === 'voice' && selection.id === clip.id;

                return (
                  <div
                    key={clip.id}
                    onPointerDown={(e) =>
                      startDragAudioClip(e, 'voice', clip.id, clip.startMs)
                    }
                    onClick={(e) => e.stopPropagation()}
                    style={{ left, width }}
                    className={`absolute top-1 bottom-1 rounded-md overflow-hidden border cursor-grab active:cursor-grabbing ${
                      clip.muted ? 'opacity-40' : ''
                    } ${
                      isSelected
                        ? 'border-teal-300 ring-1 ring-teal-300/70 bg-teal-950/70'
                        : 'border-teal-600/50 bg-teal-950/45 hover:border-teal-400/80'
                    }`}
                  >
                    {asset?.waveform && (
                      <div className="absolute inset-0">
                        <WaveformView
                          peaks={asset.waveform}
                          totalDurationMs={asset.durationMs ?? dur}
                          trimInMs={clip.trimInMs}
                          trimOutMs={clip.trimOutMs}
                          color="#2dd4bf"
                        />
                      </div>
                    )}
                    <div className="relative z-10 px-1.5 py-0.5 flex items-center justify-between text-[10px] text-teal-100 truncate">
                      <span className="truncate drop-shadow">{clip.label}</span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 背景音乐 BGM 轨道 */}
            <div
              onClick={() => setSelection({ kind: 'none' })}
              className="h-[46px] relative bg-[#11100d]"
            >
              {project.timeline.bgmTrack.map((clip) => {
                const asset = assetMap.get(clip.assetId);
                const dur = audioClipDuration(clip);
                const left = msToPx(clip.startMs);
                const width = Math.max(18, msToPx(dur));
                const isSelected =
                  selection.kind === 'bgm' && selection.id === clip.id;

                return (
                  <div
                    key={clip.id}
                    onPointerDown={(e) =>
                      startDragAudioClip(e, 'bgm', clip.id, clip.startMs)
                    }
                    onClick={(e) => e.stopPropagation()}
                    style={{ left, width }}
                    className={`absolute top-1 bottom-1 rounded-md overflow-hidden border cursor-grab active:cursor-grabbing ${
                      clip.muted ? 'opacity-40' : ''
                    } ${
                      isSelected
                        ? 'border-amber-300 ring-1 ring-amber-300/70 bg-amber-950/70'
                        : 'border-amber-600/50 bg-amber-950/45 hover:border-amber-400/80'
                    }`}
                  >
                    {asset?.waveform && (
                      <div className="absolute inset-0">
                        <WaveformView
                          peaks={asset.waveform}
                          totalDurationMs={asset.durationMs ?? dur}
                          trimInMs={clip.trimInMs}
                          trimOutMs={clip.trimOutMs}
                          color="#f59e0b"
                        />
                      </div>
                    )}
                    <div className="relative z-10 px-1.5 py-0.5 text-[10px] text-amber-100 truncate drop-shadow">
                      {clip.label}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 红色播放指针竖线 */}
            <div
              style={{ left: msToPx(playheadMs) }}
              className="absolute top-0 bottom-0 w-px bg-rose-400 pointer-events-none z-30"
            >
              <div className="w-2.5 h-2.5 -ml-[4.5px] bg-rose-400 rounded-b-sm shadow" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
