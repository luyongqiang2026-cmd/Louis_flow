import { useEffect, useState } from 'react';
import { CheckCircle2, Download, Loader2, X } from 'lucide-react';

import { backend, onProgress, pickExportVideoPath } from '../lib/tauri';
import { formatTimecode } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import type { ProgressEvent } from '../types/project';

/**
 * 视频导出配置与进度弹窗
 * 支持选择画质档位、视频编码器（auto 自动硬件加速 / libx264 兼容模式）并实时展示 FFmpeg 渲染进度。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
}

export function ExportModal({ open, onClose, onOpenSettings }: ExportModalProps) {
  const project = useProjectStore((s) => s.project);
  const depsStatus = useProjectStore((s) => s.depsStatus);
  const getTotalDurationMs = useProjectStore((s) => s.getTotalDurationMs);
  const showToast = useProjectStore((s) => s.showToast);

  const [encoder, setEncoder] = useState('auto');
  const [quality, setQuality] = useState(21);
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [donePath, setDonePath] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDonePath(null);
    setProgress(null);
    let unlisten: (() => void) | undefined;
    onProgress('export-progress', (evt) => setProgress(evt)).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [open]);

  if (!open) return null;

  const totalDurMs = getTotalDurationMs();
  const hasSlides =
    project.timeline.mainTrack.length > 0 ||
    (project.cover.assetId !== null && project.cover.introDurationMs > 0);
  const ffmpegReady = depsStatus?.ffmpegAvailable ?? false;

  const handleStartExport = async () => {
    if (!ffmpegReady) {
      onClose();
      onOpenSettings();
      return;
    }
    if (!hasSlides) {
      showToast('error', '请先导入至少一页 PPT 或封面图片');
      return;
    }

    try {
      const outputPath = await pickExportVideoPath(project.meta.name || 'LouisFlow_Export');
      if (!outputPath) return;

      setExporting(true);
      setDonePath(null);
      setProgress({ task: 'export', percent: 1, message: '正在启动 FFmpeg...', done: false });

      const result = await backend.exportVideo({
        project,
        outputPath,
        encoder,
        quality,
      });

      setDonePath(result);
      showToast('success', '视频导出成功！');
    } catch (err) {
      showToast('error', `导出失败：${String(err)}`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#161922] border border-[#2a3140] rounded-xl shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#252a35] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">导出 MP4 视频</h2>
          <button
            onClick={onClose}
            disabled={exporting}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/10 disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          {/* 工程导出摘要 */}
          <div className="p-3 rounded-lg bg-[#11131a] border border-[#252a35] grid grid-cols-2 gap-y-2 text-[11px]">
            <span className="text-zinc-400">输出分辨率</span>
            <span className="text-zinc-100 text-right tabular-nums">
              {project.meta.width} × {project.meta.height} ({project.meta.aspectRatio})
            </span>
            <span className="text-zinc-400">帧率</span>
            <span className="text-zinc-100 text-right tabular-nums">
              {project.meta.fps} fps
            </span>
            <span className="text-zinc-400">预计总时长</span>
            <span className="text-zinc-100 text-right tabular-nums">
              {formatTimecode(totalDurMs)}
            </span>
            <span className="text-zinc-400">封面嵌入元数据</span>
            <span className="text-zinc-100 text-right">
              {project.cover.assetId && project.cover.embedAsThumbnail ? '开启' : '未启用'}
            </span>
            <span className="text-zinc-400">字幕烧录</span>
            <span className="text-zinc-100 text-right">
              {project.timeline.subtitleTrack.length > 0
                ? `${project.timeline.subtitleTrack.length} 条（ASS 硬字幕）`
                : '无字幕'}
            </span>
            <span className="text-zinc-400">BGM 自动闪避</span>
            <span className="text-zinc-100 text-right">
              {project.timeline.voiceTrack.length > 0 &&
              project.timeline.bgmTrack.some((b) => b.duckingEnabled)
                ? '已开启'
                : '未触发'}
            </span>
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] text-zinc-400 block">视频编码器</label>
            <select
              value={encoder}
              disabled={exporting}
              onChange={(e) => setEncoder(e.target.value)}
              className="w-full bg-[#0e1014] border border-[#2a303d] rounded-md px-2.5 py-2 text-xs text-zinc-100 outline-none"
            >
              <option value="auto">自动优选（硬件加速优先，失败自动回退）</option>
              {(depsStatus?.availableEncoders ?? ['libx264']).map((enc) => (
                <option key={enc} value={enc}>
                  {enc}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] text-zinc-400 block">画质与体积预设</label>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { label: '高画质', q: 18 },
                { label: '均衡推荐', q: 21 },
                { label: '小体积', q: 27 },
              ].map((item) => (
                <button
                  key={item.q}
                  disabled={exporting}
                  onClick={() => setQuality(item.q)}
                  className={`py-2 rounded-md border text-[11px] transition ${
                    quality === item.q
                      ? 'bg-violet-500/20 border-violet-500/50 text-violet-200'
                      : 'bg-[#0e1014] border-[#2a303d] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {!ffmpegReady && (
            <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200">
              尚未检测到 FFmpeg。点击下方按钮将跳转到“依赖管理”一键自动下载安装。
            </div>
          )}

          {progress && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-[11px] text-zinc-300">
                <span className="truncate">{progress.message}</span>
                <span className="tabular-nums">{progress.percent.toFixed(0)}%</span>
              </div>
              <div className="h-2 rounded-full bg-[#242936] overflow-hidden">
                <div
                  style={{ width: `${Math.min(100, progress.percent)}%` }}
                  className="h-full bg-gradient-to-r from-indigo-500 to-teal-400 transition-all"
                />
              </div>
            </div>
          )}

          {donePath && (
            <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-200 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="min-w-0 break-all">导出完成：{donePath}</div>
            </div>
          )}

          <button
            onClick={handleStartExport}
            disabled={exporting}
            className="w-full py-2.5 rounded-lg bg-gradient-to-r from-indigo-500 to-violet-500 hover:from-indigo-400 hover:to-violet-400 disabled:opacity-60 text-white font-medium flex items-center justify-center gap-2 transition"
          >
            {exporting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            <span>
              {exporting
                ? '正在渲染视频...'
                : !ffmpegReady
                  ? '前往安装 FFmpeg'
                  : '选择保存位置并开始导出'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
