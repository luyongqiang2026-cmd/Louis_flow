import type { PointerEventRecord } from '../types/project';

/**
 * 光标轨迹平滑与点击波纹计算（纯函数，无 DOM 依赖）
 * - 使用指数低通 + 点击瞬间锚定（Click Anchoring），消除 60Hz 轮询抖动的同时保证点击坐标精确落点；
 * - 生成平滑扩散、自然淡出的点击波纹状态供 PreviewCanvas 绘制。
 */

export interface SmoothedPointerSample {
  x: number;
  y: number;
  pressed: boolean;
  clickKind: 'leftClick' | 'rightClick' | null;
  cursorShape?: 'default' | 'pointer' | 'ibeam' | 'crosshair' | null;
}

export interface ClickRippleState {
  x: number;
  y: number;
  /** 0.0 -> 1.0 归一化进度 */
  progress: number;
  kind: 'leftClick' | 'rightClick';
}

const CLICK_RIPPLE_DURATION_MS = 480;

/**
 * 根据片段原始时间轴指针事件，返回在 `rawTimeMs` 时刻的平滑光标位置。
 */
export function sampleSmoothedPointer(
  events: PointerEventRecord[],
  rawTimeMs: number,
  options?: { smoothing?: number; anchorWindowMs?: number }
): SmoothedPointerSample | null {
  if (!events || events.length === 0) return null;

  const smoothing = Math.max(0.05, Math.min(1, options?.smoothing ?? 0.32));
  const anchorWindowMs = Math.max(40, options?.anchorWindowMs ?? 120);

  // 若时间远在首尾之外且距最近事件超过 1.2 秒，隐藏光标避免残影
  const first = events[0];
  if (rawTimeMs < first.timeMs - 150) return null;

  // 在 rawTimeMs 之前的窗口上做轻量化指数平滑
  let sx = first.x;
  let sy = first.y;
  let lastEvt = first;
  let activeClick: PointerEventRecord | null = null;
  let lastShape: SmoothedPointerSample['cursorShape'] = first.cursorShape ?? 'default';

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (ev.timeMs > rawTimeMs) {
      // 点击瞬间微幅线性插值到下一采样点（若间隔较短）
      if (
        !activeClick &&
        ev.timeMs - lastEvt.timeMs > 0 &&
        ev.timeMs - lastEvt.timeMs <= 300
      ) {
        const t = (rawTimeMs - lastEvt.timeMs) / (ev.timeMs - lastEvt.timeMs);
        sx = sx * (1 - smoothing * t) + ev.x * (smoothing * t);
        sy = sy * (1 - smoothing * t) + ev.y * (smoothing * t);
      }
      break;
    }

    if (ev.cursorShape) {
      lastShape = ev.cursorShape;
    }
    const isClick = ev.kind === 'leftClick' || ev.kind === 'rightClick';
    if (isClick) {
      // 点击锚定：点击时刻直接吸附到真实点击坐标，不拖尾
      sx = ev.x;
      sy = ev.y;
      if (rawTimeMs - ev.timeMs <= anchorWindowMs) {
        activeClick = ev;
      }
    } else {
      const dt = Math.max(1, ev.timeMs - lastEvt.timeMs);
      const alpha = Math.min(1, 1 - Math.pow(1 - smoothing, dt / 16.6));
      sx = sx + (ev.x - sx) * alpha;
      sy = sy + (ev.y - sy) * alpha;
    }
    lastEvt = ev;
  }

  return {
    x: Math.max(0, Math.min(1, sx)),
    y: Math.max(0, Math.min(1, sy)),
    pressed: Boolean(activeClick),
    clickKind: activeClick ? (activeClick.kind as 'leftClick' | 'rightClick') : null,
    cursorShape: lastShape,
  };
}

/**
 * 返回当前时刻正在扩散中的点击波纹列表（最多保留最近 4 个并发波纹）
 */
export function sampleActiveClickRipples(
  events: PointerEventRecord[],
  rawTimeMs: number,
  durationMs: number = CLICK_RIPPLE_DURATION_MS
): ClickRippleState[] {
  if (!events || events.length === 0) return [];
  const res: ClickRippleState[] = [];
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (ev.kind !== 'leftClick' && ev.kind !== 'rightClick') continue;
    const age = rawTimeMs - ev.timeMs;
    if (age < 0) continue;
    if (age > durationMs) break;
    res.push({
      x: Math.max(0, Math.min(1, ev.x)),
      y: Math.max(0, Math.min(1, ev.y)),
      progress: age / durationMs,
      kind: ev.kind,
    });
    if (res.length >= 4) break;
  }
  return res.reverse();
}
