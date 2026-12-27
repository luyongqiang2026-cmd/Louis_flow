import { useEffect, useRef, useState } from 'react';
import {
  BellRing,
  Clapperboard,
  Flag,
  ImagePlus,
  Loader2,
  Play,
  Sparkles,
  Trash2,
  UserSquare2,
  Volume2,
  X,
} from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { backend, toMediaUrl } from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';

/**
 * 视频包装组件库弹窗（片头开场 / 个人信息弹出条 / 关注订阅弹窗 / 片尾引导卡）
 * - 支持 8 套视觉主题 + 4 套片头模板 + 3 套名片条模板 + 4 套平台关注模板 + 4 套片尾模板
 * - 内置离线程序化片头/片尾配乐，支持弹窗内直接试听，插入片头/片尾时自动精准对齐音轨
 * - 自动保存博主资料（昵称、头衔、账号、头像、二维码）到本地，无需重复填写
 *
 * @author luyongqiang
 * @date 2026-12-27
 */

interface CreatorWidgetsModalProps {
  open: boolean;
  onClose: () => void;
}

type WidgetTab = 'intro' | 'lowerThird' | 'subscribe' | 'outro';
type VisualTheme =
  | 'midnight'
  | 'obsidianGold'
  | 'cyberTeal'
  | 'minimalLight'
  | 'crimsonStudio'
  | 'emeraldTech'
  | 'sunsetCoral'
  | 'violetGlass';
type IntroTemplate = 'centerHero' | 'editorialLeft' | 'terminalCode' | 'splitCard';
type LowerThirdTemplate = 'glassCard' | 'ribbonBar' | 'minimalTag';
type OutroTemplate = 'dualCard' | 'minimalCenter' | 'tripleAction' | 'checklistSummary';
type SubscribePlatform = 'wechat' | 'bilibili' | 'youtube' | 'xiaohongshu';
type OverlayPosPreset = 'bottomLeft' | 'bottomCenter' | 'bottomRight' | 'topRight';
type OverlayAnim = 'slideUp' | 'slideLeft' | 'pop' | 'fade';
type IntroAudioKind = 'none' | 'intro_tech' | 'intro_warm' | 'intro_cinematic' | 'intro_minimal';
type OutroAudioKind = 'none' | 'outro_resolve' | 'outro_upbeat';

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
  const insertMainAssetAt = useProjectStore((s) => s.insertMainAssetAt);
  const addSfxAtPlayhead = useProjectStore((s) => s.addSfxAtPlayhead);
  const showToast = useProjectStore((s) => s.showToast);

  const [tab, setTab] = useState<WidgetTab>('intro');
  const [themeId, setThemeId] = useState<VisualTheme>('midnight');
  const [profile, setProfile] = useState<CreatorProfile>(loadSavedProfile);

  // 模板选择
  const [introTemplate, setIntroTemplate] = useState<IntroTemplate>('centerHero');
  const [lowerThirdTemplate, setLowerThirdTemplate] = useState<LowerThirdTemplate>('glassCard');
  const [outroTemplate, setOutroTemplate] = useState<OutroTemplate>('dualCard');

  // 片头参数 + 配套配乐
  const [introBadge, setIntroBadge] = useState('EP.01 · 实战分享');
  const [introTitle, setIntroTitle] = useState(project.meta.name || '高效工作流实战指南');
  const [introSub, setIntroSub] = useState('从零拆解核心步骤与避坑要点');
  const [introDurationSec, setIntroDurationSec] = useState(3.0);
  const [introAudio, setIntroAudio] = useState<IntroAudioKind>('intro_tech');

  // 关注/订阅弹窗参数
  const [platform, setPlatform] = useState<SubscribePlatform>('wechat');
  const [subCta, setSubCta] = useState(PLATFORM_PRESETS.wechat.ctaZh);
  const [subTip, setSubTip] = useState(PLATFORM_PRESETS.wechat.subZh);

  // 过程弹出通用参数
  const [overlayPos, setOverlayPos] = useState<OverlayPosPreset>('bottomLeft');
  const [overlayAnim, setOverlayAnim] = useState<OverlayAnim>('slideUp');
  const [overlayDurationSec, setOverlayDurationSec] = useState(4.0);
  const [withPopSfx, setWithPopSfx] = useState(true);

  // 片尾参数 + 配套配乐
  const [outroHeadline, setOutroHeadline] = useState('感谢观看 · 记得点赞关注');
  const [outroSub, setOutroSub] = useState('你的支持是我持续更新硬核干货的最大动力');
  const [outroNextLabel, setOutroNextLabel] = useState('下期预告 · 更多实战技巧');
  const [outroDurationSec, setOutroDurationSec] = useState(5.0);
  const [outroAudio, setOutroAudio] = useState<OutroAudioKind>('outro_resolve');

  const [busy, setBusy] = useState(false);
  const [previewingAudio, setPreviewingAudio] = useState(false);
  const audioPreviewRef = useRef<HTMLAudioElement | null>(null);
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

  // 关闭弹窗时停止试听
  useEffect(() => {
    if (!open && audioPreviewRef.current) {
      audioPreviewRef.current.pause();
      audioPreviewRef.current = null;
      setPreviewingAudio(false);
    }
  }, [open]);

  const handlePreviewMusic = async (
    kind: Exclude<IntroAudioKind, 'none'> | Exclude<OutroAudioKind, 'none'>
  ) => {
    try {
      if (audioPreviewRef.current) {
        audioPreviewRef.current.pause();
        audioPreviewRef.current = null;
      }
      setPreviewingAudio(true);
      const asset = await backend.generateSfxAsset(kind);
      const audio = new Audio(toMediaUrl(asset.path));
      audio.volume = 0.75;
      audio.onended = () => setPreviewingAudio(false);
      audio.onerror = () => setPreviewingAudio(false);
      audioPreviewRef.current = audio;
      await audio.play();
    } catch (err) {
      setPreviewingAudio(false);
      showToast('error', bi(`试听失败：${String(err)}`, `Preview failed: ${String(err)}`));
    }
  };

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
    const projW = Math.max(640, project.meta.width || 1920);
    const projH = Math.max(480, project.meta.height || 1080);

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

    // 3. 全屏组件：片头 Intro（4套模板）& 片尾 Outro（4套模板）
    const scalePreview = forExport ? 1 : 540 / Math.max(projW, projH);
    const w = Math.max(240, Math.round(projW * scalePreview));
    const h = Math.max(200, Math.round(projH * scalePreview));
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const s = Math.min(w, h) / 1080;
    const isPortrait = h > w;

    // 公共渐变背景 + 光晕 + 网格
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, theme.bg1);
    grad.addColorStop(1, theme.bg2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const glow = ctx.createRadialGradient(w * 0.8, h * 0.22, 0, w * 0.8, h * 0.22, w * 0.55);
    glow.addColorStop(0, `${theme.accent}30`);
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.strokeStyle = theme.isLight ? 'rgba(15,23,42,0.05)' : 'rgba(255,255,255,0.04)';
    ctx.lineWidth = Math.max(1, s);
    const step = 90 * s;
    for (let x = step; x < w; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = step; y < h; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    ctx.restore();

    if (tab === 'intro') {
      const cx = w / 2;

      if (introTemplate === 'editorialLeft') {
        // 片头模板2：杂志左对齐 + 右侧装饰环
        ctx.save();
        ctx.strokeStyle = `${theme.accent}28`;
        ctx.lineWidth = 3 * s;
        ctx.beginPath();
        ctx.arc(w * 0.84, h * 0.5, Math.min(w, h) * 0.34, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(w * 0.84, h * 0.5, Math.min(w, h) * 0.22, 0, Math.PI * 2);
        ctx.stroke();

        const leftX = w * 0.1;
        // 左侧粗竖线
        ctx.fillStyle = theme.accent;
        ctx.beginPath();
        ctx.roundRect(leftX, h * 0.22, 12 * s, h * 0.44, 6 * s);
        ctx.fill();

        const textX = leftX + 42 * s;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';

        if (introBadge.trim()) {
          ctx.fillStyle = theme.accent;
          ctx.font = `700 ${Math.round(30 * s)}px "Microsoft YaHei UI", sans-serif`;
          ctx.fillText(introBadge.toUpperCase(), textX, h * 0.26, w * 0.72);
        }
        ctx.fillStyle = theme.text;
        ctx.font = `800 ${Math.round((isPortrait ? 74 : 92) * s)}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
        ctx.fillText(introTitle || '视频主标题', textX, h * 0.43, w * 0.78);

        if (introSub.trim()) {
          ctx.fillStyle = theme.subText;
          ctx.font = `500 ${Math.round(36 * s)}px "Microsoft YaHei UI", sans-serif`;
          ctx.fillText(introSub, textX, h * 0.58, w * 0.75);
        }

        // 左下角主讲人
        const avR = 38 * s;
        drawAvatar(ctx, textX + avR, h * 0.78, avR, theme.accent);
        ctx.fillStyle = theme.text;
        ctx.font = `700 ${Math.round(30 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(`${profile.name}  ${profile.handle}`, textX + avR * 2 + 24 * s, h * 0.76);
        ctx.fillStyle = theme.subText;
        ctx.font = `500 ${Math.round(22 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(profile.title || '', textX + avR * 2 + 24 * s, h * 0.81);
        ctx.restore();
        return;
      }

      if (introTemplate === 'terminalCode') {
        // 片头模板3：极客终端窗口风
        const winW = w * 0.84;
        const winH = h * 0.74;
        const winX = (w - winW) / 2;
        const winY = (h - winH) / 2;
        const barH = 66 * s;

        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.5)';
        ctx.shadowBlur = 40 * s;
        ctx.fillStyle = theme.cardBg;
        ctx.beginPath();
        ctx.roundRect(winX, winY, winW, winH, 24 * s);
        ctx.fill();
        ctx.restore();

        ctx.save();
        ctx.strokeStyle = theme.border;
        ctx.lineWidth = 2.5 * s;
        ctx.beginPath();
        ctx.roundRect(winX, winY, winW, winH, 24 * s);
        ctx.stroke();

        // 顶部窗口三点
        const dotY = winY + barH / 2;
        ['#ef4444', '#f59e0b', '#22c55e'].forEach((c, idx) => {
          ctx.fillStyle = c;
          ctx.beginPath();
          ctx.arc(winX + (42 + idx * 32) * s, dotY, 10 * s, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.fillStyle = theme.subText;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `600 ${Math.round(22 * s)}px "Consolas", "Microsoft YaHei UI", monospace`;
        ctx.fillText(`${profile.handle || '@LouisFlow'} — ${introBadge}`, cx, dotY);

        ctx.strokeStyle = theme.border;
        ctx.beginPath();
        ctx.moveTo(winX, winY + barH);
        ctx.lineTo(winX + winW, winY + barH);
        ctx.stroke();

        // 终端正文
        const px = winX + 54 * s;
        ctx.textAlign = 'left';
        ctx.fillStyle = theme.accent;
        ctx.font = `700 ${Math.round(28 * s)}px "Consolas", monospace`;
        ctx.fillText(`$ start-episode --topic "${introBadge}"`, px, winY + barH + 86 * s, winW - 100 * s);

        ctx.fillStyle = theme.text;
        ctx.font = `800 ${Math.round((isPortrait ? 64 : 78) * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(introTitle || '视频主标题', px, winY + winH * 0.5, winW - 108 * s);

        ctx.fillStyle = theme.subText;
        ctx.font = `500 ${Math.round(32 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(`// ${introSub}`, px, winY + winH * 0.67, winW - 108 * s);

        // 底部状态行
        const avR = 28 * s;
        drawAvatar(ctx, px + avR, winY + winH - 58 * s, avR, theme.accent);
        ctx.fillStyle = theme.text;
        ctx.font = `600 ${Math.round(24 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(`${profile.name} · ${profile.title}`, px + avR * 2 + 18 * s, winY + winH - 58 * s, winW - 180 * s);
        ctx.restore();
        return;
      }

      if (introTemplate === 'splitCard' && !isPortrait) {
        // 片头模板4：左右双栏名片开场
        const padX = w * 0.08;
        const cardW = w * 0.3;
        const cardH = h * 0.62;
        const cardY = (h - cardH) / 2;

        ctx.save();
        ctx.fillStyle = theme.cardBg;
        ctx.strokeStyle = theme.border;
        ctx.lineWidth = 2.5 * s;
        ctx.beginPath();
        ctx.roundRect(padX, cardY, cardW, cardH, 28 * s);
        ctx.fill();
        ctx.stroke();

        const lcx = padX + cardW / 2;
        drawAvatar(ctx, lcx, cardY + cardH * 0.32, 86 * s, theme.accent);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = theme.text;
        ctx.font = `700 ${Math.round(40 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(profile.name || 'Louis', lcx, cardY + cardH * 0.6);
        ctx.fillStyle = theme.accent;
        ctx.font = `600 ${Math.round(26 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(profile.handle || '@LouisFlow', lcx, cardY + cardH * 0.71);
        ctx.fillStyle = theme.subText;
        ctx.font = `500 ${Math.round(22 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(profile.title || '', lcx, cardY + cardH * 0.83, cardW - 40 * s);

        // 右侧主标题区
        const rx = padX + cardW + 64 * s;
        const maxRW = w - rx - padX;
        ctx.textAlign = 'left';
        ctx.fillStyle = theme.accent;
        ctx.font = `700 ${Math.round(30 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(introBadge, rx, h * 0.32, maxRW);

        ctx.fillStyle = theme.text;
        ctx.font = `800 ${Math.round(80 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(introTitle || '视频主标题', rx, h * 0.48, maxRW);

        ctx.fillStyle = theme.subText;
        ctx.font = `500 ${Math.round(34 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(introSub, rx, h * 0.62, maxRW);
        ctx.restore();
        return;
      }

      // 片头模板1（默认）：居中大字经典
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (introBadge.trim()) {
        ctx.font = `700 ${Math.round(30 * s)}px "Microsoft YaHei UI", sans-serif`;
        const bw = ctx.measureText(introBadge).width + 54 * s;
        const bh = 56 * s;
        ctx.fillStyle = `${theme.accent}28`;
        ctx.strokeStyle = `${theme.accent}99`;
        ctx.lineWidth = 2 * s;
        ctx.beginPath();
        ctx.roundRect(cx - bw / 2, h * 0.24 - bh / 2, bw, bh, bh / 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = theme.accent;
        ctx.fillText(introBadge, cx, h * 0.24);
      }

      ctx.fillStyle = theme.text;
      ctx.font = `800 ${Math.round((isPortrait ? 78 : 88) * s)}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
      ctx.fillText(introTitle || '视频主标题', cx, h * 0.44, w * 0.86);

      if (introSub.trim()) {
        ctx.fillStyle = theme.subText;
        ctx.font = `500 ${Math.round((isPortrait ? 36 : 40) * s)}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
        ctx.fillText(introSub, cx, h * 0.56, w * 0.82);
      }

      const pillW = Math.min(w * 0.78, 620 * s);
      const pillH = 110 * s;
      const pillX = cx - pillW / 2;
      const pillY = h * 0.74 - pillH / 2;
      ctx.fillStyle = theme.cardBg;
      ctx.strokeStyle = theme.border;
      ctx.lineWidth = 2 * s;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, pillH / 2);
      ctx.fill();
      ctx.stroke();

      const avR = 38 * s;
      drawAvatar(ctx, pillX + 56 * s, pillY + pillH / 2, avR, theme.accent);

      ctx.textAlign = 'left';
      ctx.fillStyle = theme.text;
      ctx.font = `700 ${Math.round(32 * s)}px "Microsoft YaHei UI", sans-serif`;
      ctx.fillText(
        `${profile.name}${profile.handle ? `  ${profile.handle}` : ''}`,
        pillX + 114 * s,
        pillY + pillH * 0.37,
        pillW - 140 * s
      );
      ctx.fillStyle = theme.subText;
      ctx.font = `500 ${Math.round(23 * s)}px "Microsoft YaHei UI", sans-serif`;
      ctx.fillText(profile.title || '', pillX + 114 * s, pillY + pillH * 0.68, pillW - 140 * s);
      return;
    }

    // Outro 视频结尾（4套模板）
    const cx = w / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    if (outroTemplate === 'minimalCenter') {
      // 片尾模板2：极简居中聚焦
      drawAvatar(ctx, cx, h * 0.24, 78 * s, theme.accent);
      ctx.fillStyle = theme.text;
      ctx.font = `800 ${Math.round((isPortrait ? 66 : 76) * s)}px "Microsoft YaHei UI", sans-serif`;
      ctx.fillText(outroHeadline || '感谢观看', cx, h * 0.43, w * 0.86);
      ctx.fillStyle = theme.subText;
      ctx.font = `500 ${Math.round(34 * s)}px "Microsoft YaHei UI", sans-serif`;
      ctx.fillText(outroSub || '', cx, h * 0.54, w * 0.82);

      const qrImg = qrImgRef.current;
      if (qrImg && qrImg.naturalWidth > 0) {
        const qSize = 180 * s;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.roundRect(cx - qSize / 2 - 12 * s, h * 0.64, qSize + 24 * s, qSize + 24 * s, 16 * s);
        ctx.fill();
        ctx.drawImage(qrImg, cx - qSize / 2, h * 0.64 + 12 * s, qSize, qSize);
      } else {
        const bw = 340 * s;
        const bh = 74 * s;
        ctx.fillStyle = theme.accent;
        ctx.beginPath();
        ctx.roundRect(cx - bw / 2, h * 0.68, bw, bh, bh / 2);
        ctx.fill();
        ctx.fillStyle = theme.isLight ? '#ffffff' : '#09090b';
        ctx.font = `800 ${Math.round(30 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(`${profile.name} · ${profile.handle}`, cx, h * 0.68 + bh / 2, bw - 30 * s);
      }
      return;
    }

    if (outroTemplate === 'tripleAction') {
      // 片尾模板3：一键三连大图标互动屏
      ctx.fillStyle = theme.text;
      ctx.font = `800 ${Math.round((isPortrait ? 60 : 72) * s)}px "Microsoft YaHei UI", sans-serif`;
      ctx.fillText(outroHeadline || '感谢观看 · 一键三连', cx, h * 0.22, w * 0.86);
      ctx.fillStyle = theme.subText;
      ctx.font = `500 ${Math.round(30 * s)}px "Microsoft YaHei UI", sans-serif`;
      ctx.fillText(outroSub || '', cx, h * 0.31, w * 0.84);

      const badges = [
        { icon: '👍', label: bi('点赞支持', 'Like'), color: '#ef4444' },
        { icon: '★', label: bi('收藏备用', 'Save'), color: '#f59e0b' },
        { icon: '🔔', label: bi('关注订阅', 'Follow'), color: theme.accent },
      ];
      const spacing = isPortrait ? w * 0.28 : 260 * s;
      badges.forEach((b, idx) => {
        const bx = cx + (idx - 1) * spacing;
        const by = h * 0.54;
        const r = 74 * s;
        ctx.fillStyle = theme.cardBg;
        ctx.strokeStyle = b.color;
        ctx.lineWidth = 4 * s;
        ctx.beginPath();
        ctx.arc(bx, by, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = b.color;
        ctx.font = `700 ${Math.round(52 * s)}px "Segoe UI Emoji", "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(b.icon, bx, by + 2 * s);

        ctx.fillStyle = theme.text;
        ctx.font = `700 ${Math.round(28 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(b.label, bx, by + r + 38 * s);
      });

      // 底部账号栏
      drawAvatar(ctx, cx - 150 * s, h * 0.84, 34 * s, theme.accent);
      ctx.textAlign = 'left';
      ctx.fillStyle = theme.text;
      ctx.font = `700 ${Math.round(30 * s)}px "Microsoft YaHei UI", sans-serif`;
      ctx.fillText(`${profile.name}  ${profile.handle}`, cx - 102 * s, h * 0.84);
      return;
    }

    if (outroTemplate === 'checklistSummary') {
      // 片尾模板4：本期收获提示 + 扫码关注
      const boxW = w * 0.84;
      const boxH = h * 0.68;
      const bx = (w - boxW) / 2;
      const by = (h - boxH) / 2;

      ctx.fillStyle = theme.cardBg;
      ctx.strokeStyle = theme.border;
      ctx.lineWidth = 3 * s;
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, 28 * s);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'left';
      const lx = bx + 56 * s;
      ctx.fillStyle = theme.accent;
      ctx.font = `700 ${Math.round(28 * s)}px "Microsoft YaHei UI", sans-serif`;
      ctx.fillText(bi('SUMMARY · 感谢看到最后', 'SUMMARY · THANKS'), lx, by + 76 * s);

      ctx.fillStyle = theme.text;
      ctx.font = `800 ${Math.round((isPortrait ? 52 : 60) * s)}px "Microsoft YaHei UI", sans-serif`;
      ctx.fillText(outroHeadline, lx, by + 160 * s, boxW - 110 * s);

      ctx.fillStyle = theme.subText;
      ctx.font = `500 ${Math.round(30 * s)}px "Microsoft YaHei UI", sans-serif`;
      ctx.fillText(`✓  ${outroSub}`, lx, by + boxH * 0.48, boxW - 110 * s);
      ctx.fillText(`✓  ${outroNextLabel}`, lx, by + boxH * 0.60, boxW - 110 * s);
      ctx.fillText(
        `✓  ${bi('欢迎评论区交流，点赞关注不迷路', 'Comment below & subscribe for more')}`,
        lx,
        by + boxH * 0.72,
        boxW - 110 * s
      );

      const avR = 36 * s;
      drawAvatar(ctx, lx + avR, by + boxH - 72 * s, avR, theme.accent);
      ctx.fillStyle = theme.text;
      ctx.font = `700 ${Math.round(28 * s)}px "Microsoft YaHei UI", sans-serif`;
      ctx.fillText(`${profile.name} · ${profile.handle}`, lx + avR * 2 + 20 * s, by + boxH - 72 * s);
      return;
    }

    // 片尾模板1（默认）：双栏推荐位 + 博主关注/二维码卡片
    const avR = 64 * s;
    drawAvatar(ctx, cx, h * 0.18, avR, theme.accent);

    ctx.fillStyle = theme.text;
    ctx.font = `800 ${Math.round((isPortrait ? 62 : 68) * s)}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
    ctx.fillText(outroHeadline || '感谢观看', cx, h * 0.33, w * 0.86);

    ctx.fillStyle = theme.subText;
    ctx.font = `500 ${Math.round((isPortrait ? 30 : 34) * s)}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
    ctx.fillText(outroSub || '', cx, h * 0.42, w * 0.84);

    const rowY = h * 0.52;
    const boxH = h * 0.32;
    if (isPortrait) {
      const boxW = w * 0.78;
      const boxX = (w - boxW) / 2;
      ctx.fillStyle = theme.cardBg;
      ctx.strokeStyle = theme.border;
      ctx.lineWidth = 2.5 * s;
      ctx.beginPath();
      ctx.roundRect(boxX, rowY, boxW, boxH, 24 * s);
      ctx.fill();
      ctx.stroke();

      const qrImg = qrImgRef.current;
      if (qrImg && qrImg.naturalWidth > 0) {
        const qSize = Math.min(boxH * 0.66, 220 * s);
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.roundRect(cx - qSize / 2 - 12 * s, rowY + 26 * s, qSize + 24 * s, qSize + 24 * s, 14 * s);
        ctx.fill();
        ctx.drawImage(qrImg, cx - qSize / 2, rowY + 38 * s, qSize, qSize);
        ctx.fillStyle = theme.text;
        ctx.font = `600 ${Math.round(28 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(`${profile.name} · ${profile.handle}`, cx, rowY + boxH - 36 * s);
      } else {
        ctx.fillStyle = theme.accent;
        ctx.font = `700 ${Math.round(34 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(outroNextLabel, cx, rowY + boxH * 0.42, boxW - 40 * s);
        ctx.fillStyle = theme.subText;
        ctx.font = `500 ${Math.round(26 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(`${profile.name}  ${profile.handle}`, cx, rowY + boxH * 0.66);
      }
    } else {
      const gap = 44 * s;
      const leftW = w * 0.44;
      const rightW = w * 0.34;
      const startX = (w - (leftW + rightW + gap)) / 2;

      ctx.fillStyle = theme.cardBg;
      ctx.strokeStyle = theme.border;
      ctx.lineWidth = 2.5 * s;
      ctx.beginPath();
      ctx.roundRect(startX, rowY, leftW, boxH, 24 * s);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = `${theme.accent}25`;
      ctx.beginPath();
      ctx.arc(startX + leftW / 2, rowY + boxH * 0.42, 42 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = theme.accent;
      ctx.font = `700 ${Math.round(36 * s)}px "Microsoft YaHei UI", sans-serif`;
      ctx.fillText('▶', startX + leftW / 2 + 4 * s, rowY + boxH * 0.43);

      ctx.fillStyle = theme.text;
      ctx.font = `600 ${Math.round(28 * s)}px "Microsoft YaHei UI", sans-serif`;
      ctx.fillText(outroNextLabel, startX + leftW / 2, rowY + boxH * 0.76, leftW - 40 * s);

      const rx = startX + leftW + gap;
      ctx.fillStyle = theme.cardBg;
      ctx.strokeStyle = theme.border;
      ctx.beginPath();
      ctx.roundRect(rx, rowY, rightW, boxH, 24 * s);
      ctx.fill();
      ctx.stroke();

      const qrImg = qrImgRef.current;
      if (qrImg && qrImg.naturalWidth > 0) {
        const qSize = Math.min(boxH * 0.64, rightW * 0.56);
        const qx = rx + (rightW - qSize) / 2;
        const qy = rowY + 24 * s;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.roundRect(qx - 10 * s, qy - 10 * s, qSize + 20 * s, qSize + 20 * s, 12 * s);
        ctx.fill();
        ctx.drawImage(qrImg, qx, qy, qSize, qSize);
        ctx.fillStyle = theme.text;
        ctx.font = `600 ${Math.round(24 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(profile.handle || profile.name, rx + rightW / 2, rowY + boxH - 28 * s);
      } else {
        ctx.fillStyle = theme.text;
        ctx.font = `700 ${Math.round(36 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(profile.name || 'Louis', rx + rightW / 2, rowY + boxH * 0.32);
        ctx.fillStyle = theme.accent;
        ctx.font = `600 ${Math.round(26 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(profile.handle || '@LouisFlow', rx + rightW / 2, rowY + boxH * 0.52);
        ctx.fillStyle = '#ef4444';
        const bw = 200 * s;
        const bh = 54 * s;
        ctx.beginPath();
        ctx.roundRect(rx + (rightW - bw) / 2, rowY + boxH * 0.66, bw, bh, bh / 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = `700 ${Math.round(24 * s)}px "Microsoft YaHei UI", sans-serif`;
        ctx.fillText(bi('+ 关注订阅', '+ Subscribe'), rx + rightW / 2, rowY + boxH * 0.66 + bh / 2);
      }
    }
  };

  useEffect(() => {
    if (!open || !previewRef.current) return;
    renderWidgetCanvas(previewRef.current, false);
  }, [
    open,
    tab,
    themeId,
    introTemplate,
    lowerThirdTemplate,
    outroTemplate,
    profile,
    introBadge,
    introTitle,
    introSub,
    platform,
    subCta,
    subTip,
    outroHeadline,
    outroSub,
    outroNextLabel,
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

      if (tab === 'intro') {
        const asset = await backend.importImageDataUrl(dataUrl, `片头_${introTitle.slice(0, 12)}`);
        insertMainAssetAt(asset, 'start', introDurationSec * 1000, {
          type: 'dissolve',
          durationMs: 500,
          sfx: 'whoosh',
        });
        if (introAudio !== 'none') {
          try {
            const musicAsset = await backend.generateSfxAsset(introAudio);
            addSfxAtPlayhead(musicAsset, 0);
          } catch {
            // 配乐生成失败不阻断画面插入
          }
        }
        showToast(
          'success',
          bi(
            introAudio !== 'none'
              ? '已生成片头开场卡并自动配好开场音乐！'
              : '已生成片头开场卡并插入视频开头',
            'Intro card & audio inserted at start'
          )
        );
      } else if (tab === 'outro') {
        const outroStartMs = useProjectStore.getState().getTotalDurationMs();
        const asset = await backend.importImageDataUrl(dataUrl, `片尾_${profile.name || '关注引导'}`);
        insertMainAssetAt(asset, 'end', outroDurationSec * 1000, {
          type: 'fade',
          durationMs: 600,
        });
        if (outroAudio !== 'none') {
          try {
            const musicAsset = await backend.generateSfxAsset(outroAudio);
            addSfxAtPlayhead(musicAsset, outroStartMs);
          } catch {
            // ignore
          }
        }
        showToast(
          'success',
          bi(
            outroAudio !== 'none'
              ? '已生成片尾引导卡并自动对齐片尾配乐！'
              : '已生成片尾关注引导卡并追加到视频结尾',
            'Outro card & audio appended at end'
          )
        );
      } else {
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
        if (withPopSfx) {
          try {
            const sfxAsset = await backend.generateSfxAsset(tab === 'subscribe' ? 'ding' : 'pop');
            addSfxAtPlayhead(sfxAsset);
          } catch {
            // ignore
          }
        }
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

  const isOverlayTab = tab === 'lowerThird' || tab === 'subscribe';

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
              {bi('视频包装组件库（片头 · 弹出名片 · 关注订阅 · 片尾 · 内置配乐）', 'Creator Widgets & Stingers')}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-[#27272c]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 4 大组件类型 Tab */}
        <div className="px-5 pt-3 pb-2 border-b border-[#24242a] grid grid-cols-4 gap-2 shrink-0 bg-[#141417]">
          {(
            [
              { key: 'intro', zh: '视频开头 (4模板)', en: 'Intro (4)', icon: Clapperboard },
              { key: 'lowerThird', zh: '个人信息条 (3模板)', en: 'Lower-Third (3)', icon: UserSquare2 },
              { key: 'subscribe', zh: '关注/订阅 (4平台)', en: 'Follow / Sub (4)', icon: BellRing },
              { key: 'outro', zh: '视频结尾 (4模板)', en: 'Outro (4)', icon: Flag },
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
                  {isOverlayTab
                    ? bi('透明叠加组件实时预览（棋盘格为透明底）', 'Transparent Overlay Preview')
                    : bi('全屏画面实时预览', 'Full-Screen Preview')}
                </span>
                <span className="tabular-nums text-zinc-500">
                  {isOverlayTab ? 'PNG Alpha' : `${project.meta.width}×${project.meta.height}`}
                </span>
              </div>
              <div
                className="rounded-lg border border-[#2c2c34] p-3 flex items-center justify-center min-h-[220px] overflow-hidden"
                style={
                  isOverlayTab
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

          {/* 右侧：模板选择 + 专属参数 + 配套配乐 */}
          <div className="space-y-3 text-xs">
            {tab === 'intro' && (
              <>
                <div className="space-y-1.5">
                  <label className="text-[11px] text-zinc-400 block">{bi('片头排版模板', 'Intro Layout Template')}</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { k: 'centerHero', zh: '居中大字经典', en: 'Center Hero' },
                        { k: 'editorialLeft', zh: '杂志左对齐', en: 'Editorial Left' },
                        { k: 'terminalCode', zh: '极客终端窗口', en: 'Geek Terminal' },
                        { k: 'splitCard', zh: '双栏名片开场', en: 'Split Profile' },
                      ] as const
                    ).map((tpl) => (
                      <button
                        key={tpl.k}
                        onClick={() => setIntroTemplate(tpl.k)}
                        className={`py-1.5 px-2 rounded border text-[11px] transition ${
                          introTemplate === tpl.k
                            ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-semibold'
                            : 'bg-[#141417] border-[#2c2c34] text-zinc-300 hover:border-zinc-500'
                        }`}
                      >
                        {bi(tpl.zh, tpl.en)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">{bi('系列 / 集数徽章', 'Episode Badge')}</label>
                  <input
                    value={introBadge}
                    onChange={(e) => setIntroBadge(e.target.value)}
                    className="w-full bg-[#121215] border border-[#2c2c34] rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">{bi('片头主标题', 'Intro Title')}</label>
                  <input
                    value={introTitle}
                    onChange={(e) => setIntroTitle(e.target.value)}
                    className="w-full bg-[#121215] border border-[#2c2c34] rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">{bi('片头副标题', 'Intro Subtitle')}</label>
                  <input
                    value={introSub}
                    onChange={(e) => setIntroSub(e.target.value)}
                    className="w-full bg-[#121215] border border-[#2c2c34] rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
                  />
                </div>

                {/* 内置片头配乐 + 试听 */}
                <div className="p-2.5 rounded-lg bg-[#131316] border border-[#26262e] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-zinc-200 flex items-center gap-1.5">
                      <Volume2 className="w-3.5 h-3.5 text-amber-400" />
                      <span>{bi('片头配套音乐（内置无版权）', 'Intro Music Stinger')}</span>
                    </span>
                    {introAudio !== 'none' && (
                      <button
                        disabled={previewingAudio}
                        onClick={() => handlePreviewMusic(introAudio)}
                        className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-[10px] text-amber-200 flex items-center gap-1 transition disabled:opacity-50"
                      >
                        <Play className="w-2.5 h-2.5" />
                        <span>{previewingAudio ? bi('播放中...', 'Playing...') : bi('试听', 'Preview')}</span>
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { v: 'none', zh: '无配乐', en: 'None' },
                        { v: 'intro_tech', zh: '科技开场', en: 'Tech' },
                        { v: 'intro_warm', zh: '温暖知识', en: 'Warm' },
                        { v: 'intro_cinematic', zh: '震撼重音', en: 'Cinematic' },
                        { v: 'intro_minimal', zh: '极简铃音', en: 'Minimal' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.v}
                        onClick={() => setIntroAudio(opt.v)}
                        className={`py-1 rounded border text-[10px] transition ${
                          introAudio === opt.v
                            ? 'bg-amber-400 border-amber-400 text-[#09090b] font-semibold'
                            : 'bg-[#1a1a1f] border-[#2c2c34] text-zinc-300 hover:border-zinc-500'
                        }`}
                      >
                        {bi(opt.zh, opt.en)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>{bi('片头停留时长', 'Intro Duration')}</span>
                    <span className="tabular-nums text-zinc-200">{introDurationSec.toFixed(1)}s</span>
                  </div>
                  <input
                    type="range"
                    min={1.5}
                    max={8}
                    step={0.5}
                    value={introDurationSec}
                    onChange={(e) => setIntroDurationSec(Number(e.target.value))}
                    className="w-full"
                  />
                </div>
              </>
            )}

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

            {isOverlayTab && (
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

                <label className="flex items-center justify-between gap-2 p-2 rounded-lg bg-[#131316] border border-[#26262e] cursor-pointer">
                  <span className="flex items-center gap-1.5 text-[11px] text-zinc-200">
                    <Volume2 className="w-3.5 h-3.5 text-amber-400" />
                    <span>{bi('同时在指针处叠加清脆弹出提示音', 'Also drop pop/ding SFX at playhead')}</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={withPopSfx}
                    onChange={(e) => setWithPopSfx(e.target.checked)}
                    className="accent-zinc-100"
                  />
                </label>
              </>
            )}

            {tab === 'outro' && (
              <>
                <div className="space-y-1.5">
                  <label className="text-[11px] text-zinc-400 block">{bi('片尾排版模板', 'Outro Layout Template')}</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { k: 'dualCard', zh: '双栏推荐 + 扫码', en: 'Dual Card + QR' },
                        { k: 'minimalCenter', zh: '极简居中聚焦', en: 'Minimal Center' },
                        { k: 'tripleAction', zh: '一键三连大图标', en: 'Triple Action' },
                        { k: 'checklistSummary', zh: '本期收获 + 关注', en: 'Summary Card' },
                      ] as const
                    ).map((tpl) => (
                      <button
                        key={tpl.k}
                        onClick={() => setOutroTemplate(tpl.k)}
                        className={`py-1.5 px-2 rounded border text-[11px] transition ${
                          outroTemplate === tpl.k
                            ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-semibold'
                            : 'bg-[#141417] border-[#2c2c34] text-zinc-300 hover:border-zinc-500'
                        }`}
                      >
                        {bi(tpl.zh, tpl.en)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">{bi('片尾主标语', 'Outro Headline')}</label>
                  <input
                    value={outroHeadline}
                    onChange={(e) => setOutroHeadline(e.target.value)}
                    className="w-full bg-[#121215] border border-[#2c2c34] rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">{bi('片尾副文案', 'Outro Subtitle')}</label>
                  <input
                    value={outroSub}
                    onChange={(e) => setOutroSub(e.target.value)}
                    className="w-full bg-[#121215] border border-[#2c2c34] rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">{bi('推荐位 / 提示文案', 'Next Video Label')}</label>
                  <input
                    value={outroNextLabel}
                    onChange={(e) => setOutroNextLabel(e.target.value)}
                    className="w-full bg-[#121215] border border-[#2c2c34] rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
                  />
                </div>

                {/* 内置片尾配乐 + 试听 */}
                <div className="p-2.5 rounded-lg bg-[#131316] border border-[#26262e] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-zinc-200 flex items-center gap-1.5">
                      <Volume2 className="w-3.5 h-3.5 text-amber-400" />
                      <span>{bi('片尾配套音乐（自动对齐片尾）', 'Outro Music Stinger')}</span>
                    </span>
                    {outroAudio !== 'none' && (
                      <button
                        disabled={previewingAudio}
                        onClick={() => handlePreviewMusic(outroAudio)}
                        className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-[10px] text-amber-200 flex items-center gap-1 transition disabled:opacity-50"
                      >
                        <Play className="w-2.5 h-2.5" />
                        <span>{previewingAudio ? bi('播放中...', 'Playing...') : bi('试听', 'Preview')}</span>
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { v: 'none', zh: '无配乐', en: 'None' },
                        { v: 'outro_resolve', zh: '舒缓收尾', en: 'Resolve' },
                        { v: 'outro_upbeat', zh: '轻快引导', en: 'Upbeat' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.v}
                        onClick={() => setOutroAudio(opt.v)}
                        className={`py-1 rounded border text-[10px] transition ${
                          outroAudio === opt.v
                            ? 'bg-amber-400 border-amber-400 text-[#09090b] font-semibold'
                            : 'bg-[#1a1a1f] border-[#2c2c34] text-zinc-300 hover:border-zinc-500'
                        }`}
                      >
                        {bi(opt.zh, opt.en)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between p-2 rounded-lg bg-[#131316] border border-[#26262e]">
                  <span className="text-[11px] text-zinc-300">
                    {bi('片尾公众号 / 视频号二维码（选填）', 'QR Code (Optional)')}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <label className="px-2 py-1 rounded bg-[#222228] hover:bg-[#2c2c34] border border-[#34343e] text-[10px] text-zinc-200 flex items-center gap-1 cursor-pointer">
                      <ImagePlus className="w-3 h-3" />
                      <span>{profile.qrDataUrl ? bi('更换二维码', 'Replace QR') : bi('上传二维码', 'Upload QR')}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => handleUploadImage(e, 'qrDataUrl')}
                      />
                    </label>
                    {profile.qrDataUrl && (
                      <button
                        onClick={() => setProfile((p) => ({ ...p, qrDataUrl: '' }))}
                        className="p-1 rounded text-zinc-500 hover:text-rose-400"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>{bi('片尾停留时长', 'Outro Duration')}</span>
                    <span className="tabular-nums text-zinc-200">{outroDurationSec.toFixed(1)}s</span>
                  </div>
                  <input
                    type="range"
                    min={2}
                    max={10}
                    step={0.5}
                    value={outroDurationSec}
                    onChange={(e) => setOutroDurationSec(Number(e.target.value))}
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
            {isOverlayTab
              ? bi('插入到当前播放指针所在的覆盖轨，画布支持直接拖拽与缩放', 'Inserts at playhead on Overlay track')
              : tab === 'intro'
                ? bi('插入主轨道开头，并同步在 0s 位置铺好所选片头配乐', 'Prepends to Main track & adds intro music at 0s')
                : bi('追加主轨道末尾，并自动对齐片尾起始时间铺好配乐', 'Appends to end of Main track & syncs outro music')}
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
                {tab === 'intro'
                  ? bi('插入片头与配乐', 'Insert Intro & Audio')
                  : tab === 'outro'
                    ? bi('追加片尾与配乐', 'Append Outro & Audio')
                    : bi('在当前指针处弹出', 'Pop Up at Playhead')}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
