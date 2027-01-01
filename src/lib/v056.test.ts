import { beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_CANVAS_STYLE,
  deleteCustomScenePreset,
  getDefaultRecordPresetId,
  loadCustomScenePresets,
  resolveCanvasStyle,
  resolveScenePresetStyleById,
  saveCustomScenePreset,
  setDefaultRecordPresetId,
} from './canvasPresets';
import { sampleSmoothedPointer } from './pointerSmooth';
import { canMergeMainClips, mergeTwoMainClips } from './timelineUtils';
import type { MainClip } from '../types/project';

const makeLocalStorageMock = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  };
};

describe('v0.5.6 helpers', () => {
  beforeEach(() => {
    const store = makeLocalStorageMock();
    Object.defineProperty(globalThis, 'localStorage', {
      value: store,
      configurable: true,
      writable: true,
    });
  });

  it('clamps new SFX volume and depthOfField values in resolveCanvasStyle', () => {
    const resolved = resolveCanvasStyle({
      ...DEFAULT_CANVAS_STYLE,
      clickSfxVolume: 1.8,
      keySfxVolume: -0.4,
      zoomSfxVolume: 0.6,
      depthOfField: 2.5,
    });
    expect(resolved.clickSfxVolume).toBe(1);
    expect(resolved.keySfxVolume).toBe(0);
    expect(resolved.zoomSfxVolume).toBe(0.6);
    expect(resolved.depthOfField).toBe(1);
  });

  it('saves, loads, pins, resolves, and deletes custom scene presets', () => {
    const saved = saveCustomScenePreset('科技蓝', {
      ...DEFAULT_CANVAS_STYLE,
      backgroundType: 'gradient',
      padding: 0.08,
      depthOfField: 0.4,
    });
    expect(saved).toHaveLength(1);
    const id = saved[0].id;
    expect(loadCustomScenePresets()[0].name).toBe('科技蓝');

    setDefaultRecordPresetId(id);
    expect(getDefaultRecordPresetId()).toBe(id);
    expect(resolveScenePresetStyleById(id)?.depthOfField).toBe(0.4);

    deleteCustomScenePreset(id);
    expect(loadCustomScenePresets()).toHaveLength(0);
    expect(getDefaultRecordPresetId()).toBeNull();
  });

  it('propagates cursorShape through sampleSmoothedPointer', () => {
    const events = [
      { timeMs: 0, x: 0.1, y: 0.1, kind: 'move' as const, cursorShape: 'default' as const },
      { timeMs: 200, x: 0.4, y: 0.5, kind: 'move' as const, cursorShape: 'ibeam' as const },
      { timeMs: 400, x: 0.6, y: 0.7, kind: 'leftClick' as const, cursorShape: 'pointer' as const },
    ];
    expect(sampleSmoothedPointer(events, 220)?.cursorShape).toBe('ibeam');
    expect(sampleSmoothedPointer(events, 420)?.cursorShape).toBe('pointer');
  });

  it('checks and merges contiguous same-source main clips while shifting zoom keyframes', () => {
    const left: MainClip = {
      id: 'c1',
      assetId: 'v1',
      label: 'Clip',
      clipType: 'video',
      durationMs: 3000,
      trimInMs: 0,
      trimOutMs: 3000,
      transitionOut: { type: 'none', durationMs: 0 },
      motion: 'none',
      zoomKeyframes: [{ id: 'z1', startMs: 500, endMs: 1200, centerX: 0.5, centerY: 0.5, zoom: 1.5, transitionMs: 300 }],
    };
    const right: MainClip = {
      id: 'c2',
      assetId: 'v1',
      label: 'Clip',
      clipType: 'video',
      durationMs: 2000,
      trimInMs: 3000,
      trimOutMs: 5000,
      transitionOut: { type: 'fade', durationMs: 400 },
      motion: 'none',
      zoomKeyframes: [{ id: 'z2', startMs: 200, endMs: 900, centerX: 0.3, centerY: 0.4, zoom: 1.8, transitionMs: 300 }],
    };
    expect(canMergeMainClips(left, right)).toBe(true);
    expect(canMergeMainClips(left, { ...right, assetId: 'other' })).toBe(false);
    expect(canMergeMainClips(left, { ...right, trimInMs: 4000 })).toBe(false);
    expect(canMergeMainClips(left, { ...right, speed: 1.5 })).toBe(false);

    const merged = mergeTwoMainClips(left, right);
    expect(merged.durationMs).toBe(5000);
    expect(merged.trimOutMs).toBe(5000);
    expect(merged.transitionOut.type).toBe('fade');
    expect(merged.zoomKeyframes?.[1].startMs).toBe(3200);
    expect(merged.zoomKeyframes?.[1].endMs).toBe(3900);
  });
});
