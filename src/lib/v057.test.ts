import { beforeEach, describe, expect, it } from 'vitest';

import { getAudioMeterLevels, setAudioMeterLevels } from './audioMeter';
import { parseOutlineToScenes } from './htmlCardAnimator';
import { loadRecentProjects, recordRecentProject } from './recentProjects';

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

describe('v0.5.7 / v0.6.0 helpers', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: makeLocalStorageMock(),
      configurable: true,
      writable: true,
    });
  });

  it('parses markdown outlines into code, kpi, steps, and quote scenes', () => {
    const md = `# 标题
引用一段开场金句。

## 关键步骤
- 第一步
- 第二步

## 提速指标
3.8×
更快的缓存导出

## 代码示例
\`\`\`ts
const x = 1;
\`\`\``;
    const scenes = parseOutlineToScenes(md, 3000);
    expect(scenes).toHaveLength(4);
    expect(scenes[0].kind).toBe('quote');
    expect(scenes[1].kind).toBe('steps');
    expect(scenes[2].kind).toBe('kpi');
    expect(scenes[3].kind).toBe('code');
  });

  it('clamps audio VU meter levels into [0, 1]', () => {
    setAudioMeterLevels(1.8, -0.2);
    expect(getAudioMeterLevels()).toEqual({ voice: 1, bgm: 0 });
    setAudioMeterLevels(0.42, 0.77);
    expect(getAudioMeterLevels()).toEqual({ voice: 0.42, bgm: 0.77 });
  });

  it('deduplicates and records recent projects in localStorage', () => {
    recordRecentProject('/a.lflow', 'A');
    recordRecentProject('/b.lflow', 'B');
    recordRecentProject('/a.lflow', 'A Renamed');
    const list = loadRecentProjects();
    expect(list).toHaveLength(2);
    expect(list[0].path).toBe('/a.lflow');
    expect(list[0].name).toBe('A Renamed');
  });
});
