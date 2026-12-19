import { useMemo } from 'react';

/**
 * 音频波形轻量 SVG 绘制组件
 * 根据入出点裁剪比例只渲染可见区间内的归一化峰值柱条。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

interface WaveformViewProps {
  peaks: number[];
  totalDurationMs: number;
  trimInMs: number;
  trimOutMs: number;
  color: string;
}

export function WaveformView({
  peaks,
  totalDurationMs,
  trimInMs,
  trimOutMs,
  color,
}: WaveformViewProps) {
  const bars = useMemo(() => {
    if (!peaks || peaks.length === 0 || totalDurationMs <= 0) return [];
    const startIdx = Math.floor((trimInMs / totalDurationMs) * peaks.length);
    const endIdx = Math.max(
      startIdx + 1,
      Math.ceil((trimOutMs / totalDurationMs) * peaks.length)
    );
    const slice = peaks.slice(
      Math.max(0, startIdx),
      Math.min(peaks.length, endIdx)
    );
    if (slice.length === 0) return [];

    // 限制单片段最大 SVG 柱条数，保证高缩放下依然流畅
    const maxBars = 180;
    if (slice.length <= maxBars) return slice;
    const result: number[] = [];
    for (let i = 0; i < maxBars; i++) {
      const a = Math.floor((i * slice.length) / maxBars);
      const b = Math.max(a + 1, Math.floor(((i + 1) * slice.length) / maxBars));
      let peak = 0;
      for (let j = a; j < b && j < slice.length; j++) {
        if (slice[j] > peak) peak = slice[j];
      }
      result.push(peak);
    }
    return result;
  }, [peaks, totalDurationMs, trimInMs, trimOutMs]);

  if (bars.length === 0) return null;

  const step = 100 / bars.length;

  return (
    <svg
      className="w-full h-full pointer-events-none opacity-80"
      viewBox="0 0 100 32"
      preserveAspectRatio="none"
    >
      {bars.map((val, idx) => {
        const h = Math.max(2, val * 28);
        const y = (32 - h) / 2;
        return (
          <rect
            key={idx}
            x={idx * step + step * 0.14}
            y={y}
            width={Math.max(0.18, step * 0.68)}
            height={h}
            rx={0.2}
            fill={color}
          />
        );
      })}
    </svg>
  );
}
