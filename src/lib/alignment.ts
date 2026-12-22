/**
 * 多段音频与 PPT 页面自动 1 对 1 对齐算法
 * 支持按自然文件名排序（例如 slide_2 排在 slide_10 前面）并自动贴合每页停留时长。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

import type { Asset, AudioClip, CoverConfig, MainClip } from '../types/project';
import { audioClipDuration, uid } from './time';

/**
 * 自然排序比较器（让 "audio_2.mp3" 排在 "audio_10.mp3" 之前）
 */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' });
}

/**
 * 一键将导入的多段配音按顺序 1 对 1 自动对齐到主轨道各页 PPT
 *
 * 规则：
 * - 若有封面片头，第 1 页 PPT 从封面片头结束后开始；
 * - 若音频数 >= 页面数，前 N 段音频一一匹配各页并拉长/缩短页面至精确语音时长；
 * - 若仅 1 段长音频覆盖多页（尚未接入 Milestone 2 的 ASR），按每页平均分配占位时长，方便用户手动微调；
 * - 若音频数 > 页面数，多余的音频会依次追加在尾部。
 *
 * @param cover       当前封面配置
 * @param mainTrack   当前主轨道片段
 * @param audioAssets 待对齐的音频素材列表
 */
export function autoAlignAudioToSlides(
  cover: CoverConfig,
  mainTrack: MainClip[],
  audioAssets: Asset[]
): { mainTrack: MainClip[]; voiceTrack: AudioClip[] } {
  const sortedAudio = [...audioAssets]
    .filter((a) => a.kind === 'audio' && (a.durationMs ?? 0) > 0)
    .sort((a, b) => naturalCompare(a.name, b.name));

  const nextMain = mainTrack.map((c) => ({ ...c }));
  const nextVoice: AudioClip[] = [];
  const introOffset = cover.assetId && cover.introDurationMs > 0 ? cover.introDurationMs : 0;

  if (sortedAudio.length === 0) {
    return { mainTrack: nextMain, voiceTrack: nextVoice };
  }

  // 场景 A：只有 1 段长音频且有多页 PPT -> 先整段入轨，按页均分初始时长供微调
  if (sortedAudio.length === 1 && nextMain.length > 1) {
    const audio = sortedAudio[0];
    const totalDur = audio.durationMs ?? 5000;
    const perSlide = Math.max(1000, Math.round(totalDur / nextMain.length));
    let remaining = totalDur;

    for (let i = 0; i < nextMain.length; i++) {
      if (i === nextMain.length - 1) {
        nextMain[i].durationMs = Math.max(500, remaining);
      } else {
        nextMain[i].durationMs = perSlide;
        remaining -= perSlide;
      }
      nextMain[i].linkedAudioClipId = null;
    }

    nextVoice.push({
      id: uid('aud'),
      assetId: audio.id,
      label: audio.name,
      startMs: introOffset,
      trimInMs: 0,
      trimOutMs: totalDur,
      volume: 1.0,
      muted: false,
      fadeInMs: 0,
      fadeOutMs: 0,
      loopEnabled: false,
      duckingEnabled: false,
    });

    return { mainTrack: nextMain, voiceTrack: nextVoice };
  }

  // 场景 B：多段音频按顺序 1 对 1 贴合各页 PPT
  let cursor = introOffset;
  const maxPairs = Math.min(nextMain.length, sortedAudio.length);

  for (let i = 0; i < maxPairs; i++) {
    const audio = sortedAudio[i];
    const dur = Math.max(500, audio.durationMs ?? 5000);
    const clipId = uid('aud');

    nextMain[i].durationMs = dur;
    nextMain[i].linkedAudioClipId = clipId;

    nextVoice.push({
      id: clipId,
      assetId: audio.id,
      label: audio.name,
      startMs: cursor,
      trimInMs: 0,
      trimOutMs: dur,
      volume: 1.0,
      muted: false,
      fadeInMs: 50,
      fadeOutMs: 80,
      loopEnabled: false,
      duckingEnabled: false,
    });

    cursor += dur;
  }

  // 多余的音频按顺序接到后面
  for (let i = maxPairs; i < sortedAudio.length; i++) {
    const audio = sortedAudio[i];
    const dur = Math.max(500, audio.durationMs ?? 5000);
    nextVoice.push({
      id: uid('aud'),
      assetId: audio.id,
      label: audio.name,
      startMs: cursor,
      trimInMs: 0,
      trimOutMs: dur,
      volume: 1.0,
      muted: false,
      fadeInMs: 50,
      fadeOutMs: 80,
      loopEnabled: false,
      duckingEnabled: false,
    });
    cursor += dur;
  }

  return { mainTrack: nextMain, voiceTrack: nextVoice };
}

/**
 * 将主轨道中有关联音频的片段重新按顺序紧密排列（用于拖拽排序后保持音画同步）
 */
export function repackLinkedAudio(
  cover: CoverConfig,
  mainTrack: MainClip[],
  voiceTrack: AudioClip[]
): AudioClip[] {
  const voiceMap = new Map(voiceTrack.map((v) => [v.id, { ...v }]));
  const introOffset = cover.assetId && cover.introDurationMs > 0 ? cover.introDurationMs : 0;
  let cursor = introOffset;
  const linkedIds = new Set<string>();

  for (const clip of mainTrack) {
    if (clip.linkedAudioClipId && voiceMap.has(clip.linkedAudioClipId)) {
      const audio = voiceMap.get(clip.linkedAudioClipId)!;
      audio.startMs = cursor;
      voiceMap.set(audio.id, audio);
      linkedIds.add(audio.id);
    }
    cursor += Math.max(200, clip.durationMs);
  }

  // 保留未绑定的音频片段原位置
  return voiceTrack.map((v) => voiceMap.get(v.id) ?? v).sort((a, b) => a.startMs - b.startMs);
}

/**
 * 根据时间点把指定音频片段切分为两段
 */
export function splitAudioClipAt(
  list: AudioClip[],
  clipId: string,
  atMs: number
): AudioClip[] {
  const idx = list.findIndex((c) => c.id === clipId);
  if (idx === -1) return list;

  const target = list[idx];
  const dur = audioClipDuration(target);
  // 片段在时间轴上的相对位置换算回源音频时间时需乘倍速（时间轴时长 = 源时长 / speed）
  const speed = Math.max(0.25, Math.min(4, target.speed ?? 1));
  const rel = atMs - target.startMs;
  const relSourceMs = rel * speed;

  // 保护边界：切分位置必须距离首尾至少 200ms
  if (rel < 200 || rel > dur - 200) {
    return list;
  }

  const first: AudioClip = {
    ...target,
    trimOutMs: target.trimInMs + relSourceMs,
    fadeOutMs: 0,
  };
  const second: AudioClip = {
    ...target,
    id: uid('aud'),
    startMs: target.startMs + rel,
    trimInMs: target.trimInMs + relSourceMs,
    fadeInMs: 0,
  };

  const next = [...list];
  next.splice(idx, 1, first, second);
  return next;
}
