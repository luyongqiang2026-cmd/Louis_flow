import assert from 'node:assert/strict';
import { test } from 'vitest';

import { splitAudioClipAt } from './alignment';
import type { AudioClip } from '../types/project';

test('splitAudioClipAt 倍速 2x：时间轴 3s 处切分对应源音频 6s 处', () => {
  const clip: AudioClip = {
    id: 'a1',
    assetId: 'asset1',
    label: 'voice',
    startMs: 1000,
    trimInMs: 0,
    trimOutMs: 20000, // 源 20s @2x -> 时间轴 10s（1000..11000）
    volume: 1,
    muted: false,
    fadeInMs: 10,
    fadeOutMs: 20,
    loopEnabled: false,
    duckingEnabled: false,
    speed: 2,
  };
  const res = splitAudioClipAt([clip], 'a1', 4000); // 时间轴相对偏移 3000ms -> 源偏移 6000ms
  assert.equal(res.length, 2);
  assert.equal(res[0].startMs, 1000);
  assert.equal(res[0].trimOutMs, 6000);
  assert.equal(res[0].fadeOutMs, 0);
  assert.equal(res[1].startMs, 4000);
  assert.equal(res[1].trimInMs, 6000);
  assert.equal(res[1].trimOutMs, 20000);
  assert.notEqual(res[1].id, 'a1');
});

test('splitAudioClipAt 距离首尾过近时不切分', () => {
  const clip: AudioClip = {
    id: 'a1', assetId: 'x', label: 'v', startMs: 0, trimInMs: 0, trimOutMs: 5000,
    volume: 1, muted: false, fadeInMs: 0, fadeOutMs: 0, loopEnabled: false, duckingEnabled: false, speed: 1,
  };
  assert.equal(splitAudioClipAt([clip], 'a1', 50).length, 1);
});
