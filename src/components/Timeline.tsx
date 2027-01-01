import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  Camera,
  Captions,
  Copy,
  EyeOff,
  FastForward,
  Film,
  Flag,
  Layers,
  Link2,
  Magnet,
  Maximize2,
  Merge,
  Mic,
  Music,
  PictureInPicture2,
  Plus,
  Scissors,
  Sparkles,
  Trash2,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

import { getAudioMeterLevels } from '../lib/audioMeter';
import { TRANSITION_LABELS_I18N, useI18n } from '../lib/i18n';
import { capturePreviewFrameDataUrl } from '../lib/previewCapture';
import { playSfxPreview } from '../lib/sfxPreview';
import { backend, toMediaUrl } from '../lib/tauri';
import {
  audioClipDuration,
  buildMainSpans,
  formatRulerTick,
} from '../lib/time';
import { canMergeMainClips } from '../lib/timelineUtils';
import {
  computeMarqueeSelection,
  countMultiSelection,
  isInMultiSelection,
  normalizeRect,
  type ClipHitTarget,
  type MultiTrackKind,
} from '../lib/multiSelection';
import { useProjectStore } from '../store/useProjectStore';
import { AudioVolumeEnvelopeSvg } from './timeline/AudioVolumeEnvelopeSvg';
import { TRANSITION_LABELS, type TransitionSfxType, type TransitionType } from '../types/project';
import { VoiceoverPunchInButton } from './VoiceoverPunchInButton';
import { WaveformView } from './WaveformView';

/**
 * 底部多轨非线性时间轴组件
 * 支持：
 * 1. Ctrl+滚轮以光标为中心平滑缩放、一键适配全片、自适应精细标尺
 * 2. 主轨道封面/PPT 页面拖拽调时长、拖拽排序、页间转场徽章与快捷转场弹窗
 * 3. 配音轨与 BGM 轨波形可视化、拖动定位、左右边缘拖拽裁剪、通用指针分割
 * 4. 字幕轨、覆盖轨与隐私打码/标注轨拖拽移动、左右边缘调时长
 *
 * @author luyongqiang
 * @date 2026-12-20
 */

const TRACK_HEADER_W = 104;

interface TimelineProps {
  onOpenAiAlign: () => void;
}

type TransitionPopoverTarget =
  | { kind: 'cover'; leftPx: number }
  | { kind: 'main'; clipId: string; leftPx: number };

export function Timeline({ onOpenAiAlign }: TimelineProps) {
  const { bi, locale } = useI18n();
  const project = useProjectStore((s) => s.project);
  const playheadMs = useProjectStore((s) => s.playheadMs);
  const hoverPreviewMs = useProjectStore((s) => s.hoverPreviewMs);
  const pxPerSecond = useProjectStore((s) => s.pxPerSecond);
  const selection = useProjectStore((s) => s.selection);
  const snapEnabled = useProjectStore((s) => s.snapEnabled);
  const rippleEnabled = useProjectStore((s) => s.rippleEnabled);
  const exportRangeInMs = useProjectStore((s) => s.exportRangeInMs);
  const exportRangeOutMs = useProjectStore((s) => s.exportRangeOutMs);

  const setPlayheadMs = useProjectStore((s) => s.setPlayheadMs);
  const setHoverPreviewMs = useProjectStore((s) => s.setHoverPreviewMs);
  const deleteKeyHint = useProjectStore((s) => s.deleteKeyHint);
  const updateKeyHint = useProjectStore((s) => s.updateKeyHint);
  const setPxPerSecond = useProjectStore((s) => s.setPxPerSecond);
  const setSelection = useProjectStore((s) => s.setSelection);
  const toggleSnap = useProjectStore((s) => s.toggleSnap);
  const toggleRipple = useProjectStore((s) => s.toggleRipple);
  const setExportRangeIn = useProjectStore((s) => s.setExportRangeIn);
  const setExportRangeOut = useProjectStore((s) => s.setExportRangeOut);
  const clearExportRange = useProjectStore((s) => s.clearExportRange);
  const updateCover = useProjectStore((s) => s.updateCover);
  const updateMainClip = useProjectStore((s) => s.updateMainClip);
  const applyTransitionToAllMainClips = useProjectStore(
    (s) => s.applyTransitionToAllMainClips
  );
  const moveMainClip = useProjectStore((s) => s.moveMainClip);
  const duplicateMainClip = useProjectStore((s) => s.duplicateMainClip);
  const deleteMainClip = useProjectStore((s) => s.deleteMainClip);
  const updateOverlayClip = useProjectStore((s) => s.updateOverlayClip);
  const deleteOverlayClip = useProjectStore((s) => s.deleteOverlayClip);
  const updateAnnotationClip = useProjectStore((s) => s.updateAnnotationClip);
  const deleteAnnotationClip = useProjectStore((s) => s.deleteAnnotationClip);
  const updateAudioClip = useProjectStore((s) => s.updateAudioClip);
  const deleteAudioClip = useProjectStore((s) => s.deleteAudioClip);
  const addSubtitleAtPlayhead = useProjectStore((s) => s.addSubtitleAtPlayhead);
  const updateSubtitle = useProjectStore((s) => s.updateSubtitle);
  const deleteSubtitle = useProjectStore((s) => s.deleteSubtitle);
  const splitSelectedAtPlayhead = useProjectStore((s) => s.splitSelectedAtPlayhead);
  const autoMatchAllVoiceToSlides = useProjectStore(
    (s) => s.autoMatchAllVoiceToSlides
  );
  const addMarkerAtPlayhead = useProjectStore((s) => s.addMarkerAtPlayhead);
  const addRangeMarker = useProjectStore((s) => s.addRangeMarker);
  const updateMarker = useProjectStore((s) => s.updateMarker);
  const deleteMarker = useProjectStore((s) => s.deleteMarker);
  const clearMarkers = useProjectStore((s) => s.clearMarkers);
  const alignMainTrackToMarkers = useProjectStore((s) => s.alignMainTrackToMarkers);
  const mergeAdjacentMainClips = useProjectStore((s) => s.mergeAdjacentMainClips);
  const insertFreezeFrameAtPlayhead = useProjectStore((s) => s.insertFreezeFrameAtPlayhead);
  const showToast = useProjectStore((s) => s.showToast);
  const trackSolo = useProjectStore((s) => s.trackSolo);
  const selectedMainIds = useProjectStore((s) => s.selectedMainIds);
  const multiSelection = useProjectStore((s) => s.multiSelection);
  const setMultiSelection = useProjectStore((s) => s.setMultiSelection);
  const toggleMultiSelectItem = useProjectStore((s) => s.toggleMultiSelectItem);
  const clearMultiSelection = useProjectStore((s) => s.clearMultiSelection);
  const deleteMultiSelection = useProjectStore((s) => s.deleteMultiSelection);
  const toggleMainMultiSelect = useProjectStore((s) => s.toggleMainMultiSelect);
  const clearMainMultiSelect = useProjectStore((s) => s.clearMainMultiSelect);
  const batchUpdateMainClips = useProjectStore((s) => s.batchUpdateMainClips);
  const updateAudioVolumeKeyframes = useProjectStore((s) => s.updateAudioVolumeKeyframes);
  const setTrackSolo = useProjectStore((s) => s.setTrackSolo);
  const voiceMeterRef = useRef<HTMLDivElement | null>(null);
  const bgmMeterRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let raf = 0;
    const step = () => {
      const lv = getAudioMeterLevels();
      if (voiceMeterRef.current) {
        voiceMeterRef.current.style.width = `${Math.round(lv.voice * 100)}%`;
      }
      if (bgmMeterRef.current) {
        bgmMeterRef.current.style.width = `${Math.round(lv.bgm * 100)}%`;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);

  const handleInsertFreezeFrame = async () => {
    const dataUrl = capturePreviewFrameDataUrl();
    if (!dataUrl) {
      showToast('info', bi('当前播放头没有可捕获的预览画面', 'No preview frame available at playhead'));
      return;
    }
    try {
      const asset = await backend.importImageDataUrl(dataUrl, `定格帧_${Math.round(playheadMs / 1000)}s`);
      insertFreezeFrameAtPlayhead(asset, 2000);
      showToast('success', bi('已在播放头处插入 2 秒定格帧', 'Inserted 2s freeze frame at playhead'));
    } catch (err) {
      showToast('error', bi(`插入定格帧失败：${String(err)}`, `Freeze frame failed: ${String(err)}`));
    }
  };

  const [editingMarkerId, setEditingMarkerId] = useState<string | null>(null);
  const [markerDraft, setMarkerDraft] = useState('');
  const getTotalDurationMs = useProjectStore((s) => s.getTotalDurationMs);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [dragMainIdx, setDragMainIdx] = useState<number | null>(null);
  const [dropMainIdx, setDropMainIdx] = useState<number | null>(null);
  const [transPopover, setTransPopover] = useState<TransitionPopoverTarget | null>(null);
  const [snapGuideMs, setSnapGuideMs] = useState<number | null>(null);
  const [snapGuideKind, setSnapGuideKind] = useState<'playhead' | 'main' | 'audio' | 'subtitle' | 'overlay'>('main');
  const tracksAreaRef = useRef<HTMLDivElement | null>(null);
  const didMarqueeRef = useRef(false);
  const [marqueeBox, setMarqueeBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  const totalMultiCount = countMultiSelection(multiSelection);

  const handleLaneEmptyClick = () => {
    // 刚结束矩形框选后的 click 事件不要清空选区
    if (didMarqueeRef.current) {
      didMarqueeRef.current = false;
      return;
    }
    clearMultiSelection();
    setSelection({ kind: 'none' });
  };

  // 跨轨道矩形框选（在轨道空白区域按住左键拖拽即可同时框选视频/音频/字幕/覆盖/标注）
  const handleTracksPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    // 在片段、手柄、标尺、按钮、输入框或音量曲线圆点上按压时不触发框选
    if (
      target.closest(
        '[data-clip-id], [data-timeline-ruler], button, input, select, textarea, svg, a'
      )
    ) {
      return;
    }
    const container = tracksAreaRef.current;
    if (!container) return;

    const startX = e.clientX;
    const startY = e.clientY;
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const baseSel = additive ? useProjectStore.getState().multiSelection : null;
    let dragged = false;

    const collectTargets = (): ClipHitTarget[] => {
      const nodes = container.querySelectorAll<HTMLElement>('[data-clip-id][data-track-kind]');
      const list: ClipHitTarget[] = [];
      nodes.forEach((el) => {
        const id = el.dataset.clipId;
        const kind = el.dataset.trackKind as MultiTrackKind | undefined;
        if (!id || !kind) return;
        const r = el.getBoundingClientRect();
        list.push({
          id,
          kind,
          rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
        });
      });
      return list;
    };

    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragged && Math.hypot(dx, dy) < 4) return;
      dragged = true;
      didMarqueeRef.current = true;

      const cRect = container.getBoundingClientRect();
      const box = normalizeRect(startX, startY, ev.clientX, ev.clientY);
      const clampedLeft = Math.max(cRect.left, box.left);
      const clampedTop = Math.max(cRect.top, box.top);
      const clampedRight = Math.min(cRect.right, box.right);
      const clampedBottom = Math.min(cRect.bottom, box.bottom);
      setMarqueeBox({
        left: clampedLeft - cRect.left,
        top: clampedTop - cRect.top,
        width: Math.max(0, clampedRight - clampedLeft),
        height: Math.max(0, clampedBottom - clampedTop),
      });

      const nextSel = computeMarqueeSelection(box, collectTargets(), baseSel);
      setMultiSelection(nextSel);
    };

    const handleUp = () => {
      setMarqueeBox(null);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      if (dragged) {
        // 确保紧随其后的 click 不会误清选区，并在下一宏任务自动复位
        window.setTimeout(() => {
          didMarqueeRef.current = false;
        }, 0);
      }
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const spans = useMemo(
    () => buildMainSpans(project.cover, project.timeline.mainTrack),
    [project.cover, project.timeline.mainTrack]
  );

  const assetMap = useMemo(
    () => new Map(project.assets.map((a) => [a.id, a])),
    [project.assets]
  );

  const contentDurationMs = getTotalDurationMs();
  const totalMs = Math.max(30_000, contentDurationMs + 10_000);
  const msToPx = (ms: number) => (ms / 1000) * pxPerSecond;
  const pxToMs = (px: number) => (px / pxPerSecond) * 1000;
  const timelineWidth = Math.max(820, msToPx(totalMs));

  // 磁吸对齐计算：收集主轨切点、播放指针、出入点与其他轨道边缘，8px 阈值内自动吸附（按住 Alt 临时关闭）
  const snapMs = (rawMs: number, excludeId?: string, bypassAlt = false): number => {
    if (!snapEnabled || bypassAlt) {
      setSnapGuideMs(null);
      return Math.max(0, Math.round(rawMs));
    }
    const state = useProjectStore.getState();
    const pts: Array<{ ms: number; kind: 'playhead' | 'main' | 'audio' | 'subtitle' | 'overlay' }> = [
      { ms: 0, kind: 'playhead' },
      { ms: state.playheadMs, kind: 'playhead' },
    ];
    if (state.exportRangeInMs !== null) pts.push({ ms: state.exportRangeInMs, kind: 'playhead' });
    if (state.exportRangeOutMs !== null) pts.push({ ms: state.exportRangeOutMs, kind: 'playhead' });
    for (const sp of spans) {
      if (sp.id !== excludeId) {
        pts.push({ ms: sp.startMs, kind: 'main' }, { ms: sp.endMs, kind: 'main' });
      }
    }
    for (const c of state.project.timeline.voiceTrack) {
      if (c.id !== excludeId) {
        pts.push({ ms: c.startMs, kind: 'audio' }, { ms: c.startMs + audioClipDuration(c), kind: 'audio' });
      }
    }
    for (const c of state.project.timeline.bgmTrack) {
      if (c.id !== excludeId) {
        pts.push({ ms: c.startMs, kind: 'audio' }, { ms: c.startMs + audioClipDuration(c), kind: 'audio' });
      }
    }
    for (const c of state.project.timeline.overlayTrack) {
      if (c.id !== excludeId) {
        pts.push({ ms: c.startMs, kind: 'overlay' }, { ms: c.startMs + c.durationMs, kind: 'overlay' });
      }
    }
    for (const c of state.project.timeline.annotationTrack ?? []) {
      if (c.id !== excludeId) {
        pts.push({ ms: c.startMs, kind: 'overlay' }, { ms: c.startMs + c.durationMs, kind: 'overlay' });
      }
    }
    for (const s of state.project.timeline.subtitleTrack) {
      if (s.id !== excludeId) {
        pts.push({ ms: s.startMs, kind: 'subtitle' }, { ms: s.endMs, kind: 'subtitle' });
      }
    }
    for (const m of state.project.timeline.markers ?? []) {
      pts.push({ ms: m.timeMs, kind: 'playhead' });
    }

    const thresholdMs = Math.max(60, pxToMs(8));
    let best: { ms: number; kind: 'playhead' | 'main' | 'audio' | 'subtitle' | 'overlay' } | null = null;
    let bestDist = thresholdMs;
    for (const p of pts) {
      const d = Math.abs(rawMs - p.ms);
      if (d <= bestDist) {
        bestDist = d;
        best = p;
      }
    }
    if (best !== null) {
      setSnapGuideMs(best.ms);
      setSnapGuideKind(best.kind);
      return Math.max(0, Math.round(best.ms));
    }
    setSnapGuideMs(null);
    return Math.max(0, Math.round(rawMs));
  };

  // 自适应标尺主刻度间隔（支持 8 ~ 240 px/s 全范围）
  const tickStepSec =
    pxPerSecond >= 150
      ? 0.5
      : pxPerSecond >= 90
        ? 1
        : pxPerSecond >= 48
          ? 2
          : pxPerSecond >= 22
            ? 5
            : pxPerSecond >= 12
              ? 10
              : 30;

  const ticks = useMemo(() => {
    const out: number[] = [];
    const maxSec = Math.ceil(totalMs / 1000);
    for (let s = 0; s <= maxSec; s = Math.round((s + tickStepSec) * 10) / 10) {
      out.push(Math.round(s * 1000));
    }
    return out;
  }, [totalMs, tickStepSec]);

  // Ctrl+滚轮以鼠标指针为中心缩放；Shift+滚轮横向滚动
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const pointerOffsetX = e.clientX - rect.left;
        const currentPx = useProjectStore.getState().pxPerSecond;
        const anchorSec = (el.scrollLeft + pointerOffsetX) / currentPx;
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        const nextPx = Math.max(8, Math.min(240, Math.round(currentPx * factor)));
        if (nextPx !== currentPx) {
          useProjectStore.getState().setPxPerSecond(nextPx);
          requestAnimationFrame(() => {
            el.scrollLeft = Math.max(0, anchorSec * nextPx - pointerOffsetX);
          });
        }
      } else if (e.shiftKey && Math.abs(e.deltaY) > 0) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // 一键适配全片到可视视口宽度
  const handleFitTimeline = () => {
    const el = scrollRef.current;
    if (!el) return;
    const durSec = Math.max(5, contentDurationMs / 1000);
    const availableW = Math.max(320, el.clientWidth - 48);
    const targetPx = Math.max(8, Math.min(240, Math.floor(availableW / durSec)));
    setPxPerSecond(targetPx);
    el.scrollLeft = 0;
  };

  // 指针拖拽定位（标尺区域）
  const seekFromClientX = (clientX: number) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const rect = scroller.getBoundingClientRect();
    const x = clientX - rect.left + scroller.scrollLeft;
    setPlayheadMs(Math.max(0, pxToMs(x)));
  };

  const hoverRafRef = useRef<number | null>(null);

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setHoverPreviewMs(null);
    seekFromClientX(e.clientX);
  };

  const handleRulerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.buttons === 1) {
      setHoverPreviewMs(null);
      seekFromClientX(e.clientX);
      return;
    }
    const clientX = e.clientX;
    if (hoverRafRef.current !== null) return;
    hoverRafRef.current = window.requestAnimationFrame(() => {
      hoverRafRef.current = null;
      const scroller = scrollRef.current;
      if (!scroller) return;
      const rect = scroller.getBoundingClientRect();
      const x = clientX - rect.left + scroller.scrollLeft;
      const ms = Math.max(0, Math.min(contentDurationMs || 0, pxToMs(x)));
      setHoverPreviewMs(contentDurationMs > 0 ? ms : null);
    });
  };

  const handleRulerPointerLeave = () => {
    if (hoverRafRef.current !== null) {
      window.cancelAnimationFrame(hoverRafRef.current);
      hoverRafRef.current = null;
    }
    setHoverPreviewMs(null);
  };

  // 封面片头右边缘拖拽调整时长
  const startResizeCover = (e: React.PointerEvent, initialDurationMs: number) => {
    e.stopPropagation();
    const startX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const nextDur = Math.max(500, Math.min(8000, Math.round(initialDurationMs + pxToMs(dx))));
      updateCover({ introDurationMs: nextDur });
    };
    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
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
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      toggleMultiSelectItem(track, clipId);
      return;
    }
    clearMultiSelection();
    setSelection({ kind: track, id: clipId });
    const startX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const nextStart = snapMs(initialStartMs + pxToMs(dx), clipId, ev.altKey);
      updateAudioClip(track, clipId, { startMs: nextStart }, false);
    };
    const handleUp = () => {
      setSnapGuideMs(null);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  // 音频片段左边缘拖拽裁剪（调整入点 trimInMs 与 startMs）
  const startTrimAudioLeft = (
    e: React.PointerEvent,
    track: 'voice' | 'bgm',
    clipId: string,
    initialStartMs: number,
    initialTrimInMs: number,
    trimOutMs: number
  ) => {
    e.stopPropagation();
    setSelection({ kind: track, id: clipId });
    const startX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const deltaMs = Math.round(pxToMs(ev.clientX - startX));
      const minDelta = Math.max(-initialTrimInMs, -initialStartMs);
      const maxDelta = trimOutMs - initialTrimInMs - 200;
      const clamped = Math.max(minDelta, Math.min(maxDelta, deltaMs));
      updateAudioClip(
        track,
        clipId,
        {
          startMs: initialStartMs + clamped,
          trimInMs: initialTrimInMs + clamped,
        },
        false
      );
    };
    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  // 音频片段右边缘拖拽裁剪（调整出点 trimOutMs）
  const startTrimAudioRight = (
    e: React.PointerEvent,
    track: 'voice' | 'bgm',
    clipId: string,
    trimInMs: number,
    initialTrimOutMs: number,
    maxAssetDurationMs: number
  ) => {
    e.stopPropagation();
    setSelection({ kind: track, id: clipId });
    const startX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const deltaMs = Math.round(pxToMs(ev.clientX - startX));
      const nextOut = Math.max(
        trimInMs + 200,
        Math.min(maxAssetDurationMs, initialTrimOutMs + deltaMs)
      );
      updateAudioClip(track, clipId, { trimOutMs: nextOut }, false);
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
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      toggleMultiSelectItem('subtitle', subId);
      return;
    }
    clearMultiSelection();
    setSelection({ kind: 'subtitle', id: subId });
    const startX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const nextStart = snapMs(initialStartMs + pxToMs(dx), subId, ev.altKey);
      updateSubtitle(subId, { startMs: nextStart, endMs: nextStart + durationMs }, false);
    };
    const handleUp = () => {
      setSnapGuideMs(null);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const startResizeSubtitleEdge = (
    e: React.PointerEvent,
    subId: string,
    edge: 'left' | 'right',
    initialStartMs: number,
    initialEndMs: number
  ) => {
    e.stopPropagation();
    setSelection({ kind: 'subtitle', id: subId });
    const startX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const deltaMs = Math.round(pxToMs(ev.clientX - startX));
      if (edge === 'left') {
        const nextStart = Math.max(0, Math.min(initialEndMs - 200, initialStartMs + deltaMs));
        updateSubtitle(subId, { startMs: nextStart }, false);
      } else {
        const nextEnd = Math.max(initialStartMs + 200, initialEndMs + deltaMs);
        updateSubtitle(subId, { endMs: nextEnd }, false);
      }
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
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      toggleMultiSelectItem('overlay', clipId);
      return;
    }
    clearMultiSelection();
    setSelection({ kind: 'overlay', id: clipId });
    const startX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const nextStart = snapMs(initialStartMs + pxToMs(dx), clipId, ev.altKey);
      updateOverlayClip(clipId, { startMs: nextStart }, false);
    };
    const handleUp = () => {
      setSnapGuideMs(null);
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

  // 标注/打码轨片段水平移动与右边缘调时长
  const startDragAnnotationClip = (
    e: React.PointerEvent,
    clipId: string,
    initialStartMs: number
  ) => {
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      toggleMultiSelectItem('annotation', clipId);
      return;
    }
    clearMultiSelection();
    setSelection({ kind: 'annotation', id: clipId });
    const startX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const nextStart = snapMs(initialStartMs + pxToMs(dx), clipId, ev.altKey);
      updateAnnotationClip(clipId, { startMs: nextStart }, false);
    };
    const handleUp = () => {
      setSnapGuideMs(null);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const startResizeAnnotationClip = (
    e: React.PointerEvent,
    clipId: string,
    initialDurationMs: number
  ) => {
    e.stopPropagation();
    const startX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const nextDur = Math.max(300, Math.round(initialDurationMs + pxToMs(dx)));
      updateAnnotationClip(clipId, { durationMs: nextDur }, false);
    };
    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  // 删除当前选中片段（支持跨轨道多选批量删除）
  const handleDeleteSelected = () => {
    if (totalMultiCount > 1) {
      const count = deleteMultiSelection();
      showToast(
        'success',
        bi(`已批量删除选中的 ${count} 个片段（可按 Ctrl+Z 撤销）`, `Deleted ${count} selected items`)
      );
      return;
    }
    if (selection.kind === 'main') {
      deleteMainClip(selection.id);
    } else if (selection.kind === 'overlay') {
      deleteOverlayClip(selection.id);
    } else if (selection.kind === 'annotation') {
      deleteAnnotationClip(selection.id);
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

  // 当前打开的页间转场浮窗对应配置
  const activeTransConfig = useMemo(() => {
    if (!transPopover) return null;
    if (transPopover.kind === 'cover') {
      return {
        label: bi('首页封面 → 正片', 'Cover → Main'),
        config: project.cover.transition,
        isCover: true,
      };
    }
    const clip = project.timeline.mainTrack.find((c) => c.id === transPopover.clipId);
    if (!clip) return null;
    return {
      label: bi(`${clip.label} → 下一页`, `${clip.label} → Next`),
      config: clip.transitionOut,
      isCover: false,
    };
  }, [transPopover, project.cover.transition, project.timeline.mainTrack]);

  const zoomPercent = Math.round((pxPerSecond / 48) * 100);

  return (
    <section
      onClick={() => setTransPopover(null)}
      className="h-[346px] shrink-0 bg-[#131315] border-t border-[#252529] flex flex-col select-none relative"
    >
      {/* 时间轴工具栏 */}
      <div className="h-9 shrink-0 px-3 bg-[#161618] border-b border-[#252529] flex items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <button
            onClick={splitSelectedAtPlayhead}
            className="px-2 py-1 rounded text-[11px] text-zinc-200 hover:bg-white/10 flex items-center gap-1 transition"
            title={bi('在播放指针处分割选中片段：支持主画面/音频/水印/字幕 (快捷键 S)', 'Split selected clip at playhead (Shortcut S)')}
          >
            <Scissors className="w-3.5 h-3.5 text-zinc-300" />
            <span>{bi('分割', 'Split')}</span>
          </button>
          <button
            onClick={() => {
              if (selection.kind === 'main') duplicateMainClip(selection.id);
            }}
            disabled={selection.kind !== 'main'}
            className="px-2 py-1 rounded text-[11px] text-zinc-200 hover:bg-white/10 disabled:opacity-30 disabled:pointer-events-none flex items-center gap-1 transition"
            title={bi('复制选中的主画面页 (Ctrl+D)', 'Duplicate selected slide (Ctrl+D)')}
          >
            <Copy className="w-3.5 h-3.5" />
            <span>{bi('复制', 'Duplicate')}</span>
          </button>
          <button
            onClick={handleDeleteSelected}
            disabled={totalMultiCount === 0 && (selection.kind === 'none' || selection.kind === 'cover')}
            className="px-2 py-1 rounded text-[11px] text-zinc-200 hover:text-rose-300 hover:bg-rose-500/10 disabled:opacity-30 disabled:pointer-events-none flex items-center gap-1 transition"
            title={bi('删除选中片段 / 跨轨多选批量删除 (Delete)', 'Delete selected clips (Delete)')}
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>
              {totalMultiCount > 1
                ? bi(`删除 (${totalMultiCount})`, `Delete (${totalMultiCount})`)
                : bi('删除', 'Delete')}
            </span>
          </button>
          <div className="h-3.5 w-px bg-[#2e2e34] mx-1" />
          <button
            onClick={autoMatchAllVoiceToSlides}
            className="px-2 py-1 rounded text-[11px] text-zinc-300 hover:bg-[#222226] flex items-center gap-1 transition"
            title={bi('一键按顺序将多段配音与 PPT 每页 1 对 1 贴合时长', 'Match voice clips 1-to-1 with slides in order')}
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>{bi('1对1配音对齐', '1:1 Voice Sync')}</span>
          </button>
          <button
            onClick={onOpenAiAlign}
            className="px-2 py-1 rounded-md text-[11px] font-medium text-indigo-200 bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 flex items-center gap-1 transition"
            title={bi('使用 whisper.cpp 识别字幕并自动估算长音频 PPT 翻页点', 'Generate subtitles via whisper.cpp & auto-align slides')}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{bi('智能字幕', 'AI Subtitles')}</span>
          </button>
          <button
            onClick={addSubtitleAtPlayhead}
            className="px-2 py-1 rounded-md text-[11px] text-zinc-200 hover:bg-white/10 flex items-center gap-1 transition"
            title={bi('在当前播放指针位置手动插入一条字幕', 'Insert a subtitle at playhead')}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{bi('加字幕', 'Subtitle')}</span>
          </button>
          <div className="h-3.5 w-px bg-[#2e2e34] mx-1" />
          <button
            onClick={toggleSnap}
            className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition border ${
              snapEnabled
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200'
                : 'border-transparent text-zinc-300 hover:text-zinc-100 hover:bg-white/10'
            }`}
            title={bi('磁吸对齐（拖拽时自动吸附切点与指针，按住 Alt 临时关闭）', 'Toggle magnetic snapping (hold Alt to bypass)')}
          >
            <Magnet className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">{bi('磁吸', 'Snap')}</span>
          </button>
          <button
            onClick={toggleRipple}
            className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition border ${
              rippleEnabled
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                : 'border-transparent text-zinc-300 hover:text-zinc-100 hover:bg-white/10'
            }`}
            title={bi('波纹联动：裁剪气口时自动同步收紧字幕、水印与标注时间点', 'Ripple sync: auto-shift subtitles, overlays & annotations when trimming silences')}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">{bi('波纹', 'Ripple')}</span>
          </button>
          <div className="flex items-center gap-0.5 ml-0.5">
            <button
              onClick={() => setExportRangeIn(playheadMs)}
              className={`px-2 py-1 rounded-md text-[10px] font-mono font-semibold border transition ${
                exportRangeInMs !== null
                  ? 'bg-indigo-500/20 border-indigo-400/50 text-indigo-200'
                  : 'border-[#2e2e34] text-zinc-300 hover:text-zinc-100 hover:bg-white/10'
              }`}
              title={bi('标记试导出入点 (快捷键 I)', 'Set Export In point (Shortcut I)')}
            >
              I
            </button>
            <button
              onClick={() => setExportRangeOut(playheadMs)}
              className={`px-2 py-1 rounded-md text-[10px] font-mono font-semibold border transition ${
                exportRangeOutMs !== null
                  ? 'bg-indigo-500/20 border-indigo-400/50 text-indigo-200'
                  : 'border-[#2e2e34] text-zinc-300 hover:text-zinc-100 hover:bg-white/10'
              }`}
              title={bi('标记试导出出点 (快捷键 O)', 'Set Export Out point (Shortcut O)')}
            >
              O
            </button>
            {(exportRangeInMs !== null || exportRangeOutMs !== null) && (
              <button
                onClick={clearExportRange}
                className="p-1 rounded text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10 transition"
                title={bi('清除导出区间标记', 'Clear In/Out range')}
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          <div className="h-3.5 w-px bg-[#2e2e34] mx-1" />
          <button
            onClick={() => addMarkerAtPlayhead()}
            className="px-2 py-1 rounded-md text-[11px] font-medium text-amber-200 hover:bg-amber-500/15 border border-transparent hover:border-amber-500/35 flex items-center gap-1 transition"
            title={bi('在播放指针处打标记点 (快捷键 M)', 'Add timeline marker at playhead (Shortcut M)')}
          >
            <Flag className="w-3 h-3 text-amber-400" />
            <span className="hidden xl:inline">{bi('打点', 'Mark')}</span>
          </button>
          <button
            onClick={() => addRangeMarker()}
            className="px-2 py-1 rounded-md text-[11px] font-medium text-amber-200 hover:bg-amber-500/15 border border-transparent hover:border-amber-500/35 transition"
            title={bi('添加范围标记（优先使用当前 I/O 区间，否则默认 2 秒；快捷键 Shift+M）', 'Add range marker (uses I/O range or 2s; Shift+M)')}
          >
            {bi('范围', 'Range')}
          </button>
          <VoiceoverPunchInButton />
          <button
            onClick={handleInsertFreezeFrame}
            className="px-2 py-1 rounded-md text-[11px] font-medium text-sky-200 hover:bg-sky-500/15 border border-transparent hover:border-sky-500/35 flex items-center gap-1 transition"
            title={bi('捕获当前画面在播放头处插入 2 秒定格帧', 'Capture current frame and insert 2s freeze frame at playhead')}
          >
            <Camera className="w-3 h-3 text-sky-400" />
            <span className="hidden xl:inline">{bi('定格帧', 'Freeze')}</span>
          </button>
          {(project.timeline.markers ?? []).length > 0 && (
            <>
              <button
                onClick={alignMainTrackToMarkers}
                className="px-1.5 py-1 rounded text-[10px] bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 flex items-center gap-1 transition"
                title={bi('按时间轴上的所有标记点一键对齐各页 PPT 翻页切点', 'Align slide cuts to timeline markers')}
              >
                <FastForward className="w-3 h-3" />
                <span>{bi('按标记翻页', 'Align Marks')}</span>
              </button>
              <button
                onClick={clearMarkers}
                className="p-1 rounded text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10 transition"
                title={bi('清除所有标记点', 'Clear all markers')}
              >
                <X className="w-3 h-3" />
              </button>
            </>
          )}
        </div>

        {/* 右侧缩放控制：适配全片 + 缩放滑块 + 倍率显示（支持 Ctrl+滚轮） */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={handleFitTimeline}
            className="px-2 py-1 rounded text-[10px] text-zinc-300 hover:text-white hover:bg-white/10 border border-[#2e2e34] flex items-center gap-1 transition"
            title={bi('一键将整条时间轴适配到当前窗口宽度', 'Fit entire timeline into view')}
          >
            <Maximize2 className="w-3 h-3" />
            <span>{bi('适配全片', 'Fit')}</span>
          </button>
          <button
            onClick={() => setPxPerSecond(Math.round(pxPerSecond / 1.25))}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/5"
            title={bi('缩小时间轴 (Ctrl+-)', 'Zoom out (Ctrl+-)')}
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            min={8}
            max={240}
            step={2}
            value={pxPerSecond}
            onChange={(e) => setPxPerSecond(Number(e.target.value))}
            title={bi('拖动缩放时间轴（亦可在轨道区按 Ctrl + 鼠标滚轮缩放）', 'Drag to zoom timeline (or Ctrl + Wheel)')}
            className="w-24"
          />
          <button
            onClick={() => setPxPerSecond(Math.round(pxPerSecond * 1.25))}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/5"
            title={bi('放大时间轴 (Ctrl+=)', 'Zoom in (Ctrl+=)')}
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <span className="text-[10px] text-zinc-500 tabular-nums w-9 text-right">
            {zoomPercent}%
          </span>
        </div>
      </div>

      {/* 页间转场快捷设置浮窗 */}
      {transPopover && activeTransConfig && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            left: Math.max(
              TRACK_HEADER_W + 12,
              Math.min(
                (scrollRef.current?.clientWidth ?? 600) + TRACK_HEADER_W - 250,
                TRACK_HEADER_W +
                  transPopover.leftPx -
                  (scrollRef.current?.scrollLeft ?? 0) -
                  115
              )
            ),
          }}
          className="absolute bottom-[188px] z-50 w-[264px] rounded-xl bg-[#1c1c1f]/98 border border-[#383840] shadow-2xl shadow-black/75 p-3 space-y-2.5 backdrop-blur-md"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <ArrowRightLeft className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
              <span className="text-[11px] font-semibold text-zinc-100 truncate">
                {activeTransConfig.label}
              </span>
            </div>
            <button
              onClick={() => setTransPopover(null)}
              className="p-0.5 rounded text-zinc-400 hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1">
            {(Object.keys(TRANSITION_LABELS) as TransitionType[]).map((t) => {
              const active = activeTransConfig.config.type === t;
              return (
                <button
                  key={t}
                  onClick={() => {
                    const nextDur =
                      t === 'none'
                        ? 0
                        : Math.max(300, activeTransConfig.config.durationMs || 400);
                    const nextCfg = {
                      ...activeTransConfig.config,
                      type: t,
                      durationMs: nextDur,
                    };
                    if (transPopover.kind === 'cover') {
                      updateCover({ transition: nextCfg });
                    } else {
                      updateMainClip(transPopover.clipId, { transitionOut: nextCfg });
                    }
                  }}
                  className={`py-1 px-1.5 rounded-md text-[10px] border text-left truncate transition ${
                    active
                      ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-medium'
                      : 'bg-[#131315] border-[#2b2b30] text-zinc-300 hover:border-zinc-500'
                  }`}
                >
                  {TRANSITION_LABELS_I18N[locale][t]}
                </button>
              );
            })}
          </div>

          {activeTransConfig.config.type !== 'none' && (
            <div className="space-y-1">
              <div className="flex justify-between text-[10px] text-zinc-400">
                <span>{bi('转场动画时长', 'Transition Duration')}</span>
                <span className="tabular-nums text-zinc-200">
                  {(activeTransConfig.config.durationMs / 1000).toFixed(2)}s
                </span>
              </div>
              <input
                type="range"
                min={100}
                max={1500}
                step={50}
                value={activeTransConfig.config.durationMs}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (transPopover.kind === 'cover') {
                    updateCover({
                      transition: { ...activeTransConfig.config, durationMs: val },
                    });
                  } else {
                    updateMainClip(
                      transPopover.clipId,
                      {
                        transitionOut: { ...activeTransConfig.config, durationMs: val },
                      },
                      false
                    );
                  }
                }}
                className="w-full"
              />
            </div>
          )}

          {/* 翻页自动轻音效 */}
          <div className="space-y-1">
            <div className="text-[10px] text-zinc-400">
              {bi('翻页轻音效（导出自动混音）', 'Page-Turn SFX (Auto Mix)')}
            </div>
            <div className="grid grid-cols-4 gap-1">
              {([
                { v: 'none', zh: '无', en: 'None' },
                { v: 'whoosh', zh: '轻风', en: 'Whoosh' },
                { v: 'flip', zh: '翻纸', en: 'Flip' },
                { v: 'pop', zh: '气泡', en: 'Pop' },
              ] as { v: TransitionSfxType; zh: string; en: string }[]).map((opt) => {
                const curSfx = activeTransConfig.config.sfx ?? 'none';
                const active = curSfx === opt.v;
                return (
                  <button
                    key={opt.v}
                    onClick={() => {
                      const nextCfg = { ...activeTransConfig.config, sfx: opt.v };
                      if (transPopover.kind === 'cover') {
                        updateCover({ transition: nextCfg });
                      } else {
                        updateMainClip(transPopover.clipId, { transitionOut: nextCfg });
                      }
                    }}
                    className={`py-1 rounded text-[10px] border transition ${
                      active
                        ? 'bg-amber-400 border-amber-400 text-[#09090b] font-semibold'
                        : 'bg-[#131315] border-[#2b2b30] text-zinc-300 hover:border-zinc-500'
                    }`}
                  >
                    {bi(opt.zh, opt.en)}
                  </button>
                );
              })}
            </div>
          </div>

          {!activeTransConfig.isCover && (
            <button
              onClick={() => {
                applyTransitionToAllMainClips(activeTransConfig.config);
                setTransPopover(null);
              }}
              className="w-full py-1.5 rounded-md bg-[#26262b] hover:bg-[#303037] border border-[#383840] text-zinc-100 text-[10px] font-medium flex items-center justify-center gap-1 transition"
            >
              <Layers className="w-3 h-3" />
              <span>{bi('一键应用到全部页间', 'Apply to All Cuts')}</span>
            </button>
          )}
        </div>
      )}

      {/* 轨道主体：左侧固定轨道头 + 右侧可横向滚动轨道区 */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* 左侧轨道标签头 */}
        <div
          style={{ width: TRACK_HEADER_W }}
          className="shrink-0 bg-[#161618] border-r border-[#252529] flex flex-col"
        >
          <div className="h-7 border-b border-[#252529] px-2 flex items-center text-[9px] text-zinc-500">
            {bi('Ctrl+滚轮缩放', 'Ctrl+Wheel Zoom')}
          </div>
          <div className="h-[34px] border-b border-[#222226] px-2.5 flex items-center gap-1.5 text-[11px] text-zinc-300">
            <Captions className="w-3.5 h-3.5 text-zinc-400" />
            <span>{bi('字幕轨', 'Subtitles')}</span>
          </div>
          <div className="h-[34px] border-b border-[#222226] px-2.5 flex items-center gap-1.5 text-[11px] text-zinc-300">
            <PictureInPicture2 className="w-3.5 h-3.5 text-zinc-400" />
            <span>{bi('覆盖轨', 'Overlay')}</span>
          </div>
          <div className="h-[28px] border-b border-[#222226] px-2.5 flex items-center gap-1.5 text-[11px] text-rose-200/90">
            <EyeOff className="w-3.5 h-3.5 text-rose-400" />
            <span>{bi('打码/标注', 'Annotate')}</span>
          </div>
          <div className="h-[72px] border-b border-[#222226] px-2.5 flex items-center gap-1.5 text-[11px] text-zinc-200 font-medium">
            <Film className="w-3.5 h-3.5 text-zinc-400" />
            <span>{bi('主画面', 'Main')}</span>
          </div>
          <div className="h-[52px] border-b border-[#222226] px-2 flex flex-col justify-center gap-1 text-[11px] text-zinc-300">
            <div className="flex items-center justify-between gap-1">
              <span className="flex items-center gap-1 truncate">
                <Mic className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span className="truncate">{bi('配音轨', 'Voice')}</span>
              </span>
              <button
                onClick={() => setTrackSolo(trackSolo === 'voice' ? 'none' : 'voice')}
                title={bi('独奏配音轨', 'Solo Voice Track')}
                className={`px-1 py-0.2 rounded text-[9px] font-bold border transition ${
                  trackSolo === 'voice'
                    ? 'bg-emerald-500/25 border-emerald-400 text-emerald-200'
                    : 'border-[#33333a] text-zinc-500 hover:text-zinc-200'
                }`}
              >
                S
              </button>
            </div>
            <div className="h-1 w-full rounded-full bg-white/10 overflow-hidden">
              <div
                ref={voiceMeterRef}
                className="h-full bg-gradient-to-r from-emerald-400 via-amber-300 to-rose-400 transition-[width] duration-75"
                style={{ width: '0%' }}
              />
            </div>
          </div>
          <div className="h-[46px] px-2 flex flex-col justify-center gap-1 text-[11px] text-amber-200">
            <div className="flex items-center justify-between gap-1">
              <span className="flex items-center gap-1 truncate">
                <Music className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className="truncate">{bi('BGM 轨', 'BGM')}</span>
              </span>
              <button
                onClick={() => setTrackSolo(trackSolo === 'bgm' ? 'none' : 'bgm')}
                title={bi('独奏 BGM 轨', 'Solo BGM Track')}
                className={`px-1 py-0.2 rounded text-[9px] font-bold border transition ${
                  trackSolo === 'bgm'
                    ? 'bg-amber-500/25 border-amber-400 text-amber-100'
                    : 'border-[#33333a] text-zinc-500 hover:text-zinc-200'
                }`}
              >
                S
              </button>
            </div>
            <div className="h-1 w-full rounded-full bg-white/10 overflow-hidden">
              <div
                ref={bgmMeterRef}
                className="h-full bg-gradient-to-r from-amber-400 via-orange-400 to-rose-400 transition-[width] duration-75"
                style={{ width: '0%' }}
              />
            </div>
          </div>
        </div>

        {/* 右侧滚动时间轴 */}
        <div ref={scrollRef} className="flex-1 overflow-x-auto overflow-y-hidden relative">
          <div
            ref={tracksAreaRef}
            onPointerDown={handleTracksPointerDown}
            style={{ width: timelineWidth }}
            className="relative min-h-full flex flex-col select-none"
          >
            {/* 时间标尺 */}
            <div
              data-timeline-ruler
              onPointerDown={handleRulerPointerDown}
              onPointerMove={handleRulerPointerMove}
              onPointerLeave={handleRulerPointerLeave}
              className="h-7 border-b border-[#252529] bg-[#161618] relative cursor-ew-resize"
            >
              {hoverPreviewMs !== null && (
                <div
                  style={{ left: msToPx(hoverPreviewMs) }}
                  className="absolute top-0 bottom-0 w-px bg-sky-400/80 pointer-events-none z-20"
                >
                  <span className="absolute -top-0.5 left-1 text-[8px] px-1 rounded bg-sky-500/90 text-white tabular-nums whitespace-nowrap">
                    {formatRulerTick(hoverPreviewMs)}
                  </span>
                </div>
              )}
              {ticks.map((ms) => (
                <div
                  key={ms}
                  style={{ left: msToPx(ms) }}
                  className="absolute top-0 bottom-0 border-l border-[#2e3545] pl-1 text-[9px] leading-none text-zinc-500 tabular-nums pt-0.5 pointer-events-none"
                >
                  {formatRulerTick(ms)}
                </div>
              ))}
              {/* 试导出区间高亮条 (In / Out) */}
              {exportRangeInMs !== null &&
                exportRangeOutMs !== null &&
                exportRangeOutMs > exportRangeInMs && (
                  <div
                    style={{
                      left: msToPx(exportRangeInMs),
                      width: Math.max(4, msToPx(exportRangeOutMs - exportRangeInMs)),
                    }}
                    className="absolute top-0 bottom-0 bg-indigo-500/25 border-x-2 border-indigo-400 pointer-events-none"
                  />
                )}
              {exportRangeInMs !== null && (
                <div
                  style={{ left: msToPx(exportRangeInMs) }}
                  className="absolute top-0 bottom-0 w-0.5 bg-indigo-400 pointer-events-none"
                />
              )}
              {exportRangeOutMs !== null && (
                <div
                  style={{ left: msToPx(exportRangeOutMs) }}
                  className="absolute top-0 bottom-0 w-0.5 bg-indigo-400 pointer-events-none"
                />
              )}
              {/* 时间轴标记点与范围标记（范围标记支持左右拖拽伸缩、平移、双击改名、右键设导出区间） */}
              {(project.timeline.markers ?? []).map((m) => {
                const isRange = typeof m.endMs === 'number' && m.endMs > m.timeMs + 100;
                if (isRange) {
                  const left = msToPx(m.timeMs);
                  const width = Math.max(24, msToPx(m.endMs! - m.timeMs));
                  const isEditing = editingMarkerId === m.id;
                  const startDragRange = (
                    e: React.PointerEvent,
                    mode: 'move' | 'left' | 'right'
                  ) => {
                    e.stopPropagation();
                    if (e.button !== 0 || isEditing) return;
                    const startX = e.clientX;
                    const origStart = m.timeMs;
                    const origEnd = m.endMs!;
                    let moved = false;
                    const onMove = (ev: PointerEvent) => {
                      const dx = ev.clientX - startX;
                      if (Math.abs(dx) > 3) moved = true;
                      if (!moved) return;
                      const deltaMs = Math.round((dx / Math.max(1, pxPerSecond)) * 1000);
                      if (mode === 'left') {
                        const nextStart = Math.max(0, Math.min(origEnd - 250, origStart + deltaMs));
                        updateMarker(m.id, { timeMs: nextStart });
                      } else if (mode === 'right') {
                        const nextEnd = Math.max(origStart + 250, origEnd + deltaMs);
                        updateMarker(m.id, { endMs: nextEnd });
                      } else {
                        const spanLen = origEnd - origStart;
                        const nextStart = Math.max(0, origStart + deltaMs);
                        updateMarker(m.id, { timeMs: nextStart, endMs: nextStart + spanLen });
                      }
                    };
                    const onUp = () => {
                      window.removeEventListener('pointermove', onMove);
                      window.removeEventListener('pointerup', onUp);
                      if (!moved && mode === 'move') {
                        setPlayheadMs(m.timeMs);
                      }
                    };
                    window.addEventListener('pointermove', onMove);
                    window.addEventListener('pointerup', onUp);
                  };
                  return (
                    <div
                      key={m.id}
                      onPointerDown={(e) => startDragRange(e, 'move')}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setEditingMarkerId(m.id);
                        setMarkerDraft(m.label);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setExportRangeIn(m.timeMs);
                        setExportRangeOut(m.endMs!);
                      }}
                      style={{ left, width }}
                      title={`${m.label} (${formatRulerTick(m.timeMs)} – ${formatRulerTick(m.endMs!)}) · ${bi('拖拽平移或伸缩边缘 / 双击改名 / 右键设为导出区间', 'Drag to move or resize / Double-click rename / Right-click set In-Out')}`}
                      className="group absolute bottom-0 h-3 rounded-xs bg-amber-500/40 border border-amber-500/80 text-[8px] leading-none text-amber-100 flex items-center hover:bg-amber-500/55 transition z-20 cursor-grab active:cursor-grabbing select-none"
                    >
                      <div
                        onPointerDown={(e) => startDragRange(e, 'left')}
                        className="w-1.5 h-full shrink-0 cursor-ew-resize hover:bg-amber-300/70"
                      />
                      {isEditing ? (
                        <input
                          autoFocus
                          value={markerDraft}
                          onPointerDown={(e) => e.stopPropagation()}
                          onChange={(e) => setMarkerDraft(e.target.value)}
                          onBlur={() => {
                            const nextLabel = markerDraft.trim();
                            if (nextLabel) updateMarker(m.id, { label: nextLabel });
                            setEditingMarkerId(null);
                          }}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Enter') {
                              const nextLabel = markerDraft.trim();
                              if (nextLabel) updateMarker(m.id, { label: nextLabel });
                              setEditingMarkerId(null);
                            } else if (e.key === 'Escape') {
                              setEditingMarkerId(null);
                            }
                          }}
                          className="flex-1 min-w-0 bg-[#111113] text-zinc-100 px-1 text-[9px] outline-none rounded-xs"
                        />
                      ) : (
                        <span className="flex-1 min-w-0 truncate px-0.5 font-medium">{m.label}</span>
                      )}
                      {!isEditing && (
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteMarker(m.id);
                          }}
                          title={bi('删除范围标记', 'Delete range marker')}
                          className="opacity-0 group-hover:opacity-100 px-0.5 text-amber-200 hover:text-rose-300 transition shrink-0"
                        >
                          ×
                        </button>
                      )}
                      <div
                        onPointerDown={(e) => startDragRange(e, 'right')}
                        className="w-1.5 h-full shrink-0 cursor-ew-resize hover:bg-amber-300/70"
                      />
                    </div>
                  );
                }
                return (
                  <button
                    key={m.id}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      setPlayheadMs(m.timeMs);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      deleteMarker(m.id);
                    }}
                    style={{ left: msToPx(m.timeMs) - 5 }}
                    title={`${m.label} (${formatRulerTick(m.timeMs)}) · ${bi('单击跳转 / 双击删除', 'Click to seek / Double-click to delete')}`}
                    className="absolute bottom-0.5 w-2.5 h-2.5 rotate-45 bg-amber-400 border border-amber-100 shadow hover:scale-125 transition z-20"
                  />
                );
              })}
            </div>

            {/* 字幕轨道（可交互拖拽/左右边缘调时长/选中编辑） */}
            <div
              onClick={handleLaneEmptyClick}
              className="h-[34px] border-b border-[#1d212b] relative bg-[#131315]"
            >
              {project.timeline.subtitleTrack.length === 0 ? (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenAiAlign();
                  }}
                  className="h-full px-3 text-[10px] text-zinc-500 hover:text-zinc-300 flex items-center gap-1 transition"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>{bi('点击此处用 whisper.cpp 一键生成中英字幕与翻页点，或点上方「+ 加字幕」手动添加', 'Use whisper.cpp here for one-click bilingual subtitles & slide alignment, or click + above to add manually')}</span>
                </button>
              ) : (
                project.timeline.subtitleTrack.map((sub) => {
                  const dur = Math.max(250, sub.endMs - sub.startMs);
                  const left = msToPx(sub.startMs);
                  const width = Math.max(24, msToPx(dur));
                  const isMulti = isInMultiSelection(multiSelection, 'subtitle', sub.id);
                  const isSelected =
                    selection.kind === 'subtitle' && selection.id === sub.id;
                  return (
                    <div
                      key={sub.id}
                      data-track-kind="subtitle"
                      data-clip-id={sub.id}
                      onPointerDown={(e) =>
                        startDragSubtitle(e, sub.id, sub.startMs, dur)
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        if (e.ctrlKey || e.metaKey || e.shiftKey) return;
                        setSelection({ kind: 'subtitle', id: sub.id });
                        setPlayheadMs(sub.startMs);
                      }}
                      style={{ left, width }}
                      title={sub.text}
                      className={`absolute top-1 bottom-1 rounded px-2 flex items-center text-[10px] truncate cursor-grab active:cursor-grabbing border transition ${
                        isMulti
                          ? 'bg-sky-500/45 border-sky-300 text-white ring-2 ring-sky-400/90'
                          : isSelected
                          ? 'bg-sky-500/35 border-sky-300 text-white ring-1 ring-sky-300/70'
                          : 'bg-sky-900/45 border-sky-500/45 text-sky-100 hover:border-sky-300/70'
                      }`}
                    >
                      <div
                        onPointerDown={(e) =>
                          startResizeSubtitleEdge(e, sub.id, 'left', sub.startMs, sub.endMs)
                        }
                        title={bi('拖动调整字幕开始时间', 'Drag to adjust subtitle start')}
                        className="absolute left-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-sky-300/80"
                      />
                      <span className="truncate">{sub.text}</span>
                      <div
                        onPointerDown={(e) =>
                          startResizeSubtitleEdge(e, sub.id, 'right', sub.startMs, sub.endMs)
                        }
                        title={bi('拖动调整字幕结束时间', 'Drag to adjust subtitle end')}
                        className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-sky-300/80"
                      />
                    </div>
                  );
                })
              )}
            </div>

            {/* 覆盖轨道（Logo 水印 / 图片叠加 / 外部视频画中画） */}
            <div
              onClick={handleLaneEmptyClick}
              className="h-[34px] border-b border-[#1d212b] relative bg-[#12101a]"
            >
              {project.timeline.overlayTrack.length === 0 ? (
                <div className="h-full px-3 flex items-center text-[10px] text-zinc-600">
                  {bi('在左侧素材卡片悬停点击画中画图标，可叠加 Logo 水印或外部视频', 'Hover a media card on the left and click the PiP icon to overlay a logo or external video')}
                </div>
              ) : (
                project.timeline.overlayTrack.map((oc) => {
                  const left = msToPx(oc.startMs);
                  const width = Math.max(24, msToPx(oc.durationMs));
                  const isMulti = isInMultiSelection(multiSelection, 'overlay', oc.id);
                  const isSelected =
                    selection.kind === 'overlay' && selection.id === oc.id;
                  return (
                    <div
                      key={oc.id}
                      data-track-kind="overlay"
                      data-clip-id={oc.id}
                      onPointerDown={(e) =>
                        startDragOverlayClip(e, oc.id, oc.startMs)
                      }
                      onClick={(e) => e.stopPropagation()}
                      style={{ left, width }}
                      className={`absolute top-1 bottom-1 rounded px-1.5 flex items-center text-[10px] truncate cursor-grab active:cursor-grabbing border transition ${
                        isMulti
                          ? 'bg-sky-500/40 border-sky-300 text-white ring-2 ring-sky-400/90'
                          : isSelected
                          ? 'bg-fuchsia-500/35 border-fuchsia-300 text-white ring-1 ring-fuchsia-300/70'
                          : 'bg-fuchsia-950/60 border-fuchsia-500/45 text-fuchsia-100 hover:border-fuchsia-300/70'
                      }`}
                    >
                      <span className="truncate pr-2">{oc.label}</span>
                      <div
                        onPointerDown={(e) =>
                          startResizeOverlayClip(e, oc.id, oc.durationMs)
                        }
                        title={bi('拖动调整水印/画中画持续时长', 'Drag to adjust overlay duration')}
                        className="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-fuchsia-300/70"
                      />
                    </div>
                  );
                })
              )}
            </div>

            {/* 隐私打码与画面标注轨道 */}
            <div
              onClick={handleLaneEmptyClick}
              className="h-[28px] border-b border-[#1d212b] relative bg-[#151114]"
            >
              {(project.timeline.annotationTrack ?? []).length === 0 ? (
                <div className="h-full px-3 flex items-center text-[10px] text-zinc-600">
                  {bi(
                    '点击预览画布上方「聚光灯 / 荧光笔 / 打码 / 红框 / 箭头 / 标签」可添加知识演示标注',
                    'Use Spot / Mark / Blur / Box / Arrow / Text above preview to add annotations'
                  )}
                </div>
              ) : (
                (project.timeline.annotationTrack ?? []).map((ann) => {
                  const left = msToPx(ann.startMs);
                  const width = Math.max(24, msToPx(ann.durationMs));
                  const isMulti = isInMultiSelection(multiSelection, 'annotation', ann.id);
                  const isSelected =
                    selection.kind === 'annotation' && selection.id === ann.id;
                  const kindTag =
                    ann.kind === 'spotlight'
                      ? bi('聚光灯', 'Spot')
                      : ann.kind === 'highlight'
                        ? bi('荧光笔', 'Mark')
                        : ann.kind === 'blur'
                          ? bi('打码', 'Blur')
                          : ann.kind === 'box'
                            ? bi('红框', 'Box')
                            : ann.kind === 'arrow'
                              ? bi('箭头', 'Arrow')
                              : bi('标签', 'Text');
                  return (
                    <div
                      key={ann.id}
                      data-track-kind="annotation"
                      data-clip-id={ann.id}
                      onPointerDown={(e) =>
                        startDragAnnotationClip(e, ann.id, ann.startMs)
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        if (e.ctrlKey || e.metaKey || e.shiftKey) return;
                        setSelection({ kind: 'annotation', id: ann.id });
                        setPlayheadMs(ann.startMs);
                      }}
                      style={{ left, width }}
                      className={`absolute top-1 bottom-1 rounded px-1.5 flex items-center text-[10px] truncate cursor-grab active:cursor-grabbing border transition ${
                        isMulti
                          ? 'bg-sky-500/40 border-sky-300 text-white ring-2 ring-sky-400/90'
                          : isSelected
                          ? 'bg-rose-500/35 border-rose-300 text-white ring-1 ring-rose-300/70'
                          : 'bg-rose-950/60 border-rose-500/45 text-rose-100 hover:border-rose-300/70'
                      }`}
                    >
                      <span className="truncate pr-2">
                        [{kindTag}] {ann.text || ann.label}
                      </span>
                      <div
                        onPointerDown={(e) =>
                          startResizeAnnotationClip(e, ann.id, ann.durationMs)
                        }
                        title={bi('拖动调整标注持续时长', 'Drag to resize annotation duration')}
                        className="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-rose-300/70"
                      />
                    </div>
                  );
                })
              )}
            </div>

            {/* 主画面轨道（首页封面片头 + PPT 页面 + 页间转场快捷按钮） */}
            <div
              onClick={handleLaneEmptyClick}
              className="h-[72px] border-b border-[#1d212b] relative bg-[#0f1217]"
            >
              {spans.map((span, spanIdx) => {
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

                const hasNext = spanIdx < spans.length - 1;
                const transType: TransitionType =
                  span.kind === 'cover'
                    ? project.cover.transition.type
                    : (span.clip?.transitionOut.type ?? 'none');
                const hasActiveTrans = transType !== 'none';
                const seamPx = left + width;

                return (
                  <div key={span.id}>
                    <div
                      data-track-kind={span.kind === 'main' ? 'main' : undefined}
                      data-clip-id={span.kind === 'main' ? span.id : undefined}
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
                        setTransPopover(null);
                        if (span.kind !== 'cover' && (e.ctrlKey || e.metaKey || e.shiftKey)) {
                          toggleMainMultiSelect(span.id, e.shiftKey);
                          return;
                        }
                        clearMainMultiSelect();
                        setSelection(
                          span.kind === 'cover'
                            ? { kind: 'cover' }
                            : { kind: 'main', id: span.id }
                        );
                      }}
                      style={{ left, width: width - 1 }}
                      data-keep-dark
                      className={`absolute top-1.5 bottom-1.5 rounded-md overflow-hidden border transition cursor-pointer group ${
                        span.kind === 'cover'
                          ? isSelected
                            ? 'border-amber-400 ring-1 ring-amber-400/70'
                            : 'border-amber-500/50 hover:border-amber-400'
                          : selectedMainIds.includes(span.id)
                            ? 'border-sky-400 ring-2 ring-sky-400/80'
                            : isSelected
                              ? 'border-violet-400 ring-1 ring-violet-400/80'
                              : dropMainIdx === mainIdx
                                ? 'border-teal-400 ring-2 ring-teal-400/60'
                                : 'border-[#323a4c] hover:border-violet-400/70'
                      } bg-[#1f1f23]`}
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
                      <div className="relative z-10 h-full px-1.5 py-1 flex flex-col justify-between bg-gradient-to-t from-black/75 via-black/20 to-black/45">
                        <span className="text-[10px] font-medium text-white truncate drop-shadow">
                          {span.kind === 'cover' ? bi('首页封面', 'Cover') : span.label}
                        </span>
                        <span className="text-[9px] text-zinc-200/85 tabular-nums">
                          {(span.durationMs / 1000).toFixed(1)}s
                        </span>
                      </div>

                      {/* 右边缘拖拽缩放时长手柄（封面与主画面均支持） */}
                      {span.kind === 'cover' ? (
                        <div
                          onPointerDown={(e) =>
                            startResizeCover(e, project.cover.introDurationMs)
                          }
                          title={bi('拖动调整首页封面片头时长', 'Drag to adjust cover intro duration')}
                          className="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize bg-transparent hover:bg-amber-400/70 z-20"
                        />
                      ) : (
                        span.clip && (
                          <div
                            onPointerDown={(e) =>
                              startResizeMainClip(e, span.id, span.clip!.durationMs)
                            }
                            title={bi('拖动调整该页停留时长', 'Drag to adjust slide duration')}
                            className="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize bg-transparent hover:bg-violet-400/70 z-20"
                          />
                        )
                      )}
                    </div>

                    {/* 相邻同源连续片段切口一键合并按钮 */}
                    {hasNext &&
                      span.kind === 'main' &&
                      span.clip &&
                      spans[spanIdx + 1]?.kind === 'main' &&
                      spans[spanIdx + 1]?.clip &&
                      canMergeMainClips(span.clip, spans[spanIdx + 1].clip!) && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            if (mergeAdjacentMainClips(span.clip!.id)) {
                              showToast('success', bi('已无损合并相邻切口', 'Merged contiguous clips'));
                            }
                          }}
                          style={{ left: seamPx - 9 }}
                          title={bi('合并相邻连续同源切口（保留关键帧）', 'Merge contiguous clips from same source')}
                          className="absolute top-1 z-25 w-[18px] h-[18px] rounded-full flex items-center justify-center bg-emerald-600 hover:bg-emerald-500 border border-emerald-200 text-white shadow-md transition hover:scale-110"
                        >
                          <Merge className="w-2.5 h-2.5" />
                        </button>
                      )}

                    {/* 页间转场快捷徽章按钮 */}
                    {hasNext && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setTransPopover((prev) => {
                            if (
                              prev &&
                              ((span.kind === 'cover' && prev.kind === 'cover') ||
                                (span.kind === 'main' &&
                                  prev.kind === 'main' &&
                                  prev.clipId === span.id))
                            ) {
                              return null;
                            }
                            return span.kind === 'cover'
                              ? { kind: 'cover', leftPx: seamPx }
                              : { kind: 'main', clipId: span.id, leftPx: seamPx };
                          });
                        }}
                        style={{ left: seamPx - 10 }}
                        title={bi(`页间动画：${TRANSITION_LABELS[transType]}（点击切换或批量应用）`, `Transition: ${transType} (click to change or apply to all)`)}
                        className={`absolute top-1/2 -translate-y-1/2 z-25 w-5 h-5 rounded-full flex items-center justify-center border shadow-md transition hover:scale-110 ${
                          hasActiveTrans
                            ? 'bg-violet-600 border-violet-300 text-white'
                            : 'bg-[#1a1f2b] border-[#3a4358] text-zinc-400 hover:text-white hover:border-violet-400'
                        }`}
                      >
                        <ArrowRightLeft className="w-2.5 h-2.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {/* 配音波形轨道（支持整体拖动 + 左右边缘裁剪入出点） */}
            <div
              onClick={handleLaneEmptyClick}
              className="h-[52px] border-b border-[#1d212b] relative bg-[#0e1215]"
            >
              {project.timeline.voiceTrack.map((clip) => {
                const asset = assetMap.get(clip.assetId);
                const dur = audioClipDuration(clip);
                const maxDur = Math.max(clip.trimOutMs, asset?.durationMs ?? clip.trimOutMs);
                const left = msToPx(clip.startMs);
                const width = Math.max(18, msToPx(dur));
                const isMulti = isInMultiSelection(multiSelection, 'voice', clip.id);
                const isSelected =
                  selection.kind === 'voice' && selection.id === clip.id;

                return (
                  <div
                    key={clip.id}
                    data-track-kind="voice"
                    data-clip-id={clip.id}
                    onPointerDown={(e) =>
                      startDragAudioClip(e, 'voice', clip.id, clip.startMs)
                    }
                    onClick={(e) => e.stopPropagation()}
                    style={{ left, width }}
                    className={`absolute top-1 bottom-1 rounded-md overflow-hidden border cursor-grab active:cursor-grabbing ${
                      clip.muted ? 'opacity-40' : ''
                    } ${
                      isMulti
                        ? 'border-sky-400 ring-2 ring-sky-400/90 bg-teal-950/80'
                        : isSelected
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
                          color="var(--wave-voice)"
                        />
                      </div>
                    )}
                    <div
                      onPointerDown={(e) =>
                        startTrimAudioLeft(
                          e,
                          'voice',
                          clip.id,
                          clip.startMs,
                          clip.trimInMs,
                          clip.trimOutMs
                        )
                      }
                      title={bi('拖动裁剪配音开头', 'Drag to trim voice start')}
                      className="absolute left-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-teal-300/75 z-20"
                    />
                    <div className="relative z-10 px-2 py-0.5 flex items-center justify-between text-[10px] text-teal-100 truncate pointer-events-none">
                      <span className="truncate drop-shadow">{clip.label}</span>
                    </div>
                    {(isSelected || (clip.volumeKeyframes && clip.volumeKeyframes.length > 0)) && (
                      <AudioVolumeEnvelopeSvg
                        durationMs={dur}
                        widthPx={width}
                        heightPx={44}
                        keyframes={clip.volumeKeyframes}
                        strokeColor="#2dd4bf"
                        onChange={(kfs) => updateAudioVolumeKeyframes('voice', clip.id, kfs)}
                      />
                    )}
                    <div
                      onPointerDown={(e) =>
                        startTrimAudioRight(
                          e,
                          'voice',
                          clip.id,
                          clip.trimInMs,
                          clip.trimOutMs,
                          maxDur
                        )
                      }
                      title={bi('拖动裁剪配音结尾', 'Drag to trim voice end')}
                      className="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-teal-300/75 z-20"
                    />
                  </div>
                );
              })}
            </div>

            {/* 背景音乐 BGM 轨道（支持整体拖动 + 左右边缘裁剪入出点） */}
            <div
              onClick={handleLaneEmptyClick}
              className="h-[46px] relative bg-[#11100d]"
            >
              {project.timeline.bgmTrack.map((clip) => {
                const asset = assetMap.get(clip.assetId);
                const dur = audioClipDuration(clip);
                const maxDur = Math.max(clip.trimOutMs, asset?.durationMs ?? clip.trimOutMs);
                const left = msToPx(clip.startMs);
                const width = Math.max(18, msToPx(dur));
                const isMulti = isInMultiSelection(multiSelection, 'bgm', clip.id);
                const isSelected =
                  selection.kind === 'bgm' && selection.id === clip.id;

                return (
                  <div
                    key={clip.id}
                    data-track-kind="bgm"
                    data-clip-id={clip.id}
                    onPointerDown={(e) =>
                      startDragAudioClip(e, 'bgm', clip.id, clip.startMs)
                    }
                    onClick={(e) => e.stopPropagation()}
                    style={{ left, width }}
                    className={`absolute top-1 bottom-1 rounded-md overflow-hidden border cursor-grab active:cursor-grabbing ${
                      clip.muted ? 'opacity-40' : ''
                    } ${
                      isMulti
                        ? 'border-sky-400 ring-2 ring-sky-400/90 bg-amber-950/80'
                        : isSelected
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
                          color="var(--wave-bgm)"
                        />
                      </div>
                    )}
                    <div
                      onPointerDown={(e) =>
                        startTrimAudioLeft(
                          e,
                          'bgm',
                          clip.id,
                          clip.startMs,
                          clip.trimInMs,
                          clip.trimOutMs
                        )
                      }
                      title={bi('拖动裁剪 BGM 开头', 'Drag to trim BGM start')}
                      className="absolute left-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-amber-300/75 z-20"
                    />
                    <div className="relative z-10 px-2 py-0.5 text-[10px] text-amber-100 truncate drop-shadow pointer-events-none">
                      {clip.label}
                    </div>
                    {(isSelected || (clip.volumeKeyframes && clip.volumeKeyframes.length > 0)) && (
                      <AudioVolumeEnvelopeSvg
                        durationMs={dur}
                        widthPx={width}
                        heightPx={38}
                        keyframes={clip.volumeKeyframes}
                        strokeColor="#fbbf24"
                        onChange={(kfs) => updateAudioVolumeKeyframes('bgm', clip.id, kfs)}
                      />
                    )}
                    <div
                      onPointerDown={(e) =>
                        startTrimAudioRight(
                          e,
                          'bgm',
                          clip.id,
                          clip.trimInMs,
                          clip.trimOutMs,
                          maxDur
                        )
                      }
                      title={bi('拖动裁剪 BGM 结尾', 'Drag to trim BGM end')}
                      className="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-amber-300/75 z-20"
                    />
                  </div>
                );
              })}
            </div>

            {/* 可编辑按键提示轨（仅当片段记录了 keyHints 时显示，支持悬停试听与左右拖拽裁剪） */}
            {spans.some((sp) => sp.kind === 'main' && (sp.clip?.keyHints?.length ?? 0) > 0) && (
              <div className="h-6 border-t border-[#252529] bg-[#131317] relative shrink-0">
                {spans.flatMap((sp) => {
                  if (sp.kind !== 'main' || !sp.clip?.keyHints?.length) return [];
                  const speed = Math.max(0.25, Math.min(4, sp.clip.speed ?? 1));
                  const trimIn = sp.clip.trimInMs ?? 0;
                  const maxRawMs = trimIn + sp.durationMs * speed;
                  const beginDrag = (
                    e: React.PointerEvent,
                    mode: 'move' | 'resize-l' | 'resize-r',
                    idx: number,
                    origTimeMs: number,
                    origDurMs: number
                  ) => {
                    e.stopPropagation();
                    e.preventDefault();
                    const startX = e.clientX;
                    let moved = false;
                    let lastTime = origTimeMs;
                    let lastDur = origDurMs;
                    const onMove = (ev: PointerEvent) => {
                      const dx = ev.clientX - startX;
                      if (Math.abs(dx) > 2) moved = true;
                      const deltaRawMs = (dx / Math.max(10, pxPerSecond)) * 1000 * speed;
                      if (mode === 'move') {
                        lastTime = Math.max(
                          trimIn,
                          Math.min(maxRawMs - 200, Math.round(origTimeMs + deltaRawMs))
                        );
                        lastDur = origDurMs;
                      } else if (mode === 'resize-l') {
                        const origEnd = origTimeMs + origDurMs;
                        lastTime = Math.max(
                          trimIn,
                          Math.min(origEnd - 200, Math.round(origTimeMs + deltaRawMs))
                        );
                        lastDur = Math.max(200, Math.min(8000, origEnd - lastTime));
                      } else {
                        lastTime = origTimeMs;
                        lastDur = Math.max(
                          200,
                          Math.min(8000, maxRawMs - origTimeMs, Math.round(origDurMs + deltaRawMs))
                        );
                      }
                      updateKeyHint(sp.id, idx, { timeMs: lastTime, durationMs: lastDur }, false);
                    };
                    const onUp = () => {
                      window.removeEventListener('pointermove', onMove);
                      window.removeEventListener('pointerup', onUp);
                      if (moved) {
                        updateKeyHint(sp.id, idx, { timeMs: lastTime, durationMs: lastDur }, true);
                      }
                    };
                    window.addEventListener('pointermove', onMove);
                    window.addEventListener('pointerup', onUp);
                  };
                  return sp.clip.keyHints.map((kh, idx) => {
                    const localMs = (kh.timeMs - trimIn) / speed;
                    if (localMs < 0 || localMs > sp.durationMs) return null;
                    const tMs = sp.startMs + localMs;
                    const durMs = Math.max(200, kh.durationMs ?? 1200);
                    const chipW = Math.max(48, Math.round((durMs / speed / 1000) * pxPerSecond));
                    return (
                      <div
                        key={`${sp.id}-kh-${idx}`}
                        style={{ left: msToPx(tMs), width: chipW }}
                        onMouseEnter={() => {
                          playSfxPreview('key');
                        }}
                        onPointerDown={(e) => beginDrag(e, 'move', idx, kh.timeMs, durMs)}
                        title={bi(
                          bi(`${kh.label}（${(durMs / 1000).toFixed(1)}s）— 悬停试听，拖动移动，拉边缘裁剪`, `${kh.label} (${(durMs / 1000).toFixed(1)}s) — hover to preview, drag to move, pull edges to trim`),
                          `${kh.label} (${(durMs / 1000).toFixed(1)}s) — hover to audition, drag to move/trim`
                        )}
                        className="absolute top-0.5 h-5 flex items-center justify-between px-1.5 rounded bg-violet-500/25 border border-violet-400/50 text-[9px] text-violet-100 whitespace-nowrap overflow-hidden z-10 group cursor-grab active:cursor-grabbing select-none"
                      >
                        <span
                          onPointerDown={(e) => beginDrag(e, 'resize-l', idx, kh.timeMs, durMs)}
                          className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-violet-300/60"
                        />
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setPlayheadMs(tMs);
                            playSfxPreview('key');
                          }}
                          className="font-mono hover:text-white truncate pl-0.5"
                          title={bi('跳转到该按键提示并试听', 'Jump to hint & audition')}
                        >
                          {kh.label}
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteKeyHint(sp.id, idx);
                          }}
                          className="text-violet-300/70 hover:text-rose-300 ml-0.5 shrink-0 pr-0.5"
                          title={bi('删除此按键提示', 'Remove hint')}
                        >
                          ×
                        </button>
                        <span
                          onPointerDown={(e) => beginDrag(e, 'resize-r', idx, kh.timeMs, durMs)}
                          className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-violet-300/60"
                        />
                      </div>
                    );
                  });
                })}
              </div>
            )}

            {/* 彩色智能磁吸对齐参考竖线 */}
            {snapGuideMs !== null && (
              <div
                style={{ left: msToPx(snapGuideMs) }}
                className={`absolute top-0 bottom-0 w-px pointer-events-none z-25 ${
                  snapGuideKind === 'subtitle'
                    ? 'bg-emerald-400/95 shadow-[0_0_6px_rgba(52,211,153,0.85)]'
                    : snapGuideKind === 'audio'
                    ? 'bg-amber-400/95 shadow-[0_0_6px_rgba(251,191,36,0.85)]'
                    : snapGuideKind === 'playhead'
                    ? 'bg-indigo-400/95 shadow-[0_0_6px_rgba(129,140,248,0.85)]'
                    : 'bg-cyan-400/90 shadow-[0_0_6px_rgba(34,211,238,0.8)]'
                }`}
              />
            )}

            {/* 红色播放指针竖线 */}
            <div
              style={{ left: msToPx(playheadMs) }}
              className="absolute top-0 bottom-0 w-px bg-rose-400 pointer-events-none z-30"
            >
              <div className="w-2.5 h-2.5 -ml-[4.5px] bg-rose-400 rounded-b-sm shadow" />
            </div>

            {/* 跨轨道矩形框选指示框 */}
            {marqueeBox && (
              <div
                style={{
                  left: marqueeBox.left,
                  top: marqueeBox.top,
                  width: marqueeBox.width,
                  height: marqueeBox.height,
                }}
                className="absolute pointer-events-none z-40 rounded-sm border border-sky-400/90 bg-sky-400/18 shadow-[0_0_0_1px_rgba(56,189,248,0.2)]"
              />
            )}
          </div>
        </div>
      </div>

      {/* 跨轨道多选批量操作浮动条 */}
      {totalMultiCount > 1 && (
        <div
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 px-3.5 py-2 rounded-xl border shadow-2xl backdrop-blur-md text-[11px] flex-wrap"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--bg-panel) 95%, transparent)',
            borderColor: 'rgba(56, 189, 248, 0.45)',
            color: 'var(--text-primary)',
          }}
        >
          <span className="font-semibold text-sky-400">
            {bi(`已框选/多选 ${totalMultiCount} 项`, `${totalMultiCount} selected`)}
          </span>
          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            {[
              multiSelection.main.length > 0 && bi(`主轨 ${multiSelection.main.length}`, `Main ${multiSelection.main.length}`),
              multiSelection.voice.length > 0 && bi(`配音 ${multiSelection.voice.length}`, `Voice ${multiSelection.voice.length}`),
              multiSelection.bgm.length > 0 && bi(`BGM ${multiSelection.bgm.length}`, `BGM ${multiSelection.bgm.length}`),
              multiSelection.subtitle.length > 0 && bi(`字幕 ${multiSelection.subtitle.length}`, `Sub ${multiSelection.subtitle.length}`),
              multiSelection.overlay.length > 0 && bi(`覆盖 ${multiSelection.overlay.length}`, `Ov ${multiSelection.overlay.length}`),
              multiSelection.annotation.length > 0 && bi(`标注 ${multiSelection.annotation.length}`, `Ann ${multiSelection.annotation.length}`),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {multiSelection.main.length > 1 && (
            <>
              <span className="opacity-30">|</span>
              {[1, 1.25, 1.5, 2].map((spd) => (
                <button
                  key={spd}
                  type="button"
                  onClick={() => {
                    batchUpdateMainClips(multiSelection.main, { speed: spd });
                    showToast('success', bi(`已批量将 ${multiSelection.main.length} 个主轨片段设为 ${spd}×`, `Set ${spd}x speed`));
                  }}
                  className="px-2 py-0.5 rounded border hover:bg-white/10"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  {spd}×
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  batchUpdateMainClips(multiSelection.main, {
                    transitionOut: { type: 'whipPan', durationMs: 400 },
                  });
                  showToast('success', bi('已批量应用甩镜转场', 'Applied Whip Pan transition'));
                }}
                className="px-2 py-0.5 rounded border hover:bg-white/10"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {bi('批量甩镜', 'Whip Pan')}
              </button>
            </>
          )}
          <span className="opacity-30">|</span>
          <button
            type="button"
            onClick={() => {
              const count = deleteMultiSelection();
              showToast('success', bi(`已批量删除选中的 ${count} 个片段（可按 Ctrl+Z 撤销）`, `Deleted ${count} selected items`));
            }}
            className="px-2.5 py-0.5 rounded bg-rose-500/20 text-rose-400 border border-rose-500/40 hover:bg-rose-500/30 font-medium"
          >
            {bi('批量删除 (Delete)', 'Delete All')}
          </button>
          <button
            type="button"
            onClick={() => clearMultiSelection()}
            className="px-1.5 py-0.5 rounded hover:bg-white/10"
            style={{ color: 'var(--text-muted)' }}
          >
            {bi('取消', 'Clear')}
          </button>
        </div>
      )}
    </section>
  );
}
