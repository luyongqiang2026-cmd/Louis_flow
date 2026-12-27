import { useEffect, useRef, useState } from 'react';
import { Loader2, Sparkles, X } from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { backend } from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';

/**
 * 章节标题过场卡生成器弹窗
 * 无需离开 LouisFlow，直接按当前工程画幅生成高对比度深色/渐变章节标题页（PNG）并一键插入主轨道。
 *
 * @author luyongqiang
 * @date 2026-12-27
 */

interface TitleCardModalProps {
  open: boolean;
  onClose: () => void;
}

type CardThemeId = 'midnight' | 'obsidianGold' | 'cyberTeal' | 'minimalLight';

const CARD_THEMES: Array<{
  id: CardThemeId;
  zh: string;
  en: string;
  bg1: string;
  bg2: string;
  accent: string;
  titleColor: string;
  subColor: string;
}> = [
  {
    id: 'midnight',
    zh: '极夜深蓝',
    en: 'Midnight',
    bg1: '#090b14',
    bg2: '#161b33',
    accent: '#818cf8',
    titleColor: '#ffffff',
    subColor: '#cbd5e1',
  },
  {
    id: 'obsidianGold',
    zh: '黑曜暖金',
    en: 'Obsidian Gold',
    bg1: '#0c0b09',
    bg2: '#231d12',
    accent: '#f59e0b',
    titleColor: '#fef3c7',
    subColor: '#d6d3d1',
  },
  {
    id: 'cyberTeal',
    zh: '科技霓虹青',
    en: 'Cyber Teal',
    bg1: '#061316',
    bg2: '#0f2933',
    accent: '#22d3ee',
    titleColor: '#ecfeff',
    subColor: '#a5f3fc',
  },
  {
    id: 'minimalLight',
    zh: '极简白纸',
    en: 'Minimal Light',
    bg1: '#f8fafc',
    bg2: '#e2e8f0',
    accent: '#2563eb',
    titleColor: '#0f172a',
    subColor: '#475569',
  },
];

export function TitleCardModal({ open, onClose }: TitleCardModalProps) {
  const { bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const addAssetsAndSlides = useProjectStore((s) => s.addAssetsAndSlides);
  const showToast = useProjectStore((s) => s.showToast);

  const [badge, setBadge] = useState('PART 01');
  const [title, setTitle] = useState(bi('核心原理与架构拆解', 'Core Architecture & Principles'));
  const [subtitle, setSubtitle] = useState(
    bi('3 分钟掌握关键工作流与实战细节', 'Master the key workflow in 3 minutes')
  );
  const [themeId, setThemeId] = useState<CardThemeId>('midnight');
  const [generating, setGenerating] = useState(false);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const drawCard = (canvas: HTMLCanvasElement, w: number, h: number) => {
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const theme = CARD_THEMES.find((t) => t.id === themeId) ?? CARD_THEMES[0];

    // 渐变背景
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, theme.bg1);
    grad.addColorStop(1, theme.bg2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 柔光装饰球
    const glow = ctx.createRadialGradient(w * 0.78, h * 0.25, 0, w * 0.78, h * 0.25, w * 0.48);
    glow.addColorStop(0, `${theme.accent}28`);
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    // 居中排版
    const cx = w / 2;
    const cy = h / 2;
    const scale = Math.min(w, h) / 1080;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // 章节徽章
    if (badge.trim()) {
      const badgeSize = Math.round(28 * scale);
      ctx.font = `700 ${badgeSize}px "Microsoft YaHei UI", "Inter", sans-serif`;
      const bw = ctx.measureText(badge.trim()).width + 44 * scale;
      const bh = 48 * scale;
      const by = cy - 120 * scale;
      ctx.fillStyle = `${theme.accent}26`;
      ctx.strokeStyle = `${theme.accent}99`;
      ctx.lineWidth = Math.max(1.5, 2 * scale);
      ctx.beginPath();
      ctx.roundRect(cx - bw / 2, by - bh / 2, bw, bh, bh / 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = theme.accent;
      ctx.fillText(badge.trim(), cx, by);
    }

    // 主标题（支持自动换行）
    const titleSize = Math.round(78 * scale);
    ctx.font = `700 ${titleSize}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
    ctx.fillStyle = theme.titleColor;
    const maxW = w * 0.82;
    const rawTitle = title.trim() || 'Untitled Chapter';
    const lines: string[] = [];
    let cur = '';
    for (const ch of rawTitle) {
      if (ch === '\n') {
        lines.push(cur);
        cur = '';
        continue;
      }
      if (ctx.measureText(cur + ch).width > maxW && cur.length > 0) {
        lines.push(cur);
        cur = ch;
      } else {
        cur += ch;
      }
    }
    if (cur) lines.push(cur);

    const lineH = titleSize * 1.28;
    const startY = cy - ((lines.length - 1) * lineH) / 2;
    lines.forEach((line, i) => {
      ctx.fillText(line, cx, startY + i * lineH);
    });

    // 装饰短线
    const barY = startY + (lines.length - 1) * lineH + 64 * scale;
    ctx.fillStyle = theme.accent;
    ctx.beginPath();
    ctx.roundRect(cx - 48 * scale, barY, 96 * scale, 5 * scale, 3 * scale);
    ctx.fill();

    // 副标题
    if (subtitle.trim()) {
      const subSize = Math.round(34 * scale);
      ctx.font = `400 ${subSize}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
      ctx.fillStyle = theme.subColor;
      ctx.fillText(subtitle.trim(), cx, barY + 56 * scale, maxW);
    }
  };

  useEffect(() => {
    if (!open || !previewCanvasRef.current) return;
    const w = 640;
    const h = Math.max(
      240,
      Math.round((640 * (project.meta.height || 1080)) / Math.max(1, project.meta.width || 1920))
    );
    drawCard(previewCanvasRef.current, w, h);
  }, [open, badge, title, subtitle, themeId, project.meta.width, project.meta.height]);

  if (!open) return null;

  const handleGenerate = async (addToTimeline: boolean) => {
    setGenerating(true);
    try {
      const offscreen = document.createElement('canvas');
      drawCard(offscreen, project.meta.width || 1920, project.meta.height || 1080);
      const dataUrl = offscreen.toDataURL('image/png');
      const label = (title.trim() || badge.trim() || '章节标题卡').slice(0, 32);
      const asset = await backend.importImageDataUrl(dataUrl, label);
      addAssetsAndSlides([asset], addToTimeline);
      showToast(
        'success',
        addToTimeline
          ? bi(`已生成章节过场卡「${label}」并加入主轨道`, `Created title card "${label}" on main track`)
          : bi(`已生成章节过场卡「${label}」到素材库`, `Saved title card "${label}" to Media Bin`)
      );
      onClose();
    } catch (err) {
      showToast('error', `${bi('生成章节卡失败：', 'Failed to create title card: ')}${String(err)}`);
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-xl bg-[#161618] border border-[#2e2e34] rounded-xl shadow-2xl overflow-hidden flex flex-col">
        <div className="px-5 py-3.5 border-b border-[#252529] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-white">
              {bi('生成章节标题过场卡', 'Chapter Title Card Generator')}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          {/* 实时预览画布 */}
          <div className="rounded-lg overflow-hidden border border-[#2c2c34] bg-[#0b0b0e] flex items-center justify-center max-h-[240px]">
            <canvas ref={previewCanvasRef} className="max-h-[240px] max-w-full object-contain" />
          </div>

          <div className="grid grid-cols-4 gap-1.5">
            {CARD_THEMES.map((t) => (
              <button
                key={t.id}
                onClick={() => setThemeId(t.id)}
                className={`py-1.5 px-2 rounded-md border text-[11px] flex items-center justify-center gap-1.5 transition ${
                  themeId === t.id
                    ? 'bg-[#26262e] border-zinc-300 text-white font-medium'
                    : 'bg-[#121215] border-[#282830] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0 border border-white/25"
                  style={{ backgroundColor: t.accent }}
                />
                <span className="truncate">{bi(t.zh, t.en)}</span>
              </button>
            ))}
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400 block">
                {bi('章节标签', 'Badge')}
              </label>
              <input
                value={badge}
                onChange={(e) => setBadge(e.target.value)}
                placeholder="PART 01"
                className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2.5 py-1.5 text-zinc-100 outline-none focus:border-zinc-400"
              />
            </div>
            <div className="col-span-2 space-y-1">
              <label className="text-[11px] text-zinc-400 block">
                {bi('主标题', 'Main Title')}
              </label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={bi('输入章节主标题...', 'Enter chapter title...')}
                className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2.5 py-1.5 text-zinc-100 outline-none focus:border-zinc-400"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] text-zinc-400 block">
              {bi('副标题 / 要点说明（可选）', 'Subtitle (Optional)')}
            </label>
            <input
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
              placeholder={bi('输入副标题...', 'Enter subtitle...')}
              className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2.5 py-1.5 text-zinc-100 outline-none focus:border-zinc-400"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              disabled={generating}
              onClick={() => handleGenerate(false)}
              className="px-3 py-2 rounded-lg bg-[#222226] hover:bg-[#2c2c32] border border-[#32323a] text-zinc-200 font-medium disabled:opacity-50 transition"
            >
              {bi('仅存到素材库', 'Save to Bin')}
            </button>
            <button
              disabled={generating}
              onClick={() => handleGenerate(true)}
              className="px-4 py-2 rounded-lg bg-zinc-100 hover:bg-white text-[#09090b] font-semibold flex items-center gap-1.5 disabled:opacity-50 transition"
            >
              {generating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>{bi('生成并加入主轨道', 'Generate & Add to Track')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
