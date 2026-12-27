import { useState } from 'react';

import { useI18n } from '../lib/i18n';
import { buildMainSpans } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';

/**
 * 预览画布直接拖拽与缩放交互层（所见即所得）
 * 覆盖在 <canvas> 之上，与画面 1:1 对齐：
 * 1. 选中隐私打码/标注：直接拖拽位置、四角拖拽缩放、双击修改箭头/标签文字
 * 2. 选中 Logo 水印/画中画：直接拖拽中心位置、右下角拖拽调整比例
 * 3. 选中主画面且处于聚焦放大关键帧内：直接拖拽聚焦准星定位放大中心
 *
 * @author luyongqiang
 * @date 2026-12-27
 */
export function CanvasOverlayHandles() {
  const { bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const selection = useProjectStore((s) => s.selection);
  const playheadMs = useProjectStore((s) => s.playheadMs);
  const updateAnnotationClip = useProjectStore((s) => s.updateAnnotationClip);
  const updateOverlayClip = useProjectStore((s) => s.updateOverlayClip);
  const updateMainClip = useProjectStore((s) => s.updateMainClip);
  const flushHistory = useProjectStore((s) => s.flushHistory);

  const [editingAnnId, setEditingAnnId] = useState<string | null>(null);

  const clamp01 = (v: number, min = 0, max = 1) => Math.max(min, Math.min(max, v));

  // 1. 选中隐私打码或画面标注
  if (selection.kind === 'annotation') {
    const ann = (project.timeline.annotationTrack ?? []).find((a) => a.id === selection.id);
    if (!ann) return null;
    const isVisible = playheadMs >= ann.startMs && playheadMs <= ann.startMs + ann.durationMs;
    if (!isVisible) return null;

    const startMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (editingAnnId === ann.id) return;
      e.stopPropagation();
      const parent = e.currentTarget.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const origX = ann.x;
      const origY = ann.y;

      const onMove = (ev: PointerEvent) => {
        const dx = (ev.clientX - startX) / Math.max(1, rect.width);
        const dy = (ev.clientY - startY) / Math.max(1, rect.height);
        updateAnnotationClip(
          ann.id,
          {
            x: clamp01(origX + dx, 0, Math.max(0, 1 - ann.width)),
            y: clamp01(origY + dy, 0, Math.max(0, 1 - ann.height)),
          },
          false
        );
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        flushHistory();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    };

    const startResize = (
      e: React.PointerEvent<HTMLDivElement>,
      corner: 'tl' | 'tr' | 'bl' | 'br'
    ) => {
      e.stopPropagation();
      const parent = e.currentTarget.closest('[data-canvas-overlay]') as HTMLElement | null;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const { x: ox, y: oy, width: ow, height: oh } = ann;

      const onMove = (ev: PointerEvent) => {
        const dx = (ev.clientX - startX) / Math.max(1, rect.width);
        const dy = (ev.clientY - startY) / Math.max(1, rect.height);
        let nx = ox;
        let ny = oy;
        let nw = ow;
        let nh = oh;
        if (corner === 'br') {
          nw = clamp01(ow + dx, 0.04, 1 - ox);
          nh = clamp01(oh + dy, 0.04, 1 - oy);
        } else if (corner === 'tr') {
          nw = clamp01(ow + dx, 0.04, 1 - ox);
          ny = clamp01(oy + dy, 0, oy + oh - 0.04);
          nh = oy + oh - ny;
        } else if (corner === 'bl') {
          nx = clamp01(ox + dx, 0, ox + ow - 0.04);
          nw = ox + ow - nx;
          nh = clamp01(oh + dy, 0.04, 1 - oy);
        } else {
          nx = clamp01(ox + dx, 0, ox + ow - 0.04);
          ny = clamp01(oy + dy, 0, oy + oh - 0.04);
          nw = ox + ow - nx;
          nh = oy + oh - ny;
        }
        updateAnnotationClip(ann.id, { x: nx, y: ny, width: nw, height: nh }, false);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        flushHistory();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    };

    return (
      <div
        data-canvas-overlay
        className="absolute inset-0 pointer-events-none select-none overflow-hidden"
      >
        <div
          onPointerDown={startMove}
          onDoubleClick={(e) => {
            if (ann.kind === 'arrow' || ann.kind === 'text') {
              e.stopPropagation();
              setEditingAnnId(ann.id);
            }
          }}
          style={{
            left: `${ann.x * 100}%`,
            top: `${ann.y * 100}%`,
            width: `${Math.max(ann.width, 0.08) * 100}%`,
            height: `${Math.max(ann.height, 0.06) * 100}%`,
          }}
          className="absolute pointer-events-auto border-2 border-sky-400 bg-sky-400/5 rounded cursor-move shadow-[0_0_0_1px_rgba(0,0,0,0.6)]"
          title={bi(
            '拖拽移动位置，拉四角缩放；文字/箭头标注双击可改字',
            'Drag to move, corners to resize; double-click text/arrow to edit'
          )}
        >
          {editingAnnId === ann.id && (ann.kind === 'arrow' || ann.kind === 'text') && (
            <input
              autoFocus
              value={ann.text ?? ''}
              onChange={(e) => updateAnnotationClip(ann.id, { text: e.target.value }, false)}
              onBlur={() => {
                setEditingAnnId(null);
                flushHistory();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === 'Escape') {
                  setEditingAnnId(null);
                  flushHistory();
                }
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="w-full h-full bg-black/85 text-white text-xs px-2 outline-none rounded"
            />
          )}
          {(['tl', 'tr', 'bl', 'br'] as const).map((corner) => {
            const posClass =
              corner === 'tl'
                ? '-top-1.5 -left-1.5 cursor-nwse-resize'
                : corner === 'tr'
                  ? '-top-1.5 -right-1.5 cursor-nesw-resize'
                  : corner === 'bl'
                    ? '-bottom-1.5 -left-1.5 cursor-nesw-resize'
                    : '-bottom-1.5 -right-1.5 cursor-nwse-resize';
            return (
              <div
                key={corner}
                onPointerDown={(e) => startResize(e, corner)}
                className={`absolute w-3 h-3 rounded-sm bg-white border border-sky-500 shadow ${posClass}`}
              />
            );
          })}
        </div>
      </div>
    );
  }

  // 2. 选中覆盖轨（Logo 水印 / 画中画视频）
  if (selection.kind === 'overlay') {
    const ov = project.timeline.overlayTrack.find((o) => o.id === selection.id);
    if (!ov) return null;
    if (playheadMs < ov.startMs || playheadMs > ov.startMs + ov.durationMs) return null;

    const boxW = Math.max(0.06, Math.min(0.95, ov.scale));
    const boxH = ov.shape === 'circle' ? boxW * (project.meta.width / Math.max(1, project.meta.height)) : boxW * 0.65;

    const startMove = (e: React.PointerEvent<HTMLDivElement>) => {
      e.stopPropagation();
      const parent = e.currentTarget.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const ox = ov.x;
      const oy = ov.y;

      const onMove = (ev: PointerEvent) => {
        const dx = (ev.clientX - startX) / Math.max(1, rect.width);
        const dy = (ev.clientY - startY) / Math.max(1, rect.height);
        updateOverlayClip(
          ov.id,
          { x: clamp01(ox + dx, 0.02, 0.98), y: clamp01(oy + dy, 0.02, 0.98) },
          false
        );
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        flushHistory();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    };

    const startScale = (e: React.PointerEvent<HTMLDivElement>) => {
      e.stopPropagation();
      const parent = e.currentTarget.closest('[data-canvas-overlay]') as HTMLElement | null;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const startX = e.clientX;
      const origScale = ov.scale;
      const onMove = (ev: PointerEvent) => {
        const dx = (ev.clientX - startX) / Math.max(1, rect.width);
        updateOverlayClip(ov.id, { scale: clamp01(origScale + dx * 2, 0.05, 0.95) }, false);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        flushHistory();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    };

    return (
      <div
        data-canvas-overlay
        className="absolute inset-0 pointer-events-none select-none overflow-hidden"
      >
        <div
          onPointerDown={startMove}
          style={{
            left: `${(ov.x - boxW / 2) * 100}%`,
            top: `${(ov.y - boxH / 2) * 100}%`,
            width: `${boxW * 100}%`,
            height: `${Math.min(0.95, boxH) * 100}%`,
          }}
          className="absolute pointer-events-auto border-2 border-amber-400/90 border-dashed rounded cursor-move"
          title={bi('拖拽移动画中画/水印位置，拖动右下角缩放', 'Drag to move overlay, bottom-right handle to scale')}
        >
          <div
            onPointerDown={startScale}
            className="absolute -bottom-1.5 -right-1.5 w-3.5 h-3.5 rounded-full bg-amber-300 border border-black cursor-nwse-resize shadow"
          />
        </div>
      </div>
    );
  }

  // 3. 选中主画面且处于局部放大聚焦关键帧区间内：可拖拽聚焦准星
  if (selection.kind === 'main') {
    const mc = project.timeline.mainTrack.find((c) => c.id === selection.id);
    if (!mc?.zoomKeyframes?.length) return null;
    const span = buildMainSpans(project.cover, project.timeline.mainTrack).find(
      (sp) => sp.kind === 'main' && sp.id === mc.id
    );
    if (!span) return null;
    const localMs = playheadMs - span.startMs;
    const activeKf = mc.zoomKeyframes.find(
      (kf) => localMs >= kf.startMs && localMs <= kf.endMs
    );
    if (!activeKf) return null;

    const startDragFocus = (e: React.PointerEvent<HTMLDivElement>) => {
      e.stopPropagation();
      const parent = e.currentTarget.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const onMove = (ev: PointerEvent) => {
        const cx = clamp01((ev.clientX - rect.left) / Math.max(1, rect.width), 0.05, 0.95);
        const cy = clamp01((ev.clientY - rect.top) / Math.max(1, rect.height), 0.05, 0.95);
        updateMainClip(
          mc.id,
          {
            zoomKeyframes: (mc.zoomKeyframes ?? []).map((kf) =>
              kf.id === activeKf.id ? { ...kf, centerX: cx, centerY: cy } : kf
            ),
          },
          false
        );
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        flushHistory();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    };

    return (
      <div
        data-canvas-overlay
        className="absolute inset-0 pointer-events-none select-none overflow-hidden"
      >
        <div
          onPointerDown={startDragFocus}
          style={{
            left: `${activeKf.centerX * 100}%`,
            top: `${activeKf.centerY * 100}%`,
          }}
          className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-auto w-7 h-7 rounded-full border-2 border-emerald-400 bg-emerald-400/20 flex items-center justify-center cursor-move shadow"
          title={bi('拖拽调整局部放大聚焦中心点', 'Drag to reposition focus zoom target')}
        >
          <div className="w-1.5 h-1.5 rounded-full bg-emerald-300" />
        </div>
      </div>
    );
  }

  return null;
}
