/**
 * 音频轨道片段内的交互式 SVG 音量包络曲线（Rubber-banding）
 * - 双击轨道线上任意位置：插入音量关键帧
 * - 拖拽圆点上下移动：调节相对音量倍率（0% ~ 200%）
 * - 右键点击圆点：删除该关键帧
 */
import React, { useRef, useState } from 'react';
import type { VolumeKeyframe } from '../../types/project';
import { sortVolumeKeyframes } from '../../lib/audioEnvelope';

interface AudioVolumeEnvelopeSvgProps {
  durationMs: number;
  widthPx: number;
  heightPx?: number;
  keyframes: VolumeKeyframe[] | undefined;
  strokeColor: string;
  onChange: (next: VolumeKeyframe[]) => void;
}

const MAX_MULT = 2.0;

export const AudioVolumeEnvelopeSvg: React.FC<AudioVolumeEnvelopeSvgProps> = ({
  durationMs,
  widthPx,
  heightPx = 40,
  keyframes,
  strokeColor,
  onChange,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const kfs = sortVolumeKeyframes(keyframes);
  const safeDur = Math.max(100, durationMs);
  const safeW = Math.max(24, widthPx);

  const toX = (ms: number) => Math.max(2, Math.min(safeW - 2, (ms / safeDur) * safeW));
  const toY = (vol: number) => {
    const clamped = Math.max(0, Math.min(MAX_MULT, vol));
    return 4 + (1 - clamped / MAX_MULT) * (heightPx - 8);
  };
  const fromY = (py: number) => {
    const frac = 1 - (py - 4) / Math.max(1, heightPx - 8);
    return Math.round(Math.max(0, Math.min(MAX_MULT, frac * MAX_MULT)) * 100) / 100;
  };

  const linePts =
    kfs.length === 0
      ? `0,${toY(1)} ${safeW},${toY(1)}`
      : [
          `0,${toY(kfs[0].volume)}`,
          ...kfs.map((k) => `${toX(k.timeMs)},${toY(k.volume)}`),
          `${safeW},${toY(kfs[kfs.length - 1].volume)}`,
        ].join(' ');

  return (
    <svg
      ref={svgRef}
      width={safeW}
      height={heightPx}
      className="absolute inset-0 w-full h-full z-15 pointer-events-auto"
      onDoubleClick={(e) => {
        e.stopPropagation();
        const rect = svgRef.current?.getBoundingClientRect();
        if (!rect) return;
        const rx = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const ry = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
        const timeMs = Math.round((rx / Math.max(1, rect.width)) * safeDur);
        const volume = fromY((ry / Math.max(1, rect.height)) * heightPx);
        onChange([...kfs, { timeMs, volume }]);
      }}
      onPointerMove={(e) => {
        if (dragIdx === null) return;
        e.stopPropagation();
        const rect = svgRef.current?.getBoundingClientRect();
        if (!rect) return;
        const rx = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const ry = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
        const next = kfs.map((k, idx) =>
          idx === dragIdx
            ? {
                timeMs: Math.round((rx / Math.max(1, rect.width)) * safeDur),
                volume: fromY((ry / Math.max(1, rect.height)) * heightPx),
              }
            : k
        );
        onChange(next);
      }}
      onPointerUp={(e) => {
        if (dragIdx !== null) {
          e.stopPropagation();
          setDragIdx(null);
        }
      }}
      onPointerLeave={() => setDragIdx(null)}
    >
      <polyline
        points={linePts}
        fill="none"
        stroke={strokeColor}
        strokeWidth={1.6}
        strokeOpacity={0.9}
        strokeDasharray={kfs.length === 0 ? '4 3' : undefined}
      />
      {kfs.map((k, idx) => (
        <circle
          key={`${k.timeMs}-${idx}`}
          cx={toX(k.timeMs)}
          cy={toY(k.volume)}
          r={4.2}
          fill={strokeColor}
          stroke="#09090b"
          strokeWidth={1.2}
          className="cursor-ns-resize"
          onPointerDown={(e) => {
            e.stopPropagation();
            if (e.button === 2) return;
            (e.target as SVGCircleElement).setPointerCapture(e.pointerId);
            setDragIdx(idx);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onChange(kfs.filter((_, i) => i !== idx));
          }}
        >
          <title>{`${Math.round(k.volume * 100)}% @ ${(k.timeMs / 1000).toFixed(1)}s（右键删除）`}</title>
        </circle>
      ))}
    </svg>
  );
};
