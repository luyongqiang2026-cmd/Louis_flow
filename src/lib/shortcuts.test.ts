import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  findShortcutConflict,
  formatShortcutLabel,
  matchesShortcut,
} from './shortcuts.ts';

test('默认快捷键与自身绑定不判为冲突', () => {
  assert.equal(findShortcutConflict('Space', 'playPause', {}), null);
  assert.equal(findShortcutConflict('s', 'split', {}), null);
  assert.equal(findShortcutConflict('S', 'split', {}), null); // 大小写不敏感
});

test('与其他动作的有效键位冲突能被识别', () => {
  const conflict = findShortcutConflict('m', 'split', {});
  assert.ok(conflict);
  assert.equal(conflict.kind, 'action');

  // 如果 marker 已被改到别的键，m 就空闲了
  assert.equal(findShortcutConflict('m', 'split', { marker: 'p' }), null);

  // 与别的动作的自定义覆盖冲突同样拦截
  const c2 = findShortcutConflict('p', 'split', { marker: 'p' });
  assert.ok(c2 && c2.kind === 'action');
});

test('App 内写死的保留键（J/K/L/Delete/Home/Ctrl+Y 等）不可被占用', () => {
  for (const key of ['j', 'K', 'l', 'Delete', 'Home', 'ArrowLeft', 'Ctrl+Y', 'Ctrl+=', 'Shift+M']) {
    const conflict = findShortcutConflict(key, 'split', {});
    assert.ok(conflict, `expected ${key} to be reserved`);
    assert.equal(conflict.kind, 'reserved');
  }
});

test('matchesShortcut 与冲突检测使用一致的规范化', () => {
  // 模拟键盘事件（小写与 Shift 大写）
  assert.equal(matchesShortcut({ key: 's', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false } as KeyboardEvent, 'split', {}), true);
  assert.equal(matchesShortcut({ key: 'S', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true } as KeyboardEvent, 'split', {}), false); // Shift+s 与普通 s 区分
  assert.equal(matchesShortcut({ key: 'S', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true } as KeyboardEvent, 'split', { split: 'Shift+s' }), true);
  // Mac 标签显示不影响内部规范化
  assert.equal(formatShortcutLabel('Ctrl+Shift+c', true), '⌘Shift+c');
  assert.equal(formatShortcutLabel('Ctrl+s', false), 'Ctrl+s');
});
