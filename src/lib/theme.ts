import { create } from 'zustand';

/**
 * LouisFlow 多主题显示状态管理模块
 * 支持三套视觉主题一键切换并持久化至 localStorage：
 * - light：清爽浅色（默认，画布舞台保持深色以保证视频校色准确）
 * - slate：柔和石板灰（低对比护眼深蓝灰，告别纯黑压抑感）
 * - dark：专业深炭灰（经典中性炭黑非编风格）
 *
 * @author luyongqiang
 * @date 2026-12-26
 */

export type ThemeId = 'light' | 'slate' | 'dark';

export interface ThemeOption {
  id: ThemeId;
  nameZh: string;
  nameEn: string;
  shortZh: string;
  shortEn: string;
  descZh: string;
  descEn: string;
  /** 三色预览圆点：[面板色, 背景色, 舞台/强调色] */
  swatches: [string, string, string];
}

export const THEME_OPTIONS: ThemeOption[] = [
  {
    id: 'light',
    nameZh: '清爽浅色',
    nameEn: 'Light Studio',
    shortZh: '浅色',
    shortEn: 'Light',
    descZh: '明亮通透，柔和浅灰工作区与清晰画面',
    descEn: 'Bright UI with soft light preview stage',
    swatches: ['#ffffff', '#eef1f6', '#e4e9f2'],
  },
  {
    id: 'slate',
    nameZh: '柔和石板灰',
    nameEn: 'Soft Slate',
    shortZh: '石板灰',
    shortEn: 'Slate',
    descZh: '温润蓝灰层次，夜间久看更护眼',
    descEn: 'Balanced blue-gray for comfort',
    swatches: ['#1e2433', '#171c26', '#3b82f6'],
  },
  {
    id: 'dark',
    nameZh: '专业深炭灰',
    nameEn: 'Pro Charcoal',
    shortZh: '深炭灰',
    shortEn: 'Dark',
    descZh: '经典中性炭黑非编调色工作环境',
    descEn: 'Classic neutral charcoal NLE look',
    swatches: ['#161618', '#111113', '#09090b'],
  },
];

const STORAGE_KEY = 'louisflow_theme';

/** 校验并归一化主题 ID */
function isValidTheme(value: unknown): value is ThemeId {
  return value === 'light' || value === 'slate' || value === 'dark';
}

/** 从 localStorage 读取初始主题，缺省使用清爽浅色 */
function loadInitialTheme(): ThemeId {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (isValidTheme(saved)) return saved;
  } catch {
    // 受限环境下忽略读取异常，回退默认浅色主题
  }
  return 'light';
}

/**
 * 将主题属性实时应用至 HTML 根元素
 *
 * @param theme 目标主题标识
 */
export function applyThemeToDom(theme: ThemeId): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme === 'light' ? 'light' : 'dark';
  root.classList.toggle('dark', theme !== 'light');
}

// 模块初始化阶段立即同步 DOM，防止组件挂载前闪烁
const initialTheme = loadInitialTheme();
applyThemeToDom(initialTheme);

interface ThemeState {
  theme: ThemeId;
  setTheme: (theme: ThemeId) => void;
  cycleTheme: () => void;
}

export const useThemeStore = create<ThemeState>((set, get) => ({
  theme: initialTheme,
  setTheme: (theme) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // 忽略 localStorage 写入异常
    }
    applyThemeToDom(theme);
    set({ theme });
  },
  cycleTheme: () => {
    const current = get().theme;
    const idx = THEME_OPTIONS.findIndex((o) => o.id === current);
    const next = THEME_OPTIONS[(idx + 1) % THEME_OPTIONS.length].id;
    get().setTheme(next);
  },
}));

/** 在 React 组件中获取与切换当前显示主题的 Hook */
export function useTheme() {
  const theme = useThemeStore((s) => s.theme);
  const setTheme = useThemeStore((s) => s.setTheme);
  const cycleTheme = useThemeStore((s) => s.cycleTheme);
  const currentOption = THEME_OPTIONS.find((o) => o.id === theme) ?? THEME_OPTIONS[0];
  return { theme, currentOption, options: THEME_OPTIONS, setTheme, cycleTheme };
}
