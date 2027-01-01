/**
 * 轻量 WebAudio 悬停试听音效（纯前端合成，零外部依赖，匹配 audio_engine.rs 的点击/敲击音色）
 */

let sharedCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx) {
    try {
      sharedCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (sharedCtx.state === 'suspended') {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

export function playSfxPreview(
  kind: 'click' | 'key' | 'zoom',
  variant?: string,
  volume = 0.7
): void {
  const ctx = getCtx();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const vol = Math.max(0.05, Math.min(1, volume));
    if (kind === 'click') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      if (variant === 'soft') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(760, now);
        osc.frequency.exponentialRampToValueAtTime(260, now + 0.042);
        gain.gain.setValueAtTime(0.09 * vol, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.046);
      } else if (variant === 'mechanical') {
        osc.type = 'square';
        osc.frequency.setValueAtTime(2100, now);
        osc.frequency.exponentialRampToValueAtTime(680, now + 0.025);
        gain.gain.setValueAtTime(0.075 * vol, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
      } else {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(1400, now);
        osc.frequency.exponentialRampToValueAtTime(420, now + 0.032);
        gain.gain.setValueAtTime(0.11 * vol, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.036);
      }
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.05);
    } else if (kind === 'key') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      if (variant === 'mechanical') {
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(980, now);
        osc.frequency.exponentialRampToValueAtTime(220, now + 0.034);
        gain.gain.setValueAtTime(0.06 * vol, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.038);
      } else if (variant === 'typewriter') {
        osc.type = 'square';
        osc.frequency.setValueAtTime(1450, now);
        osc.frequency.exponentialRampToValueAtTime(340, now + 0.045);
        gain.gain.setValueAtTime(0.055 * vol, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      } else if (variant === 'soft') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(420, now);
        osc.frequency.exponentialRampToValueAtTime(180, now + 0.04);
        gain.gain.setValueAtTime(0.08 * vol, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.044);
      } else {
        osc.type = 'square';
        osc.frequency.setValueAtTime(620, now);
        osc.frequency.exponentialRampToValueAtTime(190, now + 0.028);
        gain.gain.setValueAtTime(0.06 * vol, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
      }
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.055);
    } else {
      const bufferSize = Math.floor(ctx.sampleRate * 0.24);
      const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      const noise = ctx.createBufferSource();
      noise.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      if (variant === 'air') {
        filter.frequency.setValueAtTime(900, now);
        filter.frequency.exponentialRampToValueAtTime(2200, now + 0.14);
        filter.Q.setValueAtTime(1.1, now);
      } else {
        filter.frequency.setValueAtTime(260, now);
        filter.frequency.exponentialRampToValueAtTime(1300, now + 0.12);
        filter.frequency.exponentialRampToValueAtTime(340, now + 0.22);
        filter.Q.setValueAtTime(1.8, now);
      }
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.14 * vol, now + 0.07);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.23);
      noise.connect(filter).connect(gain).connect(ctx.destination);
      noise.start(now);
      noise.stop(now + 0.24);
    }
  } catch {
    // 无头/自动播放受限环境静默忽略
  }
}
