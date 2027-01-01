import { useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Camera,
  CheckCircle2,
  CircleDot,
  Cpu,
  FileText,
  Focus,
  Image as ImageIcon,
  Loader2,
  Mic,
  Minimize2,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ScanFace,
  Settings2,
  Sparkles,
  Square,
  Video,
  X,
} from 'lucide-react';

import {
  LightweightFaceTracker,
  getCropAspectValue,
  type CameraCropRatio,
} from '../lib/faceTracker';
import { useI18n } from '../lib/i18n';
import { backend, isTauriRuntime, onProgress, onRecordHotkey, pickImageFiles, toMediaUrl } from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';
import type {
  FaceSwapHardwareReport,
  OverlayShape,
  ProgressEvent,
  RecordingMode,
} from '../types/project';

/**
 * 多路同步录制工作台弹窗（RecordStudioModal）
 * 支持 3 种录制模式、硬件档位自动检测与推荐、实时轻量美颜、实时照片虚拟形象（零显卡 30fps 语音/头部联动）
 * 与外部实时换脸虚拟摄像头直通（Deep-Live-Cam / FaceFusion / OBS）。
 *
 * @author luyongqiang
 * @date 2026-12-20
 */

interface RecordStudioModalProps {
  open: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
  onOpenFaceSwapSettings?: () => void;
}

type BeautyPreset = 'off' | 'natural' | 'soft';
type PersonaMode = 'camera' | 'avatar' | 'vcam';

const VCAM_REGEX = /obs|deep|live|facefusion|broadcast|vtube|snap|manycam|virtual|camo|iriun/i;

interface BeautySettings {
  smooth: number; // 0..100 磨皮柔化
  bright: number; // 0..100 提亮气色
  warmth: number; // 0..100 暖光柔光
}

const BEAUTY_PRESETS: Record<BeautyPreset, BeautySettings> = {
  off: { smooth: 0, bright: 0, warmth: 0 },
  natural: { smooth: 45, bright: 25, warmth: 18 },
  soft: { smooth: 72, bright: 42, warmth: 32 },
};

const MODE_OPTIONS: Array<{
  id: RecordingMode;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  hasScreen: boolean;
  hasCam: boolean;
  hasMic: boolean;
}> = [
  {
    id: 'screen_cam_mic',
    titleZh: '录屏 + 摄像头 + 麦克风',
    titleEn: 'Screen + Camera + Mic',
    descZh: '录屏铺主轨、摄像头铺右下角人像框、麦克风独立人声轨',
    descEn: 'Screen on main track, camera PiP overlay, mic on voice track',
    hasScreen: true,
    hasCam: true,
    hasMic: true,
  },
  {
    id: 'cam_only',
    titleZh: '仅录摄像头口播',
    titleEn: 'Camera Talking-Head Only',
    descZh: '口播画面铺主轨（支持横屏切 9:16/3:4 人脸居中）、麦克风铺人声轨',
    descEn: 'Camera on main track (auto face-centering for 9:16/3:4) + mic',
    hasScreen: false,
    hasCam: true,
    hasMic: true,
  },
  {
    id: 'screen_mic',
    titleZh: '仅录屏 + 麦克风',
    titleEn: 'Screen + Mic Only',
    descZh: '纯屏幕演示铺主轨 + 麦克风人声轨，适合软件教程与代码演示',
    descEn: 'Clean screen capture on main track + mic voiceover track',
    hasScreen: true,
    hasCam: false,
    hasMic: true,
  },
];

function pickSupportedMime(kind: 'video' | 'audio'): string {
  const candidates =
    kind === 'video'
      ? [
          'video/webm;codecs=vp9',
          'video/webm;codecs=vp8',
          'video/webm;codecs=h264',
          'video/webm',
        ]
      : ['audio/webm;codecs=opus', 'audio/webm'];
  for (const mime of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

/** 异步延时辅助函数 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** 等待指定数量的动画帧，确保 UI 遮罩已从画面移除后再最小化或开始录屏 */
function waitFrames(count = 2): Promise<void> {
  return new Promise((resolve) => {
    let remaining = count;
    const step = () => {
      remaining -= 1;
      if (remaining <= 0) {
        resolve();
      } else {
        requestAnimationFrame(step);
      }
    };
    requestAnimationFrame(step);
  });
}

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function RecordStudioModal({
  open,
  onClose,
  onOpenSettings,
  onOpenFaceSwapSettings,
}: RecordStudioModalProps) {
  const { bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const depsStatus = useProjectStore((s) => s.depsStatus);
  const applyRecordedSession = useProjectStore((s) => s.applyRecordedSession);
  const showToast = useProjectStore((s) => s.showToast);

  const [mode, setMode] = useState<RecordingMode>('screen_cam_mic');
  const [personaMode, setPersonaMode] = useState<PersonaMode>('camera');
  const [hwReport, setHwReport] = useState<FaceSwapHardwareReport | null>(null);
  const [avatarPath, setAvatarPath] = useState<string | null>(null);
  const [avatarReady, setAvatarReady] = useState(false);
  const avatarImgRef = useRef<HTMLImageElement | null>(null);

  const [cameraShape, setCameraShape] = useState<OverlayShape>('circle');
  const [cropRatio, setCropRatio] = useState<CameraCropRatio>('1:1');
  const [autoFaceTrack, setAutoFaceTrack] = useState(true);
  const [mirrorCam, setMirrorCam] = useState(true);
  const [autoMinimize, setAutoMinimize] = useState(true);
  const [recordKeyHints, setRecordKeyHints] = useState<boolean>(() => {
    try {
      return localStorage.getItem('louisflow_record_key_hints') === '1';
    } catch {
      return false;
    }
  });

  // 实时轻量美颜参数（直接作用于摄像头 Canvas 管线，预览与录出 MP4 同步生效）
  const [beautyPreset, setBeautyPreset] = useState<BeautyPreset>('off');
  const [beauty, setBeauty] = useState<BeautySettings>(BEAUTY_PRESETS.off);
  const beautyRef = useRef<BeautySettings>(BEAUTY_PRESETS.off);
  useEffect(() => {
    beautyRef.current = beauty;
  }, [beauty]);

  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedCamId, setSelectedCamId] = useState('');
  const [selectedMicId, setSelectedMicId] = useState('');

  const [screenReady, setScreenReady] = useState(false);
  const [camReady, setCamReady] = useState(false);
  const [micReady, setMicReady] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const micLevelRef = useRef(0);
  const personaModeRef = useRef<PersonaMode>('camera');
  useEffect(() => {
    personaModeRef.current = personaMode;
  }, [personaMode]);
  const [faceLocked, setFaceLocked] = useState(false);
  const [trackerEngine, setTrackerEngine] = useState('Offline Face Track');

  const [status, setStatus] = useState<
    'idle' | 'countdown' | 'preparing' | 'recording' | 'paused' | 'finalizing'
  >('idle');
  const statusRef = useRef(status);
  useEffect(() => {
    statusRef.current = status;
  }, [status]);
  const [countdownSec, setCountdownSec] = useState(3);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [stallWarning, setStallWarning] = useState(false);
  const lastChunkAtRef = useRef<number>(0);
  useEffect(() => {
    if (status !== 'recording') {
      setStallWarning(false);
      return;
    }
    const timer = window.setInterval(() => {
      if (lastChunkAtRef.current > 0 && performance.now() - lastChunkAtRef.current > 4500) {
        setStallWarning(true);
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [status]);
  const accumulatedMsRef = useRef(0);
  const segmentStartMsRef = useRef(0);
  const hotkeyRegisteredRef = useRef({ pause: false, stop: false });
  const lastHotkeyAtRef = useRef(0);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [captureWarning, setCaptureWarning] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    backend
      .getCaptureWarning()
      .then((msg) => {
        if (active && msg) setCaptureWarning(msg);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // 口播提词器（Teleprompter）状态
  const [prompterOpen, setPrompterOpen] = useState(false);
  const [prompterEditing, setPrompterEditing] = useState(false);
  const [prompterText, setPrompterText] = useState('');
  const [prompterRunning, setPrompterRunning] = useState(false);
  const [prompterSpeed, setPrompterSpeed] = useState(36);
  const [prompterFontSize, setPrompterFontSize] = useState(22);
  const prompterScrollRef = useRef<HTMLDivElement | null>(null);

  // 提词器自动平滑滚屏
  useEffect(() => {
    if (!prompterOpen || !prompterRunning || prompterEditing) return;
    let rafId = 0;
    let lastTs = performance.now();
    let carry = 0;
    const step = (now: number) => {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      const el = prompterScrollRef.current;
      if (el) {
        carry += prompterSpeed * dt;
        const delta = Math.floor(carry);
        if (delta >= 1) {
          el.scrollTop += delta;
          carry -= delta;
        }
        if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) {
          setPrompterRunning(false);
          return;
        }
      }
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [prompterOpen, prompterRunning, prompterEditing, prompterSpeed]);

  const handleImportPptNotesToPrompter = () => {
    const assetMap = new Map(project.assets.map((a) => [a.id, a]));
    const sections = project.timeline.mainTrack
      .map((clip, idx) => {
        const note = (clip.notes || assetMap.get(clip.assetId)?.slideNotes || '').trim();
        return note ? `【${idx + 1}. ${clip.label}】\n${note}` : '';
      })
      .filter(Boolean);
    if (sections.length === 0) {
      showToast(
        'info',
        bi(
          '当前工程的 PPT 页面暂未包含演讲者备注，可直接在提词器中粘贴讲稿',
          'No PPT speaker notes found. Paste your script directly in the teleprompter.'
        )
      );
      setPrompterEditing(true);
      return;
    }
    setPrompterText(sections.join('\n\n'));
    setPrompterEditing(false);
    if (prompterScrollRef.current) prompterScrollRef.current.scrollTop = 0;
    showToast(
      'success',
      bi(`已导入 ${sections.length} 页 PPT 演讲者备注到提词器`, `Loaded ${sections.length} slide note(s) into teleprompter`)
    );
  };

  // 媒体流与录制器引用
  const screenStreamRef = useRef<MediaStream | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);

  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const rawCamVideoRef = useRef<HTMLVideoElement | null>(null);
  const camCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const beautySoftCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const trackerRef = useRef<LightweightFaceTracker | null>(null);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const micRafRef = useRef<number | null>(null);
  const countdownTimerRef = useRef<number | null>(null);

  const sessionIdRef = useRef<string | null>(null);
  const recordersRef = useRef<Array<{ name: 'screen' | 'cam' | 'mic'; rec: MediaRecorder }>>([]);
  const writeChainsRef = useRef<Record<'screen' | 'cam' | 'mic', Promise<void>>>({
    screen: Promise.resolve(),
    cam: Promise.resolve(),
    mic: Promise.resolve(),
  });
  const chunkCountsRef = useRef<Record<'screen' | 'cam' | 'mic', number>>({
    screen: 0,
    cam: 0,
    mic: 0,
  });

  const activeModeCfg = MODE_OPTIONS.find((m) => m.id === mode) ?? MODE_OPTIONS[0];
  const ffmpegReady = depsStatus?.ffmpegAvailable ?? false;

  const restoreMainWindow = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const win = getCurrentWindow();
      await win.unminimize();
      await win.setFocus();
    } catch {
      // 忽略旧权限配置下的还原失败
    }
  }, []);

  const minimizeMainWindow = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      await getCurrentWindow().minimize();
    } catch {
      // 忽略旧权限配置下的最小化失败
    }
  }, []);

  const disableHotkeys = useCallback(async () => {
    hotkeyRegisteredRef.current = { pause: false, stop: false };
    if (!isTauriRuntime()) return;
    await backend.recordSetHotkeys(false).catch(() => {});
  }, []);

  const clearCountdownTimer = useCallback(() => {
    if (countdownTimerRef.current !== null) {
      window.clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
  }, []);

  // 组件卸载时清理倒计时定时器
  useEffect(() => () => clearCountdownTimer(), [clearCountdownTimer]);

  // 切换模式时自动匹配更合理的默认裁切比例
  useEffect(() => {
    if (mode === 'screen_cam_mic') {
      setCropRatio(cameraShape === 'circle' ? '1:1' : '16:9');
    } else if (mode === 'cam_only') {
      const ar = project.meta.aspectRatio;
      if (ar === '9:16' || ar === '3:4' || ar === '16:9') {
        setCropRatio(ar);
      } else {
        setCropRatio('16:9');
      }
    }
  }, [mode, cameraShape, project.meta.aspectRatio]);

  // 枚举本机摄像头与麦克风
  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const cams = list.filter((d) => d.kind === 'videoinput');
      const mics = list.filter((d) => d.kind === 'audioinput');
      setVideoDevices(cams);
      setAudioDevices(mics);
      if (cams.length > 0 && !selectedCamId) setSelectedCamId(cams[0].deviceId);
      if (mics.length > 0 && !selectedMicId) setSelectedMicId(mics[0].deviceId);
    } catch {
      // 忽略权限未授予前的枚举失败
    }
  }, [selectedCamId, selectedMicId]);

  const stopStream = (ref: React.MutableRefObject<MediaStream | null>) => {
    if (ref.current) {
      ref.current.getTracks().forEach((t) => t.stop());
      ref.current = null;
    }
  };

  const cleanupAllMedia = useCallback(() => {
    clearCountdownTimer();
    disableHotkeys();
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (micRafRef.current !== null) {
      cancelAnimationFrame(micRafRef.current);
      micRafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    stopStream(screenStreamRef);
    stopStream(camStreamRef);
    stopStream(micStreamRef);
    setScreenReady(false);
    setCamReady(false);
    setMicReady(false);
    setMicLevel(0);
    setFaceLocked(false);
  }, [clearCountdownTimer, disableHotkeys]);

  // 打开摄像头流
  const startCameraPreview = useCallback(
    async (deviceId?: string) => {
      stopStream(camStreamRef);
      setCamReady(false);
      setErrorMsg(null);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            deviceId: deviceId ? { exact: deviceId } : undefined,
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30 },
          },
          audio: false,
        });
        camStreamRef.current = stream;
        if (rawCamVideoRef.current) {
          rawCamVideoRef.current.srcObject = stream;
          await rawCamVideoRef.current.play().catch(() => {});
        }
        setCamReady(true);
        trackerRef.current?.reset();
        refreshDevices();
      } catch (err) {
        setErrorMsg(bi(`无法打开摄像头：${String(err)}`, `Failed to open camera: ${String(err)}`));
      }
    },
    [refreshDevices, bi]
  );

  // 打开麦克风流并驱动实时电平表
  const startMicPreview = useCallback(
    async (deviceId?: string) => {
      stopStream(micStreamRef);
      if (micRafRef.current !== null) {
        cancelAnimationFrame(micRafRef.current);
        micRafRef.current = null;
      }
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      setMicReady(false);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: deviceId ? { exact: deviceId } : undefined,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
        micStreamRef.current = stream;
        setMicReady(true);
        refreshDevices();

        const ctx = new AudioContext();
        audioCtxRef.current = ctx;
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);

        const tickLevel = () => {
          analyser.getByteTimeDomainData(data);
          let sumSq = 0;
          for (let i = 0; i < data.length; i++) {
            const v = (data[i] - 128) / 128;
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / data.length);
          const lvl = Math.min(1, rms * 3.5);
          micLevelRef.current = lvl;
          setMicLevel(lvl);
          micRafRef.current = requestAnimationFrame(tickLevel);
        };
        micRafRef.current = requestAnimationFrame(tickLevel);
      } catch (err) {
        setErrorMsg(
          bi(`无法打开麦克风：${String(err)}`, `Failed to open microphone: ${String(err)}`)
        );
      }
    },
    [refreshDevices, bi]
  );

  // 选择屏幕/窗口（WebView2 原生 getDisplayMedia）
  const pickScreenSource = async () => {
    setErrorMsg(null);
    stopStream(screenStreamRef);
    setScreenReady(false);
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 30 },
        },
        audio: false,
      });
      screenStreamRef.current = stream;
      if (screenVideoRef.current) {
        screenVideoRef.current.srcObject = stream;
        await screenVideoRef.current.play().catch(() => {});
      }
      // 监听用户从系统浮动条点击“停止共享”：同时恢复主窗口方便操作
      const [track] = stream.getVideoTracks();
      if (track) {
        track.onended = () => {
          setScreenReady(false);
          screenStreamRef.current = null;
          restoreMainWindow();
        };
      }
      setScreenReady(true);
    } catch (err) {
      const msg = String(err);
      if (!msg.toLowerCase().includes('abort') && !msg.toLowerCase().includes('cancel')) {
        setErrorMsg(bi(`未获取到屏幕画面：${msg}`, `Failed to capture screen: ${msg}`));
      }
    }
  };

  // 打开弹窗时初始化跟踪器、麦克风与摄像头
  useEffect(() => {
    if (!open) {
      cleanupAllMedia();
      setStatus('idle');
      setElapsedSec(0);
      setProgress(null);
      setErrorMsg(null);
      return;
    }

    if (!trackerRef.current) {
      trackerRef.current = new LightweightFaceTracker();
    }
    setTrackerEngine(trackerRef.current.getEngineLabel());
    refreshDevices();
    startMicPreview(selectedMicId || undefined);
    if (activeModeCfg.hasCam) {
      startCameraPreview(selectedCamId || undefined);
    }
    if (isTauriRuntime()) {
      backend
        .detectFaceSwapHardware()
        .then(setHwReport)
        .catch(() => {});
    }

    return () => {
      cleanupAllMedia();
    };
    // 仅在弹窗开关时触发初始化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 切换模式时按需开关摄像头
  useEffect(() => {
    if (!open || status !== 'idle') return;
    if (activeModeCfg.hasCam && !camStreamRef.current) {
      startCameraPreview(selectedCamId || undefined);
    } else if (!activeModeCfg.hasCam && camStreamRef.current) {
      stopStream(camStreamRef);
      setCamReady(false);
    }
  }, [open, status, activeModeCfg.hasCam, selectedCamId, startCameraPreview]);

  // 摄像头 / 实时照片虚拟形象渲染循环（既驱动预览画布，又作为 captureStream 录制源）
  useEffect(() => {
    const canRenderAvatar = personaMode === 'avatar' && avatarReady && !!avatarImgRef.current;
    if (!open || !activeModeCfg.hasCam || (!camReady && !canRenderAvatar)) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }

    let lastFaceUiUpdate = 0;

    const renderLoop = () => {
      const video = rawCamVideoRef.current;
      const canvas = camCanvasRef.current;
      const tracker = trackerRef.current;
      const curPersona = personaModeRef.current;

      if (canvas && curPersona === 'avatar' && avatarImgRef.current) {
        const img = avatarImgRef.current;
        const aspect = getCropAspectValue(cropRatio, img.naturalWidth || 720, img.naturalHeight || 720);
        let outW: number;
        let outH: number;
        if (aspect >= 1) {
          outH = 720;
          outW = Math.round((outH * aspect) / 2) * 2;
        } else {
          outW = 720;
          outH = Math.round((outW / aspect) / 2) * 2;
        }
        if (canvas.width !== outW || canvas.height !== outH) {
          canvas.width = outW;
          canvas.height = outH;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const t = performance.now() / 1000;
          const lvl = micLevelRef.current;
          let swayX = Math.sin(t * 1.4) * 4;
          let swayY = Math.cos(t * 1.1) * 3 - lvl * 14;
          if (video && tracker && video.readyState >= 2 && video.videoWidth > 0 && autoFaceTrack) {
            const crop = tracker.computeCrop(video, cropRatio, true, 1.14);
            const cx = (crop.sx + crop.sw / 2) / video.videoWidth - 0.5;
            const cy = (crop.sy + crop.sh / 2) / video.videoHeight - 0.5;
            swayX = (mirrorCam ? -cx : cx) * 46;
            swayY = cy * 30 - lvl * 14;
          }
          const bounceScale = 1.04 + lvl * 0.055;

          ctx.save();
          ctx.fillStyle = '#141418';
          ctx.fillRect(0, 0, outW, outH);

          const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
          const canvasRatio = outW / Math.max(1, outH);
          let drawW = outW;
          let drawH = outH;
          if (imgRatio > canvasRatio) {
            drawH = outH * bounceScale;
            drawW = drawH * imgRatio;
          } else {
            drawW = outW * bounceScale;
            drawH = drawW / imgRatio;
          }
          ctx.translate(outW / 2 + swayX, outH / 2 + swayY);
          ctx.rotate((swayX / outW) * 0.08);
          ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
          ctx.restore();

          if (lvl > 0.06) {
            ctx.save();
            ctx.strokeStyle = `rgba(255, 255, 255, ${(0.22 + lvl * 0.55).toFixed(2)})`;
            ctx.lineWidth = Math.max(4, Math.round(outW * 0.014));
            ctx.strokeRect(4, 4, outW - 8, outH - 8);
            ctx.restore();
          }
        }
      } else if (video && canvas && tracker && video.readyState >= 2 && video.videoWidth > 0) {
        const aspect = getCropAspectValue(cropRatio, video.videoWidth, video.videoHeight);
        let outW: number;
        let outH: number;
        if (aspect >= 1) {
          outH = 720;
          outW = Math.round((outH * aspect) / 2) * 2;
        } else {
          outW = 720;
          outH = Math.round((outW / aspect) / 2) * 2;
        }
        if (canvas.width !== outW || canvas.height !== outH) {
          canvas.width = outW;
          canvas.height = outH;
        }

        const crop = tracker.computeCrop(video, cropRatio, autoFaceTrack, 1.14);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const b = beautyRef.current;
          const smoothNorm = Math.max(0, Math.min(1, b.smooth / 100));
          const brightNorm = Math.max(0, Math.min(1, b.bright / 100));
          const warmthNorm = Math.max(0, Math.min(1, b.warmth / 100));
          const hasToneFilter = smoothNorm > 0 || brightNorm > 0 || warmthNorm > 0;

          ctx.save();
          if (hasToneFilter) {
            const brightness = (1 + brightNorm * 0.24).toFixed(3);
            const contrast = (1 - smoothNorm * 0.06 + brightNorm * 0.04).toFixed(3);
            const saturate = (1 + warmthNorm * 0.14).toFixed(3);
            const sepia = (warmthNorm * 0.12).toFixed(3);
            ctx.filter = `brightness(${brightness}) contrast(${contrast}) saturate(${saturate}) sepia(${sepia})`;
          } else {
            ctx.filter = 'none';
          }

          if (mirrorCam) {
            ctx.translate(outW, 0);
            ctx.scale(-1, 1);
          }
          ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, outW, outH);
          ctx.restore();

          if (smoothNorm > 0.01) {
            if (!beautySoftCanvasRef.current) {
              beautySoftCanvasRef.current = document.createElement('canvas');
            }
            const softCanvas = beautySoftCanvasRef.current;
            const sw = Math.max(160, Math.round(outW / 2));
            const sh = Math.max(160, Math.round(outH / 2));
            if (softCanvas.width !== sw || softCanvas.height !== sh) {
              softCanvas.width = sw;
              softCanvas.height = sh;
            }
            const softCtx = softCanvas.getContext('2d');
            if (softCtx) {
              softCtx.save();
              softCtx.clearRect(0, 0, sw, sh);
              softCtx.filter = `blur(${(1.5 + smoothNorm * 4.5).toFixed(1)}px)`;
              softCtx.drawImage(canvas, 0, 0, sw, sh);
              softCtx.restore();

              ctx.save();
              ctx.filter = 'none';
              ctx.globalCompositeOperation = 'source-over';
              ctx.globalAlpha = smoothNorm * 0.34;
              ctx.drawImage(softCanvas, 0, 0, outW, outH);
              ctx.globalCompositeOperation = 'screen';
              ctx.globalAlpha = smoothNorm * 0.15;
              ctx.drawImage(softCanvas, 0, 0, outW, outH);
              ctx.restore();
            }
          }
        }

        const now = performance.now();
        if (now - lastFaceUiUpdate > 250) {
          lastFaceUiUpdate = now;
          setFaceLocked(crop.faceDetected);
        }
      }

      rafRef.current = requestAnimationFrame(renderLoop);
    };

    rafRef.current = requestAnimationFrame(renderLoop);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [open, camReady, avatarReady, personaMode, activeModeCfg.hasCam, cropRatio, autoFaceTrack, mirrorCam]);

  // 净录制计时器（暂停期间不累计时间）
  useEffect(() => {
    if (status !== 'recording') return;
    const id = window.setInterval(() => {
      const totalMs = accumulatedMsRef.current + (Date.now() - segmentStartMsRef.current);
      setElapsedSec(Math.floor(totalMs / 1000));
    }, 250);
    return () => window.clearInterval(id);
  }, [status]);

  // 监听后端转码进度
  useEffect(() => {
    if (!open || !isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    onProgress('record-progress', (p) => setProgress(p)).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [open]);

  /** 真正启动 MediaRecorder 与落盘（先彻底隐藏倒计时并完成窗口最小化，绝不把倒计时录进画面） */
  const startActualRecording = async () => {
    try {
      // 1. 先移除倒计时遮罩并等待界面完成 2 帧重绘
      setStatus('preparing');
      await waitFrames(2);

      // 2. 录屏且开启自动最小化时，先收起主窗口并等待系统最小化动画结束
      if (autoMinimize && activeModeCfg.hasScreen) {
        await minimizeMainWindow();
        await sleep(600);
      }

      // 3. 确认画面干净后，再创建录制会话并启动 MediaRecorder
      const session = await backend.recordStartSession();
      sessionIdRef.current = session.sessionId;
      writeChainsRef.current = {
        screen: Promise.resolve(),
        cam: Promise.resolve(),
        mic: Promise.resolve(),
      };
      chunkCountsRef.current = { screen: 0, cam: 0, mic: 0 };
      lastChunkAtRef.current = performance.now();
      setStallWarning(false);

      const videoMime = pickSupportedMime('video');
      const audioMime = pickSupportedMime('audio');
      const fps = Math.max(24, Math.min(60, project.meta.fps || 30));

      const recorders: Array<{ name: 'screen' | 'cam' | 'mic'; rec: MediaRecorder }> = [];

      const attachRecorder = (
        name: 'screen' | 'cam' | 'mic',
        stream: MediaStream,
        mimeType: string,
        bitsPerSecond: number
      ) => {
        const opts: MediaRecorderOptions = {
          ...(mimeType ? { mimeType } : {}),
          ...(name === 'mic'
            ? { audioBitsPerSecond: bitsPerSecond }
            : { videoBitsPerSecond: bitsPerSecond }),
        };
        const rec = new MediaRecorder(stream, opts);
        rec.ondataavailable = (ev) => {
          if (!ev.data || ev.data.size === 0 || !sessionIdRef.current) return;
          const sid = sessionIdRef.current;
          const blob = ev.data;
          chunkCountsRef.current[name] += 1;
          lastChunkAtRef.current = performance.now();
          setStallWarning(false);
          writeChainsRef.current[name] = writeChainsRef.current[name]
            .then(async () => {
              const buf = await blob.arrayBuffer();
              await backend.recordAppendChunk(sid, name, new Uint8Array(buf));
            })
            .catch((err) => {
              setErrorMsg(
                bi(`写入 ${name} 分片失败：${String(err)}`, `Failed to write ${name} chunk: ${String(err)}`)
              );
            });
        };
        recorders.push({ name, rec });
      };

      if (activeModeCfg.hasScreen && screenStreamRef.current) {
        attachRecorder('screen', screenStreamRef.current, videoMime, 5_000_000);
      }

      if (activeModeCfg.hasCam && camCanvasRef.current) {
        const camOutStream = camCanvasRef.current.captureStream(fps);
        attachRecorder('cam', camOutStream, videoMime, 3_000_000);
      }

      if (activeModeCfg.hasMic && micStreamRef.current) {
        attachRecorder('mic', micStreamRef.current, audioMime, 192_000);
      }

      recordersRef.current = recorders;
      accumulatedMsRef.current = 0;
      segmentStartMsRef.current = Date.now();
      setElapsedSec(0);
      for (const item of recorders) {
        item.rec.start(1000);
      }

      // 4. 录制正式开始后才注册 Windows 全局热键（Alt+Shift+P / Alt+Shift+S）与指针轨迹采集（供 AutoZoom）
      if (isTauriRuntime()) {
        try {
          const hk = await backend.recordSetHotkeys(true);
          hotkeyRegisteredRef.current = {
            pause: hk.pauseRegistered,
            stop: hk.stopRegistered,
          };
        } catch {
          hotkeyRegisteredRef.current = { pause: false, stop: false };
        }
        if (activeModeCfg.hasScreen) {
          backend.recordPointerControl(session.sessionId, true).catch(() => {});
          try {
            if (localStorage.getItem('louisflow_record_key_hints') === '1') {
              backend.recordKeyHintsControl(session.sessionId, true).catch(() => {});
            }
          } catch {
            // ignore
          }
        }
      }

      setStatus('recording');
    } catch (err) {
      await disableHotkeys();
      await restoreMainWindow();
      setStatus('idle');
      setErrorMsg(bi(`启动录制失败：${String(err)}`, `Failed to start recording: ${String(err)}`));
    }
  };

  /** 暂停或继续当前录制（支持全局快捷键 Alt+Shift+P 触发） */
  const handleTogglePause = async () => {
    const cur = statusRef.current;
    if (cur === 'recording') {
      accumulatedMsRef.current += Date.now() - segmentStartMsRef.current;
      setElapsedSec(Math.floor(accumulatedMsRef.current / 1000));
      for (const { rec } of recordersRef.current) {
        if (rec.state === 'recording') {
          try {
            rec.pause();
          } catch {
            // 忽略个别流不支持暂停的异常
          }
        }
      }
      setStatus('paused');
    } else if (cur === 'paused') {
      // 用户若手动切回主窗口点击「继续录制」，先自动最小化避开录制画面；全局热键恢复时已处于最小化则零延迟继续
      if (autoMinimize && activeModeCfg.hasScreen && isTauriRuntime()) {
        try {
          const alreadyMin = await getCurrentWindow().isMinimized();
          if (!alreadyMin) {
            await minimizeMainWindow();
            await sleep(450);
          }
        } catch {
          // 忽略状态读取异常
        }
      }
      segmentStartMsRef.current = Date.now();
      for (const { rec } of recordersRef.current) {
        if (rec.state === 'paused') {
          try {
            rec.resume();
          } catch {
            // 忽略恢复异常
          }
        }
      }
      setStatus('recording');
    }
  };

  /** 点击开始录制：校验前置条件 + 3 秒倒计时（可随时取消） */
  const handleStartRecording = async () => {
    if (!ffmpegReady) {
      setErrorMsg(
        bi(
          '请先在设置中安装或指定 FFmpeg，以便录制后自动转为标准 MP4。',
          'Please configure FFmpeg in Settings first to transcode recordings into MP4.'
        )
      );
      return;
    }
    if (activeModeCfg.hasScreen && !screenStreamRef.current) {
      setErrorMsg(
        bi(
          '请先点击「选择屏幕 / 窗口」指定要录制的画面。',
          'Please click "Select Screen / Window" to choose a capture source first.'
        )
      );
      return;
    }
    if (activeModeCfg.hasCam && personaMode === 'avatar' && (!avatarReady || !camCanvasRef.current)) {
      setErrorMsg(
        bi(
          '请先上传 1 张照片作为实时虚拟形象。',
          'Please upload a photo for the Live Avatar first.'
        )
      );
      return;
    }
    if (activeModeCfg.hasCam && personaMode !== 'avatar' && (!camStreamRef.current || !camCanvasRef.current)) {
      setErrorMsg(
        bi(
          '摄像头尚未就绪，请检查摄像头权限或设备选择。',
          'Camera is not ready. Check permissions or device selection.'
        )
      );
      return;
    }
    if (activeModeCfg.hasMic && !micStreamRef.current) {
      setErrorMsg(
        bi('麦克风尚未就绪，请检查麦克风权限。', 'Microphone is not ready. Check permissions.')
      );
      return;
    }

    setErrorMsg(null);
    setProgress(null);

    if (autoMinimize && activeModeCfg.hasScreen) {
      clearCountdownTimer();
      setCountdownSec(3);
      setStatus('countdown');
      let remaining = 3;
      countdownTimerRef.current = window.setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          clearCountdownTimer();
          startActualRecording();
        } else {
          setCountdownSec(remaining);
        }
      }, 1000);
    } else {
      await startActualRecording();
    }
  };

  /** 停止录制、等待分片落盘完毕并调用 FFmpeg 转码铺轨（先彻底停止采集再还原窗口，避免尾帧闪现编辑器） */
  const handleStopAndFinalize = async () => {
    const cur = statusRef.current;
    if ((cur !== 'recording' && cur !== 'paused') || !sessionIdRef.current) return;
    await disableHotkeys();
    setStatus('finalizing');
    setProgress({
      task: 'record',
      percent: 5,
      message: bi('正在封装录制分片...', 'Packaging recorded chunks...'),
      done: false,
    });

    try {
      const stopPromises = recordersRef.current.map(
        ({ rec }) =>
          new Promise<void>((resolve) => {
            if (rec.state === 'inactive') {
              resolve();
              return;
            }
            const prevStop = rec.onstop;
            rec.onstop = (ev) => {
              prevStop?.call(rec, ev);
              resolve();
            };
            rec.stop();
          })
      );
      await Promise.all(stopPromises);
      await Promise.all([
        writeChainsRef.current.screen,
        writeChainsRef.current.cam,
        writeChainsRef.current.mic,
      ]);

      // 全部流已彻底停止后，再还原主窗口展示 FFmpeg 转码进度
      await restoreMainWindow();

      const sid = sessionIdRef.current;
      const result = await backend.recordFinalize({
        sessionId: sid,
        mode,
        fps: Math.max(24, Math.min(60, project.meta.fps || 30)),
        hasScreen: activeModeCfg.hasScreen && chunkCountsRef.current.screen > 0,
        hasCamera: activeModeCfg.hasCam && chunkCountsRef.current.cam > 0,
        hasMic: activeModeCfg.hasMic && chunkCountsRef.current.mic > 0,
        cameraShape,
      });

      sessionIdRef.current = null;
      recordersRef.current = [];
      applyRecordedSession(result);
      showToast(
        'success',
        bi(
          '录制素材已转为标准 MP4 并自动铺上时间轴轨道',
          'Recording transcoded to MP4 and placed on timeline tracks'
        )
      );
      onClose();
    } catch (err) {
      await restoreMainWindow();
      setStatus('idle');
      setErrorMsg(bi(`转码入轨失败：${String(err)}`, `Transcode failed: ${String(err)}`));
    }
  };

  // 使用 ref 绑定最新回调，供全局热键与窗内快捷键安全调用
  const togglePauseRef = useRef(handleTogglePause);
  togglePauseRef.current = handleTogglePause;
  const stopAndFinalizeRef = useRef(handleStopAndFinalize);
  stopAndFinalizeRef.current = handleStopAndFinalize;

  // 监听后端 Windows 全局热键（窗口最小化时也可直接 Alt+Shift+P 暂停/继续、Alt+Shift+S 停止）
  useEffect(() => {
    if (!open || !isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    onRecordHotkey((action) => {
      const now = Date.now();
      if (now - lastHotkeyAtRef.current < 250) return;
      lastHotkeyAtRef.current = now;
      if (action === 'toggle-pause') {
        togglePauseRef.current();
      } else if (action === 'stop') {
        stopAndFinalizeRef.current();
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [open]);

  // 窗内快捷键兜底：倒计时 Esc 取消；非 Tauri 或全局热键未注册时支持 Alt+Shift+P / Alt+Shift+S
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && statusRef.current === 'countdown') {
        e.preventDefault();
        clearCountdownTimer();
        setStatus('idle');
        return;
      }
      if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return;
      const cur = statusRef.current;
      if (cur !== 'recording' && cur !== 'paused') return;
      const key = e.key.toLowerCase();
      const now = Date.now();
      if (key === 'p' && (!isTauriRuntime() || !hotkeyRegisteredRef.current.pause)) {
        e.preventDefault();
        if (now - lastHotkeyAtRef.current < 250) return;
        lastHotkeyAtRef.current = now;
        togglePauseRef.current();
      } else if (key === 's' && (!isTauriRuntime() || !hotkeyRegisteredRef.current.stop)) {
        e.preventDefault();
        if (now - lastHotkeyAtRef.current < 250) return;
        lastHotkeyAtRef.current = now;
        stopAndFinalizeRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, clearCountdownTimer]);

  const handleClose = async () => {
    if (status === 'finalizing' || status === 'preparing') return;
    if (status === 'countdown') {
      clearCountdownTimer();
      setStatus('idle');
      return;
    }
    if (status === 'recording' || status === 'paused') {
      if (
        !window.confirm(
          bi(
            '当前正在录制中，关闭将丢弃本次录制内容，确定关闭吗？',
            'Recording is in progress. Closing will discard this recording. Continue?'
          )
        )
      ) {
        return;
      }
      await disableHotkeys();
      // 先等待 MediaRecorder 触发最后一次 dataavailable/onstop 且分片写入链全部落盘，再丢弃会话，
      // 避免后端文件仍被写入时提前清理导致竞态或残留
      setStatus('finalizing');
      const recs = [...recordersRef.current];
      await Promise.all(
        recs.map(
          ({ rec }) =>
            new Promise<void>((resolve) => {
              if (rec.state === 'inactive') {
                resolve();
                return;
              }
              const prevStop = rec.onstop;
              rec.onstop = (ev) => {
                prevStop?.call(rec, ev);
                resolve();
              };
              try {
                rec.stop();
              } catch {
                resolve();
              }
            })
        )
      );
      await Promise.allSettled([
        writeChainsRef.current.screen,
        writeChainsRef.current.cam,
        writeChainsRef.current.mic,
      ]);
      const sid = sessionIdRef.current;
      if (sid) {
        await backend.recordDiscardSession(sid).catch(() => {});
        sessionIdRef.current = null;
      }
      recordersRef.current = [];
      setStatus('idle');
    }
    onClose();
  };

  const applyBeautyPreset = (preset: BeautyPreset) => {
    setBeautyPreset(preset);
    setBeauty({ ...BEAUTY_PRESETS[preset] });
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-[980px] max-h-[92vh] bg-[#161618] border border-[#2e2e34] rounded-xl shadow-2xl flex flex-col overflow-hidden relative">
        {/* 3 秒倒计时遮罩 */}
        {status === 'countdown' && (
          <div
            data-keep-dark
            className="absolute inset-0 z-30 bg-black/80 backdrop-blur-md flex flex-col items-center justify-center gap-4 p-6 text-center"
          >
            <div className="w-24 h-24 rounded-full bg-[#1f1f23] border-2 border-red-500 flex items-center justify-center text-5xl font-bold text-white tabular-nums shadow-2xl shadow-black animate-pulse">
              {countdownSec}
            </div>
            <div className="space-y-1">
              <div className="text-sm font-semibold text-white">
                {bi('即将收起主窗口并开始录制（不会录进倒计时）', 'Window will minimize before recording starts')}
              </div>
              <div className="text-xs text-zinc-400">
                {bi(
                  '录制中随时按 Alt+Shift+P 暂停/继续，Alt+Shift+S 停止录制（按 Esc 取消倒计时）',
                  'Press Alt+Shift+P to pause/resume, Alt+Shift+S to stop (Esc to cancel)'
                )}
              </div>
            </div>
            <button
              onClick={() => {
                clearCountdownTimer();
                setStatus('idle');
              }}
              className="px-4 py-1.5 rounded-md bg-white/10 hover:bg-white/20 text-xs text-zinc-200 transition"
            >
              {bi('取消倒计时', 'Cancel Countdown')}
            </button>
          </div>
        )}

        {/* 标题栏 */}
        <div className="px-5 py-3.5 border-b border-[#252529] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-rose-500/15 border border-rose-500/35 flex items-center justify-center">
              <Video className="w-4 h-4 text-rose-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <span>{bi('多路同步录制工作台', 'Multi-Track Recording Studio')}</span>
                {status === 'preparing' && (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-zinc-700/50 border border-zinc-500/40 text-zinc-200 text-[11px] font-medium">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    {bi('正在收起窗口…', 'Minimizing…')}
                  </span>
                )}
                {status === 'recording' && (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-rose-500/20 border border-rose-500/40 text-rose-300 text-[11px] font-medium tabular-nums">
                    <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
                    REC {formatTimer(elapsedSec)}
                  </span>
                )}
                {status === 'recording' && stallWarning && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/50 text-amber-200 text-[10px] font-medium">
                    {bi('疑似掉帧/卡顿', 'Frame drop / stall')}
                  </span>
                )}
                {status === 'paused' && (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[11px] font-medium tabular-nums">
                    <Pause className="w-3 h-3" />
                    PAUSED {formatTimer(elapsedSec)}
                  </span>
                )}
              </h2>
              <p className="text-[11px] text-zinc-400">
                {bi(
                  'WebView2 原生录屏 / 摄像头 / 麦克风免驱动采集，支持离线人脸居中、实时轻量美颜与 FFmpeg 自动铺轨',
                  'Native screen, camera & mic capture with offline face-centering, live beauty filter & auto FFmpeg timeline placement'
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setPrompterOpen((v) => !v)}
              className={`px-2.5 py-1.5 rounded-md border text-[11px] font-medium flex items-center gap-1.5 transition ${
                prompterOpen
                  ? 'bg-zinc-100 border-zinc-100 text-[#09090b]'
                  : 'bg-[#1f1f23] hover:bg-[#2a2a30] border-[#323238] text-zinc-200'
              }`}
              title={bi('打开/收起贴近摄像头的口播提词器', 'Toggle eye-level teleprompter')}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{bi('口播提词器', 'Teleprompter')}</span>
            </button>
              <button
                onClick={handleClose}
                disabled={status === 'finalizing' || status === 'preparing'}
                className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/5 disabled:opacity-40"
              >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 口播提词器悬浮区（位于顶部贴近摄像头，视线自然不飘移） */}
        {prompterOpen && (
          <div className="px-5 py-3 bg-[#0f0f12] border-b border-[#252529] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => {
                    if (prompterEditing) setPrompterEditing(false);
                    setPrompterRunning((r) => !r);
                  }}
                  className="px-2.5 py-1 rounded bg-zinc-100 hover:bg-white text-[#09090b] font-medium flex items-center gap-1 transition"
                >
                  {prompterRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  <span>{prompterRunning ? bi('暂停滚屏', 'Pause') : bi('开始滚屏', 'Scroll')}</span>
                </button>
                <button
                  onClick={() => {
                    setPrompterRunning(false);
                    if (prompterScrollRef.current) prompterScrollRef.current.scrollTop = 0;
                  }}
                  className="p-1 rounded bg-[#1f1f23] hover:bg-[#2a2a30] border border-[#2e2e34] text-zinc-300"
                  title={bi('回到开头', 'Reset to top')}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => {
                    setPrompterRunning(false);
                    setPrompterEditing((e) => !e);
                  }}
                  className="px-2 py-1 rounded bg-[#1f1f23] hover:bg-[#2a2a30] border border-[#2e2e34] text-zinc-200"
                >
                  {prompterEditing ? bi('完成编辑', 'Done') : bi('编辑讲稿', 'Edit Script')}
                </button>
                <button
                  onClick={handleImportPptNotesToPrompter}
                  className="px-2 py-1 rounded bg-[#1f1f23] hover:bg-[#2a2a30] border border-[#2e2e34] text-zinc-200"
                >
                  {bi('导入 PPT 备注', 'Import PPT Notes')}
                </button>
              </div>
              <div className="flex items-center gap-3 text-[10px] text-zinc-400">
                <label className="flex items-center gap-1.5">
                  <span>{bi('语速', 'Speed')}</span>
                  <input
                    type="range"
                    min={15}
                    max={95}
                    step={3}
                    value={prompterSpeed}
                    onChange={(e) => setPrompterSpeed(Number(e.target.value))}
                    className="w-16"
                  />
                  <span className="tabular-nums text-zinc-200 w-7">{prompterSpeed}</span>
                </label>
                <label className="flex items-center gap-1.5">
                  <span>{bi('字号', 'Size')}</span>
                  <input
                    type="range"
                    min={16}
                    max={34}
                    step={2}
                    value={prompterFontSize}
                    onChange={(e) => setPrompterFontSize(Number(e.target.value))}
                    className="w-16"
                  />
                  <span className="tabular-nums text-zinc-200 w-7">{prompterFontSize}px</span>
                </label>
              </div>
            </div>

            {prompterEditing ? (
              <textarea
                rows={4}
                value={prompterText}
                onChange={(e) => setPrompterText(e.target.value)}
                placeholder={bi(
                  '在此输入或粘贴口播逐字稿，或点击上方「导入 PPT 备注」自动加载各页演讲备注…',
                  'Paste your talking-head script here, or click "Import PPT Notes" above…'
                )}
                className="w-full bg-[#16161a] border border-[#32323a] rounded-lg p-2.5 text-xs text-zinc-100 outline-none leading-relaxed resize-none"
              />
            ) : (
              <div
                data-keep-dark
                className="relative rounded-lg bg-black/85 border border-[#2c2c34] overflow-hidden"
              >
                <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 h-9 border-y border-emerald-400/25 bg-emerald-500/[0.04]" />
                <div
                  ref={prompterScrollRef}
                  style={{ fontSize: `${prompterFontSize}px` }}
                  className="h-[120px] overflow-y-auto px-6 py-10 text-center font-medium text-zinc-100 leading-relaxed whitespace-pre-wrap select-text"
                >
                  {prompterText.trim()
                    ? prompterText
                    : bi(
                        '点击上方「导入 PPT 备注」或「编辑讲稿」载入提词内容，开始录制时视线直视镜头自然跟读。',
                        'Click "Import PPT Notes" or "Edit Script" above to load your teleprompter script.'
                      )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 主体内容 */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {!ffmpegReady && (
            <div className="px-3.5 py-2.5 rounded-lg bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 flex items-center justify-between gap-3">
              <span>
                {bi(
                  '未检测到 FFmpeg，录制完成后需要本地 FFmpeg 转为标准 MP4 才能铺轨。',
                  'FFmpeg not detected. Local FFmpeg is required to convert recordings into MP4.'
                )}
              </span>
              <button
                onClick={onOpenSettings}
                className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 shrink-0"
              >
                {bi('去配置 FFmpeg', 'Configure FFmpeg')}
              </button>
            </div>
          )}

          {/* 硬件自动检测与换脸模式推荐条 */}
          {hwReport && (
            <div className="px-3 py-2 rounded-lg bg-[#111113] border border-[#252529] flex items-center justify-between gap-3 text-[11px]">
              <div className="flex items-center gap-2 min-w-0">
                <Cpu className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${
                    hwReport.tier === 'high'
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : hwReport.tier === 'medium'
                        ? 'bg-amber-500/15 text-amber-300'
                        : 'bg-zinc-700/60 text-zinc-300'
                  }`}
                >
                  {hwReport.gpuName}
                  {hwReport.vramMb > 0 ? ` · ${(hwReport.vramMb / 1024).toFixed(0)}GB` : ''}
                </span>
                <span className="text-zinc-400 truncate">
                  {hwReport.recommendedRealtimeMode === 'vcam'
                    ? bi('推荐：高配可直连虚拟摄像头实时换脸，也可录完离线换脸', 'Tip: GPU ready for Live VCam or CUDA offline face swap')
                    : bi('推荐：录制用「实时照片形象」(0负担)，录完可在右侧离线照片换脸', 'Tip: Use Live Avatar (0-GPU) now or offline photo swap after recording')}
                </span>
              </div>
              {onOpenFaceSwapSettings && (
                <button
                  onClick={onOpenFaceSwapSettings}
                  className="px-2 py-1 rounded bg-[#1f1f23] hover:bg-[#2a2a30] border border-[#2e2e34] text-zinc-200 text-[10px] flex items-center gap-1 shrink-0"
                >
                  <Settings2 className="w-3 h-3" />
                  <span>{bi('换脸硬件配置', 'Face Swap Setup')}</span>
                </button>
              )}
            </div>
          )}

          {/* 1. 录制模式切换 */}
          <div className="grid grid-cols-3 gap-2.5">
            {MODE_OPTIONS.map((item) => {
              const active = mode === item.id;
              return (
                <button
                  key={item.id}
                  disabled={status !== 'idle'}
                  onClick={() => setMode(item.id)}
                  className={`text-left p-3 rounded-lg border transition disabled:opacity-60 ${
                    active
                      ? 'bg-[#222226] border-zinc-400 text-zinc-100'
                      : 'bg-[#111113] border-[#252529] text-zinc-300 hover:border-[#3a3a42]'
                  }`}
                >
                  <div className="text-xs font-medium flex items-center gap-1.5">
                    {item.hasScreen && <Monitor className="w-3.5 h-3.5 text-zinc-400" />}
                    {item.hasCam && <Camera className="w-3.5 h-3.5 text-zinc-400" />}
                    {item.hasMic && <Mic className="w-3.5 h-3.5 text-emerald-400" />}
                    <span className="truncate">{bi(item.titleZh, item.titleEn)}</span>
                  </div>
                  <p className="text-[11px] text-zinc-400 mt-1 leading-relaxed">
                    {bi(item.descZh, item.descEn)}
                  </p>
                </button>
              );
            })}
          </div>

          {/* 2. 实时画面预览区 */}
          <div
            className={`grid gap-3 ${
              activeModeCfg.hasScreen && activeModeCfg.hasCam ? 'grid-cols-[1.35fr_1fr]' : 'grid-cols-1'
            }`}
          >
            {/* 录屏预览卡片 */}
            {activeModeCfg.hasScreen && (
              <div className="bg-[#111113] border border-[#252529] rounded-lg p-3 flex flex-col gap-2.5">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-medium text-zinc-200 flex items-center gap-1.5">
                    <Monitor className="w-3.5 h-3.5 text-zinc-400" />
                    <span>{bi('屏幕 / 窗口画面', 'Screen / Window')}</span>
                    {screenReady && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                        {bi('已就绪', 'Ready')}
                      </span>
                    )}
                  </div>
                  <button
                    disabled={status !== 'idle'}
                    onClick={pickScreenSource}
                    className="px-2.5 py-1 rounded-md bg-[#222226] hover:bg-[#2c2c32] border border-[#36363e] text-zinc-100 text-[11px] disabled:opacity-40 transition"
                  >
                    {screenReady
                      ? bi('重新选择窗口', 'Change Source')
                      : bi('选择屏幕 / 窗口', 'Select Screen / Window')}
                  </button>
                </div>

                <div
                  data-keep-dark
                  className="relative aspect-video rounded-md bg-black/70 border border-[#222226] overflow-hidden flex items-center justify-center"
                >
                  <video
                    ref={screenVideoRef}
                    muted
                    playsInline
                    className={`w-full h-full object-contain ${screenReady ? 'block' : 'hidden'}`}
                  />
                  {!screenReady && (
                    <div className="text-center space-y-2 px-4">
                      <Monitor className="w-8 h-8 text-zinc-600 mx-auto" />
                      <div className="text-xs text-zinc-400">
                        {bi(
                          '点击右上角「选择屏幕 / 窗口」挑选要录制的显示器或软件窗口',
                          'Click "Select Screen / Window" to choose a display or app window'
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                  <span>
                    {bi(
                      '提示：此框仅作预览监视，开始录制后直接切到目标窗口正常操作即可',
                      'Tip: Preview only. Switch directly to the shared window to interact once recording starts.'
                    )}
                  </span>
                </div>

                <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer select-none pt-0.5">
                  <input
                    type="checkbox"
                    disabled={status !== 'idle'}
                    checked={autoMinimize}
                    onChange={(e) => setAutoMinimize(e.target.checked)}
                    className="accent-zinc-200"
                  />
                  <Minimize2 className="w-3 h-3 text-zinc-400" />
                  <span>
                    {bi(
                      '开始录制后 3 秒倒计时并自动最小化主窗口（防遮挡目标窗口）',
                      '3s countdown & auto-minimize main window on start'
                    )}
                  </span>
                </label>

                <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer select-none pt-0.5">
                  <input
                    type="checkbox"
                    disabled={status !== 'idle'}
                    checked={recordKeyHints}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setRecordKeyHints(next);
                      try {
                        localStorage.setItem('louisflow_record_key_hints', next ? '1' : '0');
                      } catch {
                        // ignore
                      }
                    }}
                    className="accent-indigo-400"
                  />
                  <span>
                    {bi(
                      '记录组合快捷键提示（仅 Ctrl / Alt / Win 组合键，不记录普通打字内容）',
                      'Record shortcut hints HUD (Ctrl/Alt/Win combos only, no typed text)'
                    )}
                  </span>
                </label>
              </div>
            )}

            {/* 摄像头 + 人脸居中 + 实时美颜预览卡片 */}
            {activeModeCfg.hasCam && (
              <div className="bg-[#111113] border border-[#252529] rounded-lg p-3 flex flex-col gap-2.5">
                {/* 实时出镜 / 照片虚拟形象 / 虚拟摄像头直通切换 */}
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      { id: 'camera', zh: '真人出镜', en: 'Real Cam' },
                      { id: 'avatar', zh: '实时照片形象', en: 'Live Avatar' },
                      { id: 'vcam', zh: '换脸虚拟摄像头', en: 'Live VCam' },
                    ] as Array<{ id: PersonaMode; zh: string; en: string }>
                  ).map((p) => (
                    <button
                      key={p.id}
                      disabled={status !== 'idle'}
                      onClick={() => {
                        setPersonaMode(p.id);
                        if (p.id === 'vcam') {
                          const vcam = videoDevices.find((d) => VCAM_REGEX.test(d.label));
                          if (vcam) {
                            setSelectedCamId(vcam.deviceId);
                            startCameraPreview(vcam.deviceId);
                          }
                        }
                      }}
                      className={`py-1 rounded border text-[10px] font-medium transition ${
                        personaMode === p.id
                          ? 'bg-zinc-100 border-zinc-100 text-[#09090b]'
                          : 'bg-[#161618] border-[#2e2e34] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {bi(p.zh, p.en)}
                    </button>
                  ))}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-medium text-zinc-200 flex items-center gap-1.5">
                    {personaMode === 'avatar' ? (
                      <ScanFace className="w-3.5 h-3.5 text-zinc-400" />
                    ) : (
                      <Camera className="w-3.5 h-3.5 text-zinc-400" />
                    )}
                    <span>
                      {personaMode === 'avatar'
                        ? bi('照片虚拟形象', 'Live Photo Avatar')
                        : personaMode === 'vcam'
                          ? bi('虚拟摄像头直通', 'Virtual Camera')
                          : bi('摄像头预览', 'Camera Preview')}
                    </span>
                    {autoFaceTrack && personaMode !== 'avatar' && (
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded flex items-center gap-1 ${
                          faceLocked
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-zinc-700/60 text-zinc-400'
                        }`}
                      >
                        <Focus className="w-2.5 h-2.5" />
                        {faceLocked ? bi('已锁定人脸', 'Face Locked') : bi('跟拍待机', 'Tracking')}
                      </span>
                    )}
                  </div>
                  {personaMode === 'avatar' ? (
                    <button
                      disabled={status !== 'idle'}
                      onClick={async () => {
                        const paths = await pickImageFiles(false);
                        if (!paths[0]) return;
                        const img = new Image();
                        img.crossOrigin = 'anonymous';
                        img.onload = () => {
                          avatarImgRef.current = img;
                          setAvatarPath(paths[0]);
                          setAvatarReady(true);
                        };
                        img.src = toMediaUrl(paths[0]);
                      }}
                      className="px-2 py-1 rounded bg-[#222226] hover:bg-[#2c2c32] border border-[#36363e] text-[11px] text-zinc-100 flex items-center gap-1"
                    >
                      <ImageIcon className="w-3 h-3" />
                      <span>{avatarPath ? bi('更换照片', 'Change Photo') : bi('上传形象照', 'Upload Photo')}</span>
                    </button>
                  ) : (
                    <select
                      disabled={status !== 'idle'}
                      value={selectedCamId}
                      onChange={(e) => {
                        setSelectedCamId(e.target.value);
                        startCameraPreview(e.target.value);
                      }}
                      className="max-w-[165px] bg-[#161618] border border-[#2e2e34] rounded px-2 py-1 text-[11px] text-zinc-200 outline-none"
                    >
                      {videoDevices.length === 0 && (
                        <option value="">{bi('默认摄像头', 'Default Camera')}</option>
                      )}
                      {videoDevices.map((d, i) => {
                        const isVcam = VCAM_REGEX.test(d.label);
                        return (
                          <option key={d.deviceId || i} value={d.deviceId}>
                            {isVcam ? '[VCam] ' : ''}
                            {d.label || bi(`摄像头 ${i + 1}`, `Camera ${i + 1}`)}
                          </option>
                        );
                      })}
                    </select>
                  )}
                </div>

                {personaMode === 'vcam' && (
                  <div className="text-[10px] text-zinc-400 bg-[#161618] border border-[#252529] rounded px-2 py-1.5 leading-relaxed">
                    {bi(
                      '启动 Deep-Live-Cam / FaceFusion Live / OBS 虚拟摄像头后，点击下方刷新图标并在下拉框选择对应 [VCam] 设备即可实时换脸录制。',
                      'Start Deep-Live-Cam / FaceFusion Live / OBS Virtual Camera, click refresh below, and select the [VCam] device.'
                    )}
                  </div>
                )}

                {/* 隐藏原始摄像头 video 供 Canvas 裁切 */}
                <video ref={rawCamVideoRef} muted playsInline className="hidden" />

                <div
                  data-keep-dark
                  className="relative aspect-video rounded-md bg-black/75 border border-[#222226] overflow-hidden flex items-center justify-center p-2"
                >
                  <canvas
                    ref={camCanvasRef}
                    className={`max-h-full max-w-full object-contain transition-all ${
                      (personaMode === 'avatar' ? avatarReady : camReady) ? 'block' : 'hidden'
                    } ${
                      mode === 'screen_cam_mic' && cameraShape === 'circle'
                        ? 'rounded-full ring-2 ring-white/85 aspect-square'
                        : mode === 'screen_cam_mic' && cameraShape === 'rounded'
                          ? 'rounded-2xl ring-1 ring-white/40'
                          : 'rounded-md'
                    }`}
                  />
                  {!(personaMode === 'avatar' ? avatarReady : camReady) && (
                    <div className="text-center space-y-1.5 text-zinc-500 px-3">
                      {personaMode === 'avatar' ? (
                        <>
                          <ScanFace className="w-7 h-7 mx-auto" />
                          <div className="text-xs">
                            {bi('点击右上角「上传形象照」，0 显卡负担 30fps 语音/头部联动', 'Click "Upload Photo" for 0-GPU 30fps voice & head reactive avatar')}
                          </div>
                        </>
                      ) : (
                        <>
                          <Camera className="w-7 h-7 mx-auto" />
                          <div className="text-xs">
                            {bi('正在初始化摄像头...', 'Initializing camera...')}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* 跟拍与镜像参数行 */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <label className="inline-flex items-center gap-1.5 text-zinc-200 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={autoFaceTrack}
                      onChange={(e) => {
                        setAutoFaceTrack(e.target.checked);
                        trackerRef.current?.reset();
                      }}
                      className="accent-zinc-200"
                    />
                    <span>{bi('自动人脸居中', 'Auto Face-Center')}</span>
                    <span className="text-[10px] text-zinc-500">({trackerEngine})</span>
                  </label>

                  <label className="inline-flex items-center gap-1.5 text-zinc-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={mirrorCam}
                      onChange={(e) => setMirrorCam(e.target.checked)}
                      className="accent-zinc-200"
                    />
                    <span>{bi('镜像', 'Mirror')}</span>
                  </label>
                </div>

                {/* 画幅与人像框形状 */}
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <span className="text-[11px] text-zinc-400">{bi('画幅：', 'Crop:')}</span>
                  {(['1:1', '16:9', '3:4', '9:16'] as CameraCropRatio[]).map((r) => (
                    <button
                      key={r}
                      disabled={status !== 'idle'}
                      onClick={() => setCropRatio(r)}
                      className={`px-2 py-0.5 rounded text-[11px] border transition ${
                        cropRatio === r
                          ? 'bg-zinc-100 border-zinc-100 text-[#09090b]'
                          : 'bg-[#161618] border-[#2e2e34] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {r}
                    </button>
                  ))}

                  {mode === 'screen_cam_mic' && (
                    <>
                      <span className="text-[11px] text-zinc-400 ml-auto">
                        {bi('形状：', 'Shape:')}
                      </span>
                      {(
                        [
                          { v: 'circle', zh: '圆形', en: 'Circle' },
                          { v: 'rounded', zh: '圆角', en: 'Rounded' },
                          { v: 'rect', zh: '矩形', en: 'Rect' },
                        ] as const
                      ).map((sh) => (
                        <button
                          key={sh.v}
                          disabled={status !== 'idle'}
                          onClick={() => setCameraShape(sh.v)}
                          className={`px-2 py-0.5 rounded text-[11px] border transition ${
                            cameraShape === sh.v
                              ? 'bg-zinc-100 border-zinc-100 text-[#09090b]'
                              : 'bg-[#161618] border-[#2e2e34] text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {bi(sh.zh, sh.en)}
                        </button>
                      ))}
                    </>
                  )}
                </div>

                {/* 实时轻量美颜控制区 */}
                <div className="pt-2 border-t border-[#222226] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-zinc-300 flex items-center gap-1">
                      <Sparkles className="w-3 h-3 text-zinc-400" />
                      <span>{bi('实时轻量美颜', 'Live Beauty')}</span>
                    </span>
                    <div className="flex items-center gap-1">
                      {(
                        [
                          { id: 'off', zh: '关闭', en: 'Off' },
                          { id: 'natural', zh: '自然美颜', en: 'Natural' },
                          { id: 'soft', zh: '柔光提亮', en: 'Soft Glow' },
                        ] as const
                      ).map((p) => (
                        <button
                          key={p.id}
                          onClick={() => applyBeautyPreset(p.id)}
                          className={`px-2 py-0.5 rounded text-[10px] border transition ${
                            beautyPreset === p.id
                              ? 'bg-zinc-100 border-zinc-100 text-[#09090b]'
                              : 'bg-[#161618] border-[#2e2e34] text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {bi(p.zh, p.en)}
                        </button>
                      ))}
                    </div>
                  </div>

                  {(beauty.smooth > 0 || beauty.bright > 0 || beauty.warmth > 0) && (
                    <div className="grid grid-cols-3 gap-2 text-[10px] text-zinc-400">
                      <label className="space-y-0.5">
                        <div className="flex justify-between">
                          <span>{bi('磨皮', 'Smooth')}</span>
                          <span className="tabular-nums text-zinc-200">{beauty.smooth}%</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={beauty.smooth}
                          onChange={(e) =>
                            setBeauty((prev) => ({ ...prev, smooth: Number(e.target.value) }))
                          }
                          className="w-full"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <div className="flex justify-between">
                          <span>{bi('提亮', 'Bright')}</span>
                          <span className="tabular-nums text-zinc-200">{beauty.bright}%</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={beauty.bright}
                          onChange={(e) =>
                            setBeauty((prev) => ({ ...prev, bright: Number(e.target.value) }))
                          }
                          className="w-full"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <div className="flex justify-between">
                          <span>{bi('暖光', 'Warm')}</span>
                          <span className="tabular-nums text-zinc-200">{beauty.warmth}%</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={beauty.warmth}
                          onChange={(e) =>
                            setBeauty((prev) => ({ ...prev, warmth: Number(e.target.value) }))
                          }
                          className="w-full"
                        />
                      </label>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 3. 麦克风设备与实时音量电平条 */}
          <div className="bg-[#111113] border border-[#252529] rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Mic className={`w-4 h-4 shrink-0 ${micReady ? 'text-emerald-400' : 'text-zinc-500'}`} />
              <span className="text-xs text-zinc-200 shrink-0">{bi('麦克风', 'Mic')}</span>
              <select
                disabled={status !== 'idle'}
                value={selectedMicId}
                onChange={(e) => {
                  setSelectedMicId(e.target.value);
                  startMicPreview(e.target.value);
                }}
                className="max-w-[260px] bg-[#161618] border border-[#2e2e34] rounded px-2 py-1 text-xs text-zinc-200 outline-none"
              >
                {audioDevices.length === 0 && (
                  <option value="">{bi('默认麦克风', 'Default Microphone')}</option>
                )}
                {audioDevices.map((d, i) => (
                  <option key={d.deviceId || i} value={d.deviceId}>
                    {d.label || bi(`麦克风 ${i + 1}`, `Microphone ${i + 1}`)}
                  </option>
                ))}
              </select>
              <button
                disabled={status !== 'idle'}
                onClick={refreshDevices}
                title={bi('刷新音视频设备列表', 'Refresh audio/video devices')}
                className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/5 disabled:opacity-40"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-2 w-48">
              <span className="text-[10px] text-zinc-500 shrink-0">{bi('电平', 'Level')}</span>
              <div className="flex-1 h-2 rounded-full bg-[#1f1f23] overflow-hidden">
                <div
                  className={`h-full transition-all duration-75 ${
                    micLevel > 0.85
                      ? 'bg-rose-500'
                      : micLevel > 0.6
                        ? 'bg-amber-400'
                        : 'bg-emerald-400'
                  }`}
                  style={{ width: `${Math.round(micLevel * 100)}%` }}
                />
              </div>
            </div>
          </div>

          {/* 转码进度与错误提示 */}
          {status === 'finalizing' && progress && (
            <div className="bg-[#1b1b1f] border border-[#323238] rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between text-xs text-zinc-200">
                <span className="flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {progress.message}
                </span>
                <span className="tabular-nums">{Math.round(progress.percent)}%</span>
              </div>
              <div className="h-1.5 rounded-full bg-black/40 overflow-hidden">
                <div
                  className="h-full bg-zinc-200 transition-all duration-200"
                  style={{ width: `${Math.max(4, Math.min(100, progress.percent))}%` }}
                />
              </div>
            </div>
          )}

          {captureWarning && (
            <div className="px-3.5 py-2.5 rounded-lg bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200">
              {captureWarning}
            </div>
          )}

          {errorMsg && (
            <div className="px-3.5 py-2.5 rounded-lg bg-rose-500/10 border border-rose-500/35 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="px-5 py-3.5 border-t border-[#252529] bg-[#131315] flex items-center justify-between gap-3">
          <div className="text-[11px] text-zinc-400 flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="truncate">
              {status === 'recording' || status === 'paused'
                ? bi(
                    '全局快捷键：Alt+Shift+P 暂停/继续 · Alt+Shift+S 停止并铺轨（最小化时有效）',
                    'Global hotkeys: Alt+Shift+P pause/resume · Alt+Shift+S stop (works minimized)'
                  )
                : bi(
                    '录制前自动收起窗口不录倒计时 · 录制中 Alt+Shift+P 暂停/继续 · Alt+Shift+S 停止',
                    'Hides before capture · Alt+Shift+P pause/resume · Alt+Shift+S stop'
                  )}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={handleClose}
              disabled={status === 'finalizing' || status === 'preparing'}
              className="px-3.5 py-1.5 rounded-md text-xs text-zinc-300 hover:text-white hover:bg-white/5 disabled:opacity-40"
            >
              {bi('取消', 'Cancel')}
            </button>

            {status === 'idle' && (
              <button
                onClick={handleStartRecording}
                disabled={!ffmpegReady}
                className="px-4 py-1.5 rounded-md text-xs font-medium text-white bg-red-600 hover:bg-red-500 disabled:opacity-40 flex items-center gap-1.5 transition"
              >
                <CircleDot className="w-3.5 h-3.5" />
                <span>{bi('开始录制', 'Start Recording')}</span>
              </button>
            )}

            {status === 'preparing' && (
              <button
                disabled
                className="px-4 py-1.5 rounded-md text-xs font-medium text-zinc-100 bg-[#2a2a30] flex items-center gap-1.5"
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{bi('正在收起窗口…', 'Minimizing…')}</span>
              </button>
            )}

            {(status === 'recording' || status === 'paused') && (
              <>
                <button
                  onClick={handleTogglePause}
                  className={`px-3.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition border ${
                    status === 'paused'
                      ? 'bg-amber-500/20 hover:bg-amber-500/30 border-amber-500/40 text-amber-200'
                      : 'bg-[#222226] hover:bg-[#2c2c32] border-[#323238] text-zinc-100'
                  }`}
                  title={bi('全局快捷键：Alt+Shift+P', 'Global hotkey: Alt+Shift+P')}
                >
                  {status === 'paused' ? (
                    <>
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>{bi('继续录制', 'Resume')} (Alt+Shift+P)</span>
                    </>
                  ) : (
                    <>
                      <Pause className="w-3.5 h-3.5" />
                      <span>{bi('暂停录制', 'Pause')} (Alt+Shift+P)</span>
                    </>
                  )}
                </button>
                <button
                  onClick={handleStopAndFinalize}
                  className="px-4 py-1.5 rounded-md text-xs font-medium text-white bg-rose-600 hover:bg-rose-500 flex items-center gap-1.5 transition"
                  title={bi('全局快捷键：Alt+Shift+S', 'Global hotkey: Alt+Shift+S')}
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>
                    {bi(
                      `停止并铺轨 (${formatTimer(elapsedSec)})`,
                      `Stop & Place (${formatTimer(elapsedSec)})`
                    )}
                  </span>
                </button>
              </>
            )}

            {status === 'finalizing' && (
              <button
                disabled
                className="px-4 py-1.5 rounded-md text-xs font-medium text-zinc-100 bg-[#2a2a30] flex items-center gap-1.5"
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{bi('FFmpeg 转码入轨中...', 'Transcoding with FFmpeg...')}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
