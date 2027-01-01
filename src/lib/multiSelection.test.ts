import { describe, expect, it } from 'vitest';
import {
  computeMarqueeSelection,
  countMultiSelection,
  createEmptyMultiSelection,
  normalizeRect,
  rectsIntersect,
  type ClipHitTarget,
} from './multiSelection';
import { useProjectStore } from '../store/useProjectStore';

describe('cross-track marquee multi-selection', () => {
  it('normalizes reverse drags and intersects rects accurately', () => {
    const box = normalizeRect(240, 180, 100, 40);
    expect(box).toEqual({ left: 100, top: 40, right: 240, bottom: 180 });
    expect(rectsIntersect(box, { left: 150, top: 50, right: 300, bottom: 90 })).toBe(true);
    expect(rectsIntersect(box, { left: 250, top: 50, right: 320, bottom: 90 })).toBe(false);
    expect(rectsIntersect(box, { left: 120, top: 180, right: 200, bottom: 220 })).toBe(false);
  });

  it('selects clips across video, audio, subtitle, overlay and annotation tracks', () => {
    const targets: ClipHitTarget[] = [
      { kind: 'main', id: 'm1', rect: { left: 80, top: 100, right: 200, bottom: 160 } },
      { kind: 'main', id: 'm2', rect: { left: 220, top: 100, right: 340, bottom: 160 } },
      { kind: 'voice', id: 'v1', rect: { left: 100, top: 170, right: 260, bottom: 215 } },
      { kind: 'bgm', id: 'b1', rect: { left: 50, top: 220, right: 400, bottom: 260 } },
      { kind: 'subtitle', id: 's1', rect: { left: 120, top: 20, right: 190, bottom: 50 } },
      { kind: 'overlay', id: 'o1', rect: { left: 420, top: 60, right: 500, bottom: 90 } },
    ];
    const box = normalizeRect(90, 30, 210, 230);
    const hit = computeMarqueeSelection(box, targets);
    expect(hit.main).toEqual(['m1']);
    expect(hit.voice).toEqual(['v1']);
    expect(hit.bgm).toEqual(['b1']);
    expect(hit.subtitle).toEqual(['s1']);
    expect(hit.overlay).toEqual([]);
    expect(countMultiSelection(hit)).toBe(4);

    // additive union
    const base = createEmptyMultiSelection();
    base.overlay.push('o1');
    const merged = computeMarqueeSelection(box, targets, base);
    expect(merged.overlay).toEqual(['o1']);
    expect(countMultiSelection(merged)).toBe(5);
  });

  it('deletes multi-selected items across tracks atomically with single undo', () => {
    const store = useProjectStore.getState();
    store.newProject();
    const base = useProjectStore.getState().project;
    store.loadProject(
      {
        ...base,
        assets: [],
        timeline: {
          ...base.timeline,
          mainTrack: [
            {
              id: 'm1',
              assetId: 'a1',
              label: 'Clip 1',
              clipType: 'video',
              durationMs: 3000,
              trimInMs: 0,
              trimOutMs: 3000,
              transitionOut: { type: 'none', durationMs: 0 },
              motion: 'none',
            },
            {
              id: 'm2',
              assetId: 'a2',
              label: 'Clip 2',
              clipType: 'video',
              durationMs: 3000,
              trimInMs: 0,
              trimOutMs: 3000,
              transitionOut: { type: 'none', durationMs: 0 },
              motion: 'none',
            },
          ],
          voiceTrack: [
            {
              id: 'v1',
              assetId: 'av1',
              label: 'Voice 1',
              startMs: 0,
              trimInMs: 0,
              trimOutMs: 2500,
              volume: 1,
              muted: false,
              fadeInMs: 0,
              fadeOutMs: 0,
              loopEnabled: false,
              duckingEnabled: false,
              denoiseEnabled: false,
              speed: 1,
            },
          ],
          subtitleTrack: [
            {
              id: 's1',
              startMs: 0,
              endMs: 2000,
              text: 'Hello',
              fontSize: 40,
              color: '#ffffff',
              backgroundOpacity: 0.6,
            },
          ],
        },
      },
      null
    );

    useProjectStore.getState().setMultiSelection({
      main: ['m1'],
      voice: ['v1'],
      bgm: [],
      subtitle: ['s1'],
      overlay: [],
      annotation: [],
    });
    expect(useProjectStore.getState().selectedMainIds).toEqual(['m1']);

    const deleted = useProjectStore.getState().deleteMultiSelection();
    expect(deleted).toBe(3);

    const after = useProjectStore.getState();
    expect(after.project.timeline.mainTrack.map((c) => c.id)).toEqual(['m2']);
    expect(after.project.timeline.voiceTrack).toHaveLength(0);
    expect(after.project.timeline.subtitleTrack).toHaveLength(0);
    expect(after.selectedMainIds).toEqual([]);
    expect(countMultiSelection(after.multiSelection)).toBe(0);

    // 一次撤销恢复全部跨轨片段
    after.undo();
    const restored = useProjectStore.getState().project.timeline;
    expect(restored.mainTrack).toHaveLength(2);
    expect(restored.voiceTrack).toHaveLength(1);
    expect(restored.subtitleTrack).toHaveLength(1);
  });
});
