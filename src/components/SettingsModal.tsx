import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Copy,
  Cpu,
  Download,
  FolderSearch,
  Loader2,
  Mic,
  RefreshCw,
  Save,
  ScanFace,
  X,
  XCircle,
} from 'lucide-react';

import { useI18n } from '../lib/i18n';
import {
  backend,
  onProgress,
  pickCustomFile,
  pickExecutableFile,
  pickServiceAccountJsonFile,
  pickWhisperModelFile,
} from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';
import type {
  AppUpdateInfo,
  CloudApiConfig,
  FaceSwapConfig,
  FaceSwapHardwareReport,
  FaceSwapProvider,
  GcloudStatus,
  ProgressEvent,
} from '../types/project';

/**
 * 外部引擎、离线语音模型、换脸硬件与可选云端 API 设置弹窗
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

interface SettingsModalProps {
  open: boolean;
  initialTab?: 'ffmpeg' | 'whisper' | 'cloud' | 'faceswap';
  onClose: () => void;
}

type TabKey = 'ffmpeg' | 'whisper' | 'cloud' | 'faceswap';

export function SettingsModal({
  open,
  initialTab = 'ffmpeg',
  onClose,
}: SettingsModalProps) {
  const { bi } = useI18n();
  const depsStatus = useProjectStore((s) => s.depsStatus);
  const setDepsStatus = useProjectStore((s) => s.setDepsStatus);
  const showToast = useProjectStore((s) => s.showToast);

  const [tab, setTab] = useState<TabKey>(initialTab);
  const [checking, setChecking] = useState(false);
  const [busyTask, setBusyTask] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);

  const [ffmpegPath, setFfmpegPath] = useState('');
  const [whisperCliPath, setWhisperCliPath] = useState('');
  const [customModelPath, setCustomModelPath] = useState('');
  const [modelMirror, setModelMirror] = useState<'auto' | 'hf-mirror' | 'huggingface'>('auto');
  const [cloud, setCloud] = useState<CloudApiConfig>({
    provider: 'google-cloud-vertex',
    authMode: 'gcloud-adc',
    apiKey: '',
    serviceAccountPath: '',
    bearerToken: '',
    baseUrl: '',
    model: 'gemini-2.5-flash',
    gcpProjectId: '',
    gcpLocation: 'global',
    enabled: false,
  });
  const [testingCloud, setTestingCloud] = useState(false);
  const [checkingGcloud, setCheckingGcloud] = useState(false);
  const [gcloudStatus, setGcloudStatus] = useState<GcloudStatus | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [hwReport, setHwReport] = useState<FaceSwapHardwareReport | null>(null);
  const [detectingHw, setDetectingHw] = useState(false);
  const [fsConfig, setFsConfig] = useState<FaceSwapConfig>({
    executionProvider: 'auto',
    facefusionPath: '',
    pythonPath: '',
    modelPath: '',
    enhanceFace: false,
  });
  const [updateRepo, setUpdateRepo] = useState(() => {
    try {
      return localStorage.getItem('louisflow_update_repo_v1') || '';
    } catch {
      return '';
    }
  });
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);

  const loadHardwareReport = async () => {
    setDetectingHw(true);
    try {
      const rep = await backend.detectFaceSwapHardware();
      setHwReport(rep);
      setFsConfig({
        executionProvider: rep.config.executionProvider || 'auto',
        facefusionPath: rep.config.facefusionPath ?? '',
        pythonPath: rep.config.pythonPath ?? '',
        modelPath: rep.config.modelPath ?? '',
        enhanceFace: !!rep.config.enhanceFace,
      });
    } catch {
      // ignore in non-tauri preview
    } finally {
      setDetectingHw(false);
    }
  };

  const handleInstallFaceSwapEnv = async () => {
    setBusyTask('faceswap-env');
    setProgress({
      task: 'faceswap',
      percent: 5,
      message: bi('正在创建隔离 Python 虚拟环境并按显卡安装依赖...', 'Setting up isolated venv & GPU packages...'),
      done: false,
    });
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await onProgress('faceswap-progress', (ev) => setProgress(ev));
      const rep = await backend.installOfflineFaceSwapEnv(modelMirror);
      setHwReport(rep);
      setFsConfig({
        executionProvider: rep.config.executionProvider || 'auto',
        facefusionPath: rep.config.facefusionPath ?? '',
        pythonPath: rep.config.pythonPath ?? '',
        modelPath: rep.config.modelPath ?? '',
        enhanceFace: !!rep.config.enhanceFace,
      });
      showToast('success', bi('离线换脸环境与 inswapper_128.onnx 模型已就绪！', 'Offline face-swap environment & model ready!'));
    } catch (err) {
      showToast('error', `${bi('离线换脸初始化失败', 'Face-swap setup failed')}: ${String(err)}`);
    } finally {
      unlisten?.();
      setBusyTask(null);
    }
  };

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setFfmpegPath(depsStatus?.ffmpegPath ?? '');
    setWhisperCliPath(depsStatus?.whisperCliPath ?? '');
    setCustomModelPath(depsStatus?.customWhisperModelPath ?? '');
    if (depsStatus?.cloudApi) {
      setCloud(depsStatus.cloudApi);
    }
    loadHardwareReport();

    let unlisten: (() => void) | undefined;
    onProgress('deps-progress', (evt) => setProgress(evt)).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [open, initialTab]);

  if (!open) return null;

  const refresh = async () => {
    setChecking(true);
    try {
      const status = await backend.checkDeps();
      setDepsStatus(status);
      setFfmpegPath(status.ffmpegPath ?? '');
      setWhisperCliPath(status.whisperCliPath ?? '');
      setCustomModelPath(status.customWhisperModelPath ?? '');
      setCloud(status.cloudApi);
    } catch (err) {
      showToast('error', bi(`检测依赖失败：${String(err)}`, `Dependency check failed: ${String(err)}`));
    } finally {
      setChecking(false);
    }
  };

  const handleDownloadFfmpeg = async () => {
    setBusyTask('ffmpeg');
    setProgress({ task: 'ffmpeg-download', percent: 1, message: bi('准备下载 FFmpeg...', 'Preparing FFmpeg download...'), done: false });
    try {
      const status = await backend.downloadFfmpeg();
      setDepsStatus(status);
      setFfmpegPath(status.ffmpegPath ?? '');
      showToast('success', bi('FFmpeg 下载并配置成功！', 'FFmpeg downloaded and configured!'));
    } catch (err) {
      showToast('error', bi(`下载失败：${String(err)}`, `Download failed: ${String(err)}`));
    } finally {
      setBusyTask(null);
    }
  };

  const handleDownloadWhisperCli = async () => {
    setBusyTask('whisper-cli');
    setProgress({ task: 'whisper-cli-download', percent: 2, message: bi('正在获取 whisper.cpp...', 'Fetching whisper.cpp...'), done: false });
    try {
      const status = await backend.downloadWhisperCli();
      setDepsStatus(status);
      setWhisperCliPath(status.whisperCliPath ?? '');
      showToast('success', bi('whisper.cpp 运行时安装成功！', 'whisper.cpp runtime installed!'));
    } catch (err) {
      showToast('error', bi(`下载 whisper.cpp 失败：${String(err)}`, `Failed to download whisper.cpp: ${String(err)}`));
    } finally {
      setBusyTask(null);
    }
  };

  const handleDownloadModel = async (modelId: string) => {
    setBusyTask(`model-${modelId}`);
    setProgress({ task: `whisper-model-${modelId}`, percent: 1, message: bi('准备连接下载源...', 'Connecting to mirror...'), done: false });
    try {
      const status = await backend.downloadWhisperModel(modelId, modelMirror);
      setDepsStatus(status);
      showToast('success', bi('语音模型下载完成并已设为默认！', 'Speech model downloaded and set as active!'));
    } catch (err) {
      showToast('error', bi(`下载模型失败：${String(err)}`, `Model download failed: ${String(err)}`));
    } finally {
      setBusyTask(null);
    }
  };

  const handleSelectModel = async (modelId: string) => {
    try {
      const status = await backend.setActiveWhisperModel(modelId, null);
      setDepsStatus(status);
      showToast('success', bi('已切换默认 Whisper 模型', 'Default Whisper model switched'));
    } catch (err) {
      showToast('error', bi(`切换模型失败：${String(err)}`, `Failed to switch model: ${String(err)}`));
    }
  };

  const handleBrowseCustomModel = async () => {
    const picked = await pickWhisperModelFile();
    if (!picked) return;
    setCustomModelPath(picked);
    try {
      const status = await backend.setActiveWhisperModel('custom', picked);
      setDepsStatus(status);
      showToast('success', bi('已启用自定义本地模型', 'Custom local model enabled'));
    } catch (err) {
      showToast('error', bi(`加载模型路径失败：${String(err)}`, `Failed to load model path: ${String(err)}`));
    }
  };

  const handleSaveCloud = async () => {
    try {
      const status = await backend.saveCloudApiConfig(cloud);
      setDepsStatus(status);
      showToast('success', bi('云端 API 配置已保存', 'Cloud API config saved'));
    } catch (err) {
      showToast('error', bi(`保存失败：${String(err)}`, `Save failed: ${String(err)}`));
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-[#161618] border border-[#2e2e34] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[86vh]">
        {/* 头部 */}
        <div className="px-5 py-3.5 border-b border-[#252529] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-semibold text-white">
              {bi('引擎与智能语音设置', 'Engine & Speech Settings')}
            </h2>
            <button
              onClick={refresh}
              disabled={checking || !!busyTask}
              className="p-1 rounded bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white"
              title={bi('重新检测全部依赖', 'Re-check all dependencies')}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
            </button>
          </div>
          <button
            onClick={onClose}
            disabled={!!busyTask}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/10 disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 选项卡 */}
        <div className="px-5 pt-3 border-b border-[#252529] flex gap-1.5 bg-[#131315] overflow-x-auto">
          {[
            { key: 'ffmpeg' as const, label: bi('基础引擎 (FFmpeg)', 'Core Engine'), icon: Cpu },
            { key: 'whisper' as const, label: bi('离线语音 (Whisper)', 'Offline Speech'), icon: Mic },
            { key: 'faceswap' as const, label: bi('换脸与硬件', 'Face Swap & GPU'), icon: ScanFace },
            { key: 'cloud' as const, label: bi('可选云端 API', 'Cloud API'), icon: Cloud },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                onClick={() => setTab(item.key)}
                className={`px-3 py-2 text-xs font-medium rounded-t-lg border-b-2 flex items-center gap-1.5 transition shrink-0 ${
                  active
                    ? 'border-zinc-100 text-white bg-[#161618]'
                    : 'border-transparent text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* 内容区 */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
          {tab === 'ffmpeg' && (
            <>
              <div className="space-y-2.5">
                <div className="p-3 rounded-lg bg-[#131315] border border-[#252529] flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-medium text-zinc-100">
                      {depsStatus?.ffmpegAvailable ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <XCircle className="w-4 h-4 text-amber-400" />
                      )}
                      <span>{bi('FFmpeg 视频渲染与字幕烧录引擎', 'FFmpeg Video & Subtitle Engine')}</span>
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5 truncate">
                      {depsStatus?.ffmpegVersion ?? bi('尚未安装（导出 MP4 与离线识别预处理必需）', 'Not installed (required for MP4 export and ASR preprocessing)')}
                    </div>
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-[#131315] border border-[#252529]">
                  <div className="flex items-center gap-1.5 font-medium text-zinc-100">
                    {depsStatus?.powerpointAvailable ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                    ) : (
                      <XCircle className="w-4 h-4 text-zinc-500" />
                    )}
                    <span>Microsoft PowerPoint COM</span>
                  </div>
                  <div className="text-[11px] text-zinc-400 mt-0.5">
                    {depsStatus?.powerpointAvailable
                      ? bi(`已就绪（版本 ${depsStatus.powerpointVersion}），支持直接导入 .pptx / .ppt`, `Ready (v${depsStatus.powerpointVersion}) — native .pptx/.ppt import supported`)
                      : bi('未检测到本机 PowerPoint，可改用 PDF / PNG 图片序列导入', 'PowerPoint not detected — import PDF or PNG image sequences instead')}
                  </div>
                </div>
              </div>

              <button
                onClick={handleDownloadFfmpeg}
                disabled={!!busyTask}
                className="w-full py-2.5 rounded-lg bg-gradient-to-r from-indigo-500 to-violet-500 hover:from-indigo-400 hover:to-violet-400 disabled:opacity-60 text-white font-medium flex items-center justify-center gap-2 transition"
              >
                {busyTask === 'ffmpeg' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                <span>
                  {depsStatus?.ffmpegAvailable
                    ? bi('重新下载 / 更新便携版 FFmpeg', 'Redownload / Update Portable FFmpeg')
                    : bi('一键自动下载安装 FFmpeg', 'One-Click Download & Install FFmpeg')}
                </span>
              </button>

              <div className="space-y-1.5 pt-2 border-t border-[#252529]">
                <label className="text-[11px] text-zinc-400 block">
                  {bi('手动指定本地 ffmpeg.exe 路径', 'Specify local ffmpeg.exe path manually')}
                </label>
                <div className="flex gap-1.5">
                  <input
                    value={ffmpegPath}
                    onChange={(e) => setFfmpegPath(e.target.value)}
                    placeholder={bi('例如 C:\\ffmpeg\\bin\\ffmpeg.exe', 'e.g. C:\\ffmpeg\\bin\\ffmpeg.exe')}
                    className="flex-1 bg-[#111113] border border-[#2e2e34] focus:border-zinc-400 rounded-md px-2.5 py-1.5 outline-none"
                  />
                  <button
                    onClick={async () => {
                      const picked = await pickExecutableFile(bi('选择 ffmpeg.exe', 'Select ffmpeg.exe'));
                      if (!picked) return;
                      setFfmpegPath(picked);
                      try {
                        setDepsStatus(await backend.setFfmpegPath(picked));
                        showToast('success', bi('FFmpeg 路径已保存', 'FFmpeg path saved'));
                      } catch (err) {
                        showToast('error', String(err));
                      }
                    }}
                    className="px-2.5 rounded-md bg-[#222226] hover:bg-[#2c2c32] text-zinc-200 flex items-center gap-1"
                  >
                    <FolderSearch className="w-3.5 h-3.5" />
                    <span>{bi('浏览', 'Browse')}</span>
                  </button>
                  <button
                    onClick={async () => {
                      try {
                        setDepsStatus(await backend.setFfmpegPath(ffmpegPath));
                        showToast('success', bi('已更新 FFmpeg 路径', 'FFmpeg path updated'));
                      } catch (err) {
                        showToast('error', String(err));
                      }
                    }}
                    className="px-3 rounded-md bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/40 text-zinc-200"
                  >
                    {bi('保存', 'Save')}
                  </button>
                </div>
              </div>

              {/* 客户端版本检查（GitHub Releases） */}
              <div className="space-y-2 pt-3 border-t border-[#252529]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-zinc-300">
                    {bi('客户端版本更新检查（GitHub Releases）', 'Check App Updates (GitHub Releases)')}
                  </span>
                  <button
                    disabled={checkingUpdate}
                    onClick={async () => {
                      const trimmed = updateRepo.trim();
                      if (!trimmed || !trimmed.includes('/')) {
                        showToast('info', bi('请先填写 GitHub 仓库（格式：owner/repo）', 'Enter GitHub repo as owner/repo'));
                        return;
                      }
                      try {
                        localStorage.setItem('louisflow_update_repo_v1', trimmed);
                      } catch {}
                      setCheckingUpdate(true);
                      try {
                        const info = await backend.checkAppUpdate(trimmed);
                        setUpdateInfo(info);
                        showToast(
                          info.hasUpdate ? 'info' : 'success',
                          info.hasUpdate
                            ? bi(`发现新版本 ${info.latestVersion}`, `New version available: ${info.latestVersion}`)
                            : bi(`当前已是最新版本 (v${info.currentVersion})`, `You are up to date (v${info.currentVersion})`)
                        );
                      } catch (err) {
                        showToast('error', `${bi('检查更新失败：', 'Update check failed: ')}${String(err)}`);
                      } finally {
                        setCheckingUpdate(false);
                      }
                    }}
                    className="px-2.5 py-1 rounded bg-[#222226] hover:bg-[#2c2c32] border border-[#323238] text-zinc-200 text-[11px] flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {checkingUpdate ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    <span>{bi('检查更新', 'Check Updates')}</span>
                  </button>
                </div>
                <input
                  value={updateRepo}
                  onChange={(e) => setUpdateRepo(e.target.value)}
                  placeholder={bi('填写 GitHub 仓库名，例如 your-name/LouisFlow', 'GitHub repository, e.g. owner/LouisFlow')}
                  className="w-full bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 text-[11px] outline-none"
                />
                {updateInfo && (
                  <div
                    className={`p-2.5 rounded-lg border text-[11px] space-y-1 ${
                      updateInfo.hasUpdate
                        ? 'bg-indigo-500/10 border-indigo-500/35 text-indigo-100'
                        : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                    }`}
                  >
                    <div className="flex items-center justify-between font-medium">
                      <span>
                        {bi('当前版本', 'Current')}: v{updateInfo.currentVersion} → {bi('最新', 'Latest')}: {updateInfo.latestVersion}
                      </span>
                      {updateInfo.releaseUrl && (
                        <a
                          href={updateInfo.releaseUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="underline text-indigo-300 hover:text-white"
                        >
                          {bi('前往下载', 'Open Release')}
                        </a>
                      )}
                    </div>
                    {updateInfo.notes && (
                      <p className="text-[10px] text-zinc-300 whitespace-pre-wrap line-clamp-4">
                        {updateInfo.notes}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'whisper' && (
            <>
              {/* 运行时 */}
              <div className="p-3 rounded-lg bg-[#131315] border border-[#252529] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-medium text-zinc-100">
                      {depsStatus?.whisperCliAvailable ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <XCircle className="w-4 h-4 text-amber-400" />
                      )}
                      <span>{bi('whisper.cpp 离线识别运行时', 'whisper.cpp Speech Runtime')}</span>
                    </div>
                    <div className="text-[11px] text-zinc-400 truncate mt-0.5">
                      {depsStatus?.whisperCliPath ?? bi('未安装（首次点击右侧按钮自动从官方 Release 下载）', 'Not installed (click button on the right to download from official Releases)')}
                    </div>
                  </div>
                  <button
                    onClick={handleDownloadWhisperCli}
                    disabled={!!busyTask}
                    className="px-3 py-1.5 rounded-md bg-teal-500/20 hover:bg-teal-500/30 border border-teal-500/40 text-zinc-300 text-[11px] font-medium shrink-0 flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {busyTask === 'whisper-cli' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>{depsStatus?.whisperCliAvailable ? bi('更新', 'Update') : bi('一键下载', 'Install')}</span>
                  </button>
                </div>

                <div className="flex gap-1.5">
                  <input
                    value={whisperCliPath}
                    onChange={(e) => setWhisperCliPath(e.target.value)}
                    placeholder={bi('或手动指定 whisper-cli.exe 路径', 'Or specify whisper-cli.exe path manually')}
                    className="flex-1 bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1 text-[11px] outline-none"
                  />
                  <button
                    onClick={async () => {
                      const picked = await pickExecutableFile(bi('选择 whisper-cli.exe', 'Select whisper-cli.exe'));
                      if (!picked) return;
                      setWhisperCliPath(picked);
                      try {
                        setDepsStatus(await backend.setWhisperCliPath(picked));
                        showToast('success', bi('已保存 whisper-cli.exe 路径', 'whisper-cli.exe path saved'));
                      } catch (err) {
                        showToast('error', String(err));
                      }
                    }}
                    className="px-2 rounded bg-[#222226] hover:bg-[#2c2c32] text-zinc-300 text-[11px]"
                  >
                    {bi('浏览', 'Browse')}
                  </button>
                </div>
              </div>

              {/* 双档中英混合模型 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[11px] font-medium text-zinc-300">
                    {bi('中英双语量化模型预设（32GB 内存流畅运行）', 'Bilingual quantized model presets (runs smoothly on 32GB RAM)')}\n                  </span>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={modelMirror}
                      disabled={!!busyTask}
                      onChange={(e) => setModelMirror(e.target.value as 'auto' | 'hf-mirror' | 'huggingface')}
                      className="bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-[10px] text-zinc-200 outline-none"
                    >
                      <option value="auto">{bi("自动（国内镜像优先+自动回退）", "Auto (CN mirrors first with fallback)")}</option>
                      <option value="hf-mirror">{bi("hf-mirror.com 国内镜像", "hf-mirror.com (CN mirror)")}</option>
                      <option value="huggingface">HuggingFace 官方源</option>
                    </select>
                    <button
                      onClick={async () => {
                        try {
                          await backend.openModelsDir();
                        } catch (err) {
                          showToast('error', String(err));
                        }
                      }}
                      className="px-2 py-1 rounded bg-[#222226] hover:bg-[#2c2c32] text-[10px] text-zinc-200"
                      title={bi('打开本地模型存放目录，可直接拖入手动下载的 .bin 模型', 'Open local model folder to drop manually downloaded .bin files')}
                    >
                      {bi('打开目录', 'Open Folder')}
                    </button>
                  </div>
                </div>
                {(depsStatus?.whisperModels ?? []).map((m) => {
                  const isActive = depsStatus?.activeWhisperModel === m.id;
                  return (
                    <div
                      key={m.id}
                      className={`p-3 rounded-lg border transition flex items-start justify-between gap-3 ${
                        isActive
                          ? 'bg-violet-500/10 border-violet-500/50'
                          : 'bg-[#131315] border-[#252529]'
                      }`}
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-zinc-100">{m.name}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/10 text-zinc-300 tabular-nums">
                            {m.sizeLabel}
                          </span>
                          {m.recommended && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-teal-500/20 text-zinc-300">
                              {bi('中英混说推荐', 'Recommended for ZH/EN')}
                            </span>
                          )}
                          {m.downloaded && isActive && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/25 text-zinc-200">
                              {bi('当前默认', 'Default')}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-zinc-400 leading-relaxed">
                          {m.description}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {m.downloaded ? (
                          <button
                            onClick={() => handleSelectModel(m.id)}
                            disabled={isActive}
                            className="px-2.5 py-1.5 rounded-md text-[11px] font-medium bg-[#232836] hover:bg-[#2c3345] disabled:bg-violet-500/30 disabled:text-zinc-200 text-zinc-100"
                          >
                            {isActive ? bi('使用中', 'Active') : bi('设为默认', 'Set Active')}
                          </button>
                        ) : (
                          <button
                            onClick={() => handleDownloadModel(m.id)}
                            disabled={!!busyTask}
                            className="px-2.5 py-1.5 rounded-md text-[11px] font-medium bg-violet-500 hover:bg-violet-400 disabled:opacity-50 text-white flex items-center gap-1"
                          >
                            {busyTask === `model-${m.id}` ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Download className="w-3.5 h-3.5" />
                            )}
                            <span>{bi('下载', 'Download')}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* 自定义本地模型路径 */}
              <div className="space-y-1.5 pt-2 border-t border-[#252529]">
                <label className="text-[11px] text-zinc-400 block">
                  {bi('或者指定你自己已下载的 GGML 模型文件（.bin）', 'Or specify a locally downloaded GGML model file (.bin)')}\n                </label>
                <div className="flex gap-1.5">
                  <input
                    value={customModelPath}
                    onChange={(e) => setCustomModelPath(e.target.value)}
                    placeholder={bi('例如 D:\\models\\ggml-large-v3-turbo-q5_0.bin', 'e.g. D:\\models\\ggml-large-v3-turbo-q5_0.bin')}
                    className="flex-1 bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 text-[11px] outline-none"
                  />
                  <button
                    onClick={handleBrowseCustomModel}
                    className="px-2.5 rounded-md bg-[#222226] hover:bg-[#2c2c32] text-zinc-200 flex items-center gap-1 text-[11px]"
                  >
                    <FolderSearch className="w-3.5 h-3.5" />
                    <span>{bi('浏览', 'Browse')}</span>
                  </button>
                </div>
              </div>
            </>
          )}

          {tab === 'cloud' && (
            <div className="space-y-3.5">
              <div className="p-3 rounded-lg bg-[#131315] border border-[#252529] text-[11px] text-zinc-400 leading-relaxed">
                {bi('默认情况下 LouisFlow 完全离线运行（Whisper + 本地双语动态规划翻页对齐）。如果你希望复杂讲稿的翻页对齐更精准，可以选填自己的云端 API Key；不填写不影响任何功能。', 'LouisFlow runs fully offline by default (Whisper + local bilingual DP slide alignment). Optionally provide a cloud API key for more accurate alignment on complex scripts; leaving it blank disables nothing else.')}
              </div>

              <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cloud.enabled}
                  onChange={(e) => setCloud({ ...cloud, enabled: e.target.checked })}
                  className="rounded accent-zinc-200"
                />
                <span>{bi('启用可选云端语义对齐增强', 'Enable optional cloud semantic alignment')}</span>
              </label>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">{bi('接口协议', 'API Protocol')}</label>
                  <select
                    value={cloud.provider}
                    onChange={(e) => {
                      const p = e.target.value as CloudApiConfig['provider'];
                      setTestResult(null);
                      setCloud({
                        ...cloud,
                        provider: p,
                        model:
                          p === 'openai' ? 'gpt-4o-mini' : 'gemini-2.5-flash',
                      });
                    }}
                    className="w-full bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 outline-none"
                  >
                    <option value="google-cloud-vertex">Google Cloud Vertex AI (Agent Platform)</option>
                    <option value="gemini">Google AI Studio Gemini API</option>
                    <option value="openai">{bi("OpenAI 兼容接口（含 DeepSeek 等）", "OpenAI-compatible API (DeepSeek etc.)")}</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">{bi('模型名称', 'Model Name')}</label>
                  <input
                    value={cloud.model}
                    onChange={(e) => setCloud({ ...cloud, model: e.target.value })}
                    placeholder={cloud.provider === 'openai' ? 'gpt-4o-mini' : 'gemini-2.5-flash'}
                    className="w-full bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 outline-none"
                  />
                </div>
              </div>

              {/* 鉴权方式切换（API Key / gcloud ADC / Service Account JSON / Bearer Token） */}
              <div className="space-y-1.5">
                <label className="text-[11px] text-zinc-400 block">
                  {bi('鉴权方式（Vertex AI / Agent Platform API 推荐使用 OAuth）', 'Authentication (OAuth recommended for Vertex AI)')}\n                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {[
                    { key: 'gcloud-adc' as const, label: 'gcloud OAuth' },
                    { key: 'service-account' as const, label: 'Service Account' },
                    { key: 'bearer-token' as const, label: 'Bearer Token' },
                    { key: 'api-key' as const, label: 'API Key' },
                  ].map((mode) => (
                    <button
                      key={mode.key}
                      onClick={() => {
                        setTestResult(null);
                        setCloud({ ...cloud, authMode: mode.key });
                      }}
                      className={`py-1.5 px-2 rounded-md border text-[11px] transition ${
                        cloud.authMode === mode.key
                          ? 'bg-violet-500/20 border-violet-500/50 text-zinc-100 font-medium'
                          : 'bg-[#111113] border-[#2e2e34] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>

              {cloud.provider === 'google-cloud-vertex' && (
                <div className="grid grid-cols-2 gap-3 p-3 rounded-lg bg-[#131315] border border-indigo-500/25">
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">
                      GCP Project ID{cloud.authMode === 'api-key' ? bi('（Express Key 可留空）', ' (optional for Express Key)') : bi('（OAuth 可自动读默认项目）', ' (auto-read default project for OAuth)')}
                    </label>
                    <input
                      value={cloud.gcpProjectId}
                      onChange={(e) => setCloud({ ...cloud, gcpProjectId: e.target.value })}
                      placeholder={bi('例如 my-gcp-project', 'e.g. my-gcp-project')}
                      className="w-full bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">{bi('GCP 区域 (Location)', 'GCP Location')}</label>
                    <input
                      value={cloud.gcpLocation}
                      onChange={(e) => setCloud({ ...cloud, gcpLocation: e.target.value })}
                      placeholder={bi('global 或 us-central1', 'e.g. global or us-central1')}
                      className="w-full bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 outline-none"
                    />
                  </div>
                </div>
              )}

              {/* 按鉴权方式展示对应的凭据输入框 */}
              {cloud.authMode === 'gcloud-adc' && (
                <div className="p-3 rounded-lg bg-[#131315] border border-teal-500/25 space-y-2">
                  <div className="text-[11px] text-zinc-300 leading-relaxed">
                    {bi('复用本机 gcloud auth application-default login 登录凭证（与 Google SDK 一致，无需下载私钥文件）。', 'Reuses local gcloud auth application-default login credentials (same as Google SDK, no private key file needed).')}
                  </div>
                  <button
                    onClick={async () => {
                      setCheckingGcloud(true);
                      try {
                        const st = await backend.checkGcloud();
                        setGcloudStatus(st);
                        if (st.defaultProject && !cloud.gcpProjectId.trim()) {
                          setCloud((prev) => ({ ...prev, gcpProjectId: st.defaultProject! }));
                        }
                      } catch (err) {
                        setGcloudStatus({
                          cliAvailable: false,
                          adcTokenReady: false,
                          message: String(err),
                        });
                      } finally {
                        setCheckingGcloud(false);
                      }
                    }}
                    disabled={checkingGcloud}
                    className="px-3 py-1.5 rounded-md bg-teal-500/20 hover:bg-teal-500/30 border border-teal-500/40 text-zinc-300 text-[11px] flex items-center gap-1.5"
                  >
                    {checkingGcloud && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{bi('检测本机 gcloud OAuth 状态', 'Check local gcloud OAuth status')}</span>
                  </button>
                  {gcloudStatus && (
                    <div
                      className={`text-[11px] leading-relaxed ${
                        gcloudStatus.adcTokenReady ? 'text-emerald-300' : 'text-amber-300'
                      }`}
                    >
                      {gcloudStatus.message}
                      {gcloudStatus.defaultProject ? bi(`（默认项目：${gcloudStatus.defaultProject}）`, ` (Default project: ${gcloudStatus.defaultProject})`) : ''}
                    </div>
                  )}
                </div>
              )}

              {cloud.authMode === 'service-account' && (
                <div className="space-y-1.5">
                  <label className="text-[11px] text-zinc-400 block">
                    {bi('Service Account JSON 密钥文件路径（仅保存在本机，纯 Rust 本地 RS256 签名换取 Token）', 'Service Account JSON key path (stored locally only; RS256 token signing in pure Rust)')}\n                  </label>
                  <div className="flex gap-1.5">
                    <input
                      value={cloud.serviceAccountPath}
                      onChange={(e) => setCloud({ ...cloud, serviceAccountPath: e.target.value })}
                      placeholder={bi('例如 C:\\keys\\vertex-sa.json', 'e.g. C:\\keys\\vertex-sa.json')}
                      className="flex-1 bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 outline-none"
                    />
                    <button
                      onClick={async () => {
                        const picked = await pickServiceAccountJsonFile();
                        if (picked) {
                          setCloud({ ...cloud, serviceAccountPath: picked });
                        }
                      }}
                      className="px-2.5 rounded-md bg-[#222226] hover:bg-[#2c2c32] text-zinc-200 flex items-center gap-1"
                    >
                      <FolderSearch className="w-3.5 h-3.5" />
                      <span>{bi('浏览', 'Browse')}</span>
                    </button>
                  </div>
                </div>
              )}

              {cloud.authMode === 'bearer-token' && (
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">
                    {bi('临时 OAuth 2.0 Bearer Token（如 gcloud auth print-access-token 输出）', 'Temporary OAuth 2.0 Bearer Token (from gcloud auth print-access-token)')}\n                  </label>
                  <input
                    type="password"
                    value={cloud.bearerToken}
                    onChange={(e) => setCloud({ ...cloud, bearerToken: e.target.value })}
                    placeholder="ya29.a0..."
                    className="w-full bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 outline-none"
                  />
                </div>
              )}

              {cloud.authMode === 'api-key' && (
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">{bi('API Key（仅保存在本机配置目录）', 'API Key (stored locally in config directory)')}</label>
                  <input
                    type="password"
                    value={cloud.apiKey}
                    onChange={(e) => setCloud({ ...cloud, apiKey: e.target.value })}
                    placeholder="AIza... / AQ... / sk-..."
                    className="w-full bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 outline-none"
                  />
                </div>
              )}

              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">
                  {bi('自定义 Base URL（留空使用官方默认域名；不要粘贴完整 generateContent 路径）', 'Custom Base URL (leave empty for official default; do not paste full generateContent path)')}\n                </label>
                <input
                  value={cloud.baseUrl}
                  onChange={(e) => setCloud({ ...cloud, baseUrl: e.target.value })}
                  placeholder={
                    cloud.provider === 'google-cloud-vertex'
                      ? bi('留空默认 https://aiplatform.googleapis.com', 'Defaults to https://aiplatform.googleapis.com when empty')
                      : cloud.provider === 'gemini'
                        ? bi('留空默认 https://generativelanguage.googleapis.com', 'Defaults to https://generativelanguage.googleapis.com when empty')
                        : 'https://api.openai.com/v1'
                  }
                  className="w-full bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 outline-none"
                />
              </div>

              {testResult && (
                <div
                  className={`p-2.5 rounded-lg text-[11px] border leading-relaxed break-all ${
                    testResult.ok
                      ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                      : 'bg-rose-500/10 border-rose-500/35 text-rose-200'
                  }`}
                >
                  {testResult.text}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={async () => {
                    setTestingCloud(true);
                    setTestResult(null);
                    try {
                      const msg = await backend.testCloudApi(cloud);
                      setTestResult({ ok: true, text: msg });
                    } catch (err) {
                      setTestResult({ ok: false, text: String(err) });
                    } finally {
                      setTestingCloud(false);
                    }
                  }}
                  disabled={
                    testingCloud ||
                    (cloud.authMode === 'api-key' && !cloud.apiKey.trim()) ||
                    (cloud.authMode === 'service-account' && !cloud.serviceAccountPath.trim()) ||
                    (cloud.authMode === 'bearer-token' && !cloud.bearerToken.trim())
                  }
                  className="py-2 rounded-lg bg-[#222226] hover:bg-[#2e2e34] disabled:opacity-50 text-zinc-100 font-medium flex items-center justify-center gap-1.5 transition"
                >
                  {testingCloud && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{bi('测试连通性', 'Test Connection')}</span>
                </button>
                <button
                  onClick={handleSaveCloud}
                  className="py-2 rounded-lg bg-violet-500 hover:bg-violet-400 text-white font-medium flex items-center justify-center gap-1.5 transition"
                >
                  <Save className="w-4 h-4" />
                  <span>{bi('保存云端配置', 'Save Cloud Config')}</span>
                </button>
              </div>
            </div>
          )}

          {tab === 'faceswap' && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-lg bg-[#131315] border border-[#252529] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-zinc-100">
                      {bi('本机硬件检测与自动推荐', 'Hardware Profile & Auto Recommendation')}
                    </span>
                    {hwReport && (
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-medium border ${
                          hwReport.tier === 'high'
                            ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                            : hwReport.tier === 'medium'
                              ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                              : 'bg-zinc-700/50 border-zinc-600 text-zinc-300'
                        }`}
                      >
                        {hwReport.tier === 'high'
                          ? bi('高配显卡 · CUDA', 'High Tier · CUDA')
                          : hwReport.tier === 'medium'
                            ? bi('中端独显 · GPU 加速', 'Mid Tier · GPU')
                            : bi('核显 / 纯 CPU', 'Entry / iGPU · CPU')}
                      </span>
                    )}
                  </div>
                  <button
                    onClick={loadHardwareReport}
                    disabled={detectingHw}
                    className="px-2.5 py-1 rounded bg-[#222226] hover:bg-[#2c2c32] text-zinc-200 text-[11px] flex items-center gap-1"
                  >
                    <RefreshCw className={`w-3 h-3 ${detectingHw ? 'animate-spin' : ''}`} />
                    <span>{bi('重新检测', 'Re-detect')}</span>
                  </button>
                </div>

                {hwReport ? (
                  <div className="space-y-2">
                    <div className="grid grid-cols-3 gap-2 text-[11px]">
                      <div className="p-2 rounded bg-[#111113] border border-[#252529]">
                        <div className="text-[10px] text-zinc-500">GPU</div>
                        <div className="text-zinc-200 font-medium truncate" title={hwReport.gpuName}>
                          {hwReport.gpuName}
                        </div>
                      </div>
                      <div className="p-2 rounded bg-[#111113] border border-[#252529]">
                        <div className="text-[10px] text-zinc-500">{bi('显存 VRAM', 'VRAM')}</div>
                        <div className="text-zinc-200 font-medium tabular-nums">
                          {hwReport.vramMb > 0 ? `${(hwReport.vramMb / 1024).toFixed(1)} GB (${hwReport.vramMb} MB)` : bi('共享内存', 'Shared')}
                        </div>
                      </div>
                      <div className="p-2 rounded bg-[#111113] border border-[#252529]">
                        <div className="text-[10px] text-zinc-500">{bi('CPU 线程', 'CPU Threads')}</div>
                        <div className="text-zinc-200 font-medium tabular-nums">
                          {hwReport.cpuCores} {bi('核', 'cores')}
                        </div>
                      </div>
                    </div>
                    <p className="text-[11px] text-zinc-300 leading-relaxed bg-[#111113] border border-[#252529] rounded p-2.5">
                      {bi(hwReport.summaryZh, hwReport.summaryEn)}
                    </p>
                  </div>
                ) : (
                  <div className="text-[11px] text-zinc-500">
                    {bi('正在检测显卡与算力档位...', 'Detecting GPU and hardware tier...')}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] text-zinc-400 block">
                  {bi('离线换脸推理加速模式（默认按电脑配置自动选择）', 'Offline Face-Swap Acceleration Provider')}
                </label>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      { id: 'auto', zh: '自动匹配', en: 'Auto' },
                      { id: 'cuda', zh: 'NVIDIA CUDA', en: 'NVIDIA CUDA' },
                      { id: 'dml', zh: 'DirectML', en: 'DirectML' },
                      { id: 'cpu', zh: '纯 CPU', en: 'CPU Only' },
                    ] as Array<{ id: FaceSwapProvider; zh: string; en: string }>
                  ).map((item) => (
                    <button
                      key={item.id}
                      onClick={() => setFsConfig((prev) => ({ ...prev, executionProvider: item.id }))}
                      className={`py-1.5 rounded-md border text-[11px] transition ${
                        fsConfig.executionProvider === item.id
                          ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-medium'
                          : 'bg-[#111113] border-[#2e2e34] text-zinc-300 hover:border-zinc-500'
                      }`}
                    >
                      {bi(item.zh, item.en)}
                    </button>
                  ))}
                </div>
              </div>

              {hwReport && (
                <div className="p-3 rounded-lg bg-[#131315] border border-[#252529] space-y-2">
                  <div className="text-[11px] font-medium text-zinc-200">
                    {bi('离线照片换脸环境检查（实时虚拟形象免配置即可用）', 'Offline Engine Readiness (Live Avatar works with zero setup)')}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                    <div className="flex items-center gap-1.5">
                      {hwReport.pythonAvailable ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                      )}
                      <span className="text-zinc-300 truncate">
                        Python: {hwReport.pythonPath || bi('未检测到', 'Not found')}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {hwReport.onnxReady ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                      )}
                      <span className="text-zinc-300">InsightFace + ONNXRuntime</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {hwReport.modelReady ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                      )}
                      <span className="text-zinc-300 truncate">inswapper_128.onnx</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {hwReport.facefusionReady ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                      )}
                      <span className="text-zinc-300">
                        FaceFusion ({bi('可选高画质', 'Optional HD')})
                      </span>
                    </div>
                  </div>

                  <div className="pt-1.5 border-t border-[#222228] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-zinc-300 font-medium">
                        {bi('一键托管初始化（自动建 venv + 装依赖 + 下载模型）', 'One-Click Managed Setup (venv + pip + model)')}
                      </span>
                      <select
                        value={modelMirror}
                        onChange={(e) => setModelMirror(e.target.value as 'auto' | 'hf-mirror' | 'huggingface')}
                        disabled={busyTask !== null}
                        className="bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-[10px] text-zinc-200 outline-none"
                      >
                        <option value="auto">{bi('镜像：自动优先国内', 'Mirror: Auto')}</option>
                        <option value="hf-mirror">hf-mirror.com</option>
                        <option value="huggingface">huggingface.co</option>
                      </select>
                    </div>
                    <button
                      onClick={handleInstallFaceSwapEnv}
                      disabled={busyTask !== null || !hwReport.pythonAvailable}
                      className="w-full py-2 rounded-md bg-zinc-100 hover:bg-white disabled:opacity-45 text-[#09090b] text-xs font-semibold flex items-center justify-center gap-1.5 transition"
                    >
                      {busyTask === 'faceswap-env' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {busyTask === 'faceswap-env'
                          ? bi('正在初始化虚拟环境与下载模型...', 'Installing venv & downloading model...')
                          : bi('一键安装离线换脸依赖并下载 inswapper_128.onnx', 'One-Click Install Dependencies & inswapper_128.onnx')}
                      </span>
                    </button>
                  </div>

                  <div className="pt-1 space-y-1">
                    <div className="text-[10px] text-zinc-400">
                      {bi('或手动在终端运行（按本机显卡生成）：', 'Or run manually in terminal:')}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <code className="flex-1 px-2.5 py-1.5 rounded bg-[#09090b] border border-[#252529] text-[11px] text-zinc-200 font-mono truncate">
                        {hwReport.recommendedPipCmd}
                      </code>
                      <button
                        onClick={() => {
                          navigator.clipboard?.writeText(hwReport.recommendedPipCmd);
                          showToast('success', bi('已复制安装命令', 'Copied install command'));
                        }}
                        className="px-2.5 py-1.5 rounded bg-[#222226] hover:bg-[#2c2c32] text-zinc-200 text-[11px] flex items-center gap-1 shrink-0"
                      >
                        <Copy className="w-3 h-3" />
                        <span>{bi('复制', 'Copy')}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <div className="space-y-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400 block">
                    {bi('inswapper_128.onnx 模型路径（留空自动查找 %LOCALAPPDATA%\\LouisFlow\\models 或 ~/.insightface/models）', 'inswapper_128.onnx Model Path (Optional)')}
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      value={fsConfig.modelPath ?? ''}
                      onChange={(e) => setFsConfig((prev) => ({ ...prev, modelPath: e.target.value }))}
                      placeholder={hwReport?.detectedModelPath || 'C:\\Users\\...\\.insightface\\models\\inswapper_128.onnx'}
                      className="flex-1 bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 outline-none"
                    />
                    <button
                      onClick={async () => {
                        const p = await pickCustomFile(bi('选择 inswapper_128.onnx 模型', 'Select inswapper_128.onnx model'), bi('ONNX 模型', 'ONNX Model'), ['onnx']);
                        if (p) setFsConfig((prev) => ({ ...prev, modelPath: p }));
                      }}
                      className="px-2.5 rounded-md bg-[#222226] hover:bg-[#2c2c32] text-zinc-200 flex items-center gap-1"
                    >
                      <FolderSearch className="w-3.5 h-3.5" />
                      <span>{bi('浏览', 'Browse')}</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400 block">
                    {bi('可选：FaceFusion 入口路径（facefusion.py 或可执行文件；配置后优先使用 FaceFusion）', 'Optional: FaceFusion Path (facefusion.py or .exe)')}
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      value={fsConfig.facefusionPath ?? ''}
                      onChange={(e) => setFsConfig((prev) => ({ ...prev, facefusionPath: e.target.value }))}
                      placeholder="D:\\AI\\facefusion\\facefusion.py"
                      className="flex-1 bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 outline-none"
                    />
                    <button
                      onClick={async () => {
                        const p = await pickCustomFile(bi('选择 FaceFusion 入口文件', 'Select FaceFusion entry script'), 'FaceFusion', ['py', 'exe', 'bat']);
                        if (p) setFsConfig((prev) => ({ ...prev, facefusionPath: p }));
                      }}
                      className="px-2.5 rounded-md bg-[#222226] hover:bg-[#2c2c32] text-zinc-200 flex items-center gap-1"
                    >
                      <FolderSearch className="w-3.5 h-3.5" />
                      <span>{bi('浏览', 'Browse')}</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400 block">
                    {bi('可选：自定义 Python 路径（如 Conda / venv 中的 python.exe）', 'Optional: Custom Python Path (python.exe)')}
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      value={fsConfig.pythonPath ?? ''}
                      onChange={(e) => setFsConfig((prev) => ({ ...prev, pythonPath: e.target.value }))}
                      placeholder={hwReport?.pythonPath || 'python'}
                      className="flex-1 bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 outline-none"
                    />
                    <button
                      onClick={async () => {
                        const p = await pickExecutableFile(bi('选择 python.exe', 'Select python.exe'));
                        if (p) setFsConfig((prev) => ({ ...prev, pythonPath: p }));
                      }}
                      className="px-2.5 rounded-md bg-[#222226] hover:bg-[#2c2c32] text-zinc-200 flex items-center gap-1"
                    >
                      <FolderSearch className="w-3.5 h-3.5" />
                      <span>{bi('浏览', 'Browse')}</span>
                    </button>
                  </div>
                </div>

                <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={fsConfig.enhanceFace}
                    onChange={(e) => setFsConfig((prev) => ({ ...prev, enhanceFace: e.target.checked }))}
                    className="rounded accent-zinc-200"
                  />
                  <span>
                    {bi('FaceFusion 模式下同时开启面部画质增强（GFPGAN，建议 ≥6GB 显存）', 'Enable FaceFusion Face Enhancer (GFPGAN, 6GB+ VRAM recommended)')}
                  </span>
                </label>
              </div>

              <button
                onClick={async () => {
                  try {
                    await backend.saveFaceSwapConfig({
                      executionProvider: fsConfig.executionProvider,
                      facefusionPath: fsConfig.facefusionPath?.trim() || null,
                      pythonPath: fsConfig.pythonPath?.trim() || null,
                      modelPath: fsConfig.modelPath?.trim() || null,
                      enhanceFace: fsConfig.enhanceFace,
                    });
                    await loadHardwareReport();
                    showToast('success', bi('换脸与硬件配置已保存', 'Face swap settings saved'));
                  } catch (err) {
                    showToast('error', `${bi('保存失败：', 'Save failed: ')}${String(err)}`);
                  }
                }}
                className="w-full py-2 rounded-lg bg-zinc-100 hover:bg-white text-[#09090b] font-medium flex items-center justify-center gap-1.5 transition"
              >
                <Save className="w-4 h-4" />
                <span>{bi('保存换脸与硬件配置', 'Save Face Swap Settings')}</span>
              </button>
            </div>
          )}

          {/* 全局下载进度条 */}
          {progress && (
            <div className="space-y-1 pt-2 border-t border-[#252529]">
              <div className="flex justify-between text-[11px] text-zinc-300">
                <span className="truncate">{progress.message}</span>
                <span className="tabular-nums">{progress.percent.toFixed(0)}%</span>
              </div>
              <div className="h-2 rounded-full bg-[#26262b] overflow-hidden">
                <div
                  style={{ width: `${Math.min(100, progress.percent)}%` }}
                  className="h-full bg-gradient-to-r from-indigo-500 to-teal-400 transition-all"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
