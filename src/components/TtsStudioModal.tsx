import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  Globe,
  Loader2,
  Mic2,
  Server,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { backend, isTauriRuntime, onProgress } from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';
import type {
  ProgressEvent,
  SlideTtsItem,
  TtsEngineType,
  TtsEnvStatus,
} from '../types/project';

/**
 * PPT 备注三合一神经配音工作台（TTS Studio）
 * 支持：
 * 1. Sherpa-ONNX 离线神经模型（vits-melo-tts-zh_en，纯 CPU 100% 离线中英混读，一键托管安装）
 * 2. Edge-TTS 微软神经语音（播音级中英多音色，一键托管安装）
 * 3. 本地语音克隆 / OpenAI 兼容 API（CosyVoice / GPT-SoVITS / Fish Speech / IndexTTS）
 * 4. Windows 本地 SAPI 零安装兜底
 *
 * @author luyongqiang
 * @date 2026-12-20
 */

interface TtsStudioModalProps {
  open: boolean;
  onClose: () => void;
}

const API_STORAGE_KEY = 'louisflow_tts_api_v1';

const EDGE_VOICES = [
  { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓（中文女声 · 自然亲切）' },
  { id: 'zh-CN-YunxiNeural', label: '云希（中文男声 · 知识口播）' },
  { id: 'zh-CN-YunyangNeural', label: '云扬（中文男声 · 新闻播音）' },
  { id: 'zh-CN-XiaoyiNeural', label: '晓伊（中文女声 · 活泼清晰）' },
  { id: 'zh-CN-YunjianNeural', label: '云健（中文男声 · 沉稳专业）' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', label: '晓北（中文女声 · 东北亲和）' },
  { id: 'en-US-JennyNeural', label: 'Jenny (English Female)' },
  { id: 'en-US-GuyNeural', label: 'Guy (English Male)' },
];

export function TtsStudioModal({ open, onClose }: TtsStudioModalProps) {
  const { bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const applySlidesTts = useProjectStore((s) => s.applySlidesTts);
  const showToast = useProjectStore((s) => s.showToast);

  const [envStatus, setEnvStatus] = useState<TtsEnvStatus | null>(null);
  const [engine, setEngine] = useState<TtsEngineType>('sherpa-onnx');
  const [voice, setVoice] = useState('zh-CN-XiaoxiaoNeural');
  const [rate, setRate] = useState(1.0);
  const [mirrorEndpoint, setMirrorEndpoint] = useState('');

  // 本地克隆 / OpenAI 兼容 API 配置
  const [apiBaseUrl, setApiBaseUrl] = useState('');
  const [apiModel, setApiModel] = useState('tts-1');
  const [apiVoice, setApiVoice] = useState('alloy');
  const [apiKey, setApiKey] = useState('');

  const [scripts, setScripts] = useState<Record<string, string>>({});
  const [installing, setInstalling] = useState(false);
  const [installProgress, setInstallProgress] = useState<ProgressEvent | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);

  // 打开弹窗时加载本地保存的 API 配置并检测 TTS 运行环境
  useEffect(() => {
    if (!open) return;
    try {
      const saved = localStorage.getItem(API_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.apiBaseUrl) setApiBaseUrl(parsed.apiBaseUrl);
        if (parsed.apiModel) setApiModel(parsed.apiModel);
        if (parsed.apiVoice) setApiVoice(parsed.apiVoice);
        if (parsed.apiKey) setApiKey(parsed.apiKey);
      }
    } catch {
      // ignore
    }

    setProgress(null);
    setInstallProgress(null);

    if (isTauriRuntime()) {
      backend
        .checkTtsEnv()
        .then((st) => {
          setEnvStatus(st);
          if (st.sherpaReady && st.sherpaModelReady) {
            setEngine('sherpa-onnx');
          } else if (st.edgeTtsReady) {
            setEngine('edge-tts');
          }
        })
        .catch(() => {});
    }
  }, [open]);

  // 讲稿按片段 ID 合并：保留用户本次会话已编辑的内容，仅为新出现的页面补默认备注
  useEffect(() => {
    if (!open) return;
    const assetMap = new Map(project.assets.map((a) => [a.id, a]));
    setScripts((prev) => {
      const next: Record<string, string> = {};
      for (const clip of project.timeline.mainTrack) {
        const asset = assetMap.get(clip.assetId);
        const defaultText = (clip.notes || asset?.slideNotes || asset?.slideText || '').trim();
        next[clip.id] = prev[clip.id] !== undefined ? prev[clip.id] : defaultText;
      }
      return next;
    });
  }, [open, project.assets, project.timeline.mainTrack]);

  useEffect(() => {
    if (!open || !isTauriRuntime()) return;
    let unlistenSynth: (() => void) | null = null;
    let unlistenInstall: (() => void) | null = null;
    onProgress('tts-progress', (ev) => setProgress(ev))
      .then((fn) => {
        unlistenSynth = fn;
      })
      .catch(() => {});
    onProgress('tts-install-progress', (ev) => setInstallProgress(ev))
      .then((fn) => {
        unlistenInstall = fn;
      })
      .catch(() => {});
    return () => {
      unlistenSynth?.();
      unlistenInstall?.();
    };
  }, [open]);

  if (!open) return null;

  const mainClips = project.timeline.mainTrack;
  const filledCount = mainClips.filter((c) => (scripts[c.id] || '').trim().length > 0).length;

  const sherpaFullReady = Boolean(envStatus?.sherpaReady && envStatus?.sherpaModelReady);
  const edgeReady = Boolean(envStatus?.edgeTtsReady);

  const handleInstallRuntime = async (target: 'sherpa' | 'edge') => {
    setInstalling(true);
    setInstallProgress({
      task: 'tts-install',
      percent: 4,
      message:
        target === 'sherpa'
          ? bi('正在初始化 Sherpa-ONNX 离线神经语音环境...', 'Initializing Sherpa-ONNX runtime...')
          : bi('正在安装 Edge-TTS 神经语音引擎...', 'Installing Edge-TTS engine...'),
      done: false,
    });
    try {
      const nextStatus = await backend.installTtsRuntime(target, mirrorEndpoint.trim());
      setEnvStatus(nextStatus);
      if (target === 'sherpa' && nextStatus.sherpaModelReady) {
        setEngine('sherpa-onnx');
        showToast(
          'success',
          bi('Sherpa-ONNX 离线中英神经模型已安装就绪！', 'Sherpa-ONNX offline neural model is ready!')
        );
      } else if (target === 'edge' && nextStatus.edgeTtsReady) {
        setEngine('edge-tts');
        showToast('success', bi('Edge-TTS 神经语音已安装就绪！', 'Edge-TTS is ready!'));
      }
    } catch (err) {
      showToast('error', `${bi('安装失败：', 'Install failed: ')}${String(err)}`);
    } finally {
      setInstalling(false);
    }
  };

  const handleSynthesize = async () => {
    const items: SlideTtsItem[] = mainClips
      .map((c) => ({
        clipId: c.id,
        label: c.label,
        text: (scripts[c.id] || '').trim(),
      }))
      .filter((it) => it.text.length > 0);

    if (items.length === 0) {
      showToast(
        'error',
        bi('请至少为一页 PPT 填写讲稿或演讲者备注', 'Enter narration text for at least one slide')
      );
      return;
    }

    if (engine === 'openai-api') {
      try {
        localStorage.setItem(
          API_STORAGE_KEY,
          JSON.stringify({ apiBaseUrl, apiModel, apiVoice, apiKey })
        );
      } catch {
        // ignore
      }
    }

    setRunning(true);
    setProgress({
      task: 'tts',
      percent: 5,
      message: bi('正在初始化神经语音合成引擎...', 'Initializing neural TTS engine...'),
      done: false,
    });

    try {
      const resolvedVoice =
        engine === 'sherpa-onnx'
          ? '0'
          : engine === 'openai-api'
            ? apiVoice.trim() || 'alloy'
            : engine === 'edge-tts'
              ? voice
              : voice.startsWith('en-')
                ? 'en-US'
                : 'zh-CN';

      const res = await backend.synthesizeSlidesTts({
        engine,
        voice: resolvedVoice,
        rate,
        apiBaseUrl: engine === 'openai-api' ? apiBaseUrl.trim() : null,
        apiKey: engine === 'openai-api' ? apiKey.trim() || null : null,
        apiModel: engine === 'openai-api' ? apiModel.trim() || 'tts-1' : null,
        items,
      });
      applySlidesTts(res.outputs);
      showToast(
        'success',
        bi(
          `已通过 ${res.usedEngine} 合成 ${res.outputs.length} 页配音并自动对齐页面时长`,
          `Synthesized ${res.outputs.length} slide narrations via ${res.usedEngine} and synced durations`
        )
      );
      onClose();
    } catch (e) {
      showToast('error', `${bi('TTS 配音合成失败', 'TTS synthesis failed')}: ${String(e)}`);
    } finally {
      setRunning(false);
    }
  };

  const engineCards: Array<{
    id: TtsEngineType;
    title: string;
    sub: string;
    ready?: boolean;
    icon: typeof Cpu;
  }> = [
    {
      id: 'sherpa-onnx',
      title: bi('离线神经模型', 'Offline Neural'),
      sub: bi('Sherpa-ONNX 中英 · 纯 CPU', 'Sherpa-ONNX ZH/EN · CPU'),
      ready: sherpaFullReady,
      icon: Cpu,
    },
    {
      id: 'edge-tts',
      title: bi('微软神经语音', 'Edge-TTS'),
      sub: bi('晓晓/云希播音级 · 需联网', 'Broadcast voices · Online'),
      ready: edgeReady,
      icon: Globe,
    },
    {
      id: 'openai-api',
      title: bi('本地克隆 API', 'Clone / API'),
      sub: bi('CosyVoice / GPT-SoVITS / Fish', 'OpenAI-compatible TTS'),
      ready: apiBaseUrl.trim().length > 0,
      icon: Server,
    },
    {
      id: 'windows-sapi',
      title: bi('系统兜底', 'Windows SAPI'),
      sub: bi('零安装离线（机械音）', 'Zero-install fallback'),
      ready: true,
      icon: Volume2,
    },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="w-full max-w-3xl bg-[#18181b] border border-[#2c2c32] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="px-5 py-3.5 border-b border-[#26262c] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Mic2 className="w-4 h-4 text-zinc-200" />
            <h2 className="text-sm font-semibold text-zinc-100">
              {bi('PPT 备注神经配音工作台（TTS Studio）', 'Neural Slide Narration Studio (TTS)')}
            </h2>
          </div>
          <button
            onClick={onClose}
            disabled={running || installing}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-[#27272c] disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {/* 1. 引擎选择卡片 */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {engineCards.map((card) => {
              const Icon = card.icon;
              const active = engine === card.id;
              return (
                <button
                  key={card.id}
                  disabled={running || installing}
                  onClick={() => setEngine(card.id)}
                  className={`p-2.5 rounded-lg border text-left transition ${
                    active
                      ? 'bg-[#232329] border-zinc-300 text-white'
                      : 'bg-[#121215] border-[#26262c] text-zinc-300 hover:border-[#3a3a44]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-medium flex items-center gap-1.5">
                      <Icon className="w-3.5 h-3.5 text-zinc-300" />
                      {card.title}
                    </span>
                    {card.ready && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
                  </div>
                  <div className="text-[10px] text-zinc-400 mt-1 truncate">{card.sub}</div>
                </button>
              );
            })}
          </div>

          {/* 2. 对应引擎配置与一键托管安装区 */}
          <div className="bg-[#121215] border border-[#26262c] rounded-lg p-3.5 space-y-3">
            {engine === 'sherpa-onnx' && (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-medium text-zinc-100">
                      {bi(
                        'Sherpa-ONNX 离线神经语音（MeloTTS 中英混读 · ~170MB）',
                        'Sherpa-ONNX Offline Neural TTS (MeloTTS ZH/EN · ~170MB)'
                      )}
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">
                      {sherpaFullReady
                        ? bi(
                            '模型与运行环境已就绪，100% 离线纯 CPU 高速合成，自然度远超系统语音。',
                            'Model and runtime ready. 100% offline CPU synthesis.'
                          )
                        : bi(
                            '首次使用点击右侧按钮一键自动创建独立环境并拉取中英混读模型。',
                            'Click install on the right to set up the isolated runtime & download the model.'
                          )}
                    </div>
                  </div>
                  {!sherpaFullReady && (
                    <button
                      disabled={installing || running}
                      onClick={() => handleInstallRuntime('sherpa')}
                      className="px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-[#09090b] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 shrink-0"
                    >
                      {installing ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>{bi('一键安装离线神经模型', 'One-Click Install Model')}</span>
                    </button>
                  )}
                </div>

                {!sherpaFullReady && (
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="text-zinc-400 shrink-0">
                      {bi('可选镜像站 (HF_ENDPOINT)：', 'Optional HF Mirror:')}
                    </span>
                    <input
                      value={mirrorEndpoint}
                      onChange={(e) => setMirrorEndpoint(e.target.value)}
                      placeholder={bi('留空默认官方 HuggingFace，国内网络可填镜像站地址', 'Leave empty for default HuggingFace')}
                      className="flex-1 bg-[#1b1b1f] border border-[#2f2f36] rounded px-2 py-1 text-[11px] text-zinc-200 outline-none"
                    />
                  </div>
                )}
              </div>
            )}

            {engine === 'edge-tts' && (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs text-zinc-300">
                    {edgeReady
                      ? bi('Edge-TTS 神经语音已就绪，可直接选择微软播音级音色合成。', 'Edge-TTS is ready. Choose a Microsoft neural voice below.')
                      : bi('尚未安装 Edge-TTS（仅几 MB，零显存占用），点击右侧按钮一键托管安装。', 'Edge-TTS not installed yet. Click right to install automatically.')}
                  </div>
                  {!edgeReady && (
                    <button
                      disabled={installing || running}
                      onClick={() => handleInstallRuntime('edge')}
                      className="px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-[#09090b] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 shrink-0"
                    >
                      {installing ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>{bi('一键安装 Edge-TTS', 'One-Click Install Edge-TTS')}</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] text-zinc-400 block mb-1">
                      {bi('主播音色', 'Neural Voice')}
                    </label>
                    <select
                      value={voice}
                      onChange={(e) => setVoice(e.target.value)}
                      className="w-full bg-[#1b1b1f] border border-[#2f2f36] rounded px-2 py-1.5 text-xs text-zinc-100 outline-none"
                    >
                      {EDGE_VOICES.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            )}

            {engine === 'openai-api' && (
              <div className="space-y-2.5">
                <div className="text-[11px] text-zinc-400">
                  {bi(
                    '直连本机运行的 CosyVoice / GPT-SoVITS / Fish Speech / IndexTTS 等 OpenAI 兼容 /v1/audio/speech 服务，支持用你的专属克隆音色批量配音。',
                    'Connect to local CosyVoice, GPT-SoVITS, Fish Speech, or any OpenAI-compatible /v1/audio/speech endpoint.'
                  )}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <div className="md:col-span-2">
                    <label className="text-[11px] text-zinc-400 block mb-1">
                      {bi('接口地址 (Endpoint / Base URL)', 'API Endpoint / Base URL')}
                    </label>
                    <input
                      value={apiBaseUrl}
                      onChange={(e) => setApiBaseUrl(e.target.value)}
                      placeholder={bi('填入本机服务地址与端口（如 /v1/audio/speech）', 'Enter local service URL (/v1/audio/speech)')}
                      className="w-full bg-[#1b1b1f] border border-[#2f2f36] rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-zinc-400 block mb-1">
                      {bi('音色 / 克隆角色名 (voice)', 'Voice / Speaker ID')}
                    </label>
                    <input
                      value={apiVoice}
                      onChange={(e) => setApiVoice(e.target.value)}
                      placeholder="alloy / my_cloned_voice"
                      className="w-full bg-[#1b1b1f] border border-[#2f2f36] rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-zinc-400 block mb-1">
                      {bi('模型名 (model) & 可选 Key', 'Model & Optional API Key')}
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        value={apiModel}
                        onChange={(e) => setApiModel(e.target.value)}
                        placeholder="tts-1"
                        className="bg-[#1b1b1f] border border-[#2f2f36] rounded px-2 py-1.5 text-xs text-zinc-100 outline-none"
                      />
                      <input
                        type="password"
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder={bi('Key (选填)', 'Key (opt)')}
                        className="bg-[#1b1b1f] border border-[#2f2f36] rounded px-2 py-1.5 text-xs text-zinc-100 outline-none"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 通用语速滑块 */}
            <div className="pt-1 border-t border-[#222228] flex items-center justify-between gap-4">
              <span className="text-[11px] text-zinc-400 shrink-0">
                {bi('全局配音语速', 'Global Speech Rate')}
              </span>
              <input
                type="range"
                min={0.75}
                max={1.45}
                step={0.05}
                value={rate}
                onChange={(e) => setRate(Number(e.target.value))}
                className="flex-1"
              />
              <span className="text-xs font-mono text-zinc-200 w-10 text-right">
                {rate.toFixed(2)}x
              </span>
            </div>

            {installProgress && (
              <div className="pt-1 space-y-1">
                <div className="flex justify-between text-[11px] text-zinc-300">
                  <span className="truncate">{installProgress.message}</span>
                  <span className="font-mono">{Math.round(installProgress.percent)}%</span>
                </div>
                <div className="h-1.5 bg-[#26262c] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-emerald-400 transition-all"
                    style={{ width: `${Math.min(100, Math.max(4, installProgress.percent))}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* 3. 各页讲稿编辑区 */}
          {mainClips.length === 0 ? (
            <div className="text-center py-8 text-xs text-zinc-500">
              {bi(
                '时间轴主轨道暂无画面，请先导入 PPT 页面或图片后再生成配音。',
                'Main track is empty. Import PPT slides or images first.'
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>
                  {bi(
                    `已载入 ${mainClips.length} 页画面（${filledCount} 页含讲稿，合成后自动按语音时长对齐页面）`,
                    `${mainClips.length} slides loaded (${filledCount} with narration; slide durations will auto-sync)`
                  )}
                </span>
              </div>
              {mainClips.map((clip, i) => (
                <div
                  key={clip.id}
                  className="bg-[#121215] border border-[#242429] rounded-lg p-2.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-zinc-200">
                      #{i + 1} · {clip.label}
                    </span>
                    <span className="text-zinc-500 font-mono">
                      {(scripts[clip.id] || '').trim().length} {bi('字', 'chars')}
                    </span>
                  </div>
                  <textarea
                    rows={2}
                    value={scripts[clip.id] ?? ''}
                    onChange={(e) =>
                      setScripts((prev) => ({ ...prev, [clip.id]: e.target.value }))
                    }
                    placeholder={bi(
                      '输入或编辑本页口播讲稿（留空则跳过本页）...',
                      'Enter narration script for this slide (leave empty to skip)...'
                    )}
                    className="w-full bg-[#19191d] border border-[#2b2b31] rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-zinc-500 resize-y"
                  />
                </div>
              ))}
            </div>
          )}

          {progress && (
            <div className="bg-[#121215] border border-[#26262c] rounded-lg p-3 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-zinc-300">
                <span className="flex items-center gap-1.5">
                  <Volume2 className="w-3.5 h-3.5 text-zinc-400" />
                  {progress.message}
                </span>
                <span className="font-mono">{Math.round(progress.percent)}%</span>
              </div>
              <div className="h-1.5 bg-[#26262c] rounded-full overflow-hidden">
                <div
                  className="h-full bg-zinc-100 transition-all"
                  style={{ width: `${Math.min(100, Math.max(4, progress.percent))}%` }}
                />
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-[#26262c] bg-[#141417] flex items-center justify-between">
          <span className="text-[11px] text-zinc-500">
            {bi(
              '推荐优先使用 Sherpa-ONNX 离线神经模型或 Edge-TTS 播音级语音。',
              'Tip: Use Sherpa-ONNX offline neural model or Edge-TTS for natural speech.'
            )}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              disabled={running || installing}
              className="px-3 py-1.5 rounded text-xs text-zinc-300 hover:bg-[#26262c] disabled:opacity-40"
            >
              {bi('取消', 'Cancel')}
            </button>
            <button
              onClick={handleSynthesize}
              disabled={running || installing || filledCount === 0}
              className="px-4 py-1.5 rounded bg-zinc-100 hover:bg-white text-[#09090b] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40"
            >
              {running ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              {running
                ? bi('正在合成...', 'Synthesizing...')
                : bi('一键合成并铺轨', 'Synthesize & Sync')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
