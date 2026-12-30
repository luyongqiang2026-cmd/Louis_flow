import type { FocusZoomKeyframe, PointerEventRecord } from '../types/project';

/**
 * 智能自动运镜规划器（参考 DogSC RecorderCore/AutoZoomPlanner.swift）
 * 根据录屏采集的指针移动轨迹与左右键点击事件，自动规划平滑的局部聚焦缩放关键帧：
 * 1. 自动丢弃停止录制前的最后一次点击（通常是点击停止按钮）；
 * 2. 点击前保留 anticipation 提前量，让镜头自然先一步就位；
 * 3. 若点击后指针仍在附近活跃操作，自动延长停留时长；
 * 4. 合并时间接近的连续缩放窗口，避免画面频繁拉远又推近；
 * 5. 严格钳制在当前片段时长范围内。
 */
export interface AutoZoomOptions {
  /** 放大倍率（默认 1.6x） */
  zoom?: number;
  /** 过渡动画时长（毫秒，默认 480ms） */
  transitionMs?: number;
  /** 点击前预判提前量（毫秒，默认 180ms） */
  anticipationMs?: number;
  /** 单次点击默认停留时长（毫秒，默认 2200ms） */
  holdMs?: number;
  /** 合并相邻缩放窗口的最大间隙（毫秒，默认 1100ms） */
  mergeGapMs?: number;
  /** 是否自动丢弃最后一次点击（停止按钮点击，默认 true） */
  discardLastClick?: boolean;
  /** 是否裁剪/过滤到某个片段入点偏移 */
  clipTrimInMs?: number;
}

export function planAutoZoomKeyframes(
  events: PointerEventRecord[],
  clipDurationMs: number,
  options: AutoZoomOptions = {}
): FocusZoomKeyframe[] {
  if (!events.length || clipDurationMs < 600) return [];

  const zoom = Math.min(3.0, Math.max(1.2, options.zoom ?? 1.6));
  const transitionMs = Math.min(1200, Math.max(120, options.transitionMs ?? 480));
  const anticipationMs = Math.max(0, options.anticipationMs ?? 180);
  const holdMs = Math.max(600, options.holdMs ?? 2200);
  const mergeGapMs = Math.max(200, options.mergeGapMs ?? 1100);
  const discardLastClick = options.discardLastClick ?? true;
  const trimInMs = options.clipTrimInMs ?? 0;

  const sorted = [...events].sort((a, b) => a.timeMs - b.timeMs);

  let clicks = sorted.filter((e) => e.kind === 'leftClick' || e.kind === 'rightClick');
  if (discardLastClick && clicks.length > 0) {
    clicks = clicks.slice(0, -1);
  }
  if (clicks.length === 0) return [];

  interface RawWindow {
    startMs: number;
    endMs: number;
    centerX: number;
    centerY: number;
  }

  const rawWindows: RawWindow[] = [];

  for (const click of clicks) {
    const relTime = click.timeMs - trimInMs;
    if (relTime < 0 || relTime > clipDurationMs) continue;

    // 1. 基础窗口：点击前预留 anticipationMs，点击后保持 holdMs
    const startMs = Math.max(0, relTime - anticipationMs);
    let endMs = Math.min(clipDurationMs, relTime + holdMs);

    // 2. 若点击后指针在点击点附近继续活动，适当延长停留（最多延长 3.5 秒）
    const activityLimitMs = Math.min(clipDurationMs, endMs + 3500);
    for (const ev of sorted) {
      const t = ev.timeMs - trimInMs;
      if (t <= click.timeMs - trimInMs) continue;
      if (t > activityLimitMs) break;
      const dist = Math.hypot(ev.x - click.x, ev.y - click.y);
      if (dist <= 0.16) {
        endMs = Math.max(endMs, Math.min(clipDurationMs, t + 900));
      }
    }

    // 避免缩放窗口贴近边缘过于放大，适度向中心钳制
    const cx = Math.min(0.85, Math.max(0.15, click.x));
    const cy = Math.min(0.85, Math.max(0.15, click.y));

    rawWindows.push({ startMs, endMs, centerX: cx, centerY: cy });
  }

  if (rawWindows.length === 0) return [];

  // 3. 合并相邻且位置接近的窗口，避免镜头来回抽搐
  const merged: RawWindow[] = [rawWindows[0]];
  for (let i = 1; i < rawWindows.length; i += 1) {
    const prev = merged[merged.length - 1];
    const curr = rawWindows[i];
    const gap = curr.startMs - prev.endMs;
    const dist = Math.hypot(curr.centerX - prev.centerX, curr.centerY - prev.centerY);

    if (gap <= mergeGapMs && dist <= 0.28) {
      prev.endMs = Math.max(prev.endMs, curr.endMs);
      // 平滑中心加权
      prev.centerX = (prev.centerX * 0.6 + curr.centerX * 0.4);
      prev.centerY = (prev.centerY * 0.6 + curr.centerY * 0.4);
    } else if (gap < 160) {
      // 距离较远但时间重叠：把上一段稍微提前收尾，确保不重叠
      prev.endMs = Math.max(prev.startMs + 400, curr.startMs - 80);
      merged.push(curr);
    } else {
      merged.push(curr);
    }
  }

  // 4. 转换为 FocusZoomKeyframe
  return merged
    .filter((w) => w.endMs - w.startMs >= 450)
    .map((w, idx) => ({
      id: `az_${Date.now().toString(36)}_${idx}`,
      startMs: Math.round(w.startMs),
      endMs: Math.round(w.endMs),
      centerX: Number(w.centerX.toFixed(3)),
      centerY: Number(w.centerY.toFixed(3)),
      zoom: Number(zoom.toFixed(2)),
      transitionMs: Math.round(Math.min(transitionMs, (w.endMs - w.startMs) * 0.4)),
    }));
}
