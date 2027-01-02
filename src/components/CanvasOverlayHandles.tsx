import { useState } from 'react';

import { useI18n } from '../lib/i18n';
import { buildMainSpans } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import type { AnnotationClip } from '../types/project';

/**
 * 预览画布直接拖拽与缩放交互层（所见即所得，与 PreviewCanvas / FFmpeg 导出严格同构）
 * - 所有标注（text / arrow / blur / box / spotlight / highlight）统一采用中心锚点 (x, y)
 * - 任何当前播放时刻可见的标注/文本标签都可直接点击并拖到画布任意位置，无需先去时间轴选中
 * - 选中文本/箭头标注后双击可直接改字，拖动四角可调整框选区域
 * - 选中覆盖轨（画中画/水印）或聚焦关键帧时同样支持直接拖拽
 */

function clamp01(v: number, min = 0, max = 1): number {
  return Math.max(min, Math.min(max, v));
}

/** 计算标注在画布归一化坐标系下的外框（严格匹配 PreviewCanvas 中心锚点渲染） */
function computeAnnotationBox(
  ann: AnnotationClip,
  metaW: number,
  metaH: number
): { left: number; top: number; width: number; height: number } {
  let w = Math.max(0.02, Math.min(1, ann.width));
  let h = Math.max(0.02, Math.min(1, ann.height));

  if (ann.kind === 'text' || ann.kind === 'arrow') {
    const label =
      ann.kind === 'arrow' ? `➜ ${ann.text || ''}`.trim() : ann.text || '标注';
    // 按导出 34px 基准字号估算胶囊宽高比例（CJK 字符按 1.0em，ASCII 按 0.58em）
    let textUnits = 0;
    for (const ch of label) {
      textUnits += /[^\x00-\xff]/.test(ch) ? 1.0 : 0.58;
    }
    const fontFracH = 34 / Math.max(360, metaH);
    const pillH = Math.max(0.055, fontFracH * 1.65);
    const pillW = Math.max(
      0.09,
      Math.min(0.92, ((textUnits * 34 + 36) / Math.max(360, metaW)) * 1.06)
    );
    w = pillW;
    h = pillH;
  }

  const cx = clamp01(ann.x, 0, 1);
  const cy = clamp01(ann.y, 0, 1);
  const left = Math.max(0, Math.min(1 - w, cx - w / 2));
  const top = Math.max(0, Math.min(1 - h, cy - h / 2));
  return { left, top, width: w, height: h };
}

export function CanvasOverlayHandles() {
  const { bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const selection = useProjectStore((s) => s.selection);
  const setSelection = useProjectStore((s) => s.setSelection);
  const playheadMs = useProjectStore((s) => s.playheadMs);
  const updateAnnotationClip = useProjectStore((s) => s.updateAnnotationClip);
  const updateOverlayClip = useProjectStore((s) => s.updateOverlayClip);
  const updateMainClip = useProjectStore((s) => s.updateMainClip);
  const flushHistory = useProjectStore((s) => s.flushHistory);

  const [editingAnnId, setEditingAnnId] = useState<string | null>(null);

  const metaW = Math.max(1, project.meta.width || 1920);
  const metaH = Math.max(1, project.meta.height || 1080);

  const visibleAnns = (project.timeline.annotationTrack ?? []).filter(
    (a) => playheadMs >= a.startMs && playheadMs <= a.startMs + a.durationMs
  );

  const startMoveAnn = (e: React.PointerEvent<HTMLDivElement>, ann: AnnotationClip) => {
    if (e.button !== 0 || editingAnnId === ann.id) return;
    e.stopPropagation();
    setSelection({ kind: 'annotation', id: ann.id });
    const container = e.currentTarget.closest('[data-canvas-overlay]') as HTMLElement | null;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = ann.x;
    const origY = ann.y;
    const box = computeAnnotationBox(ann, metaW, metaH);
    const halfW = box.width / 2;
    const halfH = box.height / 2;

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / Math.max(1, rect.width);
      const dy = (ev.clientY - startY) / Math.max(1, rect.height);
      updateAnnotationClip(
        ann.id,
        {
          // 中心锚点夹紧到画布内，保证文本标签与导出画面 1:1 对齐
          x: clamp01(origX + dx, halfW, Math.max(halfW, 1 - halfW)),
          y: clamp01(origY + dy, halfH, Math.max(halfH, 1 - halfH)),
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

  const startResizeAnn = (
    e: React.PointerEvent<HTMLDivElement>,
    ann: AnnotationClip,
    corner: 'tl' | 'tr' | 'bl' | 'br'
  ) => {
    e.stopPropagation();
    const container = e.currentTarget.closest('[data-canvas-overlay]') as HTMLElement | null;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const baseBox = computeAnnotationBox(ann, metaW, metaH);
    const ox = baseBox.left;
    const oy = baseBox.top;
    const ow = baseBox.width;
    const oh = baseBox.height;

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
      // 同步回写中心锚点 (x, y) 与宽高
      updateAnnotationClip(
        ann.id,
        {
          x: clamp01(nx + nw / 2, 0, 1),
          y: clamp01(ny + nh / 2, 0, 1),
          width: nw,
          height: nh,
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

  // 选中覆盖轨（Logo 水印 / 画中画视频）
  const activeOverlay =
    selection.kind === 'overlay'
      ? project.timeline.overlayTrack.find(
          (o) =>
            o.id === selection.id &&
            playheadMs >= o.startMs &&
            playheadMs <= o.startMs + o.durationMs
        ) ?? null
      : null;

  // 选中主画面且处于局部放大聚焦关键帧区间内
  let focusTarget: { mcId: string; kfId: string; centerX: number; centerY: number } | null = null;
  if (selection.kind === 'main') {
    const mc = project.timeline.mainTrack.find((c) => c.id === selection.id);
    if (mc?.zoomKeyframes?.length) {
      const span = buildMainSpans(project.cover, project.timeline.mainTrack).find(
        (sp) => sp.kind === 'main' && sp.id === mc.id
      );
      if (span) {
        const localMs = playheadMs - span.startMs;
        const activeKf = mc.zoomKeyframes.find(
          (kf) => localMs >= kf.startMs && localMs <= kf.endMs
        );
        if (activeKf) {
          focusTarget = {
            mcId: mc.id,
            kfId: activeKf.id,
            centerX: activeKf.centerX,
            centerY: activeKf.centerY,
          };
        }
      }
    }
  }

  if (visibleAnns.length === 0 && !activeOverlay && !focusTarget) return null;

  return (
    <div
      data-canvas-overlay
      className="absolute inset-0 z-40 pointer-events-none select-none overflow-hidden"
    >
      {/* 所有可见标注/文本标签均支持直接点击并拖拽移动位置 */}
      {visibleAnns.map((ann) => {
        const isSelected = selection.kind === 'annotation' && selection.id === ann.id;
        const isPill = ann.kind === 'text' || ann.kind === 'arrow';
        const box = computeAnnotationBox(ann, metaW, metaH);
        return (
          <div
            key={ann.id}
            onPointerDown={(e) => startMoveAnn(e, ann)}
            onDoubleClick={(e) => {
              if (isPill) {
                e.stopPropagation();
                setSelection({ kind: 'annotation', id: ann.id });
                setEditingAnnId(ann.id);
              }
            }}
            style={{
              left: `${box.left * 100}%`,
              top: `${box.top * 100}%`,
              width: `${box.width * 100}%`,
              height: `${box.height * 100}%`,
            }}
            className={`absolute pointer-events-auto rounded cursor-move transition-colors ${
              isSelected
                ? 'border-2 border-sky-400 bg-sky-400/8 shadow-[0_0_0_1px_rgba(0,0,0,0.6)]'
                : 'border border-transparent hover:border-sky-400/65 hover:bg-sky-400/5'
            }`}
            title={bi(
              isPill
                ? '按住拖拽移动标签位置，双击直接修改文字'
                : '拖拽移动位置，拉四角缩放',
              isPill
                ? 'Drag to move label, double-click to edit text'
                : 'Drag to move, corners to resize'
            )}
          >
            {editingAnnId === ann.id && isPill && (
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
                className="w-full h-full bg-black/90 text-white text-xs px-2 outline-none rounded border border-sky-400"
              />
            )}
            {isSelected && !isPill && (
              <>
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
                      onPointerDown={(e) => startResizeAnn(e, ann, corner)}
                      className={`absolute w-3 h-3 rounded-sm bg-white border border-sky-500 shadow ${posClass}`}
                    />
                  );
                })}
              </>
            )}
          </div>
        );
      })}

      {/* 覆盖轨拖拽与缩放手柄 */}
      {activeOverlay && (() => {
        const ov = activeOverlay;
        const boxW = Math.max(0.06, Math.min(0.95, ov.scale));
        const boxH =
          ov.shape === 'circle'
            ? boxW * (metaW / metaH)
            : boxW * 0.65;
        const startMove = (e: React.PointerEvent<HTMLDivElement>) => {
          e.stopPropagation();
          const container = e.currentTarget.closest('[data-canvas-overlay]') as HTMLElement | null;
          if (!container) return;
          const rect = container.getBoundingClientRect();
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
          const container = e.currentTarget.closest('[data-canvas-overlay]') as HTMLElement | null;
          if (!container) return;
          const rect = container.getBoundingClientRect();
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
        );
      })()}

      {/* 局部聚焦中心准星 */}
      {focusTarget && (() => {
        const ft = focusTarget;
        const startDragFocus = (e: React.PointerEvent<HTMLDivElement>) => {
          e.stopPropagation();
          const container = e.currentTarget.closest('[data-canvas-overlay]') as HTMLElement | null;
          if (!container) return;
          const rect = container.getBoundingClientRect();
          const onMove = (ev: PointerEvent) => {
            const cx = clamp01((ev.clientX - rect.left) / Math.max(1, rect.width), 0.05, 0.95);
            const cy = clamp01((ev.clientY - rect.top) / Math.max(1, rect.height), 0.05, 0.95);
            const mc = project.timeline.mainTrack.find((c) => c.id === ft.mcId);
            if (!mc) return;
            updateMainClip(
              ft.mcId,
              {
                zoomKeyframes: (mc.zoomKeyframes ?? []).map((kf) =>
                  kf.id === ft.kfId ? { ...kf, centerX: cx, centerY: cy } : kf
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
            onPointerDown={startDragFocus}
            style={{
              left: `${ft.centerX * 100}%`,
              top: `${ft.centerY * 100}%`,
            }}
            className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-auto w-7 h-7 rounded-full border-2 border-emerald-400 bg-emerald-400/20 flex items-center justify-center cursor-move shadow"
            title={bi('拖拽调整局部放大聚焦中心点', 'Drag to reposition focus zoom target')}
          >
            <div className="w-1.5 h-1.5 rounded-full bg-emerald-300" />
          </div>
        );
      })()}
    </div>
  );
}
