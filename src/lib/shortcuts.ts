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

/**
 * App.tsx 快捷键链中写死、不支持改键的内置按键组合（小写规范化形式）。
 * 若允许用户把其他功能绑到这些组合上，会排在 if/else if 前段被永久遮蔽。
 */
export const RESERVED_SHORTCUTS: Array<{
  combo: string;
  zh: string;
  en: string;
}> = [
  { combo: 'j', zh: '后退 3 秒（J）', en: 'Back 3s (J)' },
  { combo: 'k', zh: '播放 / 暂停（K）', en: 'Play / Pause (K)' },
  { combo: 'l', zh: '前进 3 秒（L）', en: 'Forward 3s (L)' },
  { combo: 'delete', zh: '删除选中片段（Delete）', en: 'Delete selected (Delete)' },
  { combo: 'backspace', zh: '删除选中片段（Backspace）', en: 'Delete selected (Backspace)' },
  { combo: 'home', zh: '跳到开头（Home）', en: 'Go to start (Home)' },
  { combo: 'end', zh: '跳到结尾（End）', en: 'Go to end (End)' },
  { combo: 'arrowleft', zh: '向左逐帧移动（←）', en: 'Step frame left (←)' },
  { combo: 'arrowright', zh: '向右逐帧移动（→）', en: 'Step frame right (→)' },
  { combo: 'shift+arrowleft', zh: '左移 1 秒（Shift+←）', en: 'Move left 1s (Shift+←)' },
  { combo: 'shift+arrowright', zh: '右移 1 秒（Shift+→）', en: 'Move right 1s (Shift+→)' },
  { combo: 'ctrl+=', zh: '时间轴放大（Ctrl+=）', en: 'Zoom timeline in (Ctrl+=)' },
  { combo: 'ctrl+-', zh: '时间轴缩小（Ctrl+-）', en: 'Zoom timeline out (Ctrl+-)' },
  { combo: 'ctrl+y', zh: '重做（Ctrl+Y）', en: 'Redo (Ctrl+Y)' },
  { combo: 'ctrl+shift+z', zh: '重做（Ctrl+Shift+Z）', en: 'Redo (Ctrl+Shift+Z)' },
  { combo: 'ctrl+shift+c', zh: '复制片段属性（Ctrl+Shift+C）', en: 'Copy attributes (Ctrl+Shift+C)' },
  { combo: 'ctrl+shift+v', zh: '粘贴片段属性（Ctrl+Shift+V）', en: 'Paste attributes (Ctrl+Shift+V)' },
  { combo: 'shift+m', zh: '添加范围标记（Shift+M）', en: 'Add range marker (Shift+M)' },
  { combo: 'shift+?', zh: '快捷键速查面板（?）', en: 'Shortcuts panel (?)' },
];

export interface ShortcutConflict {
  kind: 'action' | 'reserved';
  zh: string;
  en: string;
}

/**
 * 检查某个候选键位是否与「其他功能」或「内置保留键」冲突。
 * @param candidate formatKeyEventCombo 产出的组合键字符串
 * @param selfAction 正在修改的动作（自身默认键允许保留）
 */
export function findShortcutConflict(
  candidate: string,
  selfAction: ShortcutActionId,
  overrides: ShortcutMap
): ShortcutConflict | null {
  const norm = candidate.trim().toLowerCase();
  if (!norm) return null;

  for (const r of RESERVED_SHORTCUTS) {
    if (r.combo.toLowerCase() === norm) {
      return { kind: 'reserved', zh: r.zh, en: r.en };
    }
  }

  for (const def of SHORTCUT_DEFS) {
    if (def.id === selfAction) continue;
    const effective = (overrides[def.id] || def.defaultKey).toLowerCase();
    if (effective === norm) {
      return { kind: 'action', zh: def.zh, en: def.en };
    }
  }
  return null;
}

/** 扫描当前快捷键表整体存在的冲突（如历史版本已保存了冲突映射） */
export function collectShortcutConflicts(overrides: ShortcutMap): ShortcutConflict[] {
  const out: ShortcutConflict[] = [];
  const seen = new Set<string>();
  for (const def of SHORTCUT_DEFS) {
    const combo = overrides[def.id] || def.defaultKey;
    const key = combo.toLowerCase();
    if (seen.has(key)) continue;
    const conflict = findShortcutConflict(combo, def.id, overrides);
    if (conflict) {
      seen.add(key);
      out.push(conflict);
    }
  }
  return out;
}

/** 界面展示用的组合键名称（macOS 下将 Ctrl/Alt 显示为 ⌘ / ⌥） */
export function formatShortcutLabel(combo: string, isMac: boolean): string {
  if (!isMac) return combo;
  return combo
    .replace(/^Ctrl\+/, '⌘')
    .replace(/\+Ctrl\+/g, '+⌘+')
    .replace(/^Alt\+/, '⌥')
    .replace(/\+Alt\+/g, '+⌥+');
}
