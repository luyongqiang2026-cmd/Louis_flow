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
  cursorSize: 1.0,
  cursorSmoothing: 0.32,
  clickRipple: false,
  clickSfx: false,
  clickSfxVariant: 'crisp',
  clickSfxVolume: 0.7,
  keySfx: false,
  keySfxVariant: 'laptop',
  keySfxVolume: 0.55,
  zoomSfx: false,
  zoomSfxVariant: 'whoosh',
  zoomSfxVolume: 0.45,
  depthOfField: 0,
  motionBlur: false,
  tiltX: 0,
  tiltY: 0,
  tiltZ: 0,
  perspectiveDepth: 1200,
  screen3dPreset: 'none',
  cursorTrail: false,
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

export interface Screen3dPresetItem {
  id: NonNullable<CanvasStyleConfig['screen3dPreset']>;
  zh: string;
  en: string;
  tiltX: number;
  tiltY: number;
  tiltZ: number;
  perspectiveDepth: number;
}

export const SCREEN_3D_PRESETS: Screen3dPresetItem[] = [
  { id: 'none', zh: '平直', en: 'Flat', tiltX: 0, tiltY: 0, tiltZ: 0, perspectiveDepth: 1200 },
  { id: 'leftFloat', zh: '左倾', en: 'Left', tiltX: 8, tiltY: 3, tiltZ: -1.5, perspectiveDepth: 1150 },
  { id: 'rightFloat', zh: '右倾', en: 'Right', tiltX: -8, tiltY: 3, tiltZ: 1.5, perspectiveDepth: 1150 },
  { id: 'topShowcase', zh: '俯视', en: 'Top', tiltX: 0, tiltY: 9, tiltZ: 0, perspectiveDepth: 1000 },
  { id: 'cinema', zh: '影院', en: 'Cinema', tiltX: 10, tiltY: -4, tiltZ: -2, perspectiveDepth: 920 },
  { id: 'breath', zh: '呼吸', en: 'Breath', tiltX: 5, tiltY: 3, tiltZ: 0, perspectiveDepth: 1200 },
];

export function resolveCanvasStyle(style?: CanvasStyleConfig | null): CanvasStyleConfig {
  if (!style) return DEFAULT_CANVAS_STYLE;
  return {
    ...DEFAULT_CANVAS_STYLE,
    ...style,
    padding: Math.max(0, Math.min(0.16, style.padding ?? 0)),
    cornerRadius: Math.max(0, Math.min(48, Math.round(style.cornerRadius ?? 0))),
    shadowOpacity: Math.max(0, Math.min(1, style.shadowOpacity ?? 0.45)),
    cursorSize: Math.max(0.7, Math.min(2.2, style.cursorSize ?? 1.0)),
    cursorSmoothing: Math.max(0.08, Math.min(0.85, style.cursorSmoothing ?? 0.32)),
    clickSfxVariant: style.clickSfxVariant ?? 'crisp',
    clickSfxVolume: Math.max(0, Math.min(1, style.clickSfxVolume ?? 0.7)),
    keySfxVariant: style.keySfxVariant ?? 'laptop',
    keySfxVolume: Math.max(0, Math.min(1, style.keySfxVolume ?? 0.55)),
    zoomSfx: Boolean(style.zoomSfx),
    zoomSfxVariant: style.zoomSfxVariant ?? 'whoosh',
    zoomSfxVolume: Math.max(0, Math.min(1, style.zoomSfxVolume ?? 0.45)),
    depthOfField: Math.max(0, Math.min(1, style.depthOfField ?? 0)),
    tiltX: Math.max(-12, Math.min(12, style.tiltX ?? 0)),
    tiltY: Math.max(-12, Math.min(12, style.tiltY ?? 0)),
    tiltZ: Math.max(-15, Math.min(15, style.tiltZ ?? 0)),
    perspectiveDepth: Math.max(600, Math.min(2000, style.perspectiveDepth ?? 1200)),
    screen3dPreset: style.screen3dPreset ?? 'none',
    motionBlur: Boolean(style.motionBlur),
  };
}

/**
 * 录屏导入默认画布包装预设
 * 采用「极简暗夜」渐变壁纸 + 6% 留白圆角阴影 + 高亮光标（1.15x）+ 点击波纹：
 * 相比纯净原画，深色背景更衬文字与终端内容，高亮光标与点击波纹让演示重点一目了然；
 * 用户仍可在右侧「画布包装与光标效果」面板一键切换其他预设或点击「重置」还原纯净原画。
 */
export const DEFAULT_RECORD_CANVAS_STYLE: CanvasStyleConfig = resolveCanvasStyle({
  ...CANVAS_SCENE_PRESETS.find((p) => p.id === 'midnight')!.style,
  cursorSize: 1.15,
});

export interface CustomScenePreset {
  id: string;
  name: string;
  style: CanvasStyleConfig;
  createdAt: string;
}

const CUSTOM_SCENE_PRESETS_KEY = 'louisflow.customScenePresets.v1';
const DEFAULT_RECORD_PRESET_KEY = 'louisflow.defaultRecordScenePreset.v1';

export function loadCustomScenePresets(): CustomScenePreset[] {
  try {
    const raw = localStorage.getItem(CUSTOM_SCENE_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is CustomScenePreset => Boolean(item && item.id && item.name && item.style))
      .map((item) => ({ ...item, style: resolveCanvasStyle(item.style) }));
  } catch {
    return [];
  }
}

export function saveCustomScenePreset(name: string, style: CanvasStyleConfig): CustomScenePreset[] {
  const trimmed = name.trim().slice(0, 32) || '自定义预设';
  const next: CustomScenePreset = {
    id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: trimmed,
    style: resolveCanvasStyle(style),
    createdAt: new Date().toISOString(),
  };
  const list = [next, ...loadCustomScenePresets()].slice(0, 20);
  try {
    localStorage.setItem(CUSTOM_SCENE_PRESETS_KEY, JSON.stringify(list));
  } catch {
    // 忽略 storage 限制
  }
  return list;
}

export function deleteCustomScenePreset(id: string): CustomScenePreset[] {
  const list = loadCustomScenePresets().filter((item) => item.id !== id);
  try {
    localStorage.setItem(CUSTOM_SCENE_PRESETS_KEY, JSON.stringify(list));
    if (getDefaultRecordPresetId() === id) {
      setDefaultRecordPresetId(null);
    }
  } catch {
    // 忽略 storage 限制
  }
  return list;
}

export function getDefaultRecordPresetId(): string | null {
  try {
    return localStorage.getItem(DEFAULT_RECORD_PRESET_KEY) || null;
  } catch {
    return null;
  }
}

export function setDefaultRecordPresetId(id: string | null): void {
  try {
    if (!id) {
      localStorage.removeItem(DEFAULT_RECORD_PRESET_KEY);
    } else {
      localStorage.setItem(DEFAULT_RECORD_PRESET_KEY, id);
    }
  } catch {
    // 忽略 storage 限制
  }
}

export function resolveScenePresetStyleById(id: string | null): CanvasStyleConfig | null {
  if (!id) return null;
  const builtin = CANVAS_SCENE_PRESETS.find((p) => p.id === id);
  if (builtin) return resolveCanvasStyle(builtin.style);
  const custom = loadCustomScenePresets().find((p) => p.id === id);
  if (custom) return resolveCanvasStyle(custom.style);
  return null;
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

/**
 * 计算圆形讲师头像画中画的默认落位与尺寸参数（与画布内框对齐）
 * 头像直径取画布宽 13%，置于主画面内框右下角内侧并留出约 1.8% 边距，
 * 确保开启画布留白/样机框后头像既不压住圆角边框，也不漂浮在外侧壁纸背景上。
 */
export function getSpeakerCircleOverlaySpec(
  cw: number,
  ch: number,
  canvasStyle?: CanvasStyleConfig | null
): {
  x: number;
  y: number;
  scale: number;
  borderWidth: number;
  borderColor: string;
} {
  const rect = computeCanvasFrameRect(cw, ch, resolveCanvasStyle(canvasStyle));
  const scale = 0.13;
  const radiusPx = (cw * scale) / 2;
  const marginPx = Math.round(cw * 0.018);
  const cx = rect.innerX + rect.innerW - radiusPx - marginPx;
  const cy = rect.innerY + rect.innerH - radiusPx - marginPx;
  return {
    x: Number((cx / Math.max(1, cw)).toFixed(4)),
    y: Number((cy / Math.max(1, ch)).toFixed(4)),
    scale,
    borderWidth: 3,
    borderColor: '#ffffff',
  };
}
