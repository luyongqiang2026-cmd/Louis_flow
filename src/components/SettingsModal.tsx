import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FolderSearch,
  Loader2,
  RefreshCw,
  X,
  XCircle,
} from 'lucide-react';

import { backend, onProgress, pickExecutableFile } from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';
import type { ProgressEvent } from '../types/project';

/**
 * 外部依赖管理弹窗
 * 用于检测本机 FFmpeg / FFprobe / PowerPoint COM 状态，
 * 支持一键自动下载便携版 FFmpeg 或手动指定本地 ffmpeg.exe 路径。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export function SettingsModal({ open, onClose }: SettingsModalProps) {
  const depsStatus = useProjectStore((s) => s.depsStatus);
  const setDepsStatus = useProjectStore((s) => s.setDepsStatus);
  const showToast = useProjectStore((s) => s.showToast);

  const [checking, setChecking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [customPath, setCustomPath] = useState('');

  useEffect(() => {
    if (!open) return;
    setCustomPath(depsStatus?.ffmpegPath ?? '');
    let unlisten: (() => void) | undefined;
    onProgress('deps-progress', (evt) => setProgress(evt)).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [open]);

  if (!open) return null;

  const refresh = async () => {
    setChecking(true);
    try {
      const status = await backend.checkDeps();
      setDepsStatus(status);
      setCustomPath(status.ffmpegPath ?? '');
    } catch (err) {
      showToast('error', `检测依赖失败：${String(err)}`);
    } finally {
      setChecking(false);
    }
  };

  const handleDownload = async () => {
    setDownloading(true);
    setProgress({ task: 'ffmpeg-download', percent: 1, message: '准备下载...', done: false });
    try {
      const status = await backend.downloadFfmpeg();
      setDepsStatus(status);
      setCustomPath(status.ffmpegPath ?? '');
      showToast('success', 'FFmpeg 下载并配置成功！');
    } catch (err) {
      showToast('error', `自动下载失败：${String(err)}`);
    } finally {
      setDownloading(false);
    }
  };

  const handleBrowsePath = async () => {
    const picked = await pickExecutableFile();
    if (!picked) return;
    setCustomPath(picked);
    try {
      const status = await backend.setFfmpegPath(picked);
      setDepsStatus(status);
      showToast('success', '已保存并验证自定义 FFmpeg 路径');
    } catch (err) {
      showToast('error', `路径校验失败：${String(err)}`);
    }
  };

  const handleApplyPath = async () => {
    try {
      const status = await backend.setFfmpegPath(customPath);
      setDepsStatus(status);
      showToast('success', 'FFmpeg 路径配置已更新');
    } catch (err) {
      showToast('error', `路径校验失败：${String(err)}`);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-[#161922] border border-[#2a3140] rounded-xl shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#252a35] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">外部引擎与依赖管理</h2>
          <button
            onClick={onClose}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          {/* 状态卡片 */}
          <div className="space-y-2.5">
            <div className="p-3 rounded-lg bg-[#11131a] border border-[#252a35] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 font-medium text-zinc-100">
                  {depsStatus?.ffmpegAvailable ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <XCircle className="w-4 h-4 text-amber-400" />
                  )}
                  <span>FFmpeg 视频渲染引擎</span>
                </div>
                <div className="text-[11px] text-zinc-400 mt-0.5 truncate">
                  {depsStatus?.ffmpegVersion ?? '尚未安装或未配置路径（导出 MP4 必需）'}
                </div>
              </div>
              <button
                onClick={refresh}
                disabled={checking || downloading}
                className="p-1.5 rounded-md bg-white/5 hover:bg-white/10 text-zinc-300 shrink-0"
                title="重新检测"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <div className="p-3 rounded-lg bg-[#11131a] border border-[#252a35] flex items-center justify-between gap-3">
              <div>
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
                    ? `已就绪（版本 ${depsStatus.powerpointVersion}），支持直接导入 .pptx/.ppt`
                    : '未检测到本机 PowerPoint，可改用 PDF / PNG 图片序列导入'}
                </div>
              </div>
            </div>
          </div>

          {/* 一键自动下载 */}
          <div className="space-y-2">
            <button
              onClick={handleDownload}
              disabled={downloading}
              className="w-full py-2.5 rounded-lg bg-gradient-to-r from-indigo-500 to-violet-500 hover:from-indigo-400 hover:to-violet-400 disabled:opacity-60 text-white font-medium flex items-center justify-center gap-2 transition"
            >
              {downloading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              <span>
                {depsStatus?.ffmpegAvailable
                  ? '重新下载 / 更新便携版 FFmpeg'
                  : '一键自动下载安装 FFmpeg'}
              </span>
            </button>

            {progress && (
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-zinc-400">
                  <span className="truncate">{progress.message}</span>
                  <span className="tabular-nums">{progress.percent.toFixed(0)}%</span>
                </div>
                <div className="h-1.5 rounded-full bg-[#242936] overflow-hidden">
                  <div
                    style={{ width: `${Math.min(100, progress.percent)}%` }}
                    className="h-full bg-gradient-to-r from-indigo-500 to-teal-400 transition-all"
                  />
                </div>
              </div>
            )}
          </div>

          {/* 手动路径配置 */}
          <div className="space-y-1.5 pt-1 border-t border-[#252a35]">
            <label className="text-[11px] text-zinc-400 block">
              或手动指定本地 ffmpeg.exe 路径
            </label>
            <div className="flex gap-1.5">
              <input
                value={customPath}
                onChange={(e) => setCustomPath(e.target.value)}
                placeholder="例如 C:\ffmpeg\bin\ffmpeg.exe"
                className="flex-1 bg-[#0e1014] border border-[#2a303d] focus:border-violet-500 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
              />
              <button
                onClick={handleBrowsePath}
                className="px-2.5 rounded-md bg-[#1f2430] hover:bg-[#293040] text-zinc-200 flex items-center gap-1"
              >
                <FolderSearch className="w-3.5 h-3.5" />
                <span>浏览</span>
              </button>
              <button
                onClick={handleApplyPath}
                className="px-3 rounded-md bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/40 text-violet-200"
              >
                保存
              </button>
            </div>
            {depsStatus?.managedDir && (
              <p className="text-[10px] text-zinc-500 break-all">
                托管目录：{depsStatus.managedDir}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
