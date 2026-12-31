import assert from 'node:assert/strict';
import { test } from 'vitest';

import { applyCutTimeRangesToProject, previewCutTimeRanges } from './roughCut';
import type { AudioClip, MainClip, Project } from '../types/project';

function makeVideoClip(id: string, durationMs: number, speed = 1): MainClip {
  return {
    id,
    assetId: `asset_${id}`,
    label: id,
    clipType: 'video',
    durationMs,
    trimInMs: 0,
    trimOutMs: durationMs * speed,
    transitionOut: { type: 'none', durationMs: 0 },
    motion: 'none',
    speed,
  };
}

function makeVoiceClip(id: string, startMs: number, sourceDurMs: number, speed = 1): AudioClip {
  return {
    id,
    assetId: `aud_${id}`,
    label: id,
    startMs,
    trimInMs: 0,
    trimOutMs: sourceDurMs,
    volume: 1,
    muted: false,
    fadeInMs: 0,
    fadeOutMs: 0,
    loopEnabled: false,
    duckingEnabled: false,
    speed,
  };
}

function makeProject(overrides?: Partial<Project>): Project {
  return {
    version: '1.0.0',
    meta: {
      name: 'test',
      aspectRatio: '16:9',
      width: 1920,
      height: 1080,
      fps: 30,
      createdAt: '',
      updatedAt: '',
    },
    cover: { assetId: null, introDurationMs: 0, transition: { type: 'none', durationMs: 0 }, embedAsThumbnail: false },
    assets: [],
    timeline: {
      mainTrack: [],
      voiceTrack: [],
      bgmTrack: [],
      overlayTrack: [],
      subtitleTrack: [],
      annotationTrack: [],
      markers: [],
    },
    ...overrides,
  };
}

test('区间合并：重叠与相邻不超过 40ms 合并，小于 60ms 碎片被忽略', () => {
  const project = makeProject({ timeline: { ...makeProject().timeline, mainTrack: [makeVideoClip('v1', 10000)] } });
  const pv = previewCutTimeRanges(project, [
    { startMs: 1000, endMs: 1500 },
    { startMs: 1480, endMs: 2000 }, // 与上一段重叠 -> 合并为 1000..2000
    { startMs: 2030, endMs: 2600 }, // 间隔 30ms <= 40 -> 合并到上一段末尾 2600
    { startMs: 4000, endMs: 4030 }, // 30ms < 60ms -> 丢弃
  ]);
  assert.equal(pv.cutCount, 1);
  assert.deepEqual(pv.mergedRanges, [{ startMs: 1000, endMs: 2600, durationMs: 1600 }]);
  assert.equal(pv.totalRemovedMs, 1600);
});

test('干跑预览不修改原工程对象（不可变）', () => {
  const project = makeProject({
    timeline: { ...makeProject().timeline, mainTrack: [makeVideoClip('v1', 10000)] },
  });
  const before = JSON.stringify(project);
  previewCutTimeRanges(project, [{ startMs: 1000, endMs: 3000 }]);
  assert.equal(JSON.stringify(project), before);
});

test('倍速 2x 视频片段中段切除：切分后的 trimIn/trimOut 按源时间乘倍速换算', () => {
  const project = makeProject({
    timeline: { ...makeProject().timeline, mainTrack: [makeVideoClip('v1', 10000, 2)] },
  });
  const { nextProject, preview } = applyCutTimeRangesToProject(project, [{ startMs: 2000, endMs: 4000 }], true);
  assert.equal(preview.cutCount, 1);
  const main = nextProject.timeline.mainTrack;
  assert.equal(main.length, 2);
  // 左段：时间轴 0..2000，源时间 0..4000
  assert.equal(main[0].durationMs, 2000);
  assert.equal(main[0].trimInMs, 0);
  assert.equal(main[0].trimOutMs, 4000);
  // 右段：时间轴 2000..8000（时长 6000，对应原时间轴位置 4000..10000），源时间 8000..20000
  assert.equal(main[1].durationMs, 6000);
  assert.equal(main[1].trimInMs, 8000);
  assert.equal(main[1].trimOutMs, 20000);
});

test('配音与字幕涟漪：倍速配音 trim 换算正确，字幕大部被切则移除、其余前移', () => {
  const project = makeProject({
    timeline: {
      ...makeProject().timeline,
      mainTrack: [],
      voiceTrack: [makeVoiceClip('a1', 0, 15000, 1.5)], // 源 15s @1.5x -> 时间轴 10s
      subtitleTrack: [
        { id: 's1', startMs: 2000, endMs: 5000, text: '被剪掉', fontSize: 40, color: '#fff', backgroundOpacity: 0.5 },
        { id: 's2', startMs: 6000, endMs: 8000, text: '保留前移', fontSize: 40, color: '#fff', backgroundOpacity: 0.5 },
      ],
    },
  });
  const { nextProject } = applyCutTimeRangesToProject(project, [{ startMs: 2000, endMs: 5000 }], true);
  const v = nextProject.timeline.voiceTrack;
  assert.equal(v.length, 2);
  assert.equal(v[0].trimInMs, 0);
  assert.equal(v[0].trimOutMs, 3000); // 2000ms 时间轴 * 1.5 = 3000ms 源
  assert.equal(v[1].startMs, 2000); // 涟漪前移 3000ms
  assert.equal(v[1].trimInMs, 7500); // 原时间轴 5000ms 处 -> 源 5000*1.5 = 7500ms
  assert.equal(v[1].trimOutMs, 15000);

  const subs = nextProject.timeline.subtitleTrack;
  assert.equal(subs.length, 1);
  assert.equal(subs[0].id, 's2');
  assert.equal(subs[0].startMs, 3000); // 6000 - 3000
  assert.equal(subs[0].endMs, 5000);
});
