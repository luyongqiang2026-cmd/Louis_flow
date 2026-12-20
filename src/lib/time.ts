/**
 * 时间格式化与时间轴片段定位工具
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

import type { AudioClip, CoverConfig, MainClip } from '../types/project';

/**
 * 将毫秒格式化为 MM:SS.d 显示（例如 01:23.4）
 *
 * @param ms 毫秒数
 * @returns 可读时间字符串
 */
export function formatTimecode(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const totalSec = Math.floor(safe / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const tenths = Math.floor((safe % 1000) / 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

/**
 * 将毫秒格式化为简短标尺刻度（例如 0:15）
 *
 * @param ms 毫秒数
 * @returns 简短刻度文本
 */
export function formatRulerTick(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * 生成音频片段在时间轴上的有效时长（毫秒，已按倍速折算）
 */
export function audioClipDuration(clip: AudioClip): number {
  const speed = Math.max(0.25, Math.min(4, clip.speed ?? 1));
  return Math.max(0, Math.round((clip.trimOutMs - clip.trimInMs) / speed));
}

/** 主轨道片段展开后的时间区间 */
export interface MainClipSpan {
  kind: 'cover' | 'main';
  id: string;
  assetId: string;
  label: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  clip?: MainClip;
}

/**
 * 将封面片头与主轨道片段展开为连续时间区间数组
 *
 * @param cover     封面配置
 * @param mainTrack 主轨道片段列表
 */
export function buildMainSpans(cover: CoverConfig, mainTrack: MainClip[]): MainClipSpan[] {
  const spans: MainClipSpan[] = [];
  let cursor = 0;

  // 若设置了封面图片且片头停留时长 > 0，则作为首段插入
  if (cover.assetId && cover.introDurationMs > 0) {
    spans.push({
      kind: 'cover',
      id: '__cover__',
      assetId: cover.assetId,
      label: '封面片头',
      startMs: 0,
      endMs: cover.introDurationMs,
      durationMs: cover.introDurationMs,
    });
    cursor += cover.introDurationMs;
  }

  for (const clip of mainTrack) {
    const dur = Math.max(200, clip.durationMs);
    spans.push({
      kind: 'main',
      id: clip.id,
      assetId: clip.assetId,
      label: clip.label,
      startMs: cursor,
      endMs: cursor + dur,
      durationMs: dur,
      clip,
    });
    cursor += dur;
  }

  return spans;
}

/**
 * 计算整条时间轴的总时长（毫秒）
 */
export function computeTotalDurationMs(
  cover: CoverConfig,
  mainTrack: MainClip[],
  voiceTrack: AudioClip[],
  bgmTrack: AudioClip[]
): number {
  const mainEnd = buildMainSpans(cover, mainTrack).reduce((max, s) => Math.max(max, s.endMs), 0);
  const voiceEnd = voiceTrack.reduce(
    (max, c) => Math.max(max, c.startMs + audioClipDuration(c)),
    0
  );
  const bgmEnd = bgmTrack.reduce(
    (max, c) => Math.max(max, c.startMs + audioClipDuration(c)),
    0
  );
  return Math.max(mainEnd, voiceEnd, bgmEnd);
}

/**
 * 生成轻量级唯一 ID
 */
export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
