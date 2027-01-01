import type { MainClip } from '../types/project';

/**
 * 判断两个相邻主轨道片段是否来源于同一素材且入出点严格连续，可无损合并。
 */
export function canMergeMainClips(left: MainClip, right: MainClip): boolean {
  if (!left || !right) return false;
  if (left.assetId !== right.assetId) return false;
  if (left.clipType !== right.clipType) return false;
  const speedL = left.speed ?? 1;
  const speedR = right.speed ?? 1;
  if (Math.abs(speedL - speedR) > 0.01) return false;
  return Math.abs(left.trimOutMs - right.trimInMs) <= 40;
}

/**
 * 无损合并两个连续的主轨道片段，保留左片段入点、右片段出点与转场，
 * 并合并两侧 zoomKeyframes / pointerEvents / keyHints。
 */
export function mergeTwoMainClips(left: MainClip, right: MainClip): MainClip {
  const shiftMs = left.durationMs;
  const zoomKeyframes = [
    ...(left.zoomKeyframes ?? []),
    ...(right.zoomKeyframes ?? []).map((kf) => ({
      ...kf,
      startMs: kf.startMs + shiftMs,
      endMs: kf.endMs + shiftMs,
    })),
  ];
  const pointerEvents = [
    ...(left.pointerEvents ?? []),
    ...(right.pointerEvents ?? []),
  ];
  const keyHints = [...(left.keyHints ?? []), ...(right.keyHints ?? [])];

  return {
    ...left,
    durationMs: left.durationMs + right.durationMs,
    trimOutMs: Math.max(left.trimOutMs, right.trimOutMs),
    transitionOut: right.transitionOut,
    zoomKeyframes: zoomKeyframes.length > 0 ? zoomKeyframes : undefined,
    pointerEvents: pointerEvents.length > 0 ? pointerEvents : undefined,
    keyHints: keyHints.length > 0 ? keyHints : undefined,
  };
}
