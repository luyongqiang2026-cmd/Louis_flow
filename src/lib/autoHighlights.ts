/**
 * 长视频高光切片识别器（30–60s 滑动窗口评分）
 * 综合字幕信息密度、重点标记（markers）、高能关键词与鼠标点击活跃度，
 * 自动筛选出 3–5 个不重叠的高光短视频区间，可一键转为范围标记或锁定 I/O 导出范围。
 */

import type { PointerEventRecord, SubtitleItem, TimelineMarker } from '../types/project';

export interface HighlightReel {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  score: number;
  reasons: string[];
}

const HOOK_RE =
  /(核心|关键|重点|秘诀|技巧|总结|震惊|注意|记住|对比|提升|翻倍|效果|演示|实战|解决方案|\d+[%倍x万k])/i;

function pickTitle(subs: SubtitleItem[], startMs: number, endMs: number, fallbackIdx: number): string {
  const inside = subs.filter((s) => s.endMs > startMs && s.startMs < endMs);
  const best = inside.find((s) => HOOK_RE.test(s.text)) || inside[0];
  if (!best || !best.text.trim()) return `高光切片 #${fallbackIdx + 1}`;
  const clean = best.text.trim().replace(/\s+/g, ' ');
  return clean.length > 22 ? `${clean.slice(0, 21)}…` : clean;
}

export function detectHighlightReels(params: {
  totalDurationMs: number;
  subtitles: SubtitleItem[];
  markers: TimelineMarker[];
  pointerEvents?: PointerEventRecord[];
  windowMs?: number;
  maxReels?: number;
}): HighlightReel[] {
  const { totalDurationMs, subtitles, markers, pointerEvents = [], maxReels = 4 } = params;
  if (totalDurationMs <= 12_000) {
    if (totalDurationMs <= 0) return [];
    return [
      {
        id: 'hl-full',
        title: pickTitle(subtitles, 0, totalDurationMs, 0),
        startMs: 0,
        endMs: totalDurationMs,
        durationMs: totalDurationMs,
        score: 1,
        reasons: ['视频总时长较短，推荐完整输出'],
      },
    ];
  }

  const windowMs = Math.max(
    15_000,
    Math.min(60_000, params.windowMs ?? Math.min(45_000, Math.round(totalDurationMs * 0.35)))
  );
  const stepMs = Math.max(5_000, Math.round(windowMs / 3));
  const candidates: HighlightReel[] = [];

  for (let start = 0; start + Math.min(windowMs, totalDurationMs) <= totalDurationMs; start += stepMs) {
    const end = Math.min(totalDurationMs, start + windowMs);
    const inSubs = subtitles.filter((s) => s.endMs > start && s.startMs < end);
    const charCount = inSubs.reduce((sum, s) => sum + s.text.trim().length, 0);
    const hookHits = inSubs.filter((s) => HOOK_RE.test(s.text)).length;
    const markerHits = markers.filter((m) => m.timeMs >= start && m.timeMs <= end).length;
    const clickHits = pointerEvents.filter(
      (e) => e.timeMs >= start && e.timeMs <= end && (e.kind === 'leftClick' || e.kind === 'rightClick')
    ).length;

    const score =
      charCount * 0.015 + hookHits * 2.4 + markerHits * 3.5 + Math.min(clickHits, 12) * 0.35;
    if (score <= 0.1) continue;

    const reasons: string[] = [];
    if (markerHits > 0) reasons.push(`含 ${markerHits} 个标记点`);
    if (hookHits > 0) reasons.push(`${hookHits} 处重点表达`);
    if (clickHits >= 2) reasons.push(`${clickHits} 次交互操作`);
    if (charCount > 40) reasons.push(`口播信息密集 (${charCount} 字)`);
    if (reasons.length === 0) reasons.push('语义与画面节奏平稳');

    candidates.push({
      id: `hl-${start}`,
      title: pickTitle(subtitles, start, end, candidates.length),
      startMs: start,
      endMs: end,
      durationMs: end - start,
      score,
      reasons,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  const maxScore = candidates[0]?.score || 1;
  const picked: HighlightReel[] = [];
  for (const c of candidates) {
    if (picked.length >= maxReels) break;
    const overlaps = picked.some(
      (p) => Math.min(c.endMs, p.endMs) - Math.max(c.startMs, p.startMs) > windowMs * 0.25
    );
    if (!overlaps) {
      picked.push({
        ...c,
        score: Math.round((c.score / maxScore) * 100) / 100,
      });
    }
  }
  return picked.sort((a, b) => a.startMs - b.startMs);
}
