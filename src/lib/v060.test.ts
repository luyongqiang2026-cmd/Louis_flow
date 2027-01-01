import { describe, expect, it } from 'vitest';
import { evalVolumeEnvelope, sortVolumeKeyframes } from './audioEnvelope';
import { suggestBrollFromSubtitles } from './autoBroll';
import { detectHighlightReels } from './autoHighlights';
import { BEZIER_PRESETS, evalCubicBezier } from '../components/inspector/BezierCurveEditor';
import type { SubtitleItem } from '../types/project';

function makeSub(id: string, startMs: number, endMs: number, text: string): SubtitleItem {
  return {
    id,
    startMs,
    endMs,
    text,
    fontSize: 42,
    color: '#ffffff',
    backgroundOpacity: 0.6,
  };
}

describe('v0.6.0 helpers', () => {
  it('interpolates audio volume envelopes accurately and matches clamp bounds', () => {
    expect(evalVolumeEnvelope([], 500, 0.8)).toBeCloseTo(0.8, 3);
    const kfs = sortVolumeKeyframes([
      { timeMs: 2000, volume: 0.2 },
      { timeMs: 0, volume: 1.0 },
      { timeMs: 4000, volume: 0.8 },
    ]);
    expect(kfs.map((k) => k.timeMs)).toEqual([0, 2000, 4000]);
    expect(evalVolumeEnvelope(kfs, 1000, 1.0)).toBeCloseTo(0.6, 2);
    expect(evalVolumeEnvelope(kfs, 3000, 1.0)).toBeCloseTo(0.5, 2);
    expect(evalVolumeEnvelope(kfs, 9000, 1.0)).toBeCloseTo(0.8, 2);
  });

  it('suggests non-overlapping B-Roll cards from subtitle semantics', () => {
    const subs = [
      makeSub('1', 0, 3000, '首先运行 pnpm install 安装全部依赖'),
      makeSub('2', 6000, 9500, '导出速度直接提升了 3.8 倍，达到 98.4% 缓存命中'),
      makeSub('3', 14000, 17000, '核心原则：让观众只关注你的重点'),
      makeSub('4', 22000, 25000, '第一步先导入 PPT，第二步一键生成配音'),
    ];
    const items = suggestBrollFromSubtitles(subs, 6);
    expect(items.length).toBeGreaterThanOrEqual(3);
    const kinds = new Set(items.map((i) => i.kind));
    expect(kinds.has('code')).toBe(true);
    expect(kinds.has('kpi')).toBe(true);
    for (let i = 1; i < items.length; i++) {
      expect(items[i].startMs).toBeGreaterThanOrEqual(items[i - 1].startMs);
    }
  });

  it('detects top non-overlapping highlight reels', () => {
    const subs = [
      makeSub('a', 2000, 5000, '今天介绍一个普通的背景'),
      makeSub('b', 35000, 42000, '这里是最关键的核心秘诀：性能翻倍提升 300%'),
      makeSub('c', 42500, 49000, '注意这个实战对比效果非常震撼，大家记住这一步'),
      makeSub('d', 95000, 102000, '总结一下三大解决方案与最佳实践'),
    ];
    const reels = detectHighlightReels({
      totalDurationMs: 120_000,
      subtitles: subs,
      markers: [{ id: 'm1', timeMs: 38000, label: '重点' }],
      windowMs: 30_000,
      maxReels: 3,
    });
    expect(reels.length).toBeGreaterThanOrEqual(1);
    expect(reels.some((r) => r.startMs <= 38000 && r.endMs >= 38000)).toBe(true);
    expect(reels[0].score).toBeGreaterThan(0);
  });

  it('evaluates cubic bezier presets properly at endpoints and midpoint', () => {
    expect(evalCubicBezier([0, 0, 1, 1], 0)).toBeCloseTo(0, 3);
    expect(evalCubicBezier([0, 0, 1, 1], 0.5)).toBeCloseTo(0.5, 3);
    expect(evalCubicBezier([0, 0, 1, 1], 1)).toBeCloseTo(1, 3);
    expect(BEZIER_PRESETS.length).toBeGreaterThanOrEqual(4);
    expect(evalCubicBezier([0.22, 1, 0.36, 1], 0.5)).toBeGreaterThan(0.7);
  });
});
