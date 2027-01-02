import { useEffect, useRef, useState } from 'react';
import {
  BellRing,
  ImagePlus,
  Loader2,
  Sparkles,
  Trash2,
  UserSquare2,
  X,
} from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { backend } from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';

/**
 * 透明弹窗组件（个人信息弹出条 / 关注订阅弹窗）
 * - 支持 8 套视觉主题 + 3 套名片条模板 + 4 套平台关注模板（无预设片头/片尾与合成音频）
 * - 自动保存博主资料（昵称、头衔、账号、头像、二维码）到本地，无需重复填写
 *
 * @author luyongqiang
 * @date 2026-12-27
 */

interface CreatorWidgetsModalProps {
  open: boolean;
  onClose: () => void;
}

type WidgetTab = 'lowerThird' | 'subscribe';
type VisualTheme =
  | 'midnight'
  | 'obsidianGold'
  | 'cyberTeal'
  | 'minimalLight'
  | 'crimsonStudio'
  | 'emeraldTech'
  | 'sunsetCoral'
  | 'violetGlass';
type LowerThirdTemplate = 'glassCard' | 'ribbonBar' | 'minimalTag';
type SubscribePlatform = 'wechat' | 'bilibili' | 'youtube' | 'xiaohongshu';
type OverlayPosPreset = 'bottomLeft' | 'bottomCenter' | 'bottomRight' | 'topRight';
type OverlayAnim = 'slideUp' | 'slideLeft' | 'pop' | 'fade';

interface CreatorProfile {
  name: string;
  title: string;
  handle: string;
  avatarDataUrl: string;
  qrDataUrl: string;
}

const PROFILE_STORAGE_KEY = 'louisflow_creator_profile_v1';

const DEFAULT_PROFILE: CreatorProfile = {
  name: 'Louis',
  title: '资深工程师 · 实战教程主理人',
  handle: '@LouisFlow',
  avatarDataUrl: '',
  qrDataUrl: '',
};

const THEMES: Record<
  VisualTheme,
  {
    zh: string;
    en: string;
    bg1: string;
    bg2: string;
    cardBg: string;
    border: string;
    accent: string;
    text: string;
    subText: string;
    isLight?: boolean;
  }
> = {
  midnight: {
    zh: '极夜深蓝',
    en: 'Midnight',
    bg1: '#090c18',
    bg2: '#161f3d',
    cardBg: 'rgba(13, 18, 36, 0.92)',
    border: 'rgba(129, 140, 248, 0.55)',
    accent: '#818cf8',
    text: '#ffffff',
    subText: '#cbd5e1',
  },
  obsidianGold: {
    zh: '黑曜暖金',
    en: 'Obsidian Gold',
    bg1: '#0c0b09',
    bg2: '#241d11',
    cardBg: 'rgba(18, 16, 13, 0.92)',
    border: 'rgba(245, 158, 11, 0.6)',
    accent: '#f59e0b',
    text: '#fef3c7',
    subText: '#d6d3d1',
  },
  cyberTeal: {
    zh: '科技霓虹青',
    en: 'Cyber Teal',
    bg1: '#051317',
    bg2: '#0f2d38',
    cardBg: 'rgba(8, 24, 30, 0.92)',
    border: 'rgba(34, 211, 238, 0.55)',
    accent: '#22d3ee',
    text: '#ecfeff',
    subText: '#a5f3fc',
  },
  minimalLight: {
    zh: '极简白卡',
    en: 'Minimal Light',
    bg1: '#f8fafc',
    bg2: '#e2e8f0',
    cardBg: 'rgba(255, 255, 255, 0.96)',
    border: 'rgba(37, 99, 235, 0.35)',
    accent: '#2563eb',
    text: '#0f172a',
    subText: '#475569',
    isLight: true,
  },
  crimsonStudio: {
    zh: '质感绛红',
    en: 'Crimson',
    bg1: '#16080b',
    bg2: '#351019',
    cardBg: 'rgba(28, 11, 15, 0.93)',
    border: 'rgba(244, 63, 94, 0.58)',
    accent: '#fb7185',
    text: '#fff1f2',
    subText: '#fecdd3',
  },
  emeraldTech: {
    zh: '极客森绿',
    en: 'Emerald Tech',
    bg1: '#06140f',
    bg2: '#0f2e22',
    cardBg: 'rgba(9, 25, 19, 0.93)',
    border: 'rgba(52, 211, 153, 0.55)',
    accent: '#34d399',
    text: '#ecfdf5',
    subText: '#a7f3d0',
  },
  sunsetCoral: {
    zh: '日落暖橙',
    en: 'Sunset Coral',
    bg1: '#1a0e0a',
    bg2: '#3b1d12',
    cardBg: 'rgba(30, 16, 11, 0.92)',
    border: 'rgba(251, 146, 60, 0.6)',
    accent: '#fb923c',
    text: '#fff7ed',
    subText: '#fed7aa',
  },
  violetGlass: {
    zh: '星云紫韵',
    en: 'Violet Glass',
    bg1: '#110a1e',
    bg2: '#271447',
    cardBg: 'rgba(22, 13, 38, 0.92)',
    border: 'rgba(192, 132, 252, 0.55)',
    accent: '#c084fc',
    text: '#faf5ff',
    subText: '#e9d5ff',
  },
};

const PLATFORM_PRESETS: Record<
  SubscribePlatform,
  {
    zh: string;
    en: string;
    ctaZh: string;
    ctaEn: string;
    subZh: string;
    subEn: string;
    btnColor: string;
    btnText: string;
    icons: string;
  }
> = {
  wechat: {
    zh: '视频号 / 抖音',
    en: 'WeChat / TikTok',
    ctaZh: '点赞 · 关注',
    ctaEn: 'Like & Follow',
    subZh: '关注不迷路 · 每周更新干货教程',
    subEn: 'Follow for weekly tutorials',
    btnColor: '#ef4444',
    btnText: '#ffffff',
    icons: '♥  ★  +',
  },
  bilibili: {
    zh: 'B站 一键三连',
    en: 'Bilibili Triple',
    ctaZh: '一键三连',
    ctaEn: 'Like · Coin · Fav',
    subZh: '点赞 · 投币 · 收藏支持 UP 主',
    subEn: 'Support the creator with a triple!',
    btnColor: '#fb7299',
    btnText: '#ffffff',
    icons: '👍  🪙  ★',
  },
  youtube: {
    zh: 'YouTube 订阅',
    en: 'YouTube Sub',
    ctaZh: '订阅频道',
    ctaEn: 'SUBSCRIBE',
    subZh: '开启小铃铛，第一时间收到更新通知',
    subEn: 'Hit the bell for new videos',
    btnColor: '#ff0033',
    btnText: '#ffffff',
    icons: '▶  🔔',
  },
  xiaohongshu: {
    zh: '小红书 关注',
    en: 'RedNote',
    ctaZh: '+ 关注收藏',
    ctaEn: '+ Follow & Save',
    subZh: '点赞收藏防走丢，主页看完整合集',
    subEn: 'Save this post & check profile',
    btnColor: '#ff2442',
    btnText: '#ffffff',
    icons: '♥  ★',
  },
};

function loadSavedProfile(): CreatorProfile {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return DEFAULT_PROFILE;
    return { ...DEFAULT_PROFILE, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_PROFILE;
  }
}

function compressImageFileToDataUrl(file: File, maxSide = 256): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('解析图片失败'));
      img.onload = () => {
        const ratio = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * ratio));
        const h = Math.max(1, Math.round(img.height * ratio));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (!ctx) return resolve(String(reader.result || ''));
        ctx.drawImage(img, 0, 0, w, h);
        resolve(c.toDataURL('image/png'));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function loadImgElement(dataUrl: string): Promise<HTMLImageElement | null> {
  if (!dataUrl) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

export function CreatorWidgetsModal({ open, onClose }: CreatorWidgetsModalProps) {
  const { bi, locale } = useI18n();
  const project = useProjectStore((s) => s.project);
  const addOverlayAssetWithOptions = useProjectStore((s) => s.addOverlayAssetWithOptions);
  const showToast = useProjectStore((s) => s.showToast);

  const [tab, setTab] = useState<WidgetTab>('lowerThird');
  const [themeId, setThemeId] = useState<VisualTheme>('midnight');
  const [profile, setProfile] = useState<CreatorProfile>(loadSavedProfile);

  // 模板选择
  const [lowerThirdTemplate, setLowerThirdTemplate] = useState<LowerThirdTemplate>('glassCard');

  // 关注/订阅弹窗参数
  const [platform, setPlatform] = useState<SubscribePlatform>('wechat');
  const [subCta, setSubCta] = useState(PLATFORM_PRESETS.wechat.ctaZh);
  const [subTip, setSubTip] = useState(PLATFORM_PRESETS.wechat.subZh);

  // 过程弹出通用参数
  const [overlayPos, setOverlayPos] = useState<OverlayPosPreset>('bottomLeft');
  const [overlayAnim, setOverlayAnim] = useState<OverlayAnim>('slideUp');
  const [overlayDurationSec, setOverlayDurationSec] = useState(4.0);

  const [busy, setBusy] = useState(false);
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const avatarImgRef = useRef<HTMLImageElement | null>(null);
  const qrImgRef = useRef<HTMLImageElement | null>(null);
  const [imgTick, setImgTick] = useState(0);

  useEffect(() => {
    try {
      localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
    } catch {
      // ignore storage quota
    }
  }, [profile]);

  useEffect(() => {
    let active = true;
    Promise.all([loadImgElement(profile.avatarDataUrl), loadImgElement(profile.qrDataUrl)]).then(
      ([av, qr]) => {
        if (!active) return;
        avatarImgRef.current = av;
        qrImgRef.current = qr;
        setImgTick((n) => n + 1);
      }
    );
    return () => {
      active = false;
    };
  }, [profile.avatarDataUrl, profile.qrDataUrl]);

  const handleSelectPlatform = (p: SubscribePlatform) => {
    setPlatform(p);
    const preset = PLATFORM_PRESETS[p];
    setSubCta(locale === 'zh' ? preset.ctaZh : preset.ctaEn);
    setSubTip(locale === 'zh' ? preset.subZh : preset.subEn);
  };

  const drawAvatar = (
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    r: number,
    accent: string
  ) => {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    const img = avatarImgRef.current;
    if (img && img.naturalWidth > 0) {
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const sx = (img.naturalWidth - side) / 2;
      const sy = (img.naturalHeight - side) / 2;
      ctx.drawImage(img, sx, sy, side, side, cx - r, cy - r, r * 2, r * 2);
    } else {
      const grad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
      grad.addColorStop(0, accent);
      grad.addColorStop(1, '#4f46e5');
      ctx.fillStyle = grad;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${Math.round(r * 0.92)}px "Microsoft YaHei UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const initial = (profile.name.trim()[0] || 'L').toUpperCase();
      ctx.fillText(initial, cx, cy + r * 0.04);
    }
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = Math.max(2, r * 0.06);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  };

  const renderWidgetCanvas = (canvas: HTMLCanvasElement, forExport: boolean) => {
    const theme = THEMES[themeId];

    // 1. 个人信息弹出条（3套模板）
    if (tab === 'lowerThird') {
      const w = forExport ? 1080 : 540;
      const h = forExport ? 260 : 130;
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      const s = w / 1080;

      if (lowerThirdTemplate === 'ribbonBar') {
        // 模板2：电视台斜切双层色带条
        const pad = 22 * s;
        const avR = 72 * s;
        const avX = pad + avR + 12 * s;
        const avY = h / 2;

        // 下层深色斜切条（头衔）
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.42)';
        ctx.shadowBlur = 18 * s;
        ctx.fillStyle = theme.cardBg;
        ctx.beginPath();
        ctx.moveTo(avX + 20 * s, h * 0.5);
        ctx.lineTo(w - pad - 20 * s, h * 0.5);
        ctx.lineTo(w - pad - 54 * s, h - pad - 8 * s);
        ctx.lineTo(avX + 20 * s, h - pad - 8 * s);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        // 上层高亮主色斜切条（姓名 + 账号）
        ctx.save();
        ctx.fillStyle = theme.accent;
        ctx.beginPath();
        ctx.moveTo(avX + 10 * s, pad + 18 * s);
        ctx.lineTo(w - pad - 120 * s, pad + 18 * s);
        ctx.lineTo(w - pad - 150 * s, h * 0.52);
        ctx.lineTo(avX + 10 * s, h * 0.52);
        ctx.closePath();
        ctx.fill();

        const tx = avX + avR + 26 * s;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = theme.isLight ? '#ffffff' : '#09090b';
        ctx.font = `800 ${Math.round(46 * s)}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
        ctx.fillText(
          `${profile.name || 'Louis'}  ${profile.handle || ''}`,
          tx,
          h * 0.34,
          w - tx - 170 * s
        );

        ctx.fillStyle = theme.text;
        ctx.font = `500 ${Math.round(30 * s)}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
        ctx.fillText(profile.title || '', tx, h * 0.72, w - tx - 80 * s);
        ctx.restore();

        drawAvatar(ctx, avX, avY, avR, theme.accent);
        return;
      }

      if (lowerThirdTemplate === 'minimalTag') {
        // 模板3：极简轻量胶囊标签
        const pillH = 134 * s;
        const pillY = (h - pillH) / 2;
        const pillX = 24 * s;
        const pillW = w - 48 * s;

        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.35)';
        ctx.shadowBlur = 22 * s;
        ctx.fillStyle = theme.cardBg;
        ctx.beginPath();
        ctx.roundRect(pillX, pillY, pillW, pillH, pillH / 2);
        ctx.fill();
        ctx.restore();

        ctx.save();
        ctx.strokeStyle = theme.border;
        ctx.lineWidth = 3 * s;
        ctx.beginPath();
        ctx.roundRect(pillX, pillY, pillW, pillH, pillH / 2);
        ctx.stroke();

        const avR = 46 * s;
        const avX = pillX + 68 * s;
        drawAvatar(ctx, avX, h / 2, avR, theme.accent);

        const tx = avX + avR + 26 * s;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = theme.text;
        ctx.font = `700 ${Math.round(40 * s)}px "Microsoft YaHei UI", sans-serif`;
        const nameStr = profile.name || 'Louis';
        ctx.fillText(nameStr, tx, h / 2);
        const nw = ctx.measureText(nameStr).width;

        // 竖线分隔
        ctx.fillStyle = theme.accent;
        ctx.fillRect(tx + nw + 20 * s, h / 2 - 22 * s, 4 * s, 44 * s);

        ctx.fillStyle = theme.subText;
        ctx.font = `500 ${Math.round(28 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(
          profile.title || profile.handle || '',
          tx + nw + 42 * s,
          h / 2,
          pillW - (tx + nw + 66 * s)
        );
        ctx.restore();
        return;
      }

      // 模板1（默认）：毛玻璃圆角名片卡
      const pad = 20 * s;
      const cardW = w - pad * 2;
      const cardH = h - pad * 2;
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.42)';
      ctx.shadowBlur = 24 * s;
      ctx.shadowOffsetY = 8 * s;
      ctx.fillStyle = theme.cardBg;
      ctx.beginPath();
      ctx.roundRect(pad, pad, cardW, cardH, 28 * s);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.strokeStyle = theme.border;
      ctx.lineWidth = 3 * s;
      ctx.beginPath();
      ctx.roundRect(pad, pad, cardW, cardH, 28 * s);
      ctx.stroke();

      ctx.fillStyle = theme.accent;
      ctx.beginPath();
      ctx.roundRect(pad + 18 * s, pad + 34 * s, 10 * s, cardH - 68 * s, 5 * s);
      ctx.fill();

      const avR = 66 * s;
      const avX = pad + 116 * s;
      const avY = h / 2;
      drawAvatar(ctx, avX, avY, avR, theme.accent);

      const tx = avX + avR + 34 * s;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = theme.text;
      ctx.font = `700 ${Math.round(52 * s)}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
      ctx.fillText(profile.name || 'Louis', tx, h * 0.37, cardW - (tx - pad) - 40 * s);

      const nameW = Math.min(ctx.measureText(profile.name || 'Louis').width, 420 * s);
      if (profile.handle.trim()) {
        const hx = tx + nameW + 18 * s;
        if (hx < w - pad - 120 * s) {
          ctx.font = `600 ${Math.round(24 * s)}px "Microsoft YaHei UI", sans-serif`;
          const hw = ctx.measureText(profile.handle).width + 26 * s;
          ctx.fillStyle = `${theme.accent}33`;
          ctx.beginPath();
          ctx.roundRect(hx, h * 0.37 - 20 * s, hw, 40 * s, 20 * s);
          ctx.fill();
          ctx.fillStyle = theme.accent;
          ctx.fillText(profile.handle, hx + 13 * s, h * 0.37 + 1 * s);
        }
      }

      ctx.fillStyle = theme.subText;
      ctx.font = `500 ${Math.round(30 * s)}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
      ctx.fillText(profile.title || '', tx, h * 0.67, cardW - (tx - pad) - 40 * s);
      ctx.restore();
      return;
    }

    // 2. 关注 / 订阅 / 三连弹窗
    if (tab === 'subscribe') {
      const w = forExport ? 1160 : 580;
      const h = forExport ? 240 : 120;
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      const s = w / 1160;
      const pInfo = PLATFORM_PRESETS[platform];

      const pad = 20 * s;
      const cardW = w - pad * 2;
      const cardH = h - pad * 2;

      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 26 * s;
      ctx.shadowOffsetY = 8 * s;
      ctx.fillStyle = theme.cardBg;
      ctx.beginPath();
      ctx.roundRect(pad, pad, cardW, cardH, cardH / 2);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.strokeStyle = theme.border;
      ctx.lineWidth = 3 * s;
      ctx.beginPath();
      ctx.roundRect(pad, pad, cardW, cardH, cardH / 2);
      ctx.stroke();

      const avR = 64 * s;
      const avX = pad + 96 * s;
      const avY = h / 2;
      drawAvatar(ctx, avX, avY, avR, pInfo.btnColor);

      const tx = avX + avR + 28 * s;
      const btnW = 285 * s;
      const btnH = 92 * s;
      const btnX = w - pad - btnW - 28 * s;
      const btnY = (h - btnH) / 2;
      const maxTextW = Math.max(120, btnX - tx - 24 * s);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = theme.text;
      ctx.font = `700 ${Math.round(44 * s)}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
      ctx.fillText(profile.name || 'Louis', tx, h * 0.37, maxTextW);

      ctx.fillStyle = theme.subText;
      ctx.font = `500 ${Math.round(26 * s)}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
      ctx.fillText(subTip || '', tx, h * 0.67, maxTextW);

      ctx.fillStyle = pInfo.btnColor;
      ctx.beginPath();
      ctx.roundRect(btnX, btnY, btnW, btnH, btnH / 2);
      ctx.fill();

      ctx.fillStyle = pInfo.btnText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 ${Math.round(34 * s)}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
      ctx.fillText(subCta || pInfo.ctaZh, btnX + btnW / 2, btnY + btnH * 0.42, btnW - 28 * s);

      ctx.font = `600 ${Math.round(20 * s)}px "Segoe UI Emoji", "Microsoft YaHei UI", sans-serif`;
      ctx.globalAlpha = 0.92;
      ctx.fillText(pInfo.icons, btnX + btnW / 2, btnY + btnH * 0.76);
      ctx.restore();
      return;
    }

  };

  useEffect(() => {
    if (!open || !previewRef.current) return;
    renderWidgetCanvas(previewRef.current, false);
  }, [
    open,
    tab,
    themeId,
    lowerThirdTemplate,
    profile,
    platform,
    subCta,
    subTip,
    project.meta.width,
    project.meta.height,
    imgTick,
  ]);

  if (!open) return null;

  const resolvePos = (preset: OverlayPosPreset): { x: number; y: number } => {
    if (preset === 'bottomLeft') return { x: 0.28, y: 0.85 };
    if (preset === 'bottomRight') return { x: 0.72, y: 0.85 };
    if (preset === 'topRight') return { x: 0.74, y: 0.14 };
    return { x: 0.5, y: 0.85 };
  };

  const handleInsert = async () => {
    setBusy(true);
    try {
      const offscreen = document.createElement('canvas');
      renderWidgetCanvas(offscreen, true);
      const dataUrl = offscreen.toDataURL('image/png');

      {
        const label =
          tab === 'lowerThird'
            ? `名片条_${profile.name || '博主'}`
            : `关注弹窗_${PLATFORM_PRESETS[platform].zh}`;
        const asset = await backend.importImageDataUrl(dataUrl, label);
        const pos = resolvePos(overlayPos);
        const isPortrait = (project.meta.height || 1080) > (project.meta.width || 1920);
        addOverlayAssetWithOptions(asset, {
          label,
          x: pos.x,
          y: pos.y,
          scale: isPortrait ? 0.82 : 0.42,
          opacity: 1,
          durationMs: Math.round(overlayDurationSec * 1000),
          animation: overlayAnim,
        });
        showToast(
          'success',
          bi(
            '已生成透明弹窗组件并插入覆盖轨（可在画布直接拖拽微调位置）',
            'Transparent pop-up inserted on Overlay track'
          )
        );
      }
      onClose();
    } catch (err) {
      showToast('error', bi(`生成组件失败：${String(err)}`, `Failed to create widget: ${String(err)}`));
    } finally {
      setBusy(false);
    }
  };

  const handleUploadImage = async (
    e: React.ChangeEvent<HTMLInputElement>,
    field: 'avatarDataUrl' | 'qrDataUrl'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await compressImageFileToDataUrl(file, 256);
      setProfile((prev) => ({ ...prev, [field]: dataUrl }));
    } catch (err) {
      showToast('error', String(err));
    }
  };


  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl bg-[#18181b] border border-[#2c2c34] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
      >
        {/* 顶栏 */}
        <div className="px-5 py-3.5 border-b border-[#26262c] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-zinc-100">
              {bi('透明弹窗组件（弹出名片 · 关注订阅）', 'Overlay Widgets (Lower-Third · Subscribe)')}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-[#27272c]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 2 类透明弹窗组件 Tab */}
        <div className="px-5 pt-3 pb-2 border-b border-[#24242a] grid grid-cols-2 gap-2 shrink-0 bg-[#141417]">
          {(
            [
              { key: 'lowerThird', zh: '个人信息条 (3模板)', en: 'Lower-Third (3)', icon: UserSquare2 },
              { key: 'subscribe', zh: '关注/订阅 (4平台)', en: 'Follow / Sub (4)', icon: BellRing },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                onClick={() => {
                  setTab(item.key);
                  if (item.key === 'lowerThird') setOverlayPos('bottomLeft');
                  if (item.key === 'subscribe') setOverlayPos('bottomCenter');
                }}
                className={`py-2 px-2.5 rounded-lg border text-xs font-medium flex items-center justify-center gap-1.5 transition ${
                  active
                    ? 'bg-zinc-100 border-zinc-100 text-[#09090b]'
                    : 'bg-[#1c1c21] border-[#2c2c34] text-zinc-300 hover:border-zinc-500'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{bi(item.zh, item.en)}</span>
              </button>
            );
          })}
        </div>

        {/* 主内容区 */}
        <div className="p-5 overflow-y-auto grid grid-cols-1 lg:grid-cols-[1.15fr_1fr] gap-5">
          {/* 左侧：实时预览 + 博主资料卡 */}
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>
                  {true
                    ? bi('透明叠加组件实时预览（棋盘格为透明底）', 'Transparent Overlay Preview')
                    : bi('全屏画面实时预览', 'Full-Screen Preview')}
                </span>
                <span className="tabular-nums text-zinc-500">
                  {true ? 'PNG Alpha' : `${project.meta.width}×${project.meta.height}`}
                </span>
              </div>
              <div
                className="rounded-lg border border-[#2c2c34] p-3 flex items-center justify-center min-h-[220px] overflow-hidden"
                style={
                  true
                    ? {
                        backgroundImage:
                          'linear-gradient(45deg, #1b1b20 25%, transparent 25%), linear-gradient(-45deg, #1b1b20 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #1b1b20 75%), linear-gradient(-45deg, transparent 75%, #1b1b20 75%)',
                        backgroundSize: '16px 16px',
                        backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
                        backgroundColor: '#121215',
                      }
                    : { backgroundColor: '#0b0c10' }
                }
              >
                <canvas
                  ref={previewRef}
                  className="max-w-full max-h-[250px] object-contain rounded"
                />
              </div>
            </div>

            {/* 8套视觉配色主题 */}
            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400 block">
                {bi('配色主题（8 套精选风格）', 'Color Themes (8 Presets)')}
              </label>
              <div className="grid grid-cols-4 gap-1.5">
                {(Object.keys(THEMES) as VisualTheme[]).map((tid) => (
                  <button
                    key={tid}
                    onClick={() => setThemeId(tid)}
                    className={`py-1.5 px-2 rounded border text-[10px] flex items-center gap-1.5 transition ${
                      themeId === tid
                        ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-semibold'
                        : 'bg-[#141417] border-[#2c2c34] text-zinc-300 hover:border-zinc-500'
                    }`}
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0 border border-white/20"
                      style={{ backgroundColor: THEMES[tid].accent }}
                    />
                    <span className="truncate">{bi(THEMES[tid].zh, THEMES[tid].en)}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* 博主资料 */}
            <div className="p-3 rounded-lg bg-[#131316] border border-[#26262e] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-zinc-200">
                  {bi('博主 / 频道资料（自动保存复用）', 'Creator Profile (Auto-Saved)')}
                </span>
                <div className="flex items-center gap-1.5">
                  <label className="px-2 py-0.5 rounded bg-[#222228] hover:bg-[#2c2c34] border border-[#34343e] text-[10px] text-zinc-200 flex items-center gap-1 cursor-pointer">
                    <ImagePlus className="w-3 h-3" />
                    <span>{profile.avatarDataUrl ? bi('换头像', 'Avatar') : bi('上传头像', 'Avatar')}</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => handleUploadImage(e, 'avatarDataUrl')}
                    />
                  </label>
                  {profile.avatarDataUrl && (
                    <button
                      onClick={() => setProfile((p) => ({ ...p, avatarDataUrl: '' }))}
                      className="p-1 rounded text-zinc-500 hover:text-rose-400"
                      title={bi('清除头像', 'Clear avatar')}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={profile.name}
                  onChange={(e) => setProfile((p) => ({ ...p, name: e.target.value }))}
                  placeholder={bi('昵称 / 频道名', 'Name / Channel')}
                  className="bg-[#1a1a1f] border border-[#2c2c34] focus:border-zinc-400 rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
                />
                <input
                  value={profile.handle}
                  onChange={(e) => setProfile((p) => ({ ...p, handle: e.target.value }))}
                  placeholder="@LouisFlow"
                  className="bg-[#1a1a1f] border border-[#2c2c34] focus:border-zinc-400 rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
                />
              </div>
              <input
                value={profile.title}
                onChange={(e) => setProfile((p) => ({ ...p, title: e.target.value }))}
                placeholder={bi('头衔 / 简介（例如：AI 架构师 · 实战教程）', 'Title / Bio')}
                className="w-full bg-[#1a1a1f] border border-[#2c2c34] focus:border-zinc-400 rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
              />
            </div>
          </div>

          {/* 右侧：模板选择 + 专属参数 */}
          <div className="space-y-3 text-xs">
            {tab === 'lowerThird' && (
              <div className="space-y-1.5">
                <label className="text-[11px] text-zinc-400 block">
                  {bi('名片条排版模板', 'Lower-Third Template')}
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { k: 'glassCard', zh: '毛玻璃名片', en: 'Glass Card' },
                      { k: 'ribbonBar', zh: '斜切色带条', en: 'Ribbon Bar' },
                      { k: 'minimalTag', zh: '极简胶囊', en: 'Minimal Pill' },
                    ] as const
                  ).map((tpl) => (
                    <button
                      key={tpl.k}
                      onClick={() => setLowerThirdTemplate(tpl.k)}
                      className={`py-1.5 px-2 rounded border text-[11px] transition ${
                        lowerThirdTemplate === tpl.k
                          ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-semibold'
                          : 'bg-[#141417] border-[#2c2c34] text-zinc-300 hover:border-zinc-500'
                      }`}
                    >
                      {bi(tpl.zh, tpl.en)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {tab === 'subscribe' && (
              <>
                <div className="space-y-1.5">
                  <label className="text-[11px] text-zinc-400 block">{bi('平台样式预设', 'Platform Preset')}</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(Object.keys(PLATFORM_PRESETS) as SubscribePlatform[]).map((p) => (
                      <button
                        key={p}
                        onClick={() => handleSelectPlatform(p)}
                        className={`py-1.5 px-2 rounded border text-[11px] flex items-center gap-1.5 transition ${
                          platform === p
                            ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-semibold'
                            : 'bg-[#141417] border-[#2c2c34] text-zinc-300 hover:border-zinc-500'
                        }`}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: PLATFORM_PRESETS[p].btnColor }}
                        />
                        <span className="truncate">{bi(PLATFORM_PRESETS[p].zh, PLATFORM_PRESETS[p].en)}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">{bi('按钮文案', 'CTA Button Text')}</label>
                  <input
                    value={subCta}
                    onChange={(e) => setSubCta(e.target.value)}
                    className="w-full bg-[#121215] border border-[#2c2c34] rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">{bi('引导副文案', 'Subtitle Prompt')}</label>
                  <input
                    value={subTip}
                    onChange={(e) => setSubTip(e.target.value)}
                    className="w-full bg-[#121215] border border-[#2c2c34] rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
                  />
                </div>
              </>
            )}

            {true && (
              <>
                <div className="space-y-1.5">
                  <label className="text-[11px] text-zinc-400 block">{bi('弹出位置', 'Position')}</label>
                  <div className="grid grid-cols-4 gap-1">
                    {(
                      [
                        { v: 'bottomLeft', zh: '左下角', en: 'Bot L' },
                        { v: 'bottomCenter', zh: '底部居中', en: 'Bot C' },
                        { v: 'bottomRight', zh: '右下角', en: 'Bot R' },
                        { v: 'topRight', zh: '右上角', en: 'Top R' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.v}
                        onClick={() => setOverlayPos(opt.v)}
                        className={`py-1 rounded border text-[10px] transition ${
                          overlayPos === opt.v
                            ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-semibold'
                            : 'bg-[#141417] border-[#2c2c34] text-zinc-300'
                        }`}
                      >
                        {bi(opt.zh, opt.en)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[11px] text-zinc-400 block">{bi('入场 / 出场动画', 'In / Out Animation')}</label>
                  <div className="grid grid-cols-4 gap-1">
                    {(
                      [
                        { v: 'slideUp', zh: '上滑淡入', en: 'Slide Up' },
                        { v: 'slideLeft', zh: '左滑淡入', en: 'Slide L' },
                        { v: 'pop', zh: '弹性弹出', en: 'Pop' },
                        { v: 'fade', zh: '柔和淡入', en: 'Fade' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.v}
                        onClick={() => setOverlayAnim(opt.v)}
                        className={`py-1 rounded border text-[10px] transition ${
                          overlayAnim === opt.v
                            ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-semibold'
                            : 'bg-[#141417] border-[#2c2c34] text-zinc-300'
                        }`}
                      >
                        {bi(opt.zh, opt.en)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>{bi('显示停留时长', 'Display Duration')}</span>
                    <span className="tabular-nums text-zinc-200">{overlayDurationSec.toFixed(1)}s</span>
                  </div>
                  <input
                    type="range"
                    min={1.5}
                    max={10}
                    step={0.5}
                    value={overlayDurationSec}
                    onChange={(e) => setOverlayDurationSec(Number(e.target.value))}
                    className="w-full"
                  />
                </div>

              </>
            )}
          </div>
        </div>

        {/* 底部操作栏 */}
        <div className="px-5 py-3 border-t border-[#26262c] bg-[#141417] flex items-center justify-between shrink-0">
          <span className="text-[11px] text-zinc-500">
            {bi('插入到当前播放指针所在的覆盖轨，画布支持直接拖拽与缩放', 'Inserts at playhead on Overlay track')}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="px-3 py-1.5 rounded-md bg-[#222226] hover:bg-[#2c2c32] text-xs text-zinc-300 transition"
            >
              {bi('取消', 'Cancel')}
            </button>
            <button
              disabled={busy}
              onClick={handleInsert}
              className="px-4 py-1.5 rounded-md bg-zinc-100 hover:bg-white disabled:opacity-50 text-[#09090b] text-xs font-semibold flex items-center gap-1.5 transition"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              <span>
                {bi('在当前指针处弹出', 'Pop Up at Playhead')}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
