/**
 * 纯 Canvas2D 动效卡片渲染器与 Markdown 脚本分镜解析器
 * - 零 <foreignObject> 依赖，跨 Windows WebView2 / macOS WKWebView / Linux WebKitGTK 渲染结果 100% 一致
 * - 支持进度 t ∈ [0, 1]：
 *   - code: 逐字符打字机揭示
 *   - kpi: 数字缓出滚动递增动画
 *   - steps: 要点逐条滑入
 *   - quote: 柔和淡入上浮
 */

export type MotionCardKind = 'code' | 'kpi' | 'steps' | 'quote';

export interface MotionCardScene {
  id: string;
  kind: MotionCardKind;
  title: string;
  body: string;
  narration: string;
  accent: string;
  durationMs: number;
}

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

export function drawAnimatedMotionCard(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  card: {
    kind: MotionCardKind;
    title: string;
    body: string;
    accent?: string;
    transparentBg?: boolean;
  },
  progress = 1
): void {
  const p = Math.max(0, Math.min(1, progress));
  const ease = easeOutCubic(p);
  const accent = card.accent || '#38bdf8';
  const s = w / 1920;

  ctx.save();
  ctx.clearRect(0, 0, w, h);

  if (!card.transparentBg) {
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, '#0b1020');
    bg.addColorStop(0.6, '#151b33');
    bg.addColorStop(1, '#0f172a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // 柔和光晕
    const g1 = ctx.createRadialGradient(w * 0.22, h * 0.24, 0, w * 0.22, h * 0.24, w * 0.45);
    g1.addColorStop(0, `${accent}26`);
    g1.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, w, h);
  }

  const lines = card.body
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  const title = card.title.trim() || 'LouisFlow';

  if (card.kind === 'code') {
    const boxW = w * 0.78;
    const boxH = Math.min(h * 0.74, (130 + Math.max(3, lines.length) * 58) * s);
    const bx = (w - boxW) / 2;
    const by = (h - boxH) / 2 + (1 - ease) * 32 * s;
    ctx.globalAlpha = Math.min(1, p * 2.5);
    ctx.fillStyle = '#11131a';
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = Math.max(1.5, 2 * s);
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 24 * s);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#1a1d27';
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, 56 * s, [24 * s, 24 * s, 0, 0]);
    ctx.fill();

    ['#ff5f57', '#febc2e', '#28c840'].forEach((c, i) => {
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.arc(bx + (34 + i * 26) * s, by + 28 * s, 8 * s, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.fillStyle = '#cbd5e1';
    ctx.font = `600 ${Math.round(22 * s)}px ui-monospace, Menlo, monospace`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(title, bx + 124 * s, by + 28 * s);

    const fullCode = lines.join('\n');
    const shownCount = Math.floor(fullCode.length * Math.min(1, p * 1.25));
    const shownLines = fullCode.slice(0, shownCount).split('\n');
    ctx.fillStyle = '#e2e8f0';
    ctx.font = `500 ${Math.round(31 * s)}px ui-monospace, "JetBrains Mono", Menlo, monospace`;
    shownLines.forEach((ln, idx) => {
      ctx.fillText(ln, bx + 42 * s, by + (108 + idx * 54) * s);
    });
  } else if (card.kind === 'kpi') {
    const rawMetric = lines[0] ?? '98.4%';
    const numMatch = rawMetric.match(/^([^0-9.-]*)([-+]?\d+(?:\.\d+)?)(.*)$/);
    let displayMetric = rawMetric;
    if (numMatch) {
      const target = Number(numMatch[2]);
      const decimals = (numMatch[2].split('.')[1] ?? '').length;
      displayMetric = `${numMatch[1]}${(target * ease).toFixed(decimals)}${numMatch[3]}`;
    }
    const desc = lines.slice(1).join(' · ') || '相比上一版本显著提升';

    const boxW = w * 0.68;
    const boxH = h * 0.56;
    const bx = (w - boxW) / 2;
    const by = (h - boxH) / 2 + (1 - ease) * 34 * s;
    ctx.globalAlpha = Math.min(1, p * 2.5);
    ctx.fillStyle = 'rgba(15,23,42,0.9)';
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.max(2, 3 * s);
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 32 * s);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = accent;
    ctx.font = `700 ${Math.round(28 * s)}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;
    ctx.fillText(title, w / 2, by + boxH * 0.24);

    ctx.fillStyle = '#ffffff';
    ctx.font = `900 ${Math.round(136 * s)}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;
    ctx.fillText(displayMetric, w / 2, by + boxH * 0.55);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = `500 ${Math.round(32 * s)}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;
    ctx.fillText(desc, w / 2, by + boxH * 0.82);
  } else if (card.kind === 'steps') {
    const items = lines.slice(0, 6);
    const boxW = w * 0.78;
    const rowH = 82 * s;
    const gap = 18 * s;
    const boxH = Math.min(h * 0.82, 165 * s + items.length * (rowH + gap));
    const bx = (w - boxW) / 2;
    const by = (h - boxH) / 2;

    ctx.fillStyle = 'rgba(15,23,42,0.92)';
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = Math.max(1.5, 2 * s);
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 28 * s);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.fillRect(bx + 48 * s, by + 44 * s, 8 * s, 48 * s);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.font = `800 ${Math.round(44 * s)}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;
    ctx.fillText(title, bx + 74 * s, by + 68 * s);

    items.forEach((item, idx) => {
      const start = (idx / Math.max(1, items.length)) * 0.55;
      const itemP = Math.max(0, Math.min(1, (p - start) / 0.45));
      const itemEase = easeOutCubic(itemP);
      const iy = by + 124 * s + idx * (rowH + gap);
      const ix = bx + 48 * s + (1 - itemEase) * 44 * s;
      const iw = boxW - 96 * s;

      ctx.save();
      ctx.globalAlpha = itemEase;
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.beginPath();
      ctx.roundRect(ix, iy, iw, rowH, 16 * s);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(ix + 44 * s, iy + rowH / 2, 22 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#09090b';
      ctx.textAlign = 'center';
      ctx.font = `800 ${Math.round(24 * s)}px sans-serif`;
      ctx.fillText(String(idx + 1), ix + 44 * s, iy + rowH / 2 + 1);

      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'left';
      ctx.font = `600 ${Math.round(30 * s)}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;
      ctx.fillText(item, ix + 86 * s, iy + rowH / 2 + 1);
      ctx.restore();
    });
  } else {
    // quote
    const text = lines.join(' ') || '用清晰的结构讲透每一个复杂问题。';
    const boxW = w * 0.76;
    const boxH = h * 0.56;
    const bx = (w - boxW) / 2;
    const by = (h - boxH) / 2 + (1 - ease) * 28 * s;
    ctx.globalAlpha = ease;
    ctx.fillStyle = 'rgba(15,23,42,0.9)';
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = Math.max(1.5, 2 * s);
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 28 * s);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = accent;
    ctx.font = `900 ${Math.round(96 * s)}px Georgia, serif`;
    ctx.fillText('“', bx + 54 * s, by + 26 * s);

    ctx.fillStyle = '#f8fafc';
    ctx.font = `700 ${Math.round(46 * s)}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;
    const maxW = boxW - 120 * s;
    const wrapped: string[] = [];
    let buf = '';
    for (const ch of text) {
      const test = buf + ch;
      if (ctx.measureText(test).width > maxW && buf.length > 0) {
        wrapped.push(buf);
        buf = ch;
      } else {
        buf = test;
      }
    }
    if (buf) wrapped.push(buf);
    wrapped.slice(0, 4).forEach((ln, i) => {
      ctx.fillText(ln, bx + 64 * s, by + (120 + i * 68) * s);
    });

    ctx.fillStyle = '#94a3b8';
    ctx.font = `600 ${Math.round(28 * s)}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;
    ctx.fillText(`— ${title}`, bx + 64 * s, by + boxH - 86 * s);
  }

  ctx.restore();
}

export function renderMotionCardToDataUrl(
  w: number,
  h: number,
  card: {
    kind: MotionCardKind;
    title: string;
    body: string;
    accent?: string;
    transparentBg?: boolean;
  },
  progress = 1
): string {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  drawAnimatedMotionCard(ctx, w, h, card, progress);
  return canvas.toDataURL('image/png');
}

const ACCENT_PALETTE = ['#38bdf8', '#818cf8', '#34d399', '#fbbf24', '#f472b6'];

/**
 * 将 Markdown / 大纲脚本自动拆分为可渲染分镜列表（支持 ## 标题 / - 要点 / ``` 代码块 / 指标自动识别）
 */
export function parseOutlineToScenes(markdown: string, defaultDurationMs = 4500): MotionCardScene[] {
  const trimmed = markdown.trim();
  if (!trimmed) return [];

  const blocks = trimmed.split(/\n(?=##?\s+)/).map((b) => b.trim()).filter(Boolean);
  return blocks.map((block, idx) => {
    const lines = block.split('\n');
    const headerMatch = lines[0]?.match(/^##?\s+(.+)$/);
    const title = headerMatch ? headerMatch[1].trim() : `第 ${idx + 1} 幕`;
    const rest = headerMatch ? lines.slice(1) : lines;
    const rawBody = rest.join('\n').trim();

    let kind: MotionCardKind = 'quote';
    let body = rawBody;
    let narration = rest
      .map((l) => l.replace(/^[-*•]\s*/, '').replace(/^```[a-z]*|```$/g, '').trim())
      .filter(Boolean)
      .join('，');

    const codeMatch = rawBody.match(/```[a-zA-Z0-9_-]*\n([\s\S]*?)```/);
    const bulletLines = rest.filter((l) => /^\s*[-*•]\s+/.test(l) || /^\s*\d+\.\s+/.test(l));
    const firstNonEmpty = rest.find((l) => l.trim().length > 0)?.trim() ?? '';

    if (codeMatch) {
      kind = 'code';
      body = codeMatch[1].trim();
      narration = rest
        .filter((l) => !l.trim().startsWith('```'))
        .join(' ')
        .slice(0, 80) || title;
    } else if (bulletLines.length >= 2) {
      kind = 'steps';
      body = bulletLines
        .map((l) => l.replace(/^\s*(?:[-*•]|\d+\.)\s+/, '').trim())
        .join('\n');
    } else if (/^[\d.,+%×xX$￥]+(\s.*)?$/.test(firstNonEmpty) && firstNonEmpty.length <= 16) {
      kind = 'kpi';
      body = rest.filter((l) => l.trim().length > 0).join('\n');
    }

    const estDur = Math.max(
      2500,
      Math.min(12000, Math.max(defaultDurationMs, narration.length * 220))
    );

    return {
      id: `scene-${idx + 1}`,
      kind,
      title,
      body: body || title,
      narration: narration || title,
      accent: ACCENT_PALETTE[idx % ACCENT_PALETTE.length],
      durationMs: Math.round(estDur),
    };
  });
}
