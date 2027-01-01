/**
 * 交互式 SVG 三次贝塞尔缓动曲线编辑器
 * 用于局部聚焦缩放（FocusZoomKeyframe.bezier）与片段 3D 覆盖（ClipScreen3d.bezier）。
 */
import React, { useRef, useState } from 'react';

export type BezierTuple = [number, number, number, number];

export const BEZIER_PRESETS: Array<{ id: string; label: string; value: BezierTuple }> = [
  { id: 'linear', label: '线性', value: [0, 0, 1, 1] },
  { id: 'easeOut', label: '缓出', value: [0.22, 1, 0.36, 1] },
  { id: 'easeInOut', label: '缓入缓出', value: [0.42, 0, 0.58, 1] },
  { id: 'springSoft', label: '柔弹', value: [0.34, 1.32, 0.64, 1] },
  { id: 'snappy', label: '干脆', value: [0.16, 1, 0.3, 1] },
];

/** 在 [0,1] 上求三次贝塞尔曲线 Y 值（牛顿近似，用于预览回放） */
export function evalCubicBezier(bezier: BezierTuple | undefined, x: number): number {
  const t0 = Math.max(0, Math.min(1, x));
  if (!bezier) {
    // 默认平滑缓入缓出
    return t0 < 0.5 ? 2 * t0 * t0 : 1 - Math.pow(-2 * t0 + 2, 2) / 2;
  }
  const [x1, y1, x2, y2] = bezier;
  if (x1 === y1 && x2 === y2) return t0;

  // 求解 x(u) = t0
  let u = t0;
  for (let i = 0; i < 6; i++) {
    const inv = 1 - u;
    const cx = 3 * inv * inv * u * x1 + 3 * inv * u * u * x2 + u * u * u;
    const dx =
      3 * inv * inv * x1 + 6 * inv * u * (x2 - x1) + 3 * u * u * (1 - x2);
    if (Math.abs(dx) < 1e-5) break;
    u = Math.max(0, Math.min(1, u - (cx - t0) / dx));
  }
  const inv = 1 - u;
  return 3 * inv * inv * u * y1 + 3 * inv * u * u * y2 + u * u * u;
}

interface BezierCurveEditorProps {
  value?: BezierTuple;
  onChange: (next: BezierTuple) => void;
  label?: string;
}

const SIZE = 112;
const PAD = 16;
const INNER = SIZE - PAD * 2;

function toSvgX(x: number): number {
  return PAD + x * INNER;
}
function toSvgY(y: number): number {
  // 允许过冲 (-0.3 ~ 1.45) 可视化
  return PAD + (1 - y) * INNER;
}

export const BezierCurveEditor: React.FC<BezierCurveEditorProps> = ({
  value = [0.22, 1, 0.36, 1],
  onChange,
  label = '缓动曲线',
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragging, setDragging] = useState<'p1' | 'p2' | null>(null);

  const [x1, y1, x2, y2] = value;

  const updateFromPointer = (clientX: number, clientY: number, handle: 'p1' | 'p2') => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const nx = Math.max(0, Math.min(1, (clientX - rect.left - PAD) / INNER));
    const ny = Math.max(-0.35, Math.min(1.45, 1 - (clientY - rect.top - PAD) / INNER));
    const rx = Math.round(nx * 100) / 100;
    const ry = Math.round(ny * 100) / 100;
    if (handle === 'p1') onChange([rx, ry, x2, y2]);
    else onChange([x1, y1, rx, ry]);
  };

  return (
    <div
      className="rounded-lg p-2.5 space-y-2 border"
      style={{
        backgroundColor: 'var(--bg-well)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
          {label}
        </span>
        <span className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--text-faint)' }}>
          {x1.toFixed(2)}, {y1.toFixed(2)}, {x2.toFixed(2)}, {y2.toFixed(2)}
        </span>
      </div>

      <div className="flex items-start gap-2.5">
        <svg
          ref={svgRef}
          width={SIZE}
          height={SIZE}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className="rounded-md border shrink-0 select-none touch-none"
          style={{
            backgroundColor: 'var(--bg-panel)',
            borderColor: 'var(--border-subtle)',
          }}
          onPointerMove={(e) => {
            if (!dragging) return;
            updateFromPointer(e.clientX, e.clientY, dragging);
          }}
          onPointerUp={() => setDragging(null)}
          onPointerLeave={() => setDragging(null)}
        >
          {/* 参考网格 */}
          <rect
            x={PAD}
            y={PAD}
            width={INNER}
            height={INNER}
            fill="none"
            stroke="var(--border-subtle)"
            strokeDasharray="2 3"
          />
          <line
            x1={toSvgX(0)}
            y1={toSvgY(0)}
            x2={toSvgX(1)}
            y2={toSvgY(1)}
            stroke="var(--border-medium)"
            strokeWidth={1}
          />
          {/* 控制柄连线 */}
          <line
            x1={toSvgX(0)}
            y1={toSvgY(0)}
            x2={toSvgX(x1)}
            y2={toSvgY(y1)}
            stroke="#6366f1"
            strokeWidth={1.2}
            strokeOpacity={0.65}
          />
          <line
            x1={toSvgX(1)}
            y1={toSvgY(1)}
            x2={toSvgX(x2)}
            y2={toSvgY(y2)}
            stroke="#ec4899"
            strokeWidth={1.2}
            strokeOpacity={0.65}
          />
          {/* 主曲线 */}
          <path
            d={`M ${toSvgX(0)} ${toSvgY(0)} C ${toSvgX(x1)} ${toSvgY(y1)}, ${toSvgX(x2)} ${toSvgY(y2)}, ${toSvgX(1)} ${toSvgY(1)}`}
            fill="none"
            stroke="#38bdf8"
            strokeWidth={2.2}
            strokeLinecap="round"
          />
          {/* P1 控制点 */}
          <circle
            cx={toSvgX(x1)}
            cy={toSvgY(y1)}
            r={5}
            fill="#6366f1"
            stroke="#ffffff"
            strokeWidth={1.5}
            className="cursor-grab active:cursor-grabbing"
            onPointerDown={(e) => {
              e.stopPropagation();
              (e.target as SVGCircleElement).setPointerCapture(e.pointerId);
              setDragging('p1');
            }}
          />
          {/* P2 控制点 */}
          <circle
            cx={toSvgX(x2)}
            cy={toSvgY(y2)}
            r={5}
            fill="#ec4899"
            stroke="#ffffff"
            strokeWidth={1.5}
            className="cursor-grab active:cursor-grabbing"
            onPointerDown={(e) => {
              e.stopPropagation();
              (e.target as SVGCircleElement).setPointerCapture(e.pointerId);
              setDragging('p2');
            }}
          />
        </svg>

        <div className="flex flex-wrap gap-1 flex-1">
          {BEZIER_PRESETS.map((p) => {
            const active =
              Math.abs(p.value[0] - x1) < 0.02 &&
              Math.abs(p.value[1] - y1) < 0.02 &&
              Math.abs(p.value[2] - x2) < 0.02 &&
              Math.abs(p.value[3] - y2) < 0.02;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => onChange([...p.value] as BezierTuple)}
                className="px-2 py-1 rounded text-[10px] font-medium border transition-colors"
                style={{
                  backgroundColor: active ? 'rgba(99, 102, 241, 0.2)' : 'var(--bg-elevated)',
                  borderColor: active ? 'rgba(99, 102, 241, 0.6)' : 'var(--border-subtle)',
                  color: active ? '#818cf8' : 'var(--text-secondary)',
                }}
              >
                {p.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
