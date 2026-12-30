import { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { backend, isTauriRuntime } from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';

/**
 * 时间线原地补录旁白按钮（参考 DogSC 对着画面补旁白）
 * - 点击麦克风：从当前播放头位置开始静音播放画面，同时录制麦克风
 * - 实时显示麦克风电平条
 * - 再次点击（或按空格）停止并自动转码插入人声轨
 * - 按 Esc 放弃本次补录
 */
export function VoiceoverPunchInButton() {
  const { bi } = useI18n();
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [level, setLevel] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);

  const sessionIdRef = useRef<string | null>(null);
  const startMsRef = useRef<number>(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const uploadQueueRef = useRef<Promise<void>>(Promise.resolve());
  const discardedRef = useRef(false);

  const cleanupMedia = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setLevel(0);
    setElapsedSec(0);
  };

  useEffect(() => {
    return () => {
      discardedRef.current = true;
      useProjectStore.getState().setMutePreviewAudio(false);
      try {
        recorderRef.current?.stop();
      } catch {
        // ignore
      }
      cleanupMedia();
    };
  }, []);

  const stopPunchIn = async (discard: boolean) => {
    if (!recording || busy) return;
    discardedRef.current = discard;
    setBusy(true);
    const store = useProjectStore.getState();
    store.setIsPlaying(false);
    store.setMutePreviewAudio(false);

    const rec = recorderRef.current;
    const sid = sessionIdRef.current;
    const insertStartMs = startMsRef.current;

    if (rec && rec.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        rec.addEventListener('stop', () => resolve(), { once: true });
        rec.stop();
      });
    }
    recorderRef.current = null;
    cleanupMedia();

    await uploadQueueRef.current;

    if (sid) {
      if (discard) {
        await backend.recordDiscardSession(sid).catch(() => {});
        store.showToast('info', bi('已放弃本次补录旁白', 'Voiceover punch-in discarded'));
      } else {
        try {
          const result = await backend.recordFinalize({
            sessionId: sid,
            mode: 'screen_mic',
            fps: store.project.meta.fps,
            hasScreen: false,
            hasCamera: false,
            hasMic: true,
          });
          if (result.micAsset) {
            store.addVoiceoverClipAt(result.micAsset, insertStartMs);
            store.showToast(
              'success',
              bi('旁白已插入当前播放头位置', 'Voiceover inserted at playhead')
            );
          }
        } catch (err) {
          store.showToast(
            'error',
            bi(`补录旁白转码失败：${String(err)}`, `Voiceover finalize failed: ${String(err)}`)
          );
        }
      }
    }

    sessionIdRef.current = null;
    setRecording(false);
    setBusy(false);
  };

  // 录制期间按 Esc 放弃，按 Space 停止并添加
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        stopPunchIn(true);
      } else if (e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        stopPunchIn(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, busy]);

  const startPunchIn = async () => {
    const store = useProjectStore.getState();
    if (!isTauriRuntime()) {
      store.showToast(
        'info',
        bi('请在桌面端 Tauri 窗口中使用补录旁白', 'Voiceover punch-in requires desktop app')
      );
      return;
    }
    try {
      setBusy(true);
      discardedRef.current = false;
      const session = await backend.recordStartSession();
      sessionIdRef.current = session.sessionId;
      startMsRef.current = Math.round(store.playheadMs);

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      streamRef.current = stream;

      // 实时音量电平指示
      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const pump = () => {
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i += 1) sum += data[i];
        setLevel(Math.min(1, sum / (data.length * 90)));
        rafRef.current = requestAnimationFrame(pump);
      };
      rafRef.current = requestAnimationFrame(pump);

      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';
      const rec = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 192_000 });
      uploadQueueRef.current = Promise.resolve();
      rec.ondataavailable = (ev) => {
        if (!ev.data || ev.data.size === 0 || discardedRef.current) return;
        const sid = sessionIdRef.current;
        if (!sid) return;
        const blob = ev.data;
        uploadQueueRef.current = uploadQueueRef.current.then(async () => {
          const buf = new Uint8Array(await blob.arrayBuffer());
          await backend.recordAppendChunk(sid, 'mic', buf);
        });
      };
      recorderRef.current = rec;
      rec.start(500);

      const t0 = Date.now();
      timerRef.current = window.setInterval(() => {
        setElapsedSec(Math.floor((Date.now() - t0) / 1000));
      }, 250);

      setRecording(true);
      setBusy(false);

      // 同步静音预览音轨并开始播放时间轴（供看着画面配音且防止串音）
      store.setMutePreviewAudio(true);
      if (store.getTotalDurationMs() > store.playheadMs + 100) {
        store.setIsPlaying(true);
      }
      store.showToast(
        'info',
        bi('正在补录旁白（已自动静音原音轨）：按空格停止并插入，按 Esc 放弃', 'Recording VO (audio muted): Space to save, Esc to cancel')
      );
    } catch (err) {
      store.setMutePreviewAudio(false);
      cleanupMedia();
      if (sessionIdRef.current) {
        backend.recordDiscardSession(sessionIdRef.current).catch(() => {});
        sessionIdRef.current = null;
      }
      setBusy(false);
      store.showToast(
        'error',
        bi(`无法启动麦克风补录：${String(err)}`, `Mic punch-in failed: ${String(err)}`)
      );
    }
  };

  if (recording) {
    return (
      <div className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-rose-500/20 border border-rose-500/50 text-rose-200 text-[10px]">
        <span className="w-1.5 h-1.5 rounded-full bg-rose-400 animate-pulse" />
        <span className="tabular-nums font-mono">{elapsedSec}s</span>
        <div className="w-10 h-1.5 rounded-full bg-black/40 overflow-hidden">
          <div
            className="h-full bg-rose-400 transition-[width] duration-75"
            style={{ width: `${Math.round(level * 100)}%` }}
          />
        </div>
        <button
          onClick={() => stopPunchIn(false)}
          disabled={busy}
          className="px-1 py-0.5 rounded bg-rose-500/30 hover:bg-rose-500/50 text-white flex items-center gap-0.5"
          title={bi('停止并插入旁白 (Space)', 'Stop & insert voiceover (Space)')}
        >
          <Square className="w-2.5 h-2.5 fill-current" />
          <span>{bi('结束', 'Done')}</span>
        </button>
      </div>
    );
  }

  return (
    <button
      onClick={startPunchIn}
      disabled={busy}
      className="px-1.5 py-1 rounded text-[11px] text-rose-200 hover:bg-rose-500/15 border border-transparent hover:border-rose-500/35 flex items-center gap-1 transition disabled:opacity-40"
      title={bi(
        '对着画面原地补录旁白（从当前播放头开始录，Space 结束，Esc 放弃）',
        'Punch-in voiceover at playhead (Space to stop, Esc to cancel)'
      )}
    >
      <Mic className="w-3 h-3 text-rose-400" />
      <span className="hidden xl:inline">{bi('补录', 'VO')}</span>
    </button>
  );
}
