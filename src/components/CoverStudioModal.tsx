import { useEffect, useRef, useState } from 'react';
import { Camera, Download, Image as ImageIcon, Loader2, Sparkles, UserCircle2, X } from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { capturePreviewFrameDataUrl } from '../lib/previewCapture';
import { backend, isTauriRuntime, pickImageSavePath, toMediaUrl } from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';

/**
 * 独立封面工坊（顺应方案 B：不污染工程时间轴，专用于导出 B站/抖音/视频号/YouTube 独立封面 PNG）
 */

interface CoverStudioModalProps {
  open: boolean;
  onClose: () => void;
}

type CoverRatio = '16:9' | '4:3' | '9:16';

const RATIO_DIMS: Record<CoverRatio, { w: number; h: number; label: string }> = {
  '16:9': { w: 1920, h: 1080, label: '16:9 (B站 / YouTube)' },
  '4:3': { w: 1440, h: 1080, label: '4:3 (B站推荐 / 视频号)' },
  '9:16': { w: 1080, h: 1920, label: '9:16 (抖音 / Shorts)' },
};

const BG_THEMES = [
  { id: 'indigo', a: '#0f172a', b: '#4338ca', label: '极光紫蓝' },
  { id: 'sunset', a: '#b45309', b: '#9f1239', label: '暖阳绯红' },
  { id: 'cyber', a: '#0e7490', b: '#0f172a', label: '赛博青黑' },
  { id: 'emerald', a: '#065f46', b: '#09090b', label: '翡翠暗金' },
  { id: 'carbon', a: '#18181b', b: '#3f3f46', label: '极简炭灰' },
];

/** 使用亮度均衡度 + Sobel 梯度锐度为候选画面打分 */
function scoreCanvasFrame(img: HTMLImageElement | HTMLVideoElement): number {
  const tw = 160;
  const th = 90;
  const c = document.createElement('canvas');
  c.width = tw;
  c.height = th;
  const ctx = c.getContext('2d');
  if (!ctx) return 0;
  ctx.drawImage(img, 0, 0, tw, th);
  const data = ctx.getImageData(0, 0, tw, th).data;
  const gray = new Float32Array(tw * th);
  let sumL = 0;
  for (let i = 0; i < tw * th; i++) {
    const l = data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114;
    gray[i] = l;
    sumL += l;
  }
  const meanL = sumL / (tw * th);
  // 排除极暗/过曝废帧
  const exposureScore = Math.max(0, 1 - Math.abs(meanL - 128) / 110);
  let edgeSum = 0;
  for (let y = 1; y < th - 1; y++) {
    for (let x = 1; x < tw - 1; x++) {
      const gx =
        -gray[(y - 1) * tw + (x - 1)] +
        gray[(y - 1) * tw + (x + 1)] -
        2 * gray[y * tw + (x - 1)] +
        2 * gray[y * tw + (x + 1)] -
        gray[(y + 1) * tw + (x - 1)] +
        gray[(y + 1) * tw + (x + 1)];
      const gy =
        -gray[(y - 1) * tw + (x - 1)] -
        2 * gray[(y - 1) * tw + x] -
        gray[(y - 1) * tw + (x + 1)] +
        gray[(y + 1) * tw + (x - 1)] +
        2 * gray[(y + 1) * tw + x] +
        gray[(y + 1) * tw + (x + 1)];
      edgeSum += Math.sqrt(gx * gx + gy * gy);
    }
  }
  const sharpness = edgeSum / ((tw - 2) * (th - 2));
  return sharpness * (0.4 + 0.6 * exposureScore);
}

export function CoverStudioModal({ open, onClose }: CoverStudioModalProps) {
  const { bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const showToast = useProjectStore((s) => s.showToast);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bgImgRef = useRef<HTMLImageElement | null>(null);
  const avatarImgRef = useRef<HTMLImageElement | null>(null);

  const [ratio, setRatio] = useState<CoverRatio>('16:9');
  const [title, setTitle] = useState(project.meta.name || '高效录屏与 AI 剪辑');
  const [subtitle, setSubtitle] = useState('3 分钟学会全流程 · 零门槛上手');
  const [badge, setBadge] = useState('干货教程');
  const [themeId, setThemeId] = useState('indigo');
  const [titleColor, setTitleColor] = useState('#ffffff');
  const [accentColor, setAccentColor] = useState('#facc15');
  const [scrim, setScrim] = useState(0.45);
  const [bgDataUrl, setBgDataUrl] = useState<string | null>(null);
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | null>(null);
  const [imgLoadedTick, setImgLoadedTick] = useState(0);
  const [pickingBest, setPickingBest] = useState(false);

  useEffect(() => {
    if (!bgDataUrl) {
      bgImgRef.current = null;
      setImgLoadedTick((v) => v + 1);
      return;
    }
    const img = new Image();
    img.onload = () => {
      bgImgRef.current = img;
      setImgLoadedTick((v) => v + 1);
    };
    img.src = bgDataUrl;
  }, [bgDataUrl]);

  useEffect(() => {
    if (!avatarDataUrl) {
      avatarImgRef.current = null;
      setImgLoadedTick((v) => v + 1);
      return;
    }
    const img = new Image();
    img.onload = () => {
      avatarImgRef.current = img;
      setImgLoadedTick((v) => v + 1);
    };
    img.src = avatarDataUrl;
  }, [avatarDataUrl]);

  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { w, h } = RATIO_DIMS[ratio];
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const theme = BG_THEMES.find((t) => t.id === themeId) ?? BG_THEMES[0];
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, theme.a);
    grad.addColorStop(1, theme.b);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    if (bgImgRef.current) {
      const img = bgImgRef.current;
      const ir = img.width / Math.max(1, img.height);
      const cr = w / h;
      let dw = w;
      let dh = h;
      let dx = 0;
      let dy = 0;
      if (ir > cr) {
        dw = h * ir;
        dx = (w - dw) / 2;
      } else {
        dh = w / ir;
        dy = (h - dh) / 2;
      }
      ctx.drawImage(img, dx, dy, dw, dh);
      ctx.fillStyle = `rgba(0,0,0,${scrim.toFixed(2)})`;
      ctx.fillRect(0, 0, w, h);
    } else {
      const glow = ctx.createRadialGradient(w * 0.25, h * 0.28, 0, w * 0.25, h * 0.28, w * 0.65);
      glow.addColorStop(0, `${accentColor}2e`);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);
    }

    const s = w / 1920;
    const isTall = h > w;

    // 左上角标签徽章
    if (badge.trim()) {
      ctx.save();
      ctx.font = `800 ${Math.round((isTall ? 56 : 42) * s)}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;
      const bw = ctx.measureText(badge.trim()).width + 64 * s;
      const bh = (isTall ? 92 : 70) * s;
      const bx = 96 * s;
      const by = (isTall ? 150 : 88) * s;
      ctx.fillStyle = accentColor;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 18 * s);
      ctx.fill();
      ctx.fillStyle = '#09090b';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badge.trim(), bx + bw / 2, by + bh / 2 + 2);
      ctx.restore();
    }

    // 右下/右上角可选圆形人物头像叠加
    if (avatarImgRef.current) {
      const av = avatarImgRef.current;
      const r = Math.round((isTall ? 210 : 155) * s);
      const cx = w - r - 84 * s;
      const cy = isTall ? h - r - 120 * s : h - r - 86 * s;
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = 28 * s;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 8 * s, 0, Math.PI * 2);
      ctx.fillStyle = accentColor;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.clip();
      const ir = av.width / Math.max(1, av.height);
      let dw = r * 2;
      let dh = r * 2;
      if (ir > 1) dw = dh * ir;
      else dh = dw / ir;
      ctx.drawImage(av, cx - dw / 2, cy - dh / 2, dw, dh);
      ctx.restore();
    }

    // 主标题（强描边 + 阴影保证小缩略图一眼可读）
    ctx.save();
    const titleSize = Math.round((isTall ? 185 : 158) * s);
    ctx.font = `900 ${titleSize}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const maxW = w * 0.86;
    const lines: string[] = [];
    let buf = '';
    for (const ch of title.trim() || '未命名封面') {
      if (ch === '\n') {
        lines.push(buf);
        buf = '';
        continue;
      }
      const test = buf + ch;
      if (ctx.measureText(test).width > maxW && buf.length > 0) {
        lines.push(buf);
        buf = ch;
      } else {
        buf = test;
      }
    }
    if (buf) lines.push(buf);

    const lineH = titleSize * 1.18;
    const startY = h * 0.5 - ((lines.length - 1) * lineH) / 2;
    ctx.shadowColor = 'rgba(0,0,0,0.65)';
    ctx.shadowBlur = 24 * s;
    ctx.shadowOffsetY = 8 * s;
    lines.slice(0, 3).forEach((ln, i) => {
      const y = startY + i * lineH;
      ctx.lineWidth = Math.max(8, 20 * s);
      ctx.strokeStyle = 'rgba(9,9,11,0.92)';
      ctx.lineJoin = 'round';
      ctx.strokeText(ln, w / 2, y);
      ctx.fillStyle = titleColor;
      ctx.fillText(ln, w / 2, y);
    });
    ctx.restore();

    // 副标题胶囊
    if (subtitle.trim()) {
      ctx.save();
      const subSize = Math.round((isTall ? 68 : 54) * s);
      ctx.font = `700 ${subSize}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;
      const sw = Math.min(w * 0.88, ctx.measureText(subtitle.trim()).width + 76 * s);
      const sh = subSize * 1.75;
      const sx = w / 2 - sw / 2;
      const sy = Math.min(h - sh - 80 * s, startY + lines.slice(0, 3).length * lineH * 0.65 + 48 * s);
      ctx.fillStyle = 'rgba(9,9,11,0.72)';
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = Math.max(2, 4 * s);
      ctx.beginPath();
      ctx.roundRect(sx, sy, sw, sh, sh / 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = accentColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(subtitle.trim(), w / 2, sy + sh / 2 + 2);
      ctx.restore();
    }
  }, [open, ratio, title, subtitle, badge, themeId, titleColor, accentColor, scrim, imgLoadedTick]);

  if (!open) return null;

  const handleCaptureFrame = () => {
    const dataUrl = capturePreviewFrameDataUrl();
    if (!dataUrl) {
      showToast('info', bi('当前预览画布无画面，请先定位到有效片段', 'No frame on preview canvas'));
      return;
    }
    setBgDataUrl(dataUrl);
  };

  const handleAutoPickBestFrame = async () => {
    setPickingBest(true);
    try {
      let bestUrl: string | null = null;
      let bestScore = -1;
      const assets = project.assets.filter((a) => a.kind === 'image' || a.kind === 'video').slice(0, 12);
      for (const asset of assets) {
        const src = toMediaUrl(asset.path);
        if (!src) continue;
        if (asset.kind === 'image') {
          const img = await new Promise<HTMLImageElement | null>((resolve) => {
            const el = new Image();
            el.crossOrigin = 'anonymous';
            el.onload = () => resolve(el);
            el.onerror = () => resolve(null);
            el.src = src;
          });
          if (!img) continue;
          const sc = scoreCanvasFrame(img);
          if (sc > bestScore) {
            bestScore = sc;
            const c = document.createElement('canvas');
            c.width = img.naturalWidth || 1280;
            c.height = img.naturalHeight || 720;
            const ctx = c.getContext('2d');
            if (ctx) {
              ctx.drawImage(img, 0, 0);
              bestUrl = c.toDataURL('image/png');
            }
          }
        }
      }
      if (!bestUrl) {
        bestUrl = capturePreviewFrameDataUrl();
      }
      if (!bestUrl) {
        showToast('info', bi('未找到可分析的素材帧，请先抓取当前帧或上传底图', 'No frames available to score'));
        return;
      }
      setBgDataUrl(bestUrl);
      showToast('success', bi(`已自动挑选清晰度与曝光最佳画面（得分 ${Math.round(bestScore)}）`, `Picked best frame (score ${Math.round(bestScore)})`));
    } catch {
      const fallback = capturePreviewFrameDataUrl();
      if (fallback) setBgDataUrl(fallback);
    } finally {
      setPickingBest(false);
    }
  };

  const handleUploadBg = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setBgDataUrl(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  const handleUploadAvatar = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setAvatarDataUrl(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  const handleDownloadPng = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dataUrl = canvas.toDataURL('image/png');
    const safeName = (title.trim() || 'cover').replace(/[\\/:*?"<>|]/g, '_').slice(0, 32);
    const filename = `${safeName}_${ratio.replace(':', 'x')}.png`;
    if (isTauriRuntime()) {
      try {
        const savePath = await pickImageSavePath(filename);
        if (!savePath) return;
        await backend.saveDataUrlFile(dataUrl, savePath);
        showToast('success', bi(`已导出 ${ratio} 独立封面到：${savePath}`, `Saved ${ratio} cover to ${savePath}`));
        return;
      } catch (e) {
        showToast('error', `${bi('保存失败，回退浏览器下载：', 'Native save failed: ')}${String(e)}`);
      }
    }
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    a.click();
    showToast('success', bi(`已导出 ${ratio} 独立封面 PNG`, `Exported ${ratio} cover PNG`));
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div
        className="w-full max-w-4xl max-h-[90vh] rounded-xl shadow-2xl overflow-hidden flex flex-col border"
        style={{
          background: 'var(--bg-panel)',
          borderColor: 'var(--border-medium)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <ImageIcon className="w-4 h-4 text-amber-400" />
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-strong)' }}>
              {bi('独立封面工坊（导出 PNG，不占时间轴）', 'Standalone Cover Studio (Export PNG)')}
            </h2>
          </div>
          <button onClick={onClose} className="p-1 rounded hover:opacity-80">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-y-auto">
          <div
            className="flex-1 p-5 flex items-center justify-center min-h-[280px]"
            style={{ background: 'var(--bg-stage)' }}
          >
            <canvas
              ref={canvasRef}
              className="max-w-full max-h-[420px] rounded-lg shadow-2xl border border-white/10"
            />
          </div>

          <div
            className="w-full md:w-80 shrink-0 p-4 border-t md:border-t-0 md:border-l space-y-3"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-bar)' }}
          >
            <div className="space-y-1">
              <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                {bi('封面尺寸比例', 'Aspect Ratio')}
              </div>
              <div className="grid grid-cols-1 gap-1">
                {(['16:9', '4:3', '9:16'] as CoverRatio[]).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRatio(r)}
                    className={`px-2.5 py-1.5 rounded border text-left text-[11px] transition ${
                      ratio === r
                        ? 'bg-amber-500/20 border-amber-400 text-amber-500 font-semibold'
                        : 'opacity-80 hover:opacity-100'
                    }`}
                    style={
                      ratio === r
                        ? undefined
                        : { background: 'var(--bg-elevated)', borderColor: 'var(--border-medium)' }
                    }
                  >
                    {RATIO_DIMS[r].label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={handleCaptureFrame}
                className="flex-1 py-1.5 px-2 rounded border text-[10px] flex items-center justify-center gap-1 hover:opacity-90"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-medium)' }}
              >
                <Camera className="w-3.5 h-3.5" />
                <span>{bi('抓取当前帧', 'Grab Frame')}</span>
              </button>
              <label
                className="flex-1 py-1.5 px-2 rounded border text-[10px] flex items-center justify-center gap-1 cursor-pointer hover:opacity-90"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-medium)' }}
              >
                <ImageIcon className="w-3.5 h-3.5" />
                <span>{bi('上传底图', 'Upload BG')}</span>
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => handleUploadBg(e.target.files?.[0])}
                />
              </label>
            </div>

            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={pickingBest}
                onClick={() => void handleAutoPickBestFrame()}
                className="flex-1 py-1.5 px-2 rounded border text-[10px] flex items-center justify-center gap-1 hover:opacity-90 disabled:opacity-50"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-medium)' }}
              >
                {pickingBest ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                )}
                <span>{bi('自动挑高分帧', 'Auto Best Frame')}</span>
              </button>
              <label
                className="flex-1 py-1.5 px-2 rounded border text-[10px] flex items-center justify-center gap-1 cursor-pointer hover:opacity-90"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-medium)' }}
              >
                <UserCircle2 className="w-3.5 h-3.5 text-sky-400" />
                <span>{avatarDataUrl ? bi('更换头像', 'Change Avatar') : bi('人物圆形叠加', 'Avatar Overlay')}</span>
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => handleUploadAvatar(e.target.files?.[0])}
                />
              </label>
              {avatarDataUrl && (
                <button
                  type="button"
                  onClick={() => setAvatarDataUrl(null)}
                  className="px-2 rounded border text-[10px] text-rose-400"
                  style={{ borderColor: 'var(--border-medium)' }}
                  title={bi('移除头像', 'Remove avatar')}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {bgDataUrl && (
              <div className="space-y-1">
                <div className="flex justify-between text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  <span>{bi('底图压暗蒙版', 'BG Dimmer')}</span>
                  <span>{Math.round(scrim * 100)}%</span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={0}
                    max={0.85}
                    step={0.05}
                    value={scrim}
                    onChange={(e) => setScrim(Number(e.target.value))}
                    className="flex-1 accent-amber-400"
                  />
                  <button
                    type="button"
                    onClick={() => setBgDataUrl(null)}
                    className="text-[10px] text-rose-400"
                  >
                    {bi('清除', 'Clear')}
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-1.5">
              {BG_THEMES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setThemeId(t.id);
                    setBgDataUrl(null);
                  }}
                  title={t.label}
                  className={`w-6 h-6 rounded border-2 ${
                    themeId === t.id && !bgDataUrl ? 'border-amber-400 scale-110' : 'border-white/20'
                  }`}
                  style={{ background: `linear-gradient(135deg, ${t.a}, ${t.b})` }}
                />
              ))}
            </div>

            <label className="block space-y-1">
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {bi('大标题（支持换行）', 'Main Headline')}
              </span>
              <textarea
                rows={2}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full rounded border px-2 py-1 text-xs outline-none"
                style={{
                  background: 'var(--bg-well)',
                  borderColor: 'var(--border-medium)',
                  color: 'var(--text-primary)',
                }}
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {bi('副标题', 'Subtitle')}
              </span>
              <input
                type="text"
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                className="w-full rounded border px-2 py-1 text-xs outline-none"
                style={{
                  background: 'var(--bg-well)',
                  borderColor: 'var(--border-medium)',
                  color: 'var(--text-primary)',
                }}
              />
            </label>

            <div className="grid grid-cols-3 gap-2">
              <label className="col-span-1 space-y-1">
                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  {bi('角标', 'Badge')}
                </span>
                <input
                  type="text"
                  value={badge}
                  onChange={(e) => setBadge(e.target.value)}
                  className="w-full rounded border px-1.5 py-1 text-[11px] outline-none"
                  style={{
                    background: 'var(--bg-well)',
                    borderColor: 'var(--border-medium)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  {bi('主色', 'Title')}
                </span>
                <input
                  type="color"
                  value={titleColor}
                  onChange={(e) => setTitleColor(e.target.value)}
                  className="w-full h-7 rounded border bg-transparent cursor-pointer"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  {bi('强调色', 'Accent')}
                </span>
                <input
                  type="color"
                  value={accentColor}
                  onChange={(e) => setAccentColor(e.target.value)}
                  className="w-full h-7 rounded border bg-transparent cursor-pointer"
                />
              </label>
            </div>
          </div>
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-end gap-2"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-bar)' }}
        >
          <button
            type="button"
            onClick={handleDownloadPng}
            className="px-4 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-[#09090b] text-xs font-semibold flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{bi(`导出 ${ratio} PNG 封面`, `Export ${ratio} PNG`)}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
