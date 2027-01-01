import { create } from 'zustand';

import type { MotionPreset, TransitionType } from '../types/project';

/**
 * LouisFlow 轻量级中英文国际化（i18n）状态管理
 * 持久化至 localStorage，支持顶部工具栏一键切换中/英文并实时刷新全部界面。
 *
 * @author luyongqiang
 * @date 2026-12-20
 */

export type Locale = 'zh' | 'en';

const STORAGE_KEY = 'louisflow_locale';

function loadInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'zh';
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    // 忽略受限环境下的 localStorage 读取失败
  }
  return 'zh';
}

interface I18nState {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
}

export const useI18nStore = create<I18nState>((set, get) => ({
  locale: loadInitialLocale(),
  setLocale: (locale) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, locale);
      document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    } catch {
      // 忽略写入异常
    }
    set({ locale });
  },
  toggleLocale: () => {
    const next: Locale = get().locale === 'zh' ? 'en' : 'zh';
    get().setLocale(next);
  },
}));

/** 在 React 组件中使用的中英文切换 Hook */
export function useI18n() {
  const locale = useI18nStore((s) => s.locale);
  const setLocale = useI18nStore((s) => s.setLocale);
  const toggleLocale = useI18nStore((s) => s.toggleLocale);
  const bi = (zh: string, en: string) => (locale === 'zh' ? zh : en);
  return { locale, isEn: locale === 'en', setLocale, toggleLocale, bi };
}

/** 非 React 组件（如 store / 工具函数）中读取当前语言文案 */
export function biText(zh: string, en: string): string {
  return useI18nStore.getState().locale === 'zh' ? zh : en;
}

/** 转场类型多语言名称 */
export const TRANSITION_LABELS_I18N: Record<Locale, Record<TransitionType, string>> = {
  zh: {
    none: '无转场',
    fade: '黑场淡入淡出',
    dissolve: '叠化溶解',
    wipeLeft: '向左擦除',
    wipeRight: '向右擦除',
    slideLeft: '向左推移',
    slideRight: '向右推移',
    slideUp: '向上翻页',
    slideDown: '向下翻页',
    smoothLeft: '丝滑推镜',
    circleOpen: '圆形展开',
    pixelize: '像素溶解',
    zoomIn: '缩放切入',
    whipPan: '甩镜横移',
    flashWhite: '闪白过渡',
    glitch: '故障风',
  },
  en: {
    none: 'None',
    fade: 'Fade to Black',
    dissolve: 'Cross Dissolve',
    wipeLeft: 'Wipe Left',
    wipeRight: 'Wipe Right',
    slideLeft: 'Slide Left',
    slideRight: 'Slide Right',
    slideUp: 'Slide Up',
    slideDown: 'Slide Down',
    smoothLeft: 'Smooth Push',
    circleOpen: 'Circle Open',
    pixelize: 'Pixelize',
    zoomIn: 'Zoom In',
    whipPan: 'Whip Pan',
    flashWhite: 'Flash White',
    glitch: 'Glitch',
  },
};

/** 运镜预设多语言名称 */
export const MOTION_LABELS_I18N: Record<Locale, Record<MotionPreset, string>> = {
  zh: {
    none: '静止画面',
    zoomInSlow: '缓慢推进',
    zoomOutSlow: '缓慢拉远',
    panLeft: '缓慢左移',
    panRight: '缓慢右移',
    panUp: '向上摇镜',
    panDown: '向下摇镜',
  },
  en: {
    none: 'Static',
    zoomInSlow: 'Slow Zoom In',
    zoomOutSlow: 'Slow Zoom Out',
    panLeft: 'Slow Pan Left',
    panRight: 'Slow Pan Right',
    panUp: 'Slow Pan Up',
    panDown: 'Slow Pan Down',
  },
};
