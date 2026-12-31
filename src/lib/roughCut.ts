import { audioClipDuration, computeTotalDurationMs, uid } from './time';
import type {
  AnnotationClip,
  AudioClip,
  MainClip,
  OverlayClip,
  Project,
  SubtitleItem,
  TimelineMarker,
} from '../types/project';

/**
 * 跨轨道原子涟漪剪辑纯函数模块（从 useProjectStore 拆分独立，便于复用与单元测试）
 * 包含：区间合并/映射、切除预览（dry-run）、跨主轨/配音/字幕/覆盖轨/标注轨/标记轨原子切除。
 *
 * @author luyongqiang
 */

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
export function applyCutTimeRangesToProject(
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
