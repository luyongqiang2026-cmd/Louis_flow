import { useEffect, useState } from 'react';
import { CheckCircle2, Download, Loader2, Square, X } from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { backend, isTauriRuntime, onProgress, pickExportVideoPath } from '../lib/tauri';
import { formatTimecode, uid } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import type { ExportCacheStats, ProgressEvent } from '../types/project';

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

const EXPORT_PREFS_KEY = 'louisflow_export_prefs_v1';

export function ExportModal({ open, onClose, onOpenSettings }: ExportModalProps) {
  const { bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const depsStatus = useProjectStore((s) => s.depsStatus);
  const exportRangeInMs = useProjectStore((s) => s.exportRangeInMs);
  const exportRangeOutMs = useProjectStore((s) => s.exportRangeOutMs);
  const getTotalDurationMs = useProjectStore((s) => s.getTotalDurationMs);
  const showToast = useProjectStore((s) => s.showToast);

  const [encoder, setEncoder] = useState('auto');
  const [quality, setQuality] = useState(21);
  const [extraAspects, setExtraAspects] = useState<Array<'9:16' | '1:1' | '4:5'>>([]);
  const [verticalCropMode, setVerticalCropMode] = useState<'blur' | 'followPointer' | 'center'>('blur');
  const [exportRangeOnly, setExportRangeOnly] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [donePath, setDonePath] = useState<string | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  /** 导出开始的时间戳，用于估算剩余时间（ETA） */
  const [startedAt, setStartedAt] = useState<number | null>(null);
  /** 已点击取消，禁用取消按钮避免重复请求 */
  const [cancelRequested, setCancelRequested] = useState(false);
  const [cacheStats, setCacheStats] = useState<ExportCacheStats | null>(null);
  const [readiness, setReadiness] = useState<{ totalHeavy: number; cacheHits: number } | null>(null);
  const [prerendering, setPrerendering] = useState(false);

  const hasValidRange =
    exportRangeInMs !== null &&
    exportRangeOutMs !== null &&
    exportRangeOutMs > exportRangeInMs + 100;

  useEffect(() => {
    if (!open) return;
    setDonePath(null);
    setProgress(null);
    setCancelRequested(false);
    setExportRangeOnly(hasValidRange);
    if (isTauriRuntime()) {
      backend.getExportCacheStats().then(setCacheStats).catch(() => {});
      backend
        .getPrerenderReadiness(project)
        .then((r) => setReadiness({ totalHeavy: r.totalHeavy, cacheHits: r.cacheHits }))
        .catch(() => setReadiness(null));
    }
    // 恢复上次使用的导出偏好（编码器 / 画质 / 多比例批量导出）
    try {
      const raw = localStorage.getItem(EXPORT_PREFS_KEY);
      if (raw) {
        const prefs = JSON.parse(raw) as {
          encoder?: string;
          quality?: number;
          vertical?: boolean;
          extraAspects?: Array<'9:16' | '1:1' | '4:5'>;
          verticalCropMode?: 'blur' | 'followPointer' | 'center';
        };
        if (prefs.encoder) setEncoder(prefs.encoder);
        if (typeof prefs.quality === 'number') setQuality(prefs.quality);
        if (Array.isArray(prefs.extraAspects)) {
          setExtraAspects(
            prefs.extraAspects.filter((a): a is '9:16' | '1:1' | '4:5' =>
              a === '9:16' || a === '1:1' || a === '4:5'
            )
          );
        } else if (prefs.vertical === true) {
          setExtraAspects(['9:16']);
        }
        if (
          prefs.verticalCropMode === 'blur' ||
          prefs.verticalCropMode === 'followPointer' ||
          prefs.verticalCropMode === 'center'
        ) {
          setVerticalCropMode(prefs.verticalCropMode);
        }
      }
    } catch {
      // 忽略损坏的本地偏好
    }
    let unlisten: (() => void) | undefined;
    onProgress('export-progress', (evt) => setProgress(evt)).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [open]);

  // 若本地偏好记忆的编码器在当前机器不可用（如历史版本误列的 NVENC/AMF），自动回落为 auto 优选
  useEffect(() => {
    if (!open || !depsStatus) return;
    const list = depsStatus.availableEncoders ?? [];
    if (encoder !== 'auto' && !list.includes(encoder)) {
      setEncoder('auto');
    }
  }, [open, depsStatus, encoder]);

  if (!open) return null;

  const totalDurMs = getTotalDurationMs();
  const hasSlides =
    project.timeline.mainTrack.length > 0 ||
    (project.cover.assetId !== null && project.cover.introDurationMs > 0);
  const ffmpegReady = depsStatus?.ffmpegAvailable ?? false;

  const toggleAspect = (aspect: '9:16' | '1:1' | '4:5') => {
    setExtraAspects((prev) =>
      prev.includes(aspect) ? prev.filter((a) => a !== aspect) : [...prev, aspect]
    );
  };

  const handleStartExport = async () => {
    if (!ffmpegReady) {
      onClose();
      onOpenSettings();
      return;
    }
    if (!hasSlides) {
      showToast('error', bi('请先导入至少一页 PPT 或封面图片', 'Please import at least one slide, video, or cover first'));
      return;
    }

    try {
      const outputPath = await pickExportVideoPath(project.meta.name || 'LouisFlow_Export');
      if (!outputPath) return;

      setExporting(true);
      setDonePath(null);
      setCancelRequested(false);
      const jobId = uid('job');
      setActiveJobId(jobId);
      setStartedAt(Date.now());
      // 记住本次导出偏好，下次打开自动恢复
      try {
        localStorage.setItem(
          EXPORT_PREFS_KEY,
          JSON.stringify({
            encoder,
            quality,
            vertical: extraAspects.includes('9:16'),
            extraAspects,
            verticalCropMode,
          })
        );
      } catch {
        // 忽略存储失败
      }
      setProgress({ task: 'export', percent: 1, message: bi('正在启动 FFmpeg...', 'Starting FFmpeg...'), done: false });

      const result = await backend.exportVideo({
        project,
        outputPath,
        encoder,
        quality,
        exportVerticalCompanion: extraAspects.includes('9:16'),
        extraAspects,
        verticalCropMode,
        jobId,
        rangeStartMs: hasValidRange && exportRangeOnly ? exportRangeInMs : null,
        rangeEndMs: hasValidRange && exportRangeOnly ? exportRangeOutMs : null,
      });

      setDonePath(result);
      showToast(
        'success',
        extraAspects.length > 0
          ? bi(
              `主视频及 ${extraAspects.length} 个伴随比例版本导出成功！`,
              `Exported main video + ${extraAspects.length} companion aspect(s)!`
            )
          : bi('视频导出成功！', 'Video exported successfully!')
      );
    } catch (err) {
      if (String(err).includes('取消')) {
        showToast('info', bi('已取消导出', 'Export cancelled'));
      } else {
        showToast('error', bi(`导出失败：${String(err)}`, `Export failed: ${String(err)}`));
      }
    } finally {
      setExporting(false);
      setActiveJobId(null);
      setStartedAt(null);
    }
  };

  const handleCancelExport = async () => {
    if (!activeJobId || cancelRequested) return;
    try {
      setCancelRequested(true);
      await backend.cancelJob(activeJobId);
      setProgress((prev) =>
        prev
          ? { ...prev, message: bi('正在取消导出任务...', 'Cancelling export...') }
          : prev
      );
    } catch (err) {
      setCancelRequested(false);
      showToast('error', bi(`取消失败：${String(err)}`, `Cancel failed: ${String(err)}`));
    }
  };

  // 根据已用时间与当前进度估算剩余时间（ETA）
  const formatEta = (ms: number) => {
    const total = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(total / 60);
    const sec = total % 60;
    return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  };
  let etaText = '';
  if (exporting && startedAt && progress && progress.percent > 1 && progress.percent < 99.5) {
    const elapsed = Date.now() - startedAt;
    const remain = (elapsed * (100 - progress.percent)) / progress.percent;
    if (Number.isFinite(remain) && remain > 0) etaText = formatEta(remain);
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#161618] border border-[#2e2e34] rounded-xl shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#252529] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">{bi('导出 MP4 视频', 'Export MP4 Video')}</h2>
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
          <div className="p-3 rounded-lg bg-[#131315] border border-[#252529] grid grid-cols-2 gap-y-2 text-[11px]">
            <span className="text-zinc-400">{bi('输出分辨率', 'Resolution')}</span>
            <span className="text-zinc-100 text-right tabular-nums">
              {project.meta.width} × {project.meta.height} ({project.meta.aspectRatio})
            </span>
            <span className="text-zinc-400">{bi('帧率', 'Frame Rate')}</span>
            <span className="text-zinc-100 text-right tabular-nums">
              {project.meta.fps} fps
            </span>
            <span className="text-zinc-400">{bi('预计总时长', 'Total Duration')}</span>
            <span className="text-zinc-100 text-right tabular-nums">
              {hasValidRange && exportRangeOnly
                ? formatTimecode(exportRangeOutMs! - exportRangeInMs!)
                : formatTimecode(totalDurMs)}
            </span>
            <span className="text-zinc-400">{bi('封面嵌入元数据', 'Cover Thumbnail')}</span>
            <span className="text-zinc-100 text-right">
              {project.cover.assetId && project.cover.embedAsThumbnail
                ? bi('开启', 'Enabled')
                : bi('未启用', 'Off')}
            </span>
            <span className="text-zinc-400">{bi('字幕烧录', 'Subtitles')}</span>
            <span className="text-zinc-100 text-right">
              {project.timeline.subtitleTrack.length > 0
                ? bi(
                    `${project.timeline.subtitleTrack.length} 条（ASS 硬字幕）`,
                    `${project.timeline.subtitleTrack.length} lines (Burned-in ASS)`
                  )
                : bi('无字幕', 'None')}
            </span>
            <span className="text-zinc-400">{bi('BGM 自动闪避', 'BGM Auto-Ducking')}</span>
            <span className="text-zinc-100 text-right">
              {project.timeline.voiceTrack.length > 0 &&
              project.timeline.bgmTrack.some((b) => b.duckingEnabled)
                ? bi('已开启', 'Active')
                : bi('未触发', 'Inactive')}
            </span>
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] text-zinc-400 block">{bi('视频编码器', 'Video Encoder')}</label>
            <select
              value={encoder}
              disabled={exporting}
              onChange={(e) => setEncoder(e.target.value)}
              className="w-full bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-2 text-xs text-zinc-100 outline-none"
            >
              <option value="auto">
                {bi('自动优选（硬件加速优先，失败自动回退）', 'Auto (Hardware First, Fallback to CPU)')}
              </option>
              {(depsStatus?.availableEncoders ?? ['libx264']).map((enc) => (
                <option key={enc} value={enc}>
                  {enc}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] text-zinc-400 block">{bi('画质与体积预设', 'Quality Preset')}</label>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { label: bi('高画质', 'High Quality'), q: 18 },
                { label: bi('均衡推荐', 'Balanced'), q: 21 },
                { label: bi('小体积', 'Compact'), q: 27 },
              ].map((item) => (
                <button
                  key={item.q}
                  disabled={exporting}
                  onClick={() => setQuality(item.q)}
                  className={`py-2 rounded-md border text-[11px] transition ${
                    quality === item.q
                      ? 'bg-[#2a2a30] border-zinc-500 text-zinc-100'
                      : 'bg-[#111113] border-[#2e2e34] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {hasValidRange && (
            <label className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-indigo-500/10 border border-indigo-500/35 cursor-pointer select-none">
              <div>
                <div className="text-[11px] font-medium text-indigo-100">
                  {bi('仅导出时间轴标记区间（快速试导出）', 'Export Marked In/Out Range Only')}
                </div>
                <div className="text-[10px] text-indigo-300/80 font-mono mt-0.5">
                  {formatTimecode(exportRangeInMs!)} – {formatTimecode(exportRangeOutMs!)} (
                  {((exportRangeOutMs! - exportRangeInMs!) / 1000).toFixed(1)}s)
                </div>
              </div>
              <input
                type="checkbox"
                disabled={exporting}
                checked={exportRangeOnly}
                onChange={(e) => setExportRangeOnly(e.target.checked)}
                className="accent-indigo-400 w-3.5 h-3.5"
              />
            </label>
          )}

          {project.meta.width > project.meta.height && (
            <div className="p-2.5 rounded-lg bg-[#131315] border border-[#252529] space-y-2.5">
              <div>
                <div className="text-[11px] font-medium text-zinc-200">
                  {bi('多比例批量导出（同时生成社媒伴随版）', 'Batch Aspect Export (Social Companions)')}
                </div>
                <div className="text-[10px] text-zinc-500 mt-0.5">
                  {bi('一次导出多个平台比例（视频号 / 抖音 / 小红书 / 方形）', 'Export additional ratios alongside the main video')}
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {(
                  [
                    { key: '9:16', label: bi('9:16 竖屏', '9:16 Vertical') },
                    { key: '4:5', label: bi('4:5 信息流', '4:5 Feed') },
                    { key: '1:1', label: bi('1:1 方形', '1:1 Square') },
                  ] as const
                ).map((item) => {
                  const active = extraAspects.includes(item.key);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      disabled={exporting}
                      onClick={() => toggleAspect(item.key)}
                      className={`px-2.5 py-1 rounded-md text-[11px] border transition ${
                        active
                          ? 'bg-indigo-500/20 border-indigo-400/60 text-indigo-100'
                          : 'bg-[#1a1a1f] border-[#2e2e36] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
              {extraAspects.length > 0 && (
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#232329]">
                  <span className="text-[10px] text-zinc-400">
                    {bi('画面适配模式', 'Framing mode')}
                  </span>
                  <select
                    disabled={exporting}
                    value={verticalCropMode}
                    onChange={(e) =>
                      setVerticalCropMode(e.target.value as 'blur' | 'followPointer' | 'center')
                    }
                    className="bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-[11px] text-zinc-200 outline-none"
                  >
                    <option value="blur">
                      {bi('毛玻璃背景填充（完整保留 PPT）', 'Blurred Backdrop (keep full frame)')}
                    </option>
                    <option value="followPointer">
                      {bi('跟随鼠标智能裁切（适合录屏）', 'Follow Pointer Crop (screen recordings)')}
                    </option>
                    <option value="center">
                      {bi('居中填满裁切', 'Center Fill Crop')}
                    </option>
                  </select>
                </div>
              )}
              {extraAspects.length > 0 &&
                verticalCropMode === 'followPointer' &&
                !project.timeline.mainTrack.some((c) => (c.pointerEvents?.length ?? 0) > 0) && (
                  <div className="text-[10px] text-amber-300/90">
                    {bi(
                      '当前工程暂无录屏鼠标轨迹，导出时将自动回退为毛玻璃填充。',
                      'No pointer events recorded; export will safely fall back to blurred backdrop.'
                    )}
                  </div>
                )}
            </div>
          )}

          {!ffmpegReady && (
            <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200">
              {bi(
                '尚未检测到 FFmpeg。点击下方按钮将跳转到“依赖管理”一键自动下载安装。',
                'FFmpeg not detected. Click below to open Settings and install it automatically.'
              )}
            </div>
          )}

          {progress && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-[11px] text-zinc-300">
                <span className="truncate">{progress.message}</span>
                <span className="tabular-nums shrink-0 pl-2">
                  {progress.percent.toFixed(0)}%
                  {etaText && ` · ${bi('剩余', 'ETA')} ${etaText}`}
                </span>
              </div>
              <div className="h-2 rounded-full bg-[#26262b] overflow-hidden">
                <div
                  style={{ width: `${Math.min(100, progress.percent)}%` }}
                  className="h-full bg-gradient-to-r from-indigo-500 to-teal-400 transition-all"
                />
              </div>
            </div>
          )}

          {donePath && (
            <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-200 space-y-1.5">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="min-w-0 break-all">
                  {bi('导出完成：', 'Exported: ')}
                  {donePath}
                </div>
              </div>
              <button
                onClick={() =>
                  backend.revealPath(donePath).catch((err) => {
                    showToast('error', bi(`打开文件夹失败：${String(err)}`, `Failed to open folder: ${String(err)}`));
                  })
                }
                className="ml-6 px-2 py-0.5 rounded bg-emerald-400/20 hover:bg-emerald-400/30 border border-emerald-400/30 text-emerald-100 text-[10px]"
              >
                {bi('打开所在文件夹', 'Open Containing Folder')}
              </button>
            </div>
          )}

          {exporting && (
            <button
              onClick={handleCancelExport}
              disabled={cancelRequested}
              className="w-full py-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-50 border border-rose-500/35 text-rose-200 text-xs font-medium flex items-center justify-center gap-1.5 transition"
            >
              <Square className="w-3.5 h-3.5" />
              <span>
                {cancelRequested
                  ? bi('正在取消...', 'Cancelling...')
                  : bi('取消导出', 'Cancel Export')}
              </span>
            </button>
          )}

          {cacheStats && (
            <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-[#121216] border border-[#25252d] text-[10px] text-zinc-400">
              <span className="truncate">
                {bi(
                  `片段缓存：${cacheStats.entryCount} 段 · ${(cacheStats.totalBytes / (1024 * 1024)).toFixed(1)} MB`,
                  `Segment Cache: ${cacheStats.entryCount} clip(s) · ${(cacheStats.totalBytes / (1024 * 1024)).toFixed(1)} MB`
                )}
                {readiness && readiness.totalHeavy > 0 && (
                  <span className="ml-1.5 text-emerald-300">
                    {bi(
                      `· 后台就绪 ${readiness.cacheHits}/${readiness.totalHeavy}`,
                      `· Ready ${readiness.cacheHits}/${readiness.totalHeavy}`
                    )}
                  </span>
                )}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {readiness && readiness.totalHeavy > readiness.cacheHits && !exporting && (
                  <button
                    disabled={prerendering}
                    onClick={() => {
                      setPrerendering(true);
                      backend
                        .prerenderHeavySegments(project)
                        .then((res) => {
                          setReadiness({
                            totalHeavy: res.totalHeavy,
                            cacheHits: res.cacheHits + res.newlyRendered,
                          });
                          backend.getExportCacheStats().then(setCacheStats).catch(() => {});
                          showToast(
                            'success',
                            bi(
                              `已预渲染 ${res.newlyRendered} 个耗时片段`,
                              `Pre-rendered ${res.newlyRendered} heavy clip(s)`
                            )
                          );
                        })
                        .catch(() => {})
                        .finally(() => setPrerendering(false));
                    }}
                    className="text-indigo-300 hover:text-indigo-200 disabled:opacity-50 transition"
                  >
                    {prerendering ? bi('预渲染中...', 'Caching...') : bi('立即预渲染', 'Pre-render')}
                  </button>
                )}
                {cacheStats.entryCount > 0 && (
                  <button
                    onClick={() =>
                      backend
                        .clearExportCache()
                        .then((freed) => {
                          setCacheStats({ ...cacheStats, entryCount: 0, totalBytes: 0 });
                          setReadiness((prev) => (prev ? { ...prev, cacheHits: 0 } : prev));
                          showToast(
                            'success',
                            bi(
                              `已清理导出缓存，释放 ${(freed / (1024 * 1024)).toFixed(1)} MB`,
                              `Cleared cache (${(freed / (1024 * 1024)).toFixed(1)} MB freed)`
                            )
                          );
                        })
                        .catch(() => {})
                    }
                    className="text-zinc-300 hover:text-rose-300 transition"
                  >
                    {bi('清理缓存', 'Clear')}
                  </button>
                )}
              </div>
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
                ? bi('正在渲染视频...', 'Rendering video...')
                : !ffmpegReady
                  ? bi('前往安装 FFmpeg', 'Install FFmpeg')
                  : bi('选择保存位置并开始导出', 'Choose Output Path & Export')}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
