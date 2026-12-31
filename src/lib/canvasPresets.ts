import type { CanvasStyleConfig } from '../types/project';

/**
 * 画布包装场景预设与几何布局计算（前后端共用相同数学口径，确保预览与 FFmpeg 导出一致）
 */

export const DEFAULT_CANVAS_STYLE: CanvasStyleConfig = {
  backgroundType: 'none',
  backgroundStart: '#0f172a',
  backgroundEnd: '#1e1b4b',
  backgroundAngle: 135,
  wallpaperPath: null,
  padding: 0,
  cornerRadius: 0,
  shadow: false,
  shadowOpacity: 0.45,
  frameStyle: 'none',
  frameTitle: null,
  cursorStyle: 'hidden',
  clickRipple: false,
  motionBlur: false,
  tiltX: 0,
  tiltY: 0,
};

export interface CanvasScenePreset {
  id: string;
  zh: string;
  en: string;
  swatch: string;
  style: CanvasStyleConfig;
}

export const CANVAS_SCENE_PRESETS: CanvasScenePreset[] = [
  {
    id: 'clean',
    zh: '纯净原画',
    en: 'Clean',
    swatch: '#111318',
    style: { ...DEFAULT_CANVAS_STYLE },
  },
  {
    id: 'midnight',
    zh: '极简暗夜',
    en: 'Midnight',
    swatch: 'linear-gradient(135deg,#0f172a,#312e81)',
    style: {
      backgroundType: 'gradient',
      backgroundStart: '#0f172a',
      backgroundEnd: '#312e81',
      backgroundAngle: 135,
      padding: 0.06,
      cornerRadius: 20,
      shadow: true,
      shadowOpacity: 0.5,
      frameStyle: 'none',
      frameTitle: null,
      cursorStyle: 'highlight',
      clickRipple: true,
    },
  },
  {
    id: 'warm',
    zh: '暖光演示',
    en: 'Sunset',
    swatch: 'linear-gradient(135deg,#f59e0b,#be123c)',
    style: {
      backgroundType: 'gradient',
      backgroundStart: '#f59e0b',
      backgroundEnd: '#be123c',
      backgroundAngle: 135,
      padding: 0.065,
      cornerRadius: 22,
      shadow: true,
      shadowOpacity: 0.42,
      frameStyle: 'none',
      frameTitle: null,
      cursorStyle: 'highlight',
      clickRipple: true,
    },
  },
  {
    id: 'ocean',
    zh: '深海青蓝',
    en: 'Ocean',
    swatch: 'linear-gradient(135deg,#06b6d4,#1d4ed8)',
    style: {
      backgroundType: 'gradient',
      backgroundStart: '#06b6d4',
      backgroundEnd: '#1d4ed8',
      backgroundAngle: 135,
      padding: 0.06,
      cornerRadius: 20,
      shadow: true,
      shadowOpacity: 0.48,
      frameStyle: 'none',
      frameTitle: null,
      cursorStyle: 'highlight',
      clickRipple: true,
    },
  },
  {
    id: 'macos',
    zh: 'macOS 窗口',
    en: 'macOS Frame',
    swatch: 'linear-gradient(135deg,#1e293b,#475569)',
    style: {
      backgroundType: 'gradient',
      backgroundStart: '#1e293b',
      backgroundEnd: '#475569',
      backgroundAngle: 135,
      padding: 0.06,
      cornerRadius: 18,
      shadow: true,
      shadowOpacity: 0.55,
      frameStyle: 'macos',
      frameTitle: '',
      cursorStyle: 'highlight',
      clickRipple: true,
    },
  },
  {
    id: 'browser',
    zh: '浏览器样机',
    en: 'Browser Frame',
    swatch: 'linear-gradient(135deg,#3b0764,#0f172a)',
    style: {
      backgroundType: 'gradient',
      backgroundStart: '#3b0764',
      backgroundEnd: '#0f172a',
      backgroundAngle: 135,
      padding: 0.06,
      cornerRadius: 18,
      shadow: true,
      shadowOpacity: 0.55,
      frameStyle: 'browser',
      frameTitle: '',
      cursorStyle: 'highlight',
      clickRipple: true,
    },
  },
  {
    id: 'aurora',
    zh: '极光壁纸',
    en: 'Aurora',
    swatch:
      'radial-gradient(circle at 22% 28%, rgba(56,189,248,0.65), transparent 55%), radial-gradient(circle at 78% 72%, rgba(192,132,252,0.65), transparent 55%), linear-gradient(135deg,#0f172a,#1e1b4b)',
    style: {
      backgroundType: 'wallpaper',
      backgroundStart: '#0f172a',
      backgroundEnd: '#4f46e5',
      backgroundAngle: 135,
      wallpaperPath: null,
      padding: 0.065,
      cornerRadius: 20,
      shadow: true,
      shadowOpacity: 0.52,
      frameStyle: 'macos',
      frameTitle: '',
      cursorStyle: 'highlight',
      clickRipple: true,
    },
  },
];

export function resolveCanvasStyle(style?: CanvasStyleConfig | null): CanvasStyleConfig {
  if (!style) return DEFAULT_CANVAS_STYLE;
  return {
    ...DEFAULT_CANVAS_STYLE,
    ...style,
    padding: Math.max(0, Math.min(0.16, style.padding ?? 0)),
    cornerRadius: Math.max(0, Math.min(48, Math.round(style.cornerRadius ?? 0))),
    shadowOpacity: Math.max(0, Math.min(1, style.shadowOpacity ?? 0.45)),
    tiltX: Math.max(-12, Math.min(12, style.tiltX ?? 0)),
    tiltY: Math.max(-12, Math.min(12, style.tiltY ?? 0)),
    motionBlur: Boolean(style.motionBlur),
  };
}

export function hasCanvasFraming(style?: CanvasStyleConfig | null): boolean {
  if (!style) return false;
  return (
    style.backgroundType !== 'none' ||
    style.padding > 0.002 ||
    style.cornerRadius > 0 ||
    style.shadow ||
    style.frameStyle !== 'none'
  );
}

export interface CanvasFrameRect {
  /** 外框左上角与尺寸（含样机标题栏） */
  outerX: number;
  outerY: number;
  outerW: number;
  outerH: number;
  /** 主画面内容区域左上角与尺寸 */
  innerX: number;
  innerY: number;
  innerW: number;
  innerH: number;
  /** 样机顶栏高度（frameStyle == 'none' 时为 0） */
  chromeH: number;
  /** 实际缩放后的圆角像素 */
  radius: number;
}

/**
 * 计算与 Rust `render_engine.rs` 完全一致的画布内容框与样机顶栏几何参数（均对齐为偶数像素）
 */
export function computeCanvasFrameRect(
  cw: number,
  ch: number,
  rawStyle: CanvasStyleConfig
): CanvasFrameRect {
  const style = resolveCanvasStyle(rawStyle);
  const padX = Math.round(cw * style.padding);
  const padY = Math.round(ch * style.padding);
  const chromeH =
    style.frameStyle === 'macos'
      ? Math.max(24, Math.round((44 * ch) / 1080)) & ~1
      : style.frameStyle === 'browser'
        ? Math.max(28, Math.round((56 * ch) / 1080)) & ~1
        : 0;

  const availW = Math.max(64, cw - padX * 2) & ~1;
  const availH = Math.max(64, ch - padY * 2 - chromeH) & ~1;
  const srcRatio = cw / Math.max(1, ch);

  let innerW = availW;
  let innerH = Math.round(availW / srcRatio) & ~1;
  if (innerH > availH) {
    innerH = availH;
    innerW = Math.round(availH * srcRatio) & ~1;
  }
  innerW = Math.max(64, innerW & ~1);
  innerH = Math.max(64, innerH & ~1);

  const outerW = innerW;
  const outerH = innerH + chromeH;
  const outerX = Math.floor((cw - outerW) / 2);
  const outerY = Math.floor((ch - outerH) / 2);
  const radius = Math.round((style.cornerRadius * cw) / 1920);

  return {
    outerX,
    outerY,
    outerW,
    outerH,
    innerX: outerX,
    innerY: outerY + chromeH,
    innerW,
    innerH,
    chromeH,
    radius,
  };
}
