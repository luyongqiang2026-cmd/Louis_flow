import { useEffect, useRef } from 'react';

import { toMediaUrl } from '../lib/tauri';
import { audioClipDuration } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import type { AudioClip } from '../types/project';

/**
 * 实时多轨播放调度引擎
 * 通过 requestAnimationFrame 驱动时间轴指针前进，并管理 HTMLAudioElement 实例池
 * 精确同步配音轨道与 BGM 轨道的入出点、音量和静音状态。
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
  };

  // 将所有处于当前播放时间窗口内的音频片段与 playhead 精确同步
  const syncAudioAt = (playheadMs: number, playing: boolean) => {
    const state = useProjectStore.getState();
    const assetMap = new Map(state.project.assets.map((a) => [a.id, a]));
    const activeClips: AudioClip[] = [
      ...state.project.timeline.voiceTrack,
      ...state.project.timeline.bgmTrack,
    ];
    const activeIds = new Set(activeClips.map((c) => c.id));

    // 清理已经被删除的音频元素
    for (const [id, el] of audioPoolRef.current.entries()) {
      if (!activeIds.has(id)) {
        el.pause();
        el.src = '';
        audioPoolRef.current.delete(id);
      }
    }

    for (const clip of activeClips) {
      const asset = assetMap.get(clip.assetId);
      if (!asset) continue;
      const dur = audioClipDuration(clip);
      const inRange = playheadMs >= clip.startMs && playheadMs < clip.startMs + dur;

      let el = audioPoolRef.current.get(clip.id);
      if (!inRange || clip.muted || state.mutePreviewAudio || clip.volume <= 0.001 || !playing) {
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

      const relMs = playheadMs - clip.startMs;
      const targetSec = (clip.trimInMs + relMs * speed) / 1000;

      // 简单计算淡入淡出包络音量
      let gain = Math.min(1, Math.max(0, clip.volume));
      if (clip.fadeInMs > 0 && relMs < clip.fadeInMs) {
        gain *= relMs / clip.fadeInMs;
      }
      if (clip.fadeOutMs > 0 && dur - relMs < clip.fadeOutMs) {
        gain *= Math.max(0, (dur - relMs) / clip.fadeOutMs);
      }
      el.volume = Math.max(0, Math.min(1, gain));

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
