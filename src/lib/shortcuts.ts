/**
 * 可自定义快捷键映射配置（持久化到 localStorage）
 */

export type ShortcutActionId =
  | 'playPause'
  | 'split'
  | 'trimStart'
  | 'trimEnd'
  | 'marker'
  | 'rangeIn'
  | 'rangeOut'
  | 'duplicate'
  | 'aiPalette'
  | 'save'
  | 'undo';

export interface ShortcutBindingDef {
  id: ShortcutActionId;
  defaultKey: string;
  zh: string;
  en: string;
  group: 'playback' | 'edit' | 'project';
}

export const SHORTCUT_DEFS: ShortcutBindingDef[] = [
  { id: 'playPause', defaultKey: 'Space', zh: '播放 / 暂停', en: 'Play / Pause', group: 'playback' },
  { id: 'split', defaultKey: 's', zh: '在指针处分割选中片段', en: 'Split Selected Clip', group: 'edit' },
  { id: 'trimStart', defaultKey: 'q', zh: '修剪开头至播放头', en: 'Trim Start to Playhead', group: 'edit' },
  { id: 'trimEnd', defaultKey: 'w', zh: '修剪结尾至播放头', en: 'Trim End to Playhead', group: 'edit' },
  { id: 'marker', defaultKey: 'm', zh: '添加时间轴标记', en: 'Add Timeline Marker', group: 'edit' },
  { id: 'rangeIn', defaultKey: 'i', zh: '设置区间入点', en: 'Set Range In', group: 'edit' },
  { id: 'rangeOut', defaultKey: 'o', zh: '设置区间出点', en: 'Set Range Out', group: 'edit' },
  { id: 'duplicate', defaultKey: 'Ctrl+d', zh: '复制选中主轨片段', en: 'Duplicate Main Clip', group: 'edit' },
  { id: 'aiPalette', defaultKey: 'Ctrl+k', zh: '打开 AI 快捷指令面板', en: 'Open AI Command Palette', group: 'project' },
  { id: 'save', defaultKey: 'Ctrl+s', zh: '保存工程', en: 'Save Project', group: 'project' },
  { id: 'undo', defaultKey: 'Ctrl+z', zh: '撤销上一步', en: 'Undo', group: 'project' },
];

const STORAGE_KEY = 'louisflow:custom-shortcuts:v1';

export type ShortcutMap = Partial<Record<ShortcutActionId, string>>;

export function loadCustomShortcuts(): ShortcutMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as ShortcutMap) : {};
  } catch {
    return {};
  }
}

export function saveCustomShortcuts(map: ShortcutMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // 忽略本地存储写入失败
  }
}

export function formatKeyEventCombo(e: KeyboardEvent): string | null {
  const key = e.key;
  if (key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta') {
    return null;
  }
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  const norm = key === ' ' ? 'Space' : key.length === 1 ? key.toLowerCase() : key;
  parts.push(norm);
  return parts.join('+');
}

export function matchesShortcut(
  e: KeyboardEvent,
  action: ShortcutActionId,
  overrides: ShortcutMap
): boolean {
  const def = SHORTCUT_DEFS.find((d) => d.id === action);
  if (!def) return false;
  const combo = (overrides[action] || def.defaultKey).toLowerCase();
  const cur = formatKeyEventCombo(e)?.toLowerCase();
  return cur === combo;
}
