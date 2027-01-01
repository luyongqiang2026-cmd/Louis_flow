/**
 * 音频音量包络（关键帧）插值工具
 * 与 Rust render_engine::build_volume_envelope_expr 保持完全一致的分段线性规则。
 */

import type { VolumeKeyframe } from '../types/project';

/** 返回归一化并按时间排序的音量关键帧副本 */
export function sortVolumeKeyframes(kfs: VolumeKeyframe[] | undefined | null): VolumeKeyframe[] {
  if (!kfs || kfs.length === 0) return [];
  const sorted = [...kfs]
    .map((k) => ({
      timeMs: Math.max(0, Math.round(k.timeMs)),
      volume: Math.max(0, Math.min(2.5, k.volume)),
    }))
    .sort((a, b) => a.timeMs - b.timeMs);

  const deduped: VolumeKeyframe[] = [];
  for (const kf of sorted) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.timeMs - kf.timeMs) < 5) {
      deduped[deduped.length - 1] = kf;
    } else {
      deduped.push(kf);
    }
  }
  return deduped;
}

/** 计算给定片段内相对时间 localMs 处的最终音量倍率（已乘以 baseVolume） */
export function evalVolumeEnvelope(
  kfs: VolumeKeyframe[] | undefined | null,
  localMs: number,
  baseVolume = 1
): number {
  const base = Math.max(0, Math.min(2.5, baseVolume));
  const sorted = sortVolumeKeyframes(kfs);
  if (sorted.length === 0) return base;
  if (sorted.length === 1) return Math.max(0, Math.min(2.5, sorted[0].volume * base));
  if (localMs <= sorted[0].timeMs) {
    return Math.max(0, Math.min(2.5, sorted[0].volume * base));
  }
  const last = sorted[sorted.length - 1];
  if (localMs >= last.timeMs) {
    return Math.max(0, Math.min(2.5, last.volume * base));
  }
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (localMs >= a.timeMs && localMs <= b.timeMs) {
      const span = Math.max(1, b.timeMs - a.timeMs);
      const t = (localMs - a.timeMs) / span;
      const v = a.volume + (b.volume - a.volume) * t;
      return Math.max(0, Math.min(2.5, v * base));
    }
  }
  return base;
}
