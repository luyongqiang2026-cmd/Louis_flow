import { create } from 'zustand';

import {
  autoAlignAudioToSlides,
  naturalCompare,
  repackLinkedAudio,
  splitAudioClipAt,
} from '../lib/alignment';
import { planAutoZoomKeyframes } from '../lib/autoZoom';
import { audioClipDuration, buildMainSpans, computeTotalDurationMs, uid } from '../lib/time';
import type {
  AnnotationClip,
  AnnotationKind,
  AspectRatio,
  Asset,
  AudioClip,
  CoverConfig,
  DepsStatus,
  FinalizeRecordingResult,
  MainClip,
  OverlayClip,
  Project,
  ProjectTemplate,
  Selection,
  SilenceRegion,
  SlideAlignmentResult,
  SlideTtsOutput,
  SubtitleItem,
  TimelineMarker,
  TransitionConfig,
} from '../types/project';

/**
 * LouisFlow 全局工程状态管理（Zustand + 撤销/重做历史栈）
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

const MAX_HISTORY = 40;

function nowString(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 创建默认空白工程 */
export function createEmptyProject(): Project {
  const now = nowString();
  return {
    version: '1.0.0',
    meta: {
      name: '未命名演示视频',
      aspectRatio: '16:9',
      width: 1920,
      height: 1080,
      fps: 30,
      createdAt: now,
      updatedAt: now,
    },
    cover: {
      assetId: null,
      introDurationMs: 2000,
      transition: { type: 'dissolve', durationMs: 500 },
      embedAsThumbnail: true,
    },
    assets: [],
    timeline: {
      mainTrack: [],
      voiceTrack: [],
      bgmTrack: [],
      overlayTrack: [],
      subtitleTrack: [],
      annotationTrack: [],
    },
  };
}

export interface CutRangeInput {
  startMs: number;
  endMs: number;
}

export interface CutTimeRangesPreview {
  cutCount: number;
  mergedRanges: Array<{ startMs: number; endMs: number; durationMs: number }>;
  totalRemovedMs: number;
  originalDurationMs: number;
  remainingDurationMs: number;
  affectedSubtitles: number;
  shortRemnants: Array<{ track: 'main' | 'voice'; label: string; durationMs: number }>;
}

/** 归一化、裁剪并合并重叠或相邻（<= 40ms）的切除区间 */
function mergeCutRanges(ranges: CutRangeInput[], maxMs: number): Array<{ startMs: number; endMs: number }> {
  const cleaned = ranges
    .map((r) => ({
      startMs: Math.max(0, Math.min(maxMs, Math.round(r.startMs))),
      endMs: Math.max(0, Math.min(maxMs, Math.round(r.endMs))),
    }))
    .filter((r) => r.endMs - r.startMs >= 60)
    .sort((a, b) => a.startMs - b.startMs);

  const merged: Array<{ startMs: number; endMs: number }> = [];
  for (const r of cleaned) {
    const prev = merged[merged.length - 1];
    if (prev && r.startMs <= prev.endMs + 40) {
      prev.endMs = Math.max(prev.endMs, r.endMs);
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

/** 将切除前的时间轴毫秒坐标映射到切除后的新时间轴位置 */
function mapTimeAfterCuts(timeMs: number, cuts: Array<{ startMs: number; endMs: number }>): number {
  let removed = 0;
  for (const c of cuts) {
    if (c.endMs <= timeMs) {
      removed += c.endMs - c.startMs;
    } else if (c.startMs < timeMs) {
      removed += timeMs - c.startMs;
      break;
    } else {
      break;
    }
  }
  return Math.max(0, Math.round(timeMs - removed));
}

/** 从区间 [segStart, segEnd] 中减去 cuts，返回保留子区间 */
function subtractCutRanges(
  segStart: number,
  segEnd: number,
  cuts: Array<{ startMs: number; endMs: number }>
): Array<{ startMs: number; endMs: number }> {
  if (segEnd <= segStart) return [];
  const kept: Array<{ startMs: number; endMs: number }> = [];
  let cursor = segStart;
  for (const c of cuts) {
    if (c.endMs <= cursor) continue;
    if (c.startMs >= segEnd) break;
    if (c.startMs > cursor) {
      kept.push({ startMs: cursor, endMs: Math.min(c.startMs, segEnd) });
    }
    cursor = Math.max(cursor, Math.min(c.endMs, segEnd));
    if (cursor >= segEnd) break;
  }
  if (cursor < segEnd) {
    kept.push({ startMs: cursor, endMs: segEnd });
  }
  return kept;
}

/** 计算区间 [aStart, aEnd] 与 cuts 的重叠总毫秒 */
function overlapWithCuts(
  aStart: number,
  aEnd: number,
  cuts: Array<{ startMs: number; endMs: number }>
): number {
  let total = 0;
  for (const c of cuts) {
    const s = Math.max(aStart, c.startMs);
    const e = Math.min(aEnd, c.endMs);
    if (e > s) total += e - s;
  }
  return total;
}

/** 纯函数：对整个工程时间轴执行跨轨道原子涟漪切除（支持干跑预览与真实执行） */
function applyCutTimeRangesToProject(
  project: Project,
  ranges: CutRangeInput[],
  generateNewIds: boolean
): {
  nextProject: Project;
  preview: CutTimeRangesPreview;
} {
  const originalDurationMs = computeTotalDurationMs(
    project.cover,
    project.timeline.mainTrack,
    project.timeline.voiceTrack,
    project.timeline.bgmTrack
  );
  const merged = mergeCutRanges(ranges, Math.max(originalDurationMs, 1));
  const totalRemovedMs = merged.reduce((acc, r) => acc + (r.endMs - r.startMs), 0);

  if (merged.length === 0 || totalRemovedMs < 60) {
    return {
      nextProject: project,
      preview: {
        cutCount: 0,
        mergedRanges: [],
        totalRemovedMs: 0,
        originalDurationMs,
        remainingDurationMs: originalDurationMs,
        affectedSubtitles: 0,
        shortRemnants: [],
      },
    };
  }

  const shortRemnants: CutTimeRangesPreview['shortRemnants'] = [];
  const introOffset =
    project.cover.assetId && project.cover.introDurationMs > 0
      ? project.cover.introDurationMs
      : 0;

  // 1. 主轨（视频片段精准切分 trimIn/trimOut 并保留局部关键帧/光标/按键提示；静态幻灯片按重叠时长缩短）
  const nextMain: MainClip[] = [];
  let mainCursor = introOffset;
  for (const mc of project.timeline.mainTrack) {
    const clipStart = mainCursor;
    const clipEnd = mainCursor + mc.durationMs;
    mainCursor = clipEnd;

    const overlap = overlapWithCuts(clipStart, clipEnd, merged);
    if (overlap === 0) {
      nextMain.push(mc);
      continue;
    }

    if (mc.clipType === 'video' || mc.clipType === 'animatedSlide') {
      const kept = subtractCutRanges(clipStart, clipEnd, merged).filter(
        (seg) => seg.endMs - seg.startMs >= 80
      );
      const speed = Math.max(0.25, Math.min(4, mc.speed ?? 1));
      kept.forEach((seg, idx) => {
        const segDur = Math.max(80, Math.round(seg.endMs - seg.startMs));
        if (segDur < 250) {
          shortRemnants.push({ track: 'main', label: mc.label, durationMs: segDur });
        }
        const localStart = seg.startMs - clipStart;
        const localEnd = seg.endMs - clipStart;
        const subTrimIn = Math.round(mc.trimInMs + localStart * speed);
        const subTrimOut = Math.max(subTrimIn + 80, Math.round(mc.trimInMs + localEnd * speed));

        const subZooms = (mc.zoomKeyframes ?? [])
          .filter((z) => z.endMs > localStart && z.startMs < localEnd)
          .map((z) => ({
            ...z,
            id: generateNewIds && idx > 0 ? uid('zoom') : z.id,
            startMs: Math.max(0, Math.round(z.startMs - localStart)),
            endMs: Math.min(segDur, Math.round(z.endMs - localStart)),
          }))
          .filter((z) => z.endMs - z.startMs >= 120);

        const subPointers = mc.pointerEvents
          ? mc.pointerEvents
              .filter((pe) => pe.timeMs >= localStart && pe.timeMs <= localEnd)
              .map((pe) => ({ ...pe, timeMs: Math.max(0, Math.round(pe.timeMs - localStart)) }))
          : undefined;

        const subKeyHints = mc.keyHints
          ? mc.keyHints
              .filter((kh) => kh.timeMs >= localStart && kh.timeMs <= localEnd)
              .map((kh) => ({ ...kh, timeMs: Math.max(0, Math.round(kh.timeMs - localStart)) }))
          : undefined;

        nextMain.push({
          ...mc,
          id: idx === 0 || !generateNewIds ? mc.id : uid('main'),
          label: kept.length > 1 ? `${mc.label} #${idx + 1}` : mc.label,
          durationMs: segDur,
          trimInMs: subTrimIn,
          trimOutMs: subTrimOut,
          transitionOut:
            idx === kept.length - 1 ? mc.transitionOut : { type: 'none', durationMs: 0 },
          zoomKeyframes: subZooms,
          pointerEvents: subPointers,
          keyHints: subKeyHints,
        });
      });
    } else {
      const remaining = Math.round(mc.durationMs - overlap);
      if (remaining >= 200) {
        if (remaining < 250) {
          shortRemnants.push({ track: 'main', label: mc.label, durationMs: remaining });
        }
        nextMain.push({
          ...mc,
          durationMs: remaining,
        });
      }
    }
  }

  // 2. 配音轨（精准切分 trimIn/trimOut 并涟漪前移）
  const nextVoice: AudioClip[] = [];
  for (const vc of project.timeline.voiceTrack) {
    const speed = Math.max(0.25, Math.min(4, vc.speed ?? 1));
    const dur = audioClipDuration(vc);
    const clipStart = vc.startMs;
    const clipEnd = vc.startMs + dur;
    const kept = subtractCutRanges(clipStart, clipEnd, merged).filter(
      (seg) => seg.endMs - seg.startMs >= 80
    );
    kept.forEach((seg, idx) => {
      const segDur = Math.max(80, Math.round(seg.endMs - seg.startMs));
      if (segDur < 250) {
        shortRemnants.push({ track: 'voice', label: vc.label, durationMs: segDur });
      }
      const localStart = seg.startMs - clipStart;
      const localEnd = seg.endMs - clipStart;
      const subTrimIn = Math.round(vc.trimInMs + localStart * speed);
      const subTrimOut = Math.max(subTrimIn + 80, Math.round(vc.trimInMs + localEnd * speed));
      nextVoice.push({
        ...vc,
        id: idx === 0 || !generateNewIds ? vc.id : uid('voice'),
        label: kept.length > 1 ? `${vc.label} #${idx + 1}` : vc.label,
        startMs: mapTimeAfterCuts(seg.startMs, merged),
        trimInMs: subTrimIn,
        trimOutMs: subTrimOut,
      });
    });
  }

  // 3. 字幕轨（大部被切除则移除，其余按新时间轴重映射）
  let affectedSubtitles = 0;
  const nextSubs: SubtitleItem[] = [];
  for (const sub of project.timeline.subtitleTrack) {
    const origDur = Math.max(1, sub.endMs - sub.startMs);
    const ov = overlapWithCuts(sub.startMs, sub.endMs, merged);
    if (ov > 0) affectedSubtitles += 1;
    if (ov / origDur >= 0.6) continue;
    const ns = mapTimeAfterCuts(sub.startMs, merged);
    const ne = mapTimeAfterCuts(sub.endMs, merged);
    if (ne - ns >= 120) {
      nextSubs.push({ ...sub, startMs: ns, endMs: ne });
    }
  }

  // 4. 覆盖轨 / 标注轨 / 标记轨同步重映射
  const nextOverlays: OverlayClip[] = [];
  for (const ov of project.timeline.overlayTrack) {
    const origEnd = ov.startMs + ov.durationMs;
    const ns = mapTimeAfterCuts(ov.startMs, merged);
    const ne = mapTimeAfterCuts(origEnd, merged);
    if (ne - ns >= 120) {
      nextOverlays.push({ ...ov, startMs: ns, durationMs: ne - ns });
    }
  }

  const nextAnnotations: AnnotationClip[] = [];
  for (const ann of project.timeline.annotationTrack ?? []) {
    const origEnd = ann.startMs + ann.durationMs;
    const ns = mapTimeAfterCuts(ann.startMs, merged);
    const ne = mapTimeAfterCuts(origEnd, merged);
    if (ne - ns >= 120) {
      nextAnnotations.push({ ...ann, startMs: ns, durationMs: ne - ns });
    }
  }

  const nextMarkers: TimelineMarker[] = [];
  for (const mk of project.timeline.markers ?? []) {
    if (mk.endMs && mk.endMs > mk.timeMs) {
      const ns = mapTimeAfterCuts(mk.timeMs, merged);
      const ne = mapTimeAfterCuts(mk.endMs, merged);
      if (ne > ns + 60) {
        nextMarkers.push({ ...mk, timeMs: ns, endMs: ne });
      }
    } else {
      const insideCut = merged.some((c) => mk.timeMs > c.startMs && mk.timeMs < c.endMs);
      if (!insideCut) {
        nextMarkers.push({ ...mk, timeMs: mapTimeAfterCuts(mk.timeMs, merged) });
      }
    }
  }

  const nextProject: Project = {
    ...project,
    timeline: {
      ...project.timeline,
      mainTrack: nextMain,
      voiceTrack: nextVoice,
      overlayTrack: nextOverlays,
      subtitleTrack: nextSubs,
      annotationTrack: nextAnnotations,
      markers: nextMarkers,
    },
  };

  const remainingDurationMs = computeTotalDurationMs(
    nextProject.cover,
    nextProject.timeline.mainTrack,
    nextProject.timeline.voiceTrack,
    nextProject.timeline.bgmTrack
  );
  return {
    nextProject,
    preview: {
      cutCount: merged.length,
      mergedRanges: merged.map((r) => ({
        startMs: r.startMs,
        endMs: r.endMs,
        durationMs: r.endMs - r.startMs,
      })),
      totalRemovedMs,
      originalDurationMs,
      remainingDurationMs,
      affectedSubtitles,
      shortRemnants,
    },
  };
}

/** 只读预览：模拟执行跨轨道切除，返回删减时长、受影响字幕数与极短残留片段预警 */
export function previewCutTimeRanges(
  project: Project,
  ranges: CutRangeInput[]
): CutTimeRangesPreview {
  return applyCutTimeRangesToProject(project, ranges, false).preview;
}

/** 将工程数据归一化补齐默认值（兼容旧版本工程文件缺失的新增字段） */
export function normalizeProject(project: Project): Project {
  const timeline = project.timeline ?? ({} as Project['timeline']);
  const mainTrack: MainClip[] = (timeline.mainTrack ?? []).map((clip) => ({
    ...clip,
    speed: clip.speed ?? 1,
    motion: clip.motion ?? 'none',
    transitionOut: {
      type: clip.transitionOut?.type ?? 'none',
      durationMs: clip.transitionOut?.durationMs ?? 0,
    },
    zoomKeyframes: clip.zoomKeyframes ?? [],
    linkedAudioClipId: clip.linkedAudioClipId ?? null,
    notes: clip.notes ?? null,
  }));
  const voiceTrack: AudioClip[] = (timeline.voiceTrack ?? []).map((clip) => ({
    ...clip,
    speed: clip.speed ?? 1,
    denoiseEnabled: clip.denoiseEnabled ?? false,
    normalizeLufs: clip.normalizeLufs ?? null,
  }));
  const bgmTrack: AudioClip[] = (timeline.bgmTrack ?? []).map((clip) => ({
    ...clip,
    speed: clip.speed ?? 1,
    denoiseEnabled: clip.denoiseEnabled ?? false,
    normalizeLufs: clip.normalizeLufs ?? null,
  }));
  const annotationTrack: AnnotationClip[] = (timeline.annotationTrack ?? []).map((a) => ({
    ...a,
    label: a.label ?? '',
    color: a.color ?? '#ef4444',
    strokeWidth: a.strokeWidth ?? 4,
    text: a.text ?? null,
    blurStrength: a.blurStrength ?? 22,
  }));
  return {
    ...project,
    version: project.version ?? '1.0.0',
    assets: project.assets ?? [],
    timeline: {
      mainTrack,
      voiceTrack,
      bgmTrack,
      overlayTrack: timeline.overlayTrack ?? [],
      subtitleTrack: (timeline.subtitleTrack ?? []).map((s) => ({
        ...s,
        fontSize: s.fontSize ?? 44,
        color: s.color ?? '#ffffff',
        backgroundOpacity: s.backgroundOpacity ?? 0.55,
        secondaryText: s.secondaryText ?? null,
      })),
      annotationTrack,
    },
  };
}

interface EditorState {
  project: Project;
  projectFilePath: string | null;
  dirty: boolean;
  historyPast: Project[];
  historyFuture: Project[];
  /** 无历史记录的连续交互开始前的工程快照，在 pointerup/blur 时统一入栈 */
  pendingSnapshot: Project | null;
  /** 批量操作（如一轮 AI 多步工具调用）合并为单条历史记录的起始快照 */
  historyBatchSnapshot: Project | null;

  /** 当前时间轴指针位置（毫秒） */
  playheadMs: number;
  hoverPreviewMs: number | null;
  setHoverPreviewMs: (ms: number | null) => void;
  compareOriginal: boolean;
  setCompareOriginal: (v: boolean) => void;
  isPlaying: boolean;
  mutePreviewAudio: boolean;
  /** 时间轴缩放（每秒像素数） */
  pxPerSecond: number;
  selection: Selection;
  /** 时间轴磁吸对齐开关（默认开启，拖拽时按住 Alt 可临时关闭） */
  snapEnabled: boolean;
  /** 跨轨波纹联动开关（删除片段或剪气口时自动前移后续字幕与标注） */
  rippleEnabled: boolean;
  /** 局部区间试导出标记点（毫秒） */
  exportRangeInMs: number | null;
  exportRangeOutMs: number | null;

  /** 依赖状态与全局提示 */
  depsStatus: DepsStatus | null;
  toast: { type: 'info' | 'success' | 'error'; text: string } | null;

  // 基础工程操作
  setDepsStatus: (status: DepsStatus | null) => void;
  showToast: (type: 'info' | 'success' | 'error', text: string) => void;
  clearToast: () => void;
  newProject: () => void;
  loadProject: (project: Project, path: string | null) => void;
  setProjectFilePath: (path: string | null) => void;
  markSaved: (path: string) => void;
  updateMeta: (patch: Partial<Project['meta']>) => void;
  setAspectRatioPreset: (ratio: AspectRatio) => void;

  // 历史撤销/重做
  undo: () => void;
  redo: () => void;
  /** 将一次连续交互（滑块拖拽 / 文本输入）合并为单条历史记录 */
  flushHistory: () => void;
  /** 开始批量历史事务：事务内的所有修改合并为一条撤销记录 */
  beginHistoryBatch: () => void;
  /** 结束批量历史事务：仅当工程实际发生变化时才压入一条历史 */
  endHistoryBatch: () => void;
  /** 将工程恢复到指定历史快照（用于回退某一轮 AI 修改），可通过 Ctrl+Y 重做 */
  restoreProjectSnapshot: (snapshot: Project) => void;

  // 播放与视图控制
  setPlayheadMs: (ms: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setMutePreviewAudio: (muted: boolean) => void;
  setPxPerSecond: (px: number) => void;
  setSelection: (sel: Selection) => void;
  toggleSnap: () => void;
  toggleRipple: () => void;
  setExportRangeIn: (ms?: number) => void;
  setExportRangeOut: (ms?: number) => void;
  clearExportRange: () => void;

  // 素材导入与封面设置
  addAssetsAndSlides: (slideAssets: Asset[], autoAppendToTimeline?: boolean) => void;
  addAudioAssets: (audioAssets: Asset[], asBgm?: boolean) => void;
  setCoverAsset: (asset: Asset) => void;
  updateCover: (patch: Partial<CoverConfig>) => void;
  removeCover: () => void;
  removeAsset: (assetId: string) => void;
  /** 批量更新素材路径（丢失素材重新链接） */
  updateAssetPaths: (mapping: Record<string, string>) => void;

  // 一键智能操作
  autoMatchAllVoiceToSlides: () => void;

  // 主轨道操作
  appendAssetToMainTrack: (assetId: string) => void;
  updateMainClip: (id: string, patch: Partial<MainClip>, recordHistory?: boolean) => void;
  applyTransitionToAllMainClips: (transition: TransitionConfig) => void;
  moveMainClip: (fromIndex: number, toIndex: number) => void;
  deleteMainClip: (id: string) => void;
  duplicateMainClip: (id: string) => void;
  /** 通用分割：在播放指针处分割当前选中的主画面/音频/覆盖轨/字幕片段 */
  splitSelectedAtPlayhead: () => void;

  // 音频轨道操作
  appendAudioToTrack: (assetId: string, track: 'voice' | 'bgm') => void;
  updateAudioClip: (
    track: 'voice' | 'bgm',
    id: string,
    patch: Partial<AudioClip>,
    recordHistory?: boolean
  ) => void;
  splitSelectedAudioAtPlayhead: () => void;
  deleteAudioClip: (track: 'voice' | 'bgm', id: string) => void;
  syncSlideDurationToLinkedAudio: (slideId: string) => void;

  // 字幕轨道与翻页对齐应用
  applyTranscribeResult: (
    subtitles: SubtitleItem[],
    alignments: SlideAlignmentResult[],
    replaceExistingSubtitles?: boolean
  ) => void;
  addSubtitleAtPlayhead: () => void;
  updateSubtitle: (id: string, patch: Partial<SubtitleItem>, recordHistory?: boolean) => void;
  applySubtitleStyleToAll: (style: {
    fontSize: number;
    color: string;
    backgroundOpacity: number;
  }) => void;
  deleteSubtitle: (id: string) => void;
  clearSubtitles: () => void;
  replaceSubtitles: (subtitles: SubtitleItem[]) => void;

  // 覆盖轨道（Logo 水印 / 图片叠加 / 外部视频画中画 / 弹出信息条）
  addOverlayClip: (assetId: string) => void;
  addOverlayAssetWithOptions: (
    asset: Asset,
    options?: Partial<Omit<OverlayClip, 'id' | 'assetId'>>
  ) => void;
  insertMainAssetAt: (
    asset: Asset,
    position: 'start' | 'end',
    durationMs?: number,
    transition?: TransitionConfig
  ) => void;
  addSfxAtPlayhead: (asset: Asset, startMs?: number) => void;
  updateOverlayClip: (id: string, patch: Partial<OverlayClip>, recordHistory?: boolean) => void;
  fitOverlayToFullTimeline: (id: string) => void;
  deleteOverlayClip: (id: string) => void;

  // 画面标注与隐私打码轨（Blur / Box / Arrow / Text）
  addAnnotationClip: (kind: AnnotationKind) => void;
  updateAnnotationClip: (id: string, patch: Partial<AnnotationClip>, recordHistory?: boolean) => void;
  deleteAnnotationClip: (id: string) => void;

  // 一键剪气口（批量切除配音静音片段并自动前移拼接）
  removeVoiceSilences: (clipId: string, silences: SilenceRegion[], rippleMain?: boolean) => number;
  // AI 跨轨道原子涟漪切除（同步切割主轨、配音轨、字幕轨、覆盖轨、标注轨与标记，单次 Ctrl+Z 撤销）
  cutTimeRanges: (ranges: Array<{ startMs: number; endMs: number }>) => {
    cutCount: number;
    removedMs: number;
  };

  // PPT 备注一键 AI 配音铺轨并同步每页时长（可选直出精准字幕）
  applySlidesTts: (
    outputs: SlideTtsOutput[],
    scriptsByClipId?: Record<string, string>,
    generateSubtitles?: boolean
  ) => void;

  // 套用已保存的系列视频工程模板
  applyProjectTemplate: (tpl: ProjectTemplate) => void;

  // 多路同步录制一键铺轨
  applyRecordedSession: (result: FinalizeRecordingResult) => void;

  // 离线照片换脸后原地替换片段素材（保留时间、位置、圆形边框等全部属性）
  replaceClipAsset: (kind: 'main' | 'overlay', clipId: string, newAsset: Asset) => void;

  // 素材库单页原位热替换（保留引用该素材的所有主轨/覆盖轨/封面的时长、转场、放大关键帧与关联配音）
  replaceAssetInProject: (oldAssetId: string, newAsset: Asset) => void;

  // 时间轴打点/范围标记（M 点标记 / Shift+M 范围标记 + 一键按标记对齐主轨翻页）
  addMarkerAtPlayhead: (label?: string) => void;
  addRangeMarker: (label?: string) => void;
  updateMarker: (id: string, patch: Partial<TimelineMarker>) => void;
  deleteMarker: (id: string) => void;
  clearMarkers: () => void;
  replaceMarkers: (markers: TimelineMarker[]) => void;
  alignMainTrackToMarkers: () => number;

  // 高效剪辑（参考 DogSC）：Q/W 修剪到播放头、粘贴属性、边看边补录旁白、AutoZoom 智能聚焦
  trimSelectedStartToPlayhead: () => boolean;
  trimSelectedEndToPlayhead: () => boolean;
  copiedAttributes: { kind: 'main' | 'overlay' | 'audio'; data: Record<string, unknown>; label: string } | null;
  copySelectedAttributes: () => boolean;
  pasteAttributesToClips: (keys: string[], applyToAllOnTrack: boolean) => number;
  addVoiceoverClipAt: (asset: Asset, startMs: number) => void;
  applyAutoZoomToMainClip: (clipId: string, zoom?: number) => number;
  appendTrimmedAsset: (
    assetId: string,
    trimInMs: number,
    trimOutMs: number,
    target: 'main' | 'voice' | 'bgm',
    assetObj?: Asset
  ) => void;
  deleteKeyHint: (clipId: string, hintIndex: number) => void;
  updateKeyHint: (
    clipId: string,
    hintIndex: number,
    patch: { timeMs?: number; durationMs?: number; label?: string },
    recordHistory?: boolean
  ) => void;

  // 便捷计算
  getTotalDurationMs: () => number;
}

/** 压入撤销历史栈并更新工程 */
function commitProject(
  state: EditorState,
  updater: (prev: Project) => Project
): Partial<EditorState> {
  const next = updater(state.project);
  // 批量事务期间不逐条写入历史栈，统一在 endHistoryBatch 压入一次
  const past = state.historyBatchSnapshot
    ? state.historyPast
    : [...state.historyPast.slice(-(MAX_HISTORY - 1)), state.project];
  return {
    project: {
      ...next,
      meta: { ...next.meta, updatedAt: nowString() },
    },
    historyPast: past,
    historyFuture: [],
    dirty: true,
    pendingSnapshot: null,
  };
}

export const useProjectStore = create<EditorState>((set, get) => ({
  project: createEmptyProject(),
  projectFilePath: null,
  dirty: false,
  copiedAttributes: null,
  historyPast: [],
  historyFuture: [],
  pendingSnapshot: null,
  historyBatchSnapshot: null,
  playheadMs: 0,
  hoverPreviewMs: null,
  compareOriginal: false,
  isPlaying: false,
  mutePreviewAudio: false,
  pxPerSecond: 48,
  selection: { kind: 'none' },
  snapEnabled: true,
  rippleEnabled: false,
  exportRangeInMs: null,
  exportRangeOutMs: null,
  depsStatus: null,
  toast: null,

  setDepsStatus: (status) => set({ depsStatus: status }),
  showToast: (type, text) => set({ toast: { type, text } }),
  clearToast: () => set({ toast: null }),

  newProject: () =>
    set({
      project: createEmptyProject(),
      projectFilePath: null,
      dirty: false,
      historyPast: [],
      historyFuture: [],
      pendingSnapshot: null,
      historyBatchSnapshot: null,
      playheadMs: 0,
      isPlaying: false,
      selection: { kind: 'none' },
    }),

  loadProject: (project, path) =>
    set({
      project: normalizeProject(project),
      projectFilePath: path,
      dirty: false,
      historyPast: [],
      historyFuture: [],
      pendingSnapshot: null,
      historyBatchSnapshot: null,
      playheadMs: 0,
      isPlaying: false,
      selection: { kind: 'none' },
    }),

  setProjectFilePath: (path) => set({ projectFilePath: path }),
  markSaved: (path) => set({ projectFilePath: path, dirty: false }),

  updateMeta: (patch) =>
    set((s) =>
      commitProject(s, (p) => ({
        ...p,
        meta: { ...p.meta, ...patch },
      }))
    ),

  setAspectRatioPreset: (ratio) =>
    set((s) =>
      commitProject(s, (p) => {
        const size =
          ratio === '9:16'
            ? { width: 1080, height: 1920 }
            : ratio === '3:4'
              ? { width: 1080, height: 1440 }
              : ratio === '4:3'
                ? { width: 1440, height: 1080 }
                : ratio === '16:9'
                  ? { width: 1920, height: 1080 }
                  : { width: p.meta.width, height: p.meta.height };
        return {
          ...p,
          meta: { ...p.meta, aspectRatio: ratio, ...size },
        };
      })
    ),

  undo: () =>
    set((s) => {
      // 若存在尚未 flush 的连续交互（滑块/输入框），先撤销这一整次交互
      if (s.pendingSnapshot) {
        return {
          project: s.pendingSnapshot,
          pendingSnapshot: null,
          historyBatchSnapshot: null,
          historyFuture: [s.project, ...s.historyFuture.slice(0, MAX_HISTORY - 1)],
          dirty: true,
        };
      }
      if (s.historyPast.length === 0) return s;
      const previous = s.historyPast[s.historyPast.length - 1];
      return {
        project: previous,
        historyPast: s.historyPast.slice(0, -1),
        historyFuture: [s.project, ...s.historyFuture.slice(0, MAX_HISTORY - 1)],
        dirty: true,
        historyBatchSnapshot: null,
      };
    }),

  redo: () =>
    set((s) => {
      if (s.historyFuture.length === 0) return s;
      const next = s.historyFuture[0];
      return {
        project: next,
        historyPast: [...s.historyPast.slice(-(MAX_HISTORY - 1)), s.project],
        historyFuture: s.historyFuture.slice(1),
        dirty: true,
        pendingSnapshot: null,
        historyBatchSnapshot: null,
      };
    }),

  flushHistory: () =>
    set((s) => {
      if (!s.pendingSnapshot) return s;
      return {
        historyPast: [...s.historyPast.slice(-(MAX_HISTORY - 1)), s.pendingSnapshot],
        historyFuture: [],
        pendingSnapshot: null,
      };
    }),

  beginHistoryBatch: () =>
    set((s) => {
      if (s.historyBatchSnapshot) return s;
      const past = s.pendingSnapshot
        ? [...s.historyPast.slice(-(MAX_HISTORY - 1)), s.pendingSnapshot]
        : s.historyPast;
      return {
        historyPast: past,
        pendingSnapshot: null,
        historyBatchSnapshot: s.project,
      };
    }),

  endHistoryBatch: () =>
    set((s) => {
      if (!s.historyBatchSnapshot) return s;
      const startProject = s.historyBatchSnapshot;
      if (s.project === startProject) {
        return { historyBatchSnapshot: null };
      }
      return {
        historyPast: [...s.historyPast.slice(-(MAX_HISTORY - 1)), startProject],
        historyFuture: [],
        dirty: true,
        historyBatchSnapshot: null,
      };
    }),

  restoreProjectSnapshot: (snapshot) =>
    set((s) => {
      if (s.project === snapshot) return s;
      // 若快照仍位于历史栈内，截断其后记录以保持撤销栈一致性
      const idx = s.historyPast.lastIndexOf(snapshot);
      const nextPast = idx >= 0 ? s.historyPast.slice(0, idx) : s.historyPast;
      return {
        project: snapshot,
        historyPast: nextPast,
        historyFuture: [s.project, ...s.historyFuture.slice(0, MAX_HISTORY - 1)],
        pendingSnapshot: null,
        historyBatchSnapshot: null,
        dirty: true,
      };
    }),

  setPlayheadMs: (ms) => set({ playheadMs: Math.max(0, ms) }),
  setHoverPreviewMs: (ms) => set({ hoverPreviewMs: ms === null ? null : Math.max(0, ms) }),
  setCompareOriginal: (v) => set({ compareOriginal: v }),
  setIsPlaying: (playing) => set({ isPlaying: playing }),
  setMutePreviewAudio: (muted) => set({ mutePreviewAudio: muted }),
  setPxPerSecond: (px) => set({ pxPerSecond: Math.max(8, Math.min(240, Math.round(px))) }),
  setSelection: (sel) => set({ selection: sel }),

  addAssetsAndSlides: (slideAssets, autoAppendToTimeline = true) =>
    set((s) =>
      commitProject(s, (p) => {
        const nextAssets = [...p.assets, ...slideAssets];
        let nextMain = p.timeline.mainTrack;
        if (autoAppendToTimeline) {
          const addedClips: MainClip[] = slideAssets.map((a) => {
            const isVideo = a.kind === 'video';
            const dur = isVideo ? Math.max(1000, a.durationMs ?? 5000) : 5000;
            return {
              id: uid('clip'),
              assetId: a.id,
              label: a.slideIndex
                ? isVideo
                  ? `第 ${a.slideIndex} 页 (动画)`
                  : `第 ${a.slideIndex} 页`
                : a.name,
              clipType: isVideo ? 'animatedSlide' : 'slide',
              durationMs: dur,
              trimInMs: 0,
              trimOutMs: dur,
              transitionOut: {
                // 原生动画片段默认不加额外转场，保持原切换节奏
                type: isVideo ? 'none' : 'dissolve',
                durationMs: isVideo ? 0 : 400,
              },
              motion: 'none',
              linkedAudioClipId: null,
              notes: a.slideNotes ?? a.slideText ?? null,
            };
          });
          nextMain = [...p.timeline.mainTrack, ...addedClips];
        }
        return {
          ...p,
          assets: nextAssets,
          timeline: { ...p.timeline, mainTrack: nextMain },
        };
      })
    ),

  addAudioAssets: (audioAssets, asBgm = false) =>
    set((s) =>
      commitProject(s, (p) => {
        const sorted = [...audioAssets].sort((a, b) => naturalCompare(a.name, b.name));
        const nextAssets = [...p.assets, ...sorted];

        if (asBgm) {
          const bgmEnd = p.timeline.bgmTrack.reduce(
            (m, c) => Math.max(m, c.startMs + (c.trimOutMs - c.trimInMs)),
            0
          );
          let cursor = bgmEnd;
          const addedBgm: AudioClip[] = sorted.map((a) => {
            const dur = Math.max(500, a.durationMs ?? 5000);
            const clip: AudioClip = {
              id: uid('bgm'),
              assetId: a.id,
              label: a.name,
              startMs: cursor,
              trimInMs: 0,
              trimOutMs: dur,
              volume: 0.25,
              muted: false,
              fadeInMs: 800,
              fadeOutMs: 1200,
              loopEnabled: false,
              duckingEnabled: true,
            };
            cursor += dur;
            return clip;
          });
          return {
            ...p,
            assets: nextAssets,
            timeline: { ...p.timeline, bgmTrack: [...p.timeline.bgmTrack, ...addedBgm] },
          };
        }

        // 若当前是首次导入配音且主轨道已有页面、配音轨道为空，自动执行 1 对 1 智能对齐
        if (p.timeline.mainTrack.length > 0 && p.timeline.voiceTrack.length === 0) {
          const aligned = autoAlignAudioToSlides(p.cover, p.timeline.mainTrack, sorted);
          return {
            ...p,
            assets: nextAssets,
            timeline: {
              ...p.timeline,
              mainTrack: aligned.mainTrack,
              voiceTrack: aligned.voiceTrack,
            },
          };
        }

        // 否则追加到配音轨末尾
        const introOffset = p.cover.assetId && p.cover.introDurationMs > 0 ? p.cover.introDurationMs : 0;
        let cursor = Math.max(
          introOffset,
          p.timeline.voiceTrack.reduce(
            (m, c) => Math.max(m, c.startMs + (c.trimOutMs - c.trimInMs)),
            0
          )
        );
        const addedVoice: AudioClip[] = sorted.map((a) => {
          const dur = Math.max(500, a.durationMs ?? 5000);
          const clip: AudioClip = {
            id: uid('aud'),
            assetId: a.id,
            label: a.name,
            startMs: cursor,
            trimInMs: 0,
            trimOutMs: dur,
            volume: 1.0,
            muted: false,
            fadeInMs: 50,
            fadeOutMs: 80,
            loopEnabled: false,
            duckingEnabled: false,
          };
          cursor += dur;
          return clip;
        });

        return {
          ...p,
          assets: nextAssets,
          timeline: { ...p.timeline, voiceTrack: [...p.timeline.voiceTrack, ...addedVoice] },
        };
      })
    ),

  setCoverAsset: (asset) =>
    set((s) =>
      commitProject(s, (p) => {
        const exists = p.assets.some((a) => a.id === asset.id);
        const nextCover: CoverConfig = {
          ...p.cover,
          assetId: asset.id,
        };
        return {
          ...p,
          assets: exists ? p.assets : [...p.assets, asset],
          cover: nextCover,
          timeline: {
            ...p.timeline,
            voiceTrack: repackLinkedAudio(nextCover, p.timeline.mainTrack, p.timeline.voiceTrack),
          },
        };
      })
    ),

  updateCover: (patch) =>
    set((s) =>
      commitProject(s, (p) => {
        const nextCover = { ...p.cover, ...patch };
        return {
          ...p,
          cover: nextCover,
          timeline: {
            ...p.timeline,
            voiceTrack: repackLinkedAudio(nextCover, p.timeline.mainTrack, p.timeline.voiceTrack),
          },
        };
      })
    ),

  removeCover: () =>
    set((s) =>
      commitProject(s, (p) => {
        const nextCover = { ...p.cover, assetId: null };
        return {
          ...p,
          cover: nextCover,
          timeline: {
            ...p.timeline,
            voiceTrack: repackLinkedAudio(nextCover, p.timeline.mainTrack, p.timeline.voiceTrack),
          },
        };
      })
    ),

  removeAsset: (assetId) =>
    set((s) =>
      commitProject(s, (p) => ({
        ...p,
        assets: p.assets.filter((a) => a.id !== assetId),
        cover: p.cover.assetId === assetId ? { ...p.cover, assetId: null } : p.cover,
        timeline: {
          ...p.timeline,
          mainTrack: p.timeline.mainTrack.filter((c) => c.assetId !== assetId),
          overlayTrack: p.timeline.overlayTrack.filter((c) => c.assetId !== assetId),
          voiceTrack: p.timeline.voiceTrack.filter((c) => c.assetId !== assetId),
          bgmTrack: p.timeline.bgmTrack.filter((c) => c.assetId !== assetId),
        },
      }))
    ),

  updateAssetPaths: (mapping) =>
    set((s) => {
      if (Object.keys(mapping).length === 0) return s;
      return commitProject(s, (p) => ({
        ...p,
        assets: p.assets.map((a) =>
          mapping[a.path] ? { ...a, path: mapping[a.path] } : a
        ),
      }));
    }),

  autoMatchAllVoiceToSlides: () => {
    const state = get();
    const bgmAssetIds = new Set(state.project.timeline.bgmTrack.map((c) => c.assetId));
    const candidateAudio = state.project.assets.filter(
      (a) => a.kind === 'audio' && !bgmAssetIds.has(a.id)
    );
    if (state.project.timeline.mainTrack.length === 0) {
      state.showToast('error', '请先导入 PPT 页面或图片到主轨道');
      return;
    }
    if (candidateAudio.length === 0) {
      state.showToast('error', '请先导入配音音频文件');
      return;
    }
    set((s) =>
      commitProject(s, (p) => {
        const aligned = autoAlignAudioToSlides(p.cover, p.timeline.mainTrack, candidateAudio);
        return {
          ...p,
          timeline: {
            ...p.timeline,
            mainTrack: aligned.mainTrack,
            voiceTrack: aligned.voiceTrack,
          },
        };
      })
    );
    state.showToast('success', '已完成 PPT 页面与语音的自动 1 对 1 对齐');
  },

  appendAssetToMainTrack: (assetId) =>
    set((s) =>
      commitProject(s, (p) => {
        const asset = p.assets.find((a) => a.id === assetId);
        if (!asset || (asset.kind !== 'image' && asset.kind !== 'video')) return p;
        const isVideo = asset.kind === 'video';
        const dur = isVideo ? Math.max(1000, asset.durationMs ?? 5000) : 5000;
        const clip: MainClip = {
          id: uid('clip'),
          assetId: asset.id,
          label: asset.slideIndex
            ? isVideo
              ? `第 ${asset.slideIndex} 页 (动画)`
              : `第 ${asset.slideIndex} 页`
            : asset.name,
          clipType: isVideo ? 'animatedSlide' : 'slide',
          durationMs: dur,
          trimInMs: 0,
          trimOutMs: dur,
          transitionOut: { type: isVideo ? 'none' : 'dissolve', durationMs: isVideo ? 0 : 400 },
          motion: 'none',
          linkedAudioClipId: null,
          notes: asset.slideNotes ?? asset.slideText ?? null,
        };
        return {
          ...p,
          timeline: { ...p.timeline, mainTrack: [...p.timeline.mainTrack, clip] },
        };
      })
    ),

  appendTrimmedAsset: (assetId, trimInMs, trimOutMs, target, assetObj) =>
    set((s) =>
      commitProject(s, (p) => {
        const existing = p.assets.find((a) => a.id === assetId);
        const asset = existing ?? assetObj;
        if (!asset) return p;
        const nextAssets = existing ? p.assets : [...p.assets, asset];
        const total = Math.max(500, asset.durationMs ?? 5000);
        const safeIn = Math.max(0, Math.min(total - 200, Math.round(trimInMs)));
        const safeOut = Math.max(safeIn + 200, Math.min(total, Math.round(trimOutMs)));
        const dur = safeOut - safeIn;

        if (target === 'main' && (asset.kind === 'video' || asset.kind === 'image')) {
          const clip: MainClip = {
            id: uid('clip'),
            assetId: asset.id,
            label: asset.name,
            clipType: asset.kind === 'video' ? 'video' : 'slide',
            durationMs: dur,
            trimInMs: safeIn,
            trimOutMs: safeOut,
            transitionOut: { type: 'none', durationMs: 0 },
            motion: 'none',
            linkedAudioClipId: null,
            notes: asset.slideNotes ?? asset.slideText ?? null,
          };
          return {
            ...p,
            assets: nextAssets,
            timeline: { ...p.timeline, mainTrack: [...p.timeline.mainTrack, clip] },
          };
        }

        if ((target === 'voice' || target === 'bgm') && asset.kind === 'audio') {
          const list = target === 'voice' ? p.timeline.voiceTrack : p.timeline.bgmTrack;
          const end = list.reduce((mx, c) => Math.max(mx, c.startMs + audioClipDuration(c)), 0);
          const audioClip: AudioClip = {
            id: uid(target),
            assetId: asset.id,
            label: asset.name,
            startMs: target === 'bgm' ? end : Math.max(end, s.playheadMs),
            trimInMs: safeIn,
            trimOutMs: safeOut,
            volume: target === 'bgm' ? 0.22 : 1.0,
            muted: false,
            fadeInMs: target === 'bgm' ? 600 : 80,
            fadeOutMs: target === 'bgm' ? 800 : 80,
            loopEnabled: false,
            duckingEnabled: target === 'bgm',
            speed: 1.0,
            denoiseEnabled: false,
            normalizeLufs: null,
          };
          return {
            ...p,
            timeline:
              target === 'voice'
                ? { ...p.timeline, voiceTrack: [...p.timeline.voiceTrack, audioClip] }
                : { ...p.timeline, bgmTrack: [...p.timeline.bgmTrack, audioClip] },
          };
        }
        return p;
      })
    ),

  deleteKeyHint: (clipId, hintIndex) =>
    set((s) =>
      commitProject(s, (p) => ({
        ...p,
        timeline: {
          ...p.timeline,
          mainTrack: p.timeline.mainTrack.map((c) => {
            if (c.id !== clipId || !c.keyHints?.length) return c;
            const next = c.keyHints.filter((_, idx) => idx !== hintIndex);
            return { ...c, keyHints: next };
          }),
        },
      }))
    ),

  updateKeyHint: (clipId, hintIndex, patch, recordHistory = true) =>
    set((s) => {
      const updater = (p: Project): Project => ({
        ...p,
        timeline: {
          ...p.timeline,
          mainTrack: p.timeline.mainTrack.map((c) => {
            if (c.id !== clipId || !c.keyHints?.[hintIndex]) return c;
            const next = c.keyHints.map((kh, idx) => {
              if (idx !== hintIndex) return kh;
              const nextTime =
                patch.timeMs !== undefined ? Math.max(0, Math.round(patch.timeMs)) : kh.timeMs;
              const nextDur =
                patch.durationMs !== undefined
                  ? Math.max(200, Math.min(8000, Math.round(patch.durationMs)))
                  : kh.durationMs;
              return {
                ...kh,
                timeMs: nextTime,
                durationMs: nextDur,
                label: patch.label !== undefined ? patch.label : kh.label,
              };
            });
            return { ...c, keyHints: next };
          }),
        },
      });
      return recordHistory ? commitProject(s, updater) : { project: updater(s.project), dirty: true };
    }),

  updateMainClip: (id, patch, recordHistory = true) =>
    set((s) => {
      const updater = (p: Project): Project => {
        const mainTrack = p.timeline.mainTrack.map((c) =>
          c.id === id ? { ...c, ...patch } : c
        );
        const voiceTrack =
          patch.durationMs !== undefined
            ? repackLinkedAudio(p.cover, mainTrack, p.timeline.voiceTrack)
            : p.timeline.voiceTrack;
        return { ...p, timeline: { ...p.timeline, mainTrack, voiceTrack } };
      };
      if (!recordHistory) {
        return {
          project: updater(s.project),
          dirty: true,
          pendingSnapshot: s.pendingSnapshot ?? s.project,
        };
      }
      return commitProject(s, updater);
    }),

  applyTransitionToAllMainClips: (transition) => {
    set((s) =>
      commitProject(s, (p) => ({
        ...p,
        timeline: {
          ...p.timeline,
          mainTrack: p.timeline.mainTrack.map((c) => ({
            ...c,
            transitionOut: { ...transition },
          })),
        },
      }))
    );
    get().showToast('success', '已将该页面转场应用到全部主轨道页面');
  },

  moveMainClip: (fromIndex, toIndex) =>
    set((s) =>
      commitProject(s, (p) => {
        if (
          fromIndex === toIndex ||
          fromIndex < 0 ||
          toIndex < 0 ||
          fromIndex >= p.timeline.mainTrack.length ||
          toIndex >= p.timeline.mainTrack.length
        ) {
          return p;
        }
        const nextMain = [...p.timeline.mainTrack];
        const [moved] = nextMain.splice(fromIndex, 1);
        nextMain.splice(toIndex, 0, moved);
        return {
          ...p,
          timeline: {
            ...p.timeline,
            mainTrack: nextMain,
            voiceTrack: repackLinkedAudio(p.cover, nextMain, p.timeline.voiceTrack),
          },
        };
      })
    ),

  deleteMainClip: (id) =>
    set((s) => {
      const nextSelection: Selection =
        s.selection.kind === 'main' && s.selection.id === id ? { kind: 'none' } : s.selection;
      return {
        ...commitProject(s, (p) => {
          const nextMain = p.timeline.mainTrack.filter((c) => c.id !== id);
          return {
            ...p,
            timeline: {
              ...p.timeline,
              mainTrack: nextMain,
              voiceTrack: repackLinkedAudio(p.cover, nextMain, p.timeline.voiceTrack),
            },
          };
        }),
        selection: nextSelection,
      };
    }),

  duplicateMainClip: (id) =>
    set((s) =>
      commitProject(s, (p) => {
        const idx = p.timeline.mainTrack.findIndex((c) => c.id === id);
        if (idx === -1) return p;
        const src = p.timeline.mainTrack[idx];
        const copy: MainClip = {
          ...src,
          id: uid('clip'),
          label: `${src.label} 副本`,
          linkedAudioClipId: null,
        };
        const nextMain = [...p.timeline.mainTrack];
        nextMain.splice(idx + 1, 0, copy);
        return {
          ...p,
          timeline: {
            ...p.timeline,
            mainTrack: nextMain,
            voiceTrack: repackLinkedAudio(p.cover, nextMain, p.timeline.voiceTrack),
          },
        };
      })
    ),

  appendAudioToTrack: (assetId, track) =>
    set((s) =>
      commitProject(s, (p) => {
        const asset = p.assets.find((a) => a.id === assetId);
        if (!asset || asset.kind !== 'audio') return p;
        const dur = Math.max(500, asset.durationMs ?? 5000);
        const target = track === 'bgm' ? p.timeline.bgmTrack : p.timeline.voiceTrack;
        const end = target.reduce(
          (m, c) => Math.max(m, c.startMs + (c.trimOutMs - c.trimInMs)),
          0
        );
        const clip: AudioClip = {
          id: uid(track === 'bgm' ? 'bgm' : 'aud'),
          assetId: asset.id,
          label: asset.name,
          startMs: track === 'bgm' ? end : Math.max(end, s.playheadMs),
          trimInMs: 0,
          trimOutMs: dur,
          volume: track === 'bgm' ? 0.25 : 1.0,
          muted: false,
          fadeInMs: track === 'bgm' ? 800 : 50,
          fadeOutMs: track === 'bgm' ? 1200 : 80,
          loopEnabled: false,
          duckingEnabled: track === 'bgm',
        };
        return {
          ...p,
          timeline: {
            ...p.timeline,
            [track === 'bgm' ? 'bgmTrack' : 'voiceTrack']: [...target, clip],
          },
        };
      })
    ),

  updateAudioClip: (track, id, patch, recordHistory = true) =>
    set((s) => {
      const key = track === 'bgm' ? 'bgmTrack' : 'voiceTrack';
      const updater = (p: Project): Project => ({
        ...p,
        timeline: {
          ...p.timeline,
          [key]: p.timeline[key].map((c) => (c.id === id ? { ...c, ...patch } : c)),
        },
      });
      if (!recordHistory) {
        return {
          project: updater(s.project),
          dirty: true,
          pendingSnapshot: s.pendingSnapshot ?? s.project,
        };
      }
      return commitProject(s, updater);
    }),

  splitSelectedAtPlayhead: () => {
    const s = get();
    const { selection, playheadMs, project } = s;

    // 1. 音频片段分割
    if (selection.kind === 'voice' || selection.kind === 'bgm') {
      s.splitSelectedAudioAtPlayhead();
      return;
    }

    // 2. 覆盖轨分割
    if (selection.kind === 'overlay') {
      const idx = project.timeline.overlayTrack.findIndex((c) => c.id === selection.id);
      if (idx === -1) return;
      const target = project.timeline.overlayTrack[idx];
      const offset = Math.round(playheadMs - target.startMs);
      if (offset < 200 || target.durationMs - offset < 200) {
        s.showToast('info', '请将播放指针移至覆盖轨片段中间（距首尾至少 0.2 秒）后再分割');
        return;
      }
      const first: OverlayClip = { ...target, durationMs: offset };
      const second: OverlayClip = {
        ...target,
        id: uid('ov'),
        label: `${target.label} (2)`,
        startMs: target.startMs + offset,
        durationMs: target.durationMs - offset,
      };
      set((st) =>
        commitProject(st, (p) => {
          const next = [...p.timeline.overlayTrack];
          next.splice(idx, 1, first, second);
          return { ...p, timeline: { ...p.timeline, overlayTrack: next } };
        })
      );
      set({ selection: { kind: 'overlay', id: second.id } });
      s.showToast('success', '已分割覆盖轨片段');
      return;
    }

    // 3. 字幕条目分割
    if (selection.kind === 'subtitle') {
      const idx = project.timeline.subtitleTrack.findIndex((c) => c.id === selection.id);
      if (idx === -1) return;
      const target = project.timeline.subtitleTrack[idx];
      const splitAt = Math.round(playheadMs);
      if (splitAt - target.startMs < 200 || target.endMs - splitAt < 200) {
        s.showToast('info', '请将播放指针移至字幕中间（距首尾至少 0.2 秒）后再分割');
        return;
      }
      const first: SubtitleItem = { ...target, endMs: splitAt };
      const second: SubtitleItem = { ...target, id: uid('sub'), startMs: splitAt };
      set((st) =>
        commitProject(st, (p) => {
          const next = [...p.timeline.subtitleTrack];
          next.splice(idx, 1, first, second);
          return { ...p, timeline: { ...p.timeline, subtitleTrack: next } };
        })
      );
      set({ selection: { kind: 'subtitle', id: second.id } });
      s.showToast('success', '已分割字幕条目');
      return;
    }

    // 4. 主轨道片段分割（若未选中任何片段，则自动定位当前播放头下的主画面片段）
    const spans = buildMainSpans(project.cover, project.timeline.mainTrack);
    const targetSpan =
      selection.kind === 'main'
        ? spans.find((sp) => sp.kind === 'main' && sp.id === selection.id)
        : spans.find((sp) => sp.kind === 'main' && playheadMs > sp.startMs && playheadMs < sp.endMs);
    if (!targetSpan || !targetSpan.clip) {
      s.showToast('info', '请选中要分割的片段，或将播放指针移至主画面片段中间');
      return;
    }
    const leftDur = Math.round(playheadMs - targetSpan.startMs);
    const rightDur = Math.round(targetSpan.endMs - playheadMs);
    if (leftDur < 300 || rightDur < 300) {
      s.showToast('info', '请将播放指针移至片段中间位置（距首尾至少 0.3 秒）后再分割');
      return;
    }
    const mainIdx = project.timeline.mainTrack.findIndex((c) => c.id === targetSpan.id);
    if (mainIdx === -1) return;
    const src = project.timeline.mainTrack[mainIdx];
    // 主轨道倍速：时间轴上的切分偏移换算回源视频时间需乘 speed
    const speed = Math.max(0.25, Math.min(4, src.speed ?? 1));
    const leftSourceMs = leftDur * speed;
    const first: MainClip = {
      ...src,
      durationMs: leftDur,
      trimOutMs: src.trimInMs + leftSourceMs,
    };
    const second: MainClip = {
      ...src,
      id: uid('clip'),
      label: `${src.label} (2)`,
      durationMs: rightDur,
      trimInMs: src.trimInMs + leftSourceMs,
      trimOutMs: src.trimInMs + leftSourceMs + rightDur * speed,
      linkedAudioClipId: null,
    };
    set((st) =>
      commitProject(st, (p) => {
        const nextMain = [...p.timeline.mainTrack];
        nextMain.splice(mainIdx, 1, first, second);
        return {
          ...p,
          timeline: {
            ...p.timeline,
            mainTrack: nextMain,
            voiceTrack: repackLinkedAudio(p.cover, nextMain, p.timeline.voiceTrack),
          },
        };
      })
    );
    set({ selection: { kind: 'main', id: second.id } });
    s.showToast('success', '已分割主画面片段');
  },

  splitSelectedAudioAtPlayhead: () => {
    const s = get();
    if (s.selection.kind !== 'voice' && s.selection.kind !== 'bgm') {
      s.showToast('info', '请先在时间轴上选中要切分的音频片段');
      return;
    }
    const trackKey = s.selection.kind === 'bgm' ? 'bgmTrack' : 'voiceTrack';
    const targetId = s.selection.id;
    const before = s.project.timeline[trackKey];
    const after = splitAudioClipAt(before, targetId, s.playheadMs);
    if (after.length === before.length) {
      s.showToast('info', '请将播放指针移动到音频片段中间位置（距首尾至少 0.2 秒）后再分割');
      return;
    }
    set((st) =>
      commitProject(st, (p) => ({
        ...p,
        timeline: { ...p.timeline, [trackKey]: after },
      }))
    );
    s.showToast('success', '已分割音频片段');
  },

  deleteAudioClip: (track, id) =>
    set((s) => {
      const key = track === 'bgm' ? 'bgmTrack' : 'voiceTrack';
      const nextSelection: Selection =
        s.selection.kind === track && s.selection.id === id ? { kind: 'none' } : s.selection;
      return {
        ...commitProject(s, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            [key]: p.timeline[key].filter((c) => c.id !== id),
            mainTrack:
              track === 'voice'
                ? p.timeline.mainTrack.map((m) =>
                    m.linkedAudioClipId === id ? { ...m, linkedAudioClipId: null } : m
                  )
                : p.timeline.mainTrack,
          },
        })),
        selection: nextSelection,
      };
    }),

  syncSlideDurationToLinkedAudio: (slideId) =>
    set((s) =>
      commitProject(s, (p) => {
        const slide = p.timeline.mainTrack.find((c) => c.id === slideId);
        if (!slide || !slide.linkedAudioClipId) return p;
        const audio = p.timeline.voiceTrack.find((a) => a.id === slide.linkedAudioClipId);
        if (!audio) return p;
        // 页面时长必须按音频实际倍速折算到时间轴（与 audioClipDuration 保持一致）
        const dur = Math.max(500, audioClipDuration(audio));
        const mainTrack = p.timeline.mainTrack.map((c) =>
          c.id === slideId ? { ...c, durationMs: dur } : c
        );
        return {
          ...p,
          timeline: {
            ...p.timeline,
            mainTrack,
            voiceTrack: repackLinkedAudio(p.cover, mainTrack, p.timeline.voiceTrack),
          },
        };
      })
    ),

  applyTranscribeResult: (subtitles, alignments, replaceExistingSubtitles = true) =>
    set((s) =>
      commitProject(s, (p) => {
        // 1. 写入或合并字幕轨（按起始时间排序）
        const mergedSubs = replaceExistingSubtitles
          ? [...subtitles]
          : [...p.timeline.subtitleTrack, ...subtitles];
        mergedSubs.sort((a, b) => a.startMs - b.startMs);

        // 2. 若包含翻页对齐结果，按每页建议时长更新主轨道停留时长
        let nextMain = p.timeline.mainTrack;
        if (alignments.length > 0 && p.timeline.mainTrack.length > 0) {
          const alignMap = new Map(alignments.map((a) => [a.slideIndex, a]));
          nextMain = p.timeline.mainTrack.map((clip, idx) => {
            const aligned = alignMap.get(idx);
            if (!aligned) return clip;
            return {
              ...clip,
              durationMs: Math.max(500, aligned.durationMs),
            };
          });
        }

        return {
          ...p,
          timeline: {
            ...p.timeline,
            mainTrack: nextMain,
            subtitleTrack: mergedSubs,
          },
        };
      })
    ),

  addSubtitleAtPlayhead: () =>
    set((s) => {
      const start = Math.round(s.playheadMs);
      const id = uid('sub');
      const item: SubtitleItem = {
        id,
        startMs: start,
        endMs: start + 2500,
        text: '双击编辑字幕内容',
        fontSize: 44,
        color: '#ffffff',
        backgroundOpacity: 0.55,
      };
      return {
        ...commitProject(s, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            subtitleTrack: [...p.timeline.subtitleTrack, item].sort(
              (a, b) => a.startMs - b.startMs
            ),
          },
        })),
        selection: { kind: 'subtitle', id },
      };
    }),

  updateSubtitle: (id, patch, recordHistory = true) =>
    set((s) => {
      const updater = (p: Project): Project => ({
        ...p,
        timeline: {
          ...p.timeline,
          subtitleTrack: p.timeline.subtitleTrack.map((item) =>
            item.id === id ? { ...item, ...patch } : item
          ),
        },
      });
      if (!recordHistory) {
        return {
          project: updater(s.project),
          dirty: true,
          pendingSnapshot: s.pendingSnapshot ?? s.project,
        };
      }
      return commitProject(s, updater);
    }),

  applySubtitleStyleToAll: (style) =>
    set((s) =>
      commitProject(s, (p) => ({
        ...p,
        timeline: {
          ...p.timeline,
          subtitleTrack: p.timeline.subtitleTrack.map((item) => ({
            ...item,
            fontSize: style.fontSize,
            color: style.color,
            backgroundOpacity: style.backgroundOpacity,
          })),
        },
      }))
    ),

  deleteSubtitle: (id) =>
    set((s) => {
      const nextSelection: Selection =
        s.selection.kind === 'subtitle' && s.selection.id === id
          ? { kind: 'none' }
          : s.selection;
      return {
        ...commitProject(s, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            subtitleTrack: p.timeline.subtitleTrack.filter((item) => item.id !== id),
          },
        })),
        selection: nextSelection,
      };
    }),

  clearSubtitles: () =>
    set((s) => ({
      ...commitProject(s, (p) => ({
        ...p,
        timeline: { ...p.timeline, subtitleTrack: [] },
      })),
      selection: s.selection.kind === 'subtitle' ? { kind: 'none' } : s.selection,
    })),

  addOverlayClip: (assetId) =>
    set((s) => {
      const asset = s.project.assets.find((a) => a.id === assetId);
      if (!asset || (asset.kind !== 'image' && asset.kind !== 'video')) return s;
      const total = s.getTotalDurationMs();
      const isVideo = asset.kind === 'video';
      const dur = isVideo
        ? Math.max(1000, asset.durationMs ?? 6000)
        : Math.max(5000, total || 8000);
      const id = uid('ov');
      const clip: OverlayClip = {
        id,
        assetId: asset.id,
        label: asset.name,
        startMs: isVideo ? Math.round(s.playheadMs) : 0,
        durationMs: dur,
        // 视频画中画默认右下角 28% 宽，Logo/图片默认右上角 16% 宽
        x: isVideo ? 0.82 : 0.88,
        y: isVideo ? 0.78 : 0.12,
        scale: isVideo ? 0.28 : 0.16,
        opacity: isVideo ? 1.0 : 0.88,
      };
      return {
        ...commitProject(s, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            overlayTrack: [...p.timeline.overlayTrack, clip],
          },
        })),
        selection: { kind: 'overlay', id },
      };
    }),

  addOverlayAssetWithOptions: (asset, options = {}) =>
    set((s) => {
      const id = uid('ov');
      const clip: OverlayClip = {
        id,
        assetId: asset.id,
        label: options.label ?? asset.name,
        startMs: options.startMs ?? Math.round(s.playheadMs),
        durationMs: options.durationMs ?? 4000,
        x: options.x ?? 0.5,
        y: options.y ?? 0.84,
        scale: options.scale ?? 0.42,
        opacity: options.opacity ?? 1,
        shape: options.shape ?? 'rect',
        animation: options.animation ?? 'slideUp',
      };
      return {
        ...commitProject(s, (p) => ({
          ...p,
          assets: p.assets.some((a) => a.id === asset.id) ? p.assets : [...p.assets, asset],
          timeline: {
            ...p.timeline,
            overlayTrack: [...p.timeline.overlayTrack, clip],
          },
        })),
        selection: { kind: 'overlay', id },
      };
    }),

  insertMainAssetAt: (asset, position, durationMs = 3500, transition) =>
    set((s) => {
      const id = uid('main');
      const safeDur = Math.max(1000, Math.round(durationMs));
      const newClip: MainClip = {
        id,
        assetId: asset.id,
        clipType: asset.kind === 'video' ? 'video' : 'slide',
        label: asset.name,
        durationMs: safeDur,
        trimInMs: 0,
        trimOutMs: safeDur,
        motion: 'none',
        transitionOut: transition ?? { type: 'dissolve', durationMs: 500 },
      };
      return {
        ...commitProject(s, (p) => ({
          ...p,
          assets: p.assets.some((a) => a.id === asset.id) ? p.assets : [...p.assets, asset],
          timeline: {
            ...p.timeline,
            mainTrack:
              position === 'start'
                ? [newClip, ...p.timeline.mainTrack]
                : [...p.timeline.mainTrack, newClip],
          },
        })),
        selection: { kind: 'main', id },
      };
    }),

  addSfxAtPlayhead: (asset, startMs) =>
    set((s) => {
      const dur = Math.max(200, asset.durationMs ?? 500);
      const id = uid('voice');
      const clip: AudioClip = {
        id,
        assetId: asset.id,
        label: asset.name,
        startMs: Math.max(0, Math.round(startMs ?? s.playheadMs)),
        trimInMs: 0,
        trimOutMs: dur,
        volume: 0.65,
        fadeInMs: 0,
        fadeOutMs: 0,
        muted: false,
        loopEnabled: false,
        duckingEnabled: false,
      };
      return {
        ...commitProject(s, (p) => ({
          ...p,
          assets: p.assets.some((a) => a.id === asset.id) ? p.assets : [...p.assets, asset],
          timeline: {
            ...p.timeline,
            voiceTrack: [...p.timeline.voiceTrack, clip],
          },
        })),
      };
    }),

  updateOverlayClip: (id, patch, recordHistory = true) =>
    set((s) => {
      const updater = (p: Project): Project => ({
        ...p,
        timeline: {
          ...p.timeline,
          overlayTrack: p.timeline.overlayTrack.map((c) =>
            c.id === id ? { ...c, ...patch } : c
          ),
        },
      });
      if (!recordHistory) {
        return {
          project: updater(s.project),
          dirty: true,
          pendingSnapshot: s.pendingSnapshot ?? s.project,
        };
      }
      return commitProject(s, updater);
    }),

  fitOverlayToFullTimeline: (id) =>
    set((s) => {
      const total = Math.max(1000, s.getTotalDurationMs());
      return commitProject(s, (p) => ({
        ...p,
        timeline: {
          ...p.timeline,
          overlayTrack: p.timeline.overlayTrack.map((c) =>
            c.id === id ? { ...c, startMs: 0, durationMs: total } : c
          ),
        },
      }));
    }),

  deleteOverlayClip: (id) =>
    set((s) => {
      const nextSelection: Selection =
        s.selection.kind === 'overlay' && s.selection.id === id
          ? { kind: 'none' }
          : s.selection;
      return {
        ...commitProject(s, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            overlayTrack: p.timeline.overlayTrack.filter((c) => c.id !== id),
          },
        })),
        selection: nextSelection,
      };
    }),

  applyRecordedSession: (result) =>
    set((s) => {
      const newAssets: Asset[] = [];
      if (result.screenAsset) newAssets.push(result.screenAsset);
      if (result.cameraAsset) newAssets.push(result.cameraAsset);
      if (result.micAsset) newAssets.push(result.micAsset);
      if (newAssets.length === 0) return s;

      const spans = buildMainSpans(s.project.cover, s.project.timeline.mainTrack);
      const insertStartMs = spans.length > 0 ? spans[spans.length - 1].endMs : 0;

      let nextSelection: Selection = s.selection;

      const updated = commitProject(s, (p) => {
        const mainTrack = [...p.timeline.mainTrack];
        const voiceTrack = [...p.timeline.voiceTrack];
        const overlayTrack = [...p.timeline.overlayTrack];

        const primaryVideo =
          result.mode === 'cam_only' ? result.cameraAsset : result.screenAsset;
        const primaryDur = Math.max(
          1000,
          primaryVideo?.durationMs ?? result.micAsset?.durationMs ?? 5000
        );

        if (primaryVideo) {
          const mainId = uid('main');
          const pointerEvents =
            result.mode !== 'cam_only' && result.pointerEvents?.length
              ? result.pointerEvents
              : undefined;
          const keyHints =
            result.mode !== 'cam_only' && result.keyHints?.length
              ? result.keyHints
              : undefined;
          const zoomKeyframes = pointerEvents
            ? planAutoZoomKeyframes(pointerEvents, primaryDur, {
                zoom: 1.6,
                transitionMs: 480,
                discardLastClick: true,
              })
            : undefined;
          mainTrack.push({
            id: mainId,
            assetId: primaryVideo.id,
            label: primaryVideo.name,
            clipType: 'video',
            durationMs: primaryDur,
            trimInMs: 0,
            trimOutMs: primaryDur,
            transitionOut: { type: 'none', durationMs: 0 },
            motion: 'none',
            zoomKeyframes,
            pointerEvents,
            keyHints,
          });
          nextSelection = { kind: 'main', id: mainId };
        }

        if (result.mode === 'screen_cam_mic' && result.cameraAsset) {
          const camDur = Math.max(1000, result.cameraAsset.durationMs ?? primaryDur);
          const ovId = uid('ov');
          const shape = result.cameraShape ?? 'circle';
          overlayTrack.push({
            id: ovId,
            assetId: result.cameraAsset.id,
            label: result.cameraAsset.name,
            startMs: insertStartMs,
            durationMs: Math.min(camDur, primaryDur),
            x: 0.86,
            y: 0.8,
            scale: 0.22,
            opacity: 1,
            shape,
            borderRadius: 0.14,
            borderWidth: shape === 'circle' ? 4 : 2,
            borderColor: '#ffffff',
          });
          nextSelection = { kind: 'overlay', id: ovId };
        }

        if (result.micAsset) {
          const micDur = Math.max(500, result.micAsset.durationMs ?? primaryDur);
          voiceTrack.push({
            id: uid('voice'),
            assetId: result.micAsset.id,
            label: result.micAsset.name,
            startMs: insertStartMs,
            trimInMs: 0,
            trimOutMs: micDur,
            volume: 1,
            muted: false,
            fadeInMs: 0,
            fadeOutMs: 0,
            loopEnabled: false,
            duckingEnabled: false,
          });
        }

        return {
          ...p,
          assets: [...p.assets, ...newAssets],
          timeline: {
            ...p.timeline,
            mainTrack,
            voiceTrack,
            overlayTrack,
          },
        };
      });

      return {
        ...updated,
        selection: nextSelection,
        playheadMs: insertStartMs,
      };
    }),

  replaceClipAsset: (kind, clipId, newAsset) =>
    set((s) =>
      commitProject(s, (p) => {
        const assets = p.assets.some((a) => a.id === newAsset.id)
          ? p.assets
          : [...p.assets, newAsset];
        if (kind === 'main') {
          return {
            ...p,
            assets,
            timeline: {
              ...p.timeline,
              mainTrack: p.timeline.mainTrack.map((c) =>
                c.id === clipId ? { ...c, assetId: newAsset.id, label: `${c.label} (换脸)` } : c
              ),
            },
          };
        }
        return {
          ...p,
          assets,
          timeline: {
            ...p.timeline,
            overlayTrack: p.timeline.overlayTrack.map((c) =>
              c.id === clipId ? { ...c, assetId: newAsset.id, label: `${c.label} (换脸)` } : c
            ),
          },
        };
      })
    ),

  replaceSubtitles: (subtitles) =>
    set((s) =>
      commitProject(s, (p) => ({
        ...p,
        timeline: {
          ...p.timeline,
          subtitleTrack: [...subtitles].sort((a, b) => a.startMs - b.startMs),
        },
      }))
    ),

  addAnnotationClip: (kind) =>
    set((s) => {
      const id = uid('ann');
      const labels: Record<AnnotationKind, string> = {
        blur: '隐私打码',
        box: '红框高亮',
        arrow: '指引箭头',
        text: '步骤标注',
        spotlight: '聚光灯高亮',
        highlight: '荧光笔重点',
      };
      const startMs = Math.max(0, Math.round(s.playheadMs));
      const clip: AnnotationClip = {
        id,
        kind,
        label: labels[kind],
        startMs,
        durationMs: 3500,
        x: 0.5,
        y: 0.5,
        width:
          kind === 'spotlight'
            ? 0.34
            : kind === 'highlight'
              ? 0.32
              : kind === 'blur'
                ? 0.24
                : kind === 'box'
                  ? 0.28
                  : 0.18,
        height:
          kind === 'spotlight'
            ? 0.24
            : kind === 'highlight'
              ? 0.06
              : kind === 'blur'
                ? 0.1
                : kind === 'box'
                  ? 0.18
                  : 0.1,
        color:
          kind === 'spotlight'
            ? '#facc15'
            : kind === 'highlight'
              ? '#fde047'
              : kind === 'text'
                ? '#2563eb'
                : '#ef4444',
        strokeWidth: 4,
        text: kind === 'arrow' ? '➜' : kind === 'text' ? '步骤 1' : null,
        blurStrength: 22,
        animation: 'fade',
      };
      return {
        ...commitProject(s, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            annotationTrack: [...(p.timeline.annotationTrack ?? []), clip],
          },
        })),
        selection: { kind: 'annotation', id },
      };
    }),

  replaceAssetInProject: (oldAssetId, newAsset) =>
    set((s) =>
      commitProject(s, (p) => ({
        ...p,
        assets: p.assets.map((a) =>
          a.id === oldAssetId
            ? {
                ...newAsset,
                id: oldAssetId,
                slideIndex: a.slideIndex,
                slideText: a.slideText,
                slideNotes: a.slideNotes,
                sourceDeckId: a.sourceDeckId,
              }
            : a
        ),
      }))
    ),

  addMarkerAtPlayhead: (label) =>
    set((s) => {
      const existing = s.project.timeline.markers ?? [];
      const timeMs = Math.max(0, Math.round(s.playheadMs));
      if (existing.some((m) => Math.abs(m.timeMs - timeMs) < 120)) return s;
      const next = [
        ...existing,
        {
          id: uid('mk'),
          timeMs,
          label: label?.trim() || `M${existing.length + 1}`,
        },
      ].sort((a, b) => a.timeMs - b.timeMs);
      return commitProject(s, (p) => ({
        ...p,
        timeline: { ...p.timeline, markers: next },
      }));
    }),

  deleteMarker: (id) =>
    set((s) =>
      commitProject(s, (p) => ({
        ...p,
        timeline: {
          ...p.timeline,
          markers: (p.timeline.markers ?? []).filter((m) => m.id !== id),
        },
      }))
    ),

  replaceMarkers: (markers) =>
    set((s) =>
      commitProject(s, (p) => ({
        ...p,
        timeline: {
          ...p.timeline,
          markers: [...markers].sort((a, b) => a.timeMs - b.timeMs),
        },
      }))
    ),

  clearMarkers: () =>
    set((s) =>
      commitProject(s, (p) => ({
        ...p,
        timeline: { ...p.timeline, markers: [] },
      }))
    ),

  alignMainTrackToMarkers: () => {
    const s = get();
    const markers = [...(s.project.timeline.markers ?? [])].sort((a, b) => a.timeMs - b.timeMs);
    const main = s.project.timeline.mainTrack;
    if (markers.length === 0 || main.length < 2) return 0;
    const coverDur = s.project.cover.assetId ? s.project.cover.introDurationMs : 0;
    // 过滤出位于封面之后的打点作为翻页切点
    const cuts = markers.map((m) => m.timeMs).filter((t) => t > coverDur + 200);
    if (cuts.length === 0) return 0;
    let applied = 0;
    set((st) =>
      commitProject(st, (p) => {
        let cursor = coverDur;
        const nextMain = p.timeline.mainTrack.map((clip, idx) => {
          if (idx < cuts.length) {
            const targetEnd = cuts[idx];
            const dur = Math.max(400, targetEnd - cursor);
            cursor += dur;
            applied += 1;
            return { ...clip, durationMs: dur };
          }
          return clip;
        });
        return {
          ...p,
          timeline: { ...p.timeline, mainTrack: nextMain },
        };
      })
    );
    return applied;
  },

  addRangeMarker: (label) =>
    set((s) => {
      const existing = s.project.timeline.markers ?? [];
      const hasInOut =
        s.exportRangeInMs !== null &&
        s.exportRangeOutMs !== null &&
        s.exportRangeOutMs > s.exportRangeInMs + 100;
      const startMs = hasInOut
        ? Math.max(0, Math.round(s.exportRangeInMs!))
        : Math.max(0, Math.round(s.playheadMs));
      const endMs = hasInOut
        ? Math.round(s.exportRangeOutMs!)
        : Math.max(startMs + 2000, Math.min(s.getTotalDurationMs() || startMs + 2000, startMs + 2000));
      const next: TimelineMarker[] = [
        ...existing,
        {
          id: uid('mk'),
          timeMs: startMs,
          endMs,
          label: label?.trim() || `R${existing.length + 1}`,
        },
      ].sort((a, b) => a.timeMs - b.timeMs);
      return commitProject(s, (p) => ({
        ...p,
        timeline: { ...p.timeline, markers: next },
      }));
    }),

  updateMarker: (id, patch) =>
    set((s) =>
      commitProject(s, (p) => ({
        ...p,
        timeline: {
          ...p.timeline,
          markers: (p.timeline.markers ?? [])
            .map((m) => (m.id === id ? { ...m, ...patch } : m))
            .sort((a, b) => a.timeMs - b.timeMs),
        },
      }))
    ),

  trimSelectedStartToPlayhead: () => {
    const s = get();
    const sel = s.selection;
    const ph = Math.round(s.playheadMs);
    if (sel.kind === 'main') {
      const spans = buildMainSpans(s.project.cover, s.project.timeline.mainTrack);
      const span = spans.find((sp) => sp.kind === 'main' && sp.id === sel.id);
      const clip = s.project.timeline.mainTrack.find((c) => c.id === sel.id);
      if (!span || !clip) return false;
      const delta = ph - span.startMs;
      if (delta <= 80 || delta >= clip.durationMs - 250) return false;
      const speed = Math.max(0.25, Math.min(4, clip.speed ?? 1));
      set((st) =>
        commitProject(st, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            mainTrack: p.timeline.mainTrack.map((c) =>
              c.id === sel.id
                ? {
                    ...c,
                    durationMs: c.durationMs - delta,
                    trimInMs: c.clipType === 'video' || c.clipType === 'animatedSlide'
                      ? Math.round(c.trimInMs + delta * speed)
                      : c.trimInMs,
                  }
                : c
            ),
          },
        }))
      );
      return true;
    }
    if (sel.kind === 'voice' || sel.kind === 'bgm') {
      const list = sel.kind === 'voice' ? s.project.timeline.voiceTrack : s.project.timeline.bgmTrack;
      const clip = list.find((c) => c.id === sel.id);
      if (!clip) return false;
      const dur = audioClipDuration(clip);
      const delta = ph - clip.startMs;
      if (delta <= 50 || delta >= dur - 200) return false;
      const speed = Math.max(0.25, Math.min(4, clip.speed ?? 1));
      const newTrimIn = Math.round(clip.trimInMs + delta * speed);
      set((st) =>
        commitProject(st, (p) => {
          const trackKey = sel.kind === 'voice' ? 'voiceTrack' : 'bgmTrack';
          return {
            ...p,
            timeline: {
              ...p.timeline,
              [trackKey]: p.timeline[trackKey].map((c) =>
                c.id === sel.id ? { ...c, startMs: ph, trimInMs: Math.min(c.trimOutMs - 100, newTrimIn) } : c
              ),
            },
          };
        })
      );
      return true;
    }
    if (sel.kind === 'overlay') {
      const clip = s.project.timeline.overlayTrack.find((c) => c.id === sel.id);
      if (!clip) return false;
      const delta = ph - clip.startMs;
      if (delta <= 50 || delta >= clip.durationMs - 200) return false;
      set((st) =>
        commitProject(st, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            overlayTrack: p.timeline.overlayTrack.map((c) =>
              c.id === sel.id ? { ...c, startMs: ph, durationMs: c.durationMs - delta } : c
            ),
          },
        }))
      );
      return true;
    }
    if (sel.kind === 'annotation') {
      const clip = (s.project.timeline.annotationTrack ?? []).find((c) => c.id === sel.id);
      if (!clip) return false;
      const delta = ph - clip.startMs;
      if (delta <= 50 || delta >= clip.durationMs - 200) return false;
      set((st) =>
        commitProject(st, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            annotationTrack: (p.timeline.annotationTrack ?? []).map((c) =>
              c.id === sel.id ? { ...c, startMs: ph, durationMs: c.durationMs - delta } : c
            ),
          },
        }))
      );
      return true;
    }
    return false;
  },

  trimSelectedEndToPlayhead: () => {
    const s = get();
    const sel = s.selection;
    const ph = Math.round(s.playheadMs);
    if (sel.kind === 'main') {
      const spans = buildMainSpans(s.project.cover, s.project.timeline.mainTrack);
      const span = spans.find((sp) => sp.kind === 'main' && sp.id === sel.id);
      const clip = s.project.timeline.mainTrack.find((c) => c.id === sel.id);
      if (!span || !clip) return false;
      const newDur = ph - span.startMs;
      if (newDur < 250 || newDur >= clip.durationMs - 80) return false;
      const speed = Math.max(0.25, Math.min(4, clip.speed ?? 1));
      set((st) =>
        commitProject(st, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            mainTrack: p.timeline.mainTrack.map((c) =>
              c.id === sel.id
                ? {
                    ...c,
                    durationMs: newDur,
                    trimOutMs: c.clipType === 'video' || c.clipType === 'animatedSlide'
                      ? Math.round(c.trimInMs + newDur * speed)
                      : c.trimOutMs,
                  }
                : c
            ),
          },
        }))
      );
      return true;
    }
    if (sel.kind === 'voice' || sel.kind === 'bgm') {
      const list = sel.kind === 'voice' ? s.project.timeline.voiceTrack : s.project.timeline.bgmTrack;
      const clip = list.find((c) => c.id === sel.id);
      if (!clip) return false;
      const dur = audioClipDuration(clip);
      const newDur = ph - clip.startMs;
      if (newDur < 200 || newDur >= dur - 50) return false;
      const speed = Math.max(0.25, Math.min(4, clip.speed ?? 1));
      const newTrimOut = Math.round(clip.trimInMs + newDur * speed);
      set((st) =>
        commitProject(st, (p) => {
          const trackKey = sel.kind === 'voice' ? 'voiceTrack' : 'bgmTrack';
          return {
            ...p,
            timeline: {
              ...p.timeline,
              [trackKey]: p.timeline[trackKey].map((c) =>
                c.id === sel.id ? { ...c, trimOutMs: Math.max(c.trimInMs + 100, newTrimOut) } : c
              ),
            },
          };
        })
      );
      return true;
    }
    if (sel.kind === 'overlay') {
      const clip = s.project.timeline.overlayTrack.find((c) => c.id === sel.id);
      if (!clip) return false;
      const newDur = ph - clip.startMs;
      if (newDur < 200 || newDur >= clip.durationMs - 50) return false;
      set((st) =>
        commitProject(st, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            overlayTrack: p.timeline.overlayTrack.map((c) =>
              c.id === sel.id ? { ...c, durationMs: newDur } : c
            ),
          },
        }))
      );
      return true;
    }
    if (sel.kind === 'annotation') {
      const clip = (s.project.timeline.annotationTrack ?? []).find((c) => c.id === sel.id);
      if (!clip) return false;
      const newDur = ph - clip.startMs;
      if (newDur < 200 || newDur >= clip.durationMs - 50) return false;
      set((st) =>
        commitProject(st, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            annotationTrack: (p.timeline.annotationTrack ?? []).map((c) =>
              c.id === sel.id ? { ...c, durationMs: newDur } : c
            ),
          },
        }))
      );
      return true;
    }
    return false;
  },

  copySelectedAttributes: () => {
    const s = get();
    const sel = s.selection;
    if (sel.kind === 'main') {
      const clip = s.project.timeline.mainTrack.find((c) => c.id === sel.id);
      if (!clip) return false;
      set({
        copiedAttributes: {
          kind: 'main',
          label: clip.label,
          data: {
            transitionOut: { ...clip.transitionOut },
            motion: clip.motion,
            speed: clip.speed ?? 1,
          },
        },
      });
      return true;
    }
    if (sel.kind === 'overlay') {
      const clip = s.project.timeline.overlayTrack.find((c) => c.id === sel.id);
      if (!clip) return false;
      set({
        copiedAttributes: {
          kind: 'overlay',
          label: clip.label,
          data: {
            x: clip.x,
            y: clip.y,
            scale: clip.scale,
            opacity: clip.opacity,
            shape: clip.shape ?? 'rect',
            borderRadius: clip.borderRadius ?? 0.12,
            borderWidth: clip.borderWidth ?? 0,
            borderColor: clip.borderColor ?? '#ffffff',
            animation: clip.animation ?? 'none',
          },
        },
      });
      return true;
    }
    if (sel.kind === 'voice' || sel.kind === 'bgm') {
      const list = sel.kind === 'voice' ? s.project.timeline.voiceTrack : s.project.timeline.bgmTrack;
      const clip = list.find((c) => c.id === sel.id);
      if (!clip) return false;
      set({
        copiedAttributes: {
          kind: 'audio',
          label: clip.label,
          data: {
            volume: clip.volume,
            muted: clip.muted,
            fadeInMs: clip.fadeInMs,
            fadeOutMs: clip.fadeOutMs,
            duckingEnabled: clip.duckingEnabled,
            speed: clip.speed ?? 1,
            denoiseEnabled: clip.denoiseEnabled ?? false,
            normalizeLufs: clip.normalizeLufs ?? null,
          },
        },
      });
      return true;
    }
    return false;
  },

  pasteAttributesToClips: (keys, applyToAllOnTrack) => {
    const s = get();
    const copied = s.copiedAttributes;
    if (!copied || keys.length === 0) return 0;

    const patch: Record<string, unknown> = {};
    for (const k of keys) {
      if (k in copied.data) patch[k] = copied.data[k];
    }
    if (Object.keys(patch).length === 0) return 0;

    let count = 0;
    const sel = s.selection;

    if (copied.kind === 'main') {
      set((st) =>
        commitProject(st, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            mainTrack: p.timeline.mainTrack.map((c) => {
              const hit = applyToAllOnTrack || (sel.kind === 'main' && sel.id === c.id);
              if (!hit) return c;
              count += 1;
              return { ...c, ...patch } as MainClip;
            }),
          },
        }))
      );
      return count;
    }
    if (copied.kind === 'overlay') {
      set((st) =>
        commitProject(st, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            overlayTrack: p.timeline.overlayTrack.map((c) => {
              const hit = applyToAllOnTrack || (sel.kind === 'overlay' && sel.id === c.id);
              if (!hit) return c;
              count += 1;
              return { ...c, ...patch } as OverlayClip;
            }),
          },
        }))
      );
      return count;
    }
    if (copied.kind === 'audio') {
      const targetTrack: 'voiceTrack' | 'bgmTrack' =
        sel.kind === 'bgm' ? 'bgmTrack' : 'voiceTrack';
      set((st) =>
        commitProject(st, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            [targetTrack]: p.timeline[targetTrack].map((c) => {
              const hit =
                applyToAllOnTrack ||
                ((sel.kind === 'voice' || sel.kind === 'bgm') && sel.id === c.id);
              if (!hit) return c;
              count += 1;
              return { ...c, ...patch } as AudioClip;
            }),
          },
        }))
      );
      return count;
    }
    return 0;
  },

  addVoiceoverClipAt: (asset, startMs) =>
    set((s) => {
      const dur = Math.max(400, asset.durationMs ?? 2000);
      const id = uid('voice');
      const nextClip: AudioClip = {
        id,
        assetId: asset.id,
        label: asset.name,
        startMs: Math.max(0, Math.round(startMs)),
        trimInMs: 0,
        trimOutMs: dur,
        volume: 1,
        muted: false,
        fadeInMs: 60,
        fadeOutMs: 80,
        loopEnabled: false,
        duckingEnabled: false,
        speed: 1,
      };
      return {
        ...commitProject(s, (p) => ({
          ...p,
          assets: [...p.assets, asset],
          timeline: {
            ...p.timeline,
            voiceTrack: [...p.timeline.voiceTrack, nextClip].sort((a, b) => a.startMs - b.startMs),
          },
        })),
        selection: { kind: 'voice', id },
      };
    }),

  applyAutoZoomToMainClip: (clipId, zoom = 1.6) => {
    const s = get();
    const clip = s.project.timeline.mainTrack.find((c) => c.id === clipId);
    if (!clip?.pointerEvents?.length) return 0;
    const kfs = planAutoZoomKeyframes(clip.pointerEvents, clip.durationMs, {
      zoom,
      transitionMs: 480,
      discardLastClick: true,
      clipTrimInMs: clip.trimInMs,
    });
    set((st) =>
      commitProject(st, (p) => ({
        ...p,
        timeline: {
          ...p.timeline,
          mainTrack: p.timeline.mainTrack.map((c) =>
            c.id === clipId ? { ...c, zoomKeyframes: kfs } : c
          ),
        },
      }))
    );
    return kfs.length;
  },

  updateAnnotationClip: (id, patch, recordHistory = true) =>
    set((s) => {
      const updater = (p: Project): Project => ({
        ...p,
        timeline: {
          ...p.timeline,
          annotationTrack: (p.timeline.annotationTrack ?? []).map((a) =>
            a.id === id ? { ...a, ...patch } : a
          ),
        },
      });
      if (!recordHistory) {
        return {
          project: updater(s.project),
          dirty: true,
          pendingSnapshot: s.pendingSnapshot ?? s.project,
        };
      }
      return commitProject(s, updater);
    }),

  deleteAnnotationClip: (id) =>
    set((s) => {
      const nextSelection: Selection =
        s.selection.kind === 'annotation' && s.selection.id === id
          ? { kind: 'none' }
          : s.selection;
      return {
        ...commitProject(s, (p) => ({
          ...p,
          timeline: {
            ...p.timeline,
            annotationTrack: (p.timeline.annotationTrack ?? []).filter((a) => a.id !== id),
          },
        })),
        selection: nextSelection,
      };
    }),

  removeVoiceSilences: (clipId, silences, rippleMain = false) => {
    const s = get();
    const target = s.project.timeline.voiceTrack.find((c) => c.id === clipId);
    if (!target || silences.length === 0) return 0;

    const valid = silences
      .map((r) => ({
        startMs: Math.max(r.startMs, target.trimInMs),
        endMs: Math.min(r.endMs, target.trimOutMs),
      }))
      .filter((r) => r.endMs - r.startMs >= 80)
      .sort((a, b) => a.startMs - b.startMs);

    if (valid.length === 0) return 0;

    const keptRanges: Array<{ inMs: number; outMs: number }> = [];
    let cursor = target.trimInMs;
    for (const r of valid) {
      if (r.startMs > cursor + 80) {
        keptRanges.push({ inMs: cursor, outMs: r.startMs });
      }
      cursor = Math.max(cursor, r.endMs);
    }
    if (target.trimOutMs > cursor + 80) {
      keptRanges.push({ inMs: cursor, outMs: target.trimOutMs });
    }
    if (keptRanges.length === 0) return 0;

    // 静音区间与 trimIn/Out 均为源音频毫秒，换算到时间轴时长需除以倍速
    const speed = Math.max(0.25, Math.min(4, target.speed ?? 1));
    const origDurSrc = target.trimOutMs - target.trimInMs;
    const newDurSrc = keptRanges.reduce((acc, r) => acc + (r.outMs - r.inMs), 0);
    const removedMs = Math.max(0, Math.round((origDurSrc - newDurSrc) / speed));
    if (removedMs < 80) return 0;

    let writeStart = target.startMs;
    const replacements: AudioClip[] = keptRanges.map((r, i) => {
      const segDur = (r.outMs - r.inMs) / speed;
      const clip: AudioClip = {
        ...target,
        id: i === 0 ? target.id : uid('voice'),
        label: keptRanges.length > 1 ? `${target.label} #${i + 1}` : target.label,
        startMs: Math.round(writeStart),
        trimInMs: r.inMs,
        trimOutMs: r.outMs,
      };
      writeStart += segDur;
      return clip;
    });

    const origEnd = target.startMs + origDurSrc / speed;
    set((st) =>
      commitProject(st, (p) => {
        const nextVoice: AudioClip[] = [];
        for (const vc of p.timeline.voiceTrack) {
          if (vc.id === clipId) {
            nextVoice.push(...replacements);
          } else if (vc.startMs >= origEnd) {
            nextVoice.push({
              ...vc,
              startMs: Math.max(0, vc.startMs - removedMs),
            });
          } else {
            nextVoice.push(vc);
          }
        }
        const nextMain = rippleMain
          ? p.timeline.mainTrack.map((mc) =>
              mc.linkedAudioClipId === clipId
                ? { ...mc, durationMs: Math.max(500, mc.durationMs - removedMs) }
                : mc
            )
          : p.timeline.mainTrack;
        const nextSubs = st.rippleEnabled
          ? p.timeline.subtitleTrack.map((sub) =>
              sub.startMs >= origEnd
                ? {
                    ...sub,
                    startMs: Math.max(0, sub.startMs - removedMs),
                    endMs: Math.max(200, sub.endMs - removedMs),
                  }
                : sub
            )
          : p.timeline.subtitleTrack;
        const nextAnns = st.rippleEnabled
          ? (p.timeline.annotationTrack ?? []).map((ann) =>
              ann.startMs >= origEnd
                ? { ...ann, startMs: Math.max(0, ann.startMs - removedMs) }
                : ann
            )
          : p.timeline.annotationTrack;
        return {
          ...p,
          timeline: {
            ...p.timeline,
            voiceTrack: nextVoice,
            mainTrack: nextMain,
            subtitleTrack: nextSubs,
            annotationTrack: nextAnns,
          },
        };
      })
    );
    return removedMs;
  },

  cutTimeRanges: (ranges) => {
    const s = get();
    if (!ranges || ranges.length === 0) return { cutCount: 0, removedMs: 0 };
    const { nextProject, preview } = applyCutTimeRangesToProject(s.project, ranges, true);
    if (preview.cutCount === 0 || preview.totalRemovedMs < 60) {
      return { cutCount: 0, removedMs: 0 };
    }
    set((st) => ({
      ...commitProject(st, () => nextProject),
      playheadMs: Math.min(st.playheadMs, preview.remainingDurationMs),
    }));
    return { cutCount: preview.cutCount, removedMs: preview.totalRemovedMs };
  },

  applySlidesTts: (outputs, scriptsByClipId, generateSubtitles = false) =>
    set((s) => {
      if (outputs.length === 0) return s;
      const byClip = new Map(outputs.map((o) => [o.clipId, o]));
      return commitProject(s, (p) => {
        const newAssets = outputs.map((o) => o.asset);
        let cursorMs =
          p.cover.assetId && p.cover.introDurationMs > 0 ? p.cover.introDurationMs : 0;
        const nextVoice: AudioClip[] = [...p.timeline.voiceTrack];
        const generatedSubs: SubtitleItem[] = [];
        const baseSubStyle = p.timeline.subtitleTrack[0];
        const subFontSize = baseSubStyle?.fontSize ?? 44;
        const subColor = baseSubStyle?.color ?? '#ffffff';
        const subBgOpacity = baseSubStyle?.backgroundOpacity ?? 0.55;

        const nextMain: MainClip[] = p.timeline.mainTrack.map((mc) => {
          const hit = byClip.get(mc.id);
          if (!hit) {
            cursorMs += mc.durationMs;
            return mc;
          }
          const voiceId = uid('voice');
          const slideStartMs = cursorMs;
          const dur = Math.max(800, hit.durationMs + 250);
          nextVoice.push({
            id: voiceId,
            assetId: hit.asset.id,
            label: hit.asset.name,
            startMs: slideStartMs,
            trimInMs: 0,
            trimOutMs: hit.durationMs,
            volume: 1,
            muted: false,
            fadeInMs: 0,
            fadeOutMs: 0,
            loopEnabled: false,
            duckingEnabled: false,
          });

          // 按标点将本页讲稿拆句并按字数比例映射到音频时长，实现零 ASR 精准字幕直出
          if (generateSubtitles && scriptsByClipId) {
            const rawScript = (scriptsByClipId[mc.id] || '').trim();
            if (rawScript.length > 0) {
              const sentences = rawScript
                .split(/(?<=[。！？；.!?\n])/)
                .map((seg) => seg.trim())
                .filter((seg) => seg.length > 0);
              const totalChars = sentences.reduce((acc, seg) => acc + Math.max(1, seg.length), 0);
              let subCursor = slideStartMs;
              sentences.forEach((seg, idx) => {
                const segDur =
                  idx === sentences.length - 1
                    ? Math.max(350, slideStartMs + hit.durationMs - subCursor)
                    : Math.max(350, Math.round((Math.max(1, seg.length) / totalChars) * hit.durationMs));
                const endMs = Math.min(slideStartMs + hit.durationMs, subCursor + segDur);
                generatedSubs.push({
                  id: uid('sub'),
                  startMs: Math.round(subCursor),
                  endMs: Math.max(Math.round(subCursor) + 300, Math.round(endMs)),
                  text: seg,
                  fontSize: subFontSize,
                  color: subColor,
                  backgroundOpacity: subBgOpacity,
                  secondaryText: null,
                });
                subCursor = endMs;
              });
            }
          }

          cursorMs += dur;
          return {
            ...mc,
            durationMs: dur,
            linkedAudioClipId: voiceId,
          };
        });

        const nextSubtitles =
          generateSubtitles && generatedSubs.length > 0
            ? generatedSubs
            : p.timeline.subtitleTrack;

        return {
          ...p,
          assets: [...p.assets, ...newAssets],
          timeline: {
            ...p.timeline,
            mainTrack: nextMain,
            // 按主轨道顺序重新对齐所有绑定音频，避免新增配音与原配音片段位置错乱
            voiceTrack: repackLinkedAudio(p.cover, nextMain, nextVoice),
            subtitleTrack: nextSubtitles,
          },
        };
      });
    }),

  toggleSnap: () => set((s) => ({ snapEnabled: !s.snapEnabled })),
  toggleRipple: () => set((s) => ({ rippleEnabled: !s.rippleEnabled })),
  setExportRangeIn: (ms) =>
    set((s) => {
      const target = Math.max(0, Math.round(ms ?? s.playheadMs));
      const outMs =
        s.exportRangeOutMs !== null && s.exportRangeOutMs <= target + 200
          ? null
          : s.exportRangeOutMs;
      return { exportRangeInMs: target, exportRangeOutMs: outMs };
    }),
  setExportRangeOut: (ms) =>
    set((s) => {
      const target = Math.max(0, Math.round(ms ?? s.playheadMs));
      const inMs =
        s.exportRangeInMs !== null && s.exportRangeInMs >= target - 200
          ? 0
          : s.exportRangeInMs ?? 0;
      return { exportRangeInMs: inMs, exportRangeOutMs: target };
    }),
  clearExportRange: () => set({ exportRangeInMs: null, exportRangeOutMs: null }),

  applyProjectTemplate: (tpl) =>
    set((s) =>
      commitProject(s, (p) => {
        const existingIds = new Set(p.assets.map((a) => a.id));
        const mergedAssets = [
          ...p.assets,
          ...tpl.assets.filter((a) => !existingIds.has(a.id)),
        ];
        const nextSubs =
          tpl.subtitleFontSize || tpl.subtitleColor || tpl.subtitleBgOpacity != null
            ? p.timeline.subtitleTrack.map((sub) => ({
                ...sub,
                fontSize: tpl.subtitleFontSize ?? sub.fontSize,
                color: tpl.subtitleColor ?? sub.color,
                backgroundOpacity: tpl.subtitleBgOpacity ?? sub.backgroundOpacity,
              }))
            : p.timeline.subtitleTrack;
        return {
          ...p,
          meta: {
            ...p.meta,
            aspectRatio: tpl.meta.aspectRatio,
            width: tpl.meta.width,
            height: tpl.meta.height,
            fps: tpl.meta.fps,
            showChapterBar: tpl.meta.showChapterBar ?? false,
          },
          cover: { ...tpl.cover },
          assets: mergedAssets,
          timeline: {
            ...p.timeline,
            overlayTrack: [...tpl.overlayTrack],
            bgmTrack: [...tpl.bgmTrack],
            subtitleTrack: nextSubs,
          },
        };
      })
    ),

  getTotalDurationMs: () => {
    const p = get().project;
    return computeTotalDurationMs(
      p.cover,
      p.timeline.mainTrack,
      p.timeline.voiceTrack,
      p.timeline.bgmTrack
    );
  },
}));
