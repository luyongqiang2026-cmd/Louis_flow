import assert from 'node:assert/strict';
import { test } from 'vitest';

import { sampleActiveClickRipples, sampleSmoothedPointer } from './pointerSmooth.ts';
import type { PointerEventRecord } from '../types/project.ts';

test('returns null for empty pointer list or far before first sample', () => {
  assert.equal(sampleSmoothedPointer([], 100), null);
  const events: PointerEventRecord[] = [{ timeMs: 1000, x: 0.5, y: 0.5, kind: 'move' }];
  assert.equal(sampleSmoothedPointer(events, 100), null);
  assert.deepEqual(sampleActiveClickRipples([], 500), []);
});

test('smooths jittery move samples without jumping straight to latest', () => {
  const events: PointerEventRecord[] = [
    { timeMs: 0, x: 0.2, y: 0.2, kind: 'move' },
    { timeMs: 16, x: 0.8, y: 0.8, kind: 'move' },
  ];
  const sample = sampleSmoothedPointer(events, 16, { smoothing: 0.3 });
  assert.ok(sample);
  assert.ok(sample.x > 0.2 && sample.x < 0.8, `expected smoothed x in (0.2, 0.8), got ${sample.x}`);
  assert.ok(sample.y > 0.2 && sample.y < 0.8, `expected smoothed y in (0.2, 0.8), got ${sample.y}`);
  assert.equal(sample.pressed, false);
  assert.equal(sample.clickKind, null);
});

test('click anchoring snaps cursor precisely to click coordinates', () => {
  const events: PointerEventRecord[] = [
    { timeMs: 0, x: 0.1, y: 0.1, kind: 'move' },
    { timeMs: 50, x: 0.72, y: 0.38, kind: 'leftClick' },
  ];
  const sample = sampleSmoothedPointer(events, 70);
  assert.ok(sample);
  assert.equal(sample.x, 0.72);
  assert.equal(sample.y, 0.38);
  assert.equal(sample.pressed, true);
  assert.equal(sample.clickKind, 'leftClick');

  const after = sampleSmoothedPointer(events, 250);
  assert.ok(after);
  assert.equal(after.pressed, false);
  assert.equal(after.clickKind, null);
});

test('active click ripples track progress, cap at 4, and distinguish buttons', () => {
  const events: PointerEventRecord[] = [
    { timeMs: 100, x: 0.1, y: 0.2, kind: 'leftClick' },
    { timeMs: 200, x: 0.2, y: 0.3, kind: 'rightClick' },
    { timeMs: 300, x: 0.3, y: 0.4, kind: 'leftClick' },
    { timeMs: 350, x: 0.4, y: 0.5, kind: 'leftClick' },
    { timeMs: 400, x: 0.5, y: 0.6, kind: 'rightClick' },
  ];
  const ripples = sampleActiveClickRipples(events, 450, 480);
  assert.equal(ripples.length, 4);
  assert.equal(ripples[0].kind, 'rightClick');
  assert.equal(ripples[3].kind, 'rightClick');
  assert.ok(Math.abs(ripples[3].progress - 50 / 480) < 1e-6);

  const expired = sampleActiveClickRipples(events, 2000, 480);
  assert.equal(expired.length, 0);
});
