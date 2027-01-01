/**
 * 轻量级音频实时电平（VU）共享寄存器（避免播放时 60fps 触发全站 Zustand 重渲染）
 */

export interface AudioMeterLevels {
  voice: number;
  bgm: number;
}

const currentLevels: AudioMeterLevels = { voice: 0, bgm: 0 };

export function setAudioMeterLevels(voice: number, bgm: number): void {
  currentLevels.voice = Math.max(0, Math.min(1, voice));
  currentLevels.bgm = Math.max(0, Math.min(1, bgm));
}

export function getAudioMeterLevels(): AudioMeterLevels {
  return currentLevels;
}
