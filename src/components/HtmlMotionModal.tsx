import { useEffect, useMemo, useRef, useState } from 'react';
import { Code2, Eye, Film, Loader2, Play, Plus, Layers, Square, X } from 'lucide-react';

import { useI18n } from '../lib/i18n';
import {
  drawAnimatedMotionCard,
  renderMotionCardToDataUrl,
  type MotionCardKind,
} from '../lib/htmlCardAnimator';
import { backend, isTauriRuntime } from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';
import type { Asset, HtmlCardMeta } from '../types/project';

/**
 * HTML 素材与可编辑动效卡片生成器
 * 内置 5 套 HTML/CSS 模板（代码终端 / KPI 指标 / 步骤清单 / 金句引用 / 自定义 HTML），
 * 支持可视化编辑、直接修改 HTML 源码、实时 Canvas2D 动效预览（播放动画）与沙盒预览，
 * 支持一键导出高清 PNG 或 24fps 动态 MP4 插入主轨/覆盖轨，同时保留 htmlMeta 支持二次编辑原位替换。
 */

interface HtmlMotionModalProps {
  open: boolean;
  onClose: () => void;
  editingAsset?: Asset | null;
}

type HtmlTemplateId = 'code' | 'kpi' | 'steps' | 'quote' | 'custom';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildTemplateMarkup(
  id: HtmlTemplateId,
  title: string,
  body: string,
  accent: string,
  transparentBg: boolean
): string {
  const safeTitle = escapeXml(title.trim() || 'LouisFlow HTML');
  const lines = body
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l, i, arr) => !(l === '' && i === arr.length - 1));
  const bg = transparentBg
    ? 'background:transparent;'
    : 'background:linear-gradient(135deg,#0b1020 0%,#151b33 60%,#0f172a 100%);';

  if (id === 'code') {
    const codeHtml = lines.map((l) => escapeXml(l)).join('\n');
    return `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;${bg}font-family:ui-monospace,'JetBrains Mono','Cascadia Code',Menlo,monospace;box-sizing:border-box;padding:48px;">
  <div style="width:82%;background:#11131a;border:2px solid rgba(255,255,255,0.14);border-radius:24px;overflow:hidden;box-shadow:0 30px 90px rgba(0,0,0,0.55);">
    <div style="height:56px;background:#1a1d27;border-bottom:1px solid rgba(255,255,255,0.08);display:flex;align-items:center;padding:0 24px;gap:12px;">
      <span style="width:16px;height:16px;border-radius:999px;background:#ff5f57;display:inline-block;"></span>
      <span style="width:16px;height:16px;border-radius:999px;background:#febc2e;display:inline-block;"></span>
      <span style="width:16px;height:16px;border-radius:999px;background:#28c840;display:inline-block;"></span>
      <span style="margin-left:16px;color:#cbd5e1;font-size:22px;font-weight:600;">${safeTitle}</span>
    </div>
    <pre style="margin:0;padding:38px 42px;color:#e2e8f0;font-size:32px;line-height:1.65;white-space:pre-wrap;">${codeHtml}</pre>
  </div>
</div>`;
  }

  if (id === 'kpi') {
    const metric = escapeXml(lines[0] ?? '98.4%');
    const desc = escapeXml(lines.slice(1).join(' · ') || '相比上一版本提速 3.2×');
    return `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;${bg}font-family:'PingFang SC','Microsoft YaHei UI',system-ui,sans-serif;box-sizing:border-box;padding:48px;">
  <div style="min-width:62%;padding:56px 72px;border-radius:32px;background:rgba(15,23,42,0.88);border:2px solid ${accent};box-shadow:0 28px 80px rgba(0,0,0,0.48);text-align:center;">
    <div style="display:inline-block;padding:8px 22px;border-radius:999px;background:rgba(99,102,241,0.2);color:${accent};font-size:26px;font-weight:700;letter-spacing:2px;margin-bottom:24px;">${safeTitle}</div>
    <div style="font-size:132px;font-weight:900;color:#ffffff;line-height:1.05;letter-spacing:-3px;">${metric}</div>
    <div style="margin-top:22px;font-size:32px;color:#cbd5e1;font-weight:500;">${desc}</div>
  </div>
</div>`;
  }

  if (id === 'steps') {
    const itemsHtml = lines
      .slice(0, 6)
      .map(
        (l, idx) => `<div style="display:flex;align-items:center;gap:24px;padding:18px 26px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);border-radius:18px;">
        <span style="width:48px;height:48px;border-radius:999px;background:${accent};color:#09090b;font-weight:800;font-size:26px;display:flex;align-items:center;justify-content:center;flex-shrink:0;">${idx + 1}</span>
        <span style="font-size:32px;color:#f8fafc;font-weight:600;">${escapeXml(l)}</span>
      </div>`
      )
      .join('');
    return `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;${bg}font-family:'PingFang SC','Microsoft YaHei UI',system-ui,sans-serif;box-sizing:border-box;padding:56px;">
  <div style="width:78%;background:rgba(15,23,42,0.9);border:2px solid rgba(255,255,255,0.14);border-radius:28px;padding:48px 54px;box-shadow:0 28px 80px rgba(0,0,0,0.5);">
    <div style="font-size:44px;font-weight:800;color:#ffffff;margin-bottom:28px;border-left:8px solid ${accent};padding-left:22px;">${safeTitle}</div>
    <div style="display:flex;flex-direction:column;gap:18px;">${itemsHtml}</div>
  </div>
</div>`;
  }

  const quoteBody = escapeXml(lines.join(' ') || '用清晰的结构讲透每一个复杂问题。');
  return `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;${bg}font-family:'PingFang SC','Microsoft YaHei UI',system-ui,sans-serif;box-sizing:border-box;padding:64px;">
  <div style="max-width:78%;padding:56px 68px;border-radius:28px;background:rgba(15,23,42,0.88);border:2px solid rgba(255,255,255,0.14);box-shadow:0 28px 80px rgba(0,0,0,0.5);">
    <div style="font-size:112px;line-height:0.6;color:${accent};font-weight:900;margin-bottom:18px;">&#8220;</div>
    <div style="font-size:48px;line-height:1.45;font-weight:700;color:#f8fafc;">${quoteBody}</div>
    <div style="margin-top:32px;font-size:28px;color:#94a3b8;font-weight:600;">&#8212; ${safeTitle}</div>
  </div>
</div>`;
}

const TEMPLATE_DEFAULTS: Record<
  HtmlTemplateId,
  { zh: string; en: string; title: string; body: string; accent: string }
> = {
  code: {
    zh: '代码终端',
    en: 'Code Terminal',
    title: 'render_engine.rs',
    body: 'const speed = 3.2;\nexport function buildFrame(ms) {\n  return renderSmoothCursor(ms * speed);\n}',
    accent: '#38bdf8',
  },
  kpi: {
    zh: '指标大字报',
    en: 'KPI Card',
    title: '导出提速',
    body: '3.8×\n复用重渲染缓存 · 支持 60fps',
    accent: '#818cf8',
  },
  steps: {
    zh: '步骤清单',
    en: 'Checklist',
    title: '3 步完成高质量录屏',
    body: '选择画布预设与样机外框\n开启平滑光标与点击波纹\nAI 一键粗剪并生成双语字幕',
    accent: '#34d399',
  },
  quote: {
    zh: '金句引用',
    en: 'Quote',
    title: 'LouisFlow',
    body: '好的演示视频，是让观众只专注你想表达的重点。',
    accent: '#fbbf24',
  },
  custom: {
    zh: '自定义 HTML',
    en: 'Custom HTML',
    title: '自定义卡片',
    body: '',
    accent: '#38bdf8',
  },
};

export function HtmlMotionModal({ open, onClose, editingAsset }: HtmlMotionModalProps) {
  const { bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const addAssetsAndSlides = useProjectStore((s) => s.addAssetsAndSlides);
  const addOverlayAssetWithOptions = useProjectStore((s) => s.addOverlayAssetWithOptions);
  const replaceAssetInProject = useProjectStore((s) => s.replaceAssetInProject);
  const playheadMs = useProjectStore((s) => s.playheadMs);
  const showToast = useProjectStore((s) => s.showToast);

  const [templateId, setTemplateId] = useState<HtmlTemplateId>('code');
  const [title, setTitle] = useState(TEMPLATE_DEFAULTS.code.title);
  const [body, setBody] = useState(TEMPLATE_DEFAULTS.code.body);
  const [accent, setAccent] = useState(TEMPLATE_DEFAULTS.code.accent);
  const [transparentBg, setTransparentBg] = useState(false);
  const [editCode, setEditCode] = useState(false);
  const [customHtml, setCustomHtml] = useState(() =>
    buildTemplateMarkup('code', TEMPLATE_DEFAULTS.code.title, TEMPLATE_DEFAULTS.code.body, TEMPLATE_DEFAULTS.code.accent, false)
  );
  const [busy, setBusy] = useState(false);
  const [animPlaying, setAnimPlaying] = useState(false);
  const animCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open || !editingAsset?.htmlMeta) return;
    const m = editingAsset.htmlMeta;
    const tid = (['code', 'kpi', 'steps', 'quote', 'custom'].includes(m.templateId)
      ? m.templateId
      : 'code') as HtmlTemplateId;
    setTemplateId(tid);
    setTitle(m.title || '');
    setBody(m.body || '');
    setAccent(m.accent || '#38bdf8');
    setTransparentBg(Boolean(m.transparentBg));
    setEditCode(Boolean(m.editCode || tid === 'custom'));
    setCustomHtml(
      m.customHtml ||
        buildTemplateMarkup(tid, m.title || '', m.body || '', m.accent || '#38bdf8', Boolean(m.transparentBg))
    );
  }, [open, editingAsset]);

  const w = project.meta.width || 1920;
  const h = project.meta.height || 1080;
  const isBuiltin = !editCode && templateId !== 'custom';

  // Canvas2D 动态预览循环（内置模板支持播放 0→1 揭示动画）
  useEffect(() => {
    if (!open || !isBuiltin) return;
    const canvas = animCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const previewW = 640;
    const previewH = Math.round((640 * h) / Math.max(1, w));
    canvas.width = previewW;
    canvas.height = previewH;

    const card = {
      kind: templateId as MotionCardKind,
      title,
      body,
      accent,
      transparentBg,
    };

    if (!animPlaying) {
      drawAnimatedMotionCard(ctx, previewW, previewH, card, 1);
      return;
    }

    const start = performance.now();
    const cycleMs = 2600;
    const tick = (now: number) => {
      const elapsed = (now - start) % cycleMs;
      // 前 1.8s 执行动画揭示，后 0.8s 停留在完整态
      const p = Math.min(1, elapsed / 1800);
      drawAnimatedMotionCard(ctx, previewW, previewH, card, p);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [open, isBuiltin, animPlaying, templateId, title, body, accent, transparentBg, w, h]);

  const activeMarkup = useMemo(() => {
    if (editCode || templateId === 'custom') return customHtml;
    return buildTemplateMarkup(templateId, title, body, accent, transparentBg);
  }, [editCode, templateId, customHtml, title, body, accent, transparentBg]);

  const previewDoc = useMemo(
    () =>
      `<!DOCTYPE html><html><head><meta charset="utf-8" /><style>html,body{margin:0;padding:0;width:${w}px;height:${h}px;overflow:hidden;background:transparent;}body{transform-origin:0 0;}</style></head><body>${activeMarkup}</body></html>`,
    [activeMarkup, w, h]
  );

  if (!open) return null;

  const selectTemplate = (id: HtmlTemplateId) => {
    setTemplateId(id);
    if (id === 'custom') {
      setEditCode(true);
      setAnimPlaying(false);
      return;
    }
    const d = TEMPLATE_DEFAULTS[id];
    setTitle(d.title);
    setBody(d.body);
    setAccent(d.accent);
    setCustomHtml(buildTemplateMarkup(id, d.title, d.body, d.accent, transparentBg));
    setEditCode(false);
  };

  const rasterizeToPngDataUrl = async (): Promise<string> => {
    if (isBuiltin) {
      return renderMotionCardToDataUrl(
        w,
        h,
        {
          kind: templateId as MotionCardKind,
          title,
          body,
          accent,
          transparentBg,
        },
        1
      );
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
      <foreignObject width="100%" height="100%">
        <div xmlns="http://www.w3.org/1999/xhtml" style="width:${w}px;height:${h}px;margin:0;padding:0;overflow:hidden;">
          ${activeMarkup}
        </div>
      </foreignObject>
    </svg>`;
    const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () =>
          reject(new Error(bi('HTML 渲染失败，请检查标签是否正确闭合', 'HTML render failed; ensure XHTML tags are properly closed')));
        el.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL('image/png');
    } catch (err) {
      if (templateId !== 'custom') {
        return renderMotionCardToDataUrl(
          w,
          h,
          { kind: templateId as MotionCardKind, title, body, accent, transparentBg },
          1
        );
      }
      throw err;
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const handleExportVideo = async () => {
    if (!isBuiltin) {
      showToast('info', bi('动态视频导出目前支持内置 4 套动效模板', 'MP4 animation export supports the 4 built-in templates'));
      return;
    }
    if (!isTauriRuntime()) {
      showToast('info', bi('动态 MP4 编码需要桌面端 FFmpeg 环境', 'MP4 encoding requires the desktop Tauri runtime'));
      return;
    }
    setBusy(true);
    try {
      const fps = 24;
      const totalFrames = 60; // 2.5s
      const encW = Math.min(1280, w);
      const encH = Math.round((encW * h) / Math.max(1, w));
      const frames: string[] = [];
      for (let i = 0; i < totalFrames; i++) {
        // 前 42 帧执行动画，后 18 帧定格收尾
        const p = Math.min(1, i / 42);
        frames.push(
          renderMotionCardToDataUrl(
            encW,
            encH,
            {
              kind: templateId as MotionCardKind,
              title,
              body,
              accent,
              transparentBg: false,
            },
            p
          )
        );
      }
      const label = (title.trim() || '动效卡片').slice(0, 24);
      const asset = await backend.encodePngFramesToMp4(frames, fps, label);
      addAssetsAndSlides([asset], true);
      showToast('success', bi(`已导出动态视频「${label}.mp4」并插入主轨道`, `Exported animated "${label}.mp4" to Main track`));
      onClose();
    } catch (err) {
      showToast('error', `${bi('导出动态视频失败：', 'MP4 export failed: ')}${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async (mode: 'main' | 'overlay' | 'bin' | 'replace') => {
    setBusy(true);
    try {
      const dataUrl = await rasterizeToPngDataUrl();
      const label = (title.trim() || 'HTML 素材').slice(0, 28);
      const rawAsset = await backend.importImageDataUrl(dataUrl, label);
      const htmlMeta: HtmlCardMeta = {
        templateId,
        title,
        body,
        accent,
        transparentBg,
        customHtml: activeMarkup,
        editCode: editCode || templateId === 'custom',
      };
      const asset: Asset = { ...rawAsset, htmlMeta };
      if (mode === 'replace' && editingAsset) {
        replaceAssetInProject(editingAsset.id, asset);
        showToast('success', bi(`已原位更新 HTML 素材「${label}」`, `Updated HTML asset "${label}" in place`));
      } else if (mode === 'main') {
        addAssetsAndSlides([asset], true);
        showToast('success', bi(`已将 HTML 素材「${label}」插入主轨道`, `Inserted HTML asset "${label}" onto Main track`));
      } else if (mode === 'overlay') {
        addOverlayAssetWithOptions(asset, {
          label,
          startMs: Math.round(playheadMs),
          durationMs: 4000,
          x: 0.5,
          y: 0.5,
          scale: 0.85,
          opacity: 1,
          shape: 'rounded',
          animation: 'pop',
        });
        showToast('success', bi(`已将 HTML 素材「${label}」叠加到当前播放头`, `Added HTML overlay "${label}" at playhead`));
      } else {
        addAssetsAndSlides([asset], false);
        showToast('success', bi(`已保存 HTML 素材「${label}」到素材库`, `Saved HTML asset "${label}" to Media Bin`));
      }
      onClose();
    } catch (err) {
      showToast('error', `${bi('生成 HTML 素材失败：', 'HTML asset export failed: ')}${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div
        className="w-full max-w-3xl max-h-[88vh] border rounded-xl shadow-2xl overflow-hidden flex flex-col"
        style={{
          backgroundColor: 'var(--bg-panel)',
          borderColor: 'var(--border-medium)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-bar)' }}
        >
          <div className="flex items-center gap-2">
            <Code2 className="w-4 h-4 text-sky-400" />
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-strong)' }}>
              {bi('HTML 动效卡片工坊', 'HTML Motion Cards')}
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label={bi('关闭', 'Close')}
            className="p-1 rounded hover:opacity-80"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex-1 space-y-4 text-xs">
          {/* 模板切换条 */}
          <div className="grid grid-cols-5 gap-1.5">
            {(Object.keys(TEMPLATE_DEFAULTS) as HtmlTemplateId[]).map((id) => {
              const t = TEMPLATE_DEFAULTS[id];
              const active = templateId === id;
              return (
                <button
                  key={id}
                  onClick={() => selectTemplate(id)}
                  className="py-1.5 px-2 rounded-md border text-[11px] transition font-medium"
                  style={{
                    backgroundColor: active ? 'rgba(56, 189, 248, 0.16)' : 'var(--bg-well)',
                    borderColor: active ? 'rgba(56, 189, 248, 0.65)' : 'var(--border-subtle)',
                    color: active ? '#38bdf8' : 'var(--text-secondary)',
                  }}
                >
                  {bi(t.zh, t.en)}
                </button>
              );
            })}
          </div>

          {/* 实时预览区：内置模板优先用 Canvas2D 动效预览，自定义 HTML 使用沙盒 iframe */}
          <div
            className="relative rounded-lg overflow-hidden border flex items-center justify-center p-2"
            style={{ borderColor: 'var(--border-medium)', backgroundColor: 'var(--bg-stage)' }}
          >
            {isBuiltin ? (
              <>
                <canvas
                  ref={animCanvasRef}
                  className="max-w-full rounded shadow-lg"
                  style={{ maxHeight: 288 }}
                />
                <button
                  type="button"
                  onClick={() => setAnimPlaying((v) => !v)}
                  className="absolute bottom-3 right-3 px-2.5 py-1 rounded-md bg-black/70 hover:bg-black/85 text-white border border-white/20 text-[10px] font-medium flex items-center gap-1"
                >
                  {animPlaying ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  <span>{animPlaying ? bi('停止预览', 'Stop') : bi('播放动画', 'Play Animation')}</span>
                </button>
              </>
            ) : (
              <div
                className="relative overflow-hidden rounded"
                style={{ width: 512, height: Math.round((512 * h) / Math.max(1, w)) }}
              >
                <iframe
                  title="HTML Motion Preview"
                  sandbox=""
                  srcDoc={previewDoc}
                  style={{
                    width: w,
                    height: h,
                    transform: `scale(${512 / Math.max(1, w)})`,
                    transformOrigin: 'top left',
                    border: 'none',
                    pointerEvents: 'none',
                    background: 'transparent',
                  }}
                />
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-2">
            <label
              className="flex items-center gap-2 text-[11px] cursor-pointer select-none"
              style={{ color: 'var(--text-secondary)' }}
            >
              <input
                type="checkbox"
                checked={transparentBg}
                onChange={(e) => setTransparentBg(e.target.checked)}
                className="accent-sky-400 w-3.5 h-3.5"
              />
              <span>{bi('透明背景（适合叠加到录屏上方）', 'Transparent background (for overlay)')}</span>
            </label>
            <button
              type="button"
              onClick={() => {
                if (!editCode) {
                  setCustomHtml(activeMarkup);
                  setAnimPlaying(false);
                }
                setEditCode((v) => !v);
              }}
              className="px-2.5 py-1 rounded border text-[10px] flex items-center gap-1"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-medium)',
                color: 'var(--text-secondary)',
              }}
            >
              {editCode ? <Eye className="w-3 h-3" /> : <Code2 className="w-3 h-3" />}
              <span>{editCode ? bi('返回表单编辑', 'Visual Form') : bi('编辑 HTML 源码', 'Edit HTML')}</span>
            </button>
          </div>

          {editCode || templateId === 'custom' ? (
            <textarea
              value={customHtml}
              onChange={(e) => setCustomHtml(e.target.value)}
              rows={8}
              spellCheck={false}
              className="w-full border rounded-lg p-3 font-mono text-[11px] outline-none focus:border-sky-400/60"
              style={{
                backgroundColor: 'var(--bg-well)',
                borderColor: 'var(--border-medium)',
                color: 'var(--text-primary)',
              }}
            />
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-[1fr_auto] gap-2">
                <label className="space-y-1">
                  <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    {bi('标题 / 文件名 / 署名', 'Title / File / Author')}
                  </span>
                  <input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full border rounded px-2.5 py-1.5 text-xs outline-none focus:border-sky-400/60"
                    style={{
                      backgroundColor: 'var(--bg-well)',
                      borderColor: 'var(--border-medium)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    {bi('强调色', 'Accent')}
                  </span>
                  <input
                    type="color"
                    value={accent}
                    onChange={(e) => setAccent(e.target.value)}
                    className="block w-12 h-[30px] rounded border bg-transparent cursor-pointer"
                    style={{ borderColor: 'var(--border-medium)' }}
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  {templateId === 'code'
                    ? bi('代码内容', 'Code snippet')
                    : templateId === 'steps'
                    ? bi('清单要点（每行一条，最多 6 条）', 'Items (one per line, max 6)')
                    : templateId === 'kpi'
                    ? bi('第一行主指标，第二行说明文字', 'Line 1: Metric, Line 2: Caption')
                    : bi('引用正文', 'Quote text')}
                </span>
                <textarea
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={4}
                  className="w-full border rounded px-2.5 py-1.5 text-xs font-mono outline-none focus:border-sky-400/60"
                  style={{
                    backgroundColor: 'var(--bg-well)',
                    borderColor: 'var(--border-medium)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>
            </div>
          )}
        </div>

        <div
          className="px-5 py-3.5 border-t flex items-center justify-end gap-2 flex-wrap"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-bar)' }}
        >
          {editingAsset && (
            <button
              onClick={() => handleExport('replace')}
              disabled={busy}
              className="mr-auto px-3.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-[11px] font-medium text-white flex items-center gap-1 disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Code2 className="w-3.5 h-3.5" />}
              <span>{bi('原位更新当前素材', 'Update in Place')}</span>
            </button>
          )}
          {isBuiltin && (
            <button
              onClick={() => void handleExportVideo()}
              disabled={busy}
              className="px-3 py-1.5 rounded-md bg-violet-600 hover:bg-violet-500 text-[11px] font-medium text-white flex items-center gap-1 disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Film className="w-3.5 h-3.5" />}
              <span>{bi('导出动态视频 (MP4)', 'Export MP4')}</span>
            </button>
          )}
          <button
            onClick={() => handleExport('bin')}
            disabled={busy}
            className="px-3 py-1.5 rounded-md border text-[11px] disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-medium)',
              color: 'var(--text-secondary)',
            }}
          >
            {bi('仅存素材库', 'Save to Bin')}
          </button>
          <button
            onClick={() => handleExport('overlay')}
            disabled={busy}
            className="px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 text-[11px] font-medium text-white flex items-center gap-1 disabled:opacity-50"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Layers className="w-3.5 h-3.5" />}
            <span>{bi('作为覆盖层插入', 'Insert Overlay')}</span>
          </button>
          <button
            onClick={() => handleExport('main')}
            disabled={busy}
            className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-400 text-[11px] font-medium text-white flex items-center gap-1 disabled:opacity-50"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            <span>{bi('插入主轨道', 'Insert Main')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
