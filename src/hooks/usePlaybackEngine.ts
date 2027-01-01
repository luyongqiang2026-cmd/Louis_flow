import { useEffect, useRef } from 'react';

import { evalVolumeEnvelope } from '../lib/audioEnvelope';
import { setAudioMeterLevels } from '../lib/audioMeter';
import { toMediaUrl } from '../lib/tauri';
import { audioClipDuration } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import type { AudioClip } from '../types/project';

/**
 * 实时多轨播放调度引擎
 * 通过 requestAnimationFrame 驱动时间轴指针前进，并管理 HTMLAudioElement 实例池
 * 精确同步配音轨道与 BGM 轨道的入出点、syncOffsetMs、Solo 独奏、音量和静音状态。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */
export function usePlaybackEngine(): void {
  const isPlaying = useProjectStore((s) => s.isPlaying);
  const audioPoolRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number>(0);

  // 暂停所有音频实例
  const pauseAllAudio = () => {
    audioPoolRef.current.forEach((el) => {
      if (!el.paused) {
        el.pause();
      }
    });
    setAudioMeterLevels(0, 0);
  };

  // 将所有处于当前播放时间窗口内的音频片段与 playhead 精确同步
  const syncAudioAt = (playheadMs: number, playing: boolean) => {
    const state = useProjectStore.getState();
    const assetMap = new Map(state.project.assets.map((a) => [a.id, a]));
    const solo = state.trackSolo;
    const taggedClips: Array<{ clip: AudioClip; track: 'voice' | 'bgm' }> = [
      ...state.project.timeline.voiceTrack.map((clip) => ({ clip, track: 'voice' as const })),
      ...state.project.timeline.bgmTrack.map((clip) => ({ clip, track: 'bgm' as const })),
    ];
    const activeIds = new Set(taggedClips.map((t) => t.clip.id));

    // 清理已经被删除的音频元素
    for (const [id, el] of audioPoolRef.current.entries()) {
      if (!activeIds.has(id)) {
        el.pause();
        el.src = '';
        audioPoolRef.current.delete(id);
      }
    }

    let voicePeak = 0;
    let bgmPeak = 0;

    for (const { clip, track } of taggedClips) {
      const asset = assetMap.get(clip.assetId);
      if (!asset) continue;
      const dur = audioClipDuration(clip);
      const effStartMs = Math.max(
        0,
        clip.startMs + Math.max(-500, Math.min(500, clip.syncOffsetMs ?? 0))
      );
      const inRange = playheadMs >= effStartMs && playheadMs < effStartMs + dur;
      const mutedBySolo = solo !== 'none' && solo !== track;

      let el = audioPoolRef.current.get(clip.id);
      if (
        !inRange ||
        clip.muted ||
        mutedBySolo ||
        state.mutePreviewAudio ||
        clip.volume <= 0.001 ||
        !playing
      ) {
        if (el && !el.paused) {
          el.pause();
        }
        continue;
      }

      if (!el) {
        el = new Audio(toMediaUrl(asset.path));
        el.preload = 'auto';
        audioPoolRef.current.set(clip.id, el);
      } else if (!el.src) {
        el.src = toMediaUrl(asset.path);
      }

      const speed = Math.max(0.25, Math.min(4, clip.speed ?? 1));
      if (Math.abs(el.playbackRate - speed) > 0.01) {
        el.playbackRate = speed;
      }

      const relMs = playheadMs - effStartMs;
      const targetSec = (clip.trimInMs + relMs * speed) / 1000;

      // 计算音量关键帧包络与淡入淡出增益
      let gain = Math.min(1, Math.max(0, evalVolumeEnvelope(clip.volumeKeyframes, relMs, clip.volume)));
      if (clip.fadeInMs > 0 && relMs < clip.fadeInMs) {
        gain *= relMs / clip.fadeInMs;
      }
      if (clip.fadeOutMs > 0 && dur - relMs < clip.fadeOutMs) {
        gain *= Math.max(0, (dur - relMs) / clip.fadeOutMs);
      }
      el.volume = Math.max(0, Math.min(1, gain));

      // 从波形峰值估算实时 VU 电平（零 WebAudio CORS 问题）
      if (asset.waveform && asset.waveform.length > 0 && asset.durationMs) {
        const frac = Math.max(0, Math.min(0.999, (targetSec * 1000) / Math.max(1, asset.durationMs)));
        const idx = Math.floor(frac * asset.waveform.length);
        const level = Math.min(1, (asset.waveform[idx] ?? 0) * gain * 1.15);
        if (track === 'voice') voicePeak = Math.max(voicePeak, level);
        else bgmPeak = Math.max(bgmPeak, level);
      } else {
        if (track === 'voice') voicePeak = Math.max(voicePeak, gain * 0.45);
        else bgmPeak = Math.max(bgmPeak, gain * 0.35);
      }

      // 漂移超过 180ms 时执行硬校准，防止频繁 seek 产生爆音
      if (Math.abs(el.currentTime - targetSec) > 0.18 * speed) {
        try {
          el.currentTime = targetSec;
        } catch {
          // 音频元数据尚未就绪时忽略一次校准
        }
      }

      if (el.paused) {
        el.play().catch(() => {
          // 忽略浏览器自动播放策略导致的瞬时报错
        });
      }
    }

    setAudioMeterLevels(voicePeak, bgmPeak);
  };

  useEffect(() => {
    if (!isPlaying) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      pauseAllAudio();
      return;
    }

    lastFrameRef.current = performance.now();

    const tick = (now: number) => {
      const state = useProjectStore.getState();
      if (!state.isPlaying) return;

      const dt = Math.min(100, now - lastFrameRef.current);
      lastFrameRef.current = now;
      const total = state.getTotalDurationMs();
      const nextMs = state.playheadMs + dt;

      if (total > 0 && nextMs >= total) {
        state.setPlayheadMs(total);
        state.setIsPlaying(false);
        pauseAllAudio();
        return;
      }

      state.setPlayheadMs(nextMs);
      syncAudioAt(nextMs, true);
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      pauseAllAudio();
    };
  }, [isPlaying]);

  // 组件卸载时彻底释放所有音频对象
  useEffect(() => {
    return () => {
      audioPoolRef.current.forEach((el) => {
        el.pause();
        el.src = '';
      });
      audioPoolRef.current.clear();
    };
  }, []);
}
