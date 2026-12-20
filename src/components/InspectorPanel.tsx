import { useEffect, useState } from 'react';
import {
  Copy,
  Image as ImageIcon,
  Layers,
  Link2,
  Loader2,
  ScanFace,
  Settings2,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';

import { MOTION_LABELS_I18N, TRANSITION_LABELS_I18N, useI18n } from '../lib/i18n';
import { backend, isTauriRuntime, onProgress, pickImageFiles, toMediaUrl } from '../lib/tauri';
import { audioClipDuration, formatTimecode } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import {
  MOTION_LABELS,
  TRANSITION_LABELS,
  type AspectRatio,
  type FaceSwapHardwareReport,
  type MotionPreset,
  type ProgressEvent,
  type TransitionType,
} from '../types/project';

interface InspectorPanelProps {
  onOpenFaceSwapSettings?: () => void;
}

/**
 * 右侧上下文属性检查器面板
 * 根据当前选中的对象（主轨片段 / 音频片段 / 封面片头 / 全局工程规格）动态展示对应的精细编辑参数，
 * 并支持对选中视频片段执行一键离线照片换脸。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */
export function InspectorPanel({ onOpenFaceSwapSettings }: InspectorPanelProps = {}) {
  const { bi, locale } = useI18n();
  const project = useProjectStore((s) => s.project);
  const selection = useProjectStore((s) => s.selection);
  const updateMeta = useProjectStore((s) => s.updateMeta);
  const setAspectRatioPreset = useProjectStore((s) => s.setAspectRatioPreset);
  const setCoverAsset = useProjectStore((s) => s.setCoverAsset);
  const updateCover = useProjectStore((s) => s.updateCover);
  const removeCover = useProjectStore((s) => s.removeCover);
  const updateMainClip = useProjectStore((s) => s.updateMainClip);
  const applyTransitionToAllMainClips = useProjectStore((s) => s.applyTransitionToAllMainClips);
  const deleteMainClip = useProjectStore((s) => s.deleteMainClip);
  const duplicateMainClip = useProjectStore((s) => s.duplicateMainClip);
  const updateOverlayClip = useProjectStore((s) => s.updateOverlayClip);
  const fitOverlayToFullTimeline = useProjectStore((s) => s.fitOverlayToFullTimeline);
  const deleteOverlayClip = useProjectStore((s) => s.deleteOverlayClip);
  const syncSlideDurationToLinkedAudio = useProjectStore(
    (s) => s.syncSlideDurationToLinkedAudio
  );
  const updateAudioClip = useProjectStore((s) => s.updateAudioClip);
  const deleteAudioClip = useProjectStore((s) => s.deleteAudioClip);
  const updateSubtitle = useProjectStore((s) => s.updateSubtitle);
  const applySubtitleStyleToAll = useProjectStore((s) => s.applySubtitleStyleToAll);
  const deleteSubtitle = useProjectStore((s) => s.deleteSubtitle);
  const clearSubtitles = useProjectStore((s) => s.clearSubtitles);
  const replaceClipAsset = useProjectStore((s) => s.replaceClipAsset);
  const showToast = useProjectStore((s) => s.showToast);

  const [facePhotoPath, setFacePhotoPath] = useState<string | null>(null);
  const [hwReport, setHwReport] = useState<FaceSwapHardwareReport | null>(null);
  const [swapping, setSwapping] = useState(false);
  const [swapProgress, setSwapProgress] = useState<ProgressEvent | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    backend
      .detectFaceSwapHardware()
      .then(setHwReport)
      .catch(() => {});
  }, []);

  const selectedMain =
    selection.kind === 'main'
      ? project.timeline.mainTrack.find((c) => c.id === selection.id)
      : undefined;

  const selectedAudioTrack =
    selection.kind === 'voice' || selection.kind === 'bgm' ? selection.kind : null;
  const selectedAudio =
    selectedAudioTrack && (selection.kind === 'voice' || selection.kind === 'bgm')
      ? project.timeline[selectedAudioTrack === 'bgm' ? 'bgmTrack' : 'voiceTrack'].find(
          (c) => c.id === selection.id
        )
      : undefined;

  const selectedAudioAsset = selectedAudio
    ? project.assets.find((a) => a.id === selectedAudio.assetId)
    : undefined;

  const selectedSubtitle =
    selection.kind === 'subtitle'
      ? project.timeline.subtitleTrack.find((item) => item.id === selection.id)
      : undefined;

  const selectedOverlay =
    selection.kind === 'overlay'
      ? project.timeline.overlayTrack.find((item) => item.id === selection.id)
      : undefined;

  const selectedMainAsset = selectedMain
    ? project.assets.find((a) => a.id === selectedMain.assetId)
    : undefined;
  const selectedOverlayAsset = selectedOverlay
    ? project.assets.find((a) => a.id === selectedOverlay.assetId)
    : undefined;

  const coverAsset = project.cover.assetId
    ? project.assets.find((a) => a.id === project.cover.assetId)
    : undefined;

  const handleRunOfflineFaceSwap = async (kind: 'main' | 'overlay', clipId: string, videoPath: string) => {
    if (!facePhotoPath) {
      showToast('info', bi('请先上传一张目标人脸照片', 'Please pick a target face photo first'));
      return;
    }
    setSwapping(true);
    setSwapProgress({ task: 'faceswap', percent: 3, message: bi('正在启动离线换脸...', 'Starting offline face swap...'), done: false });
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await onProgress('faceswap-progress', (evt) => setSwapProgress(evt));
      const newAsset = await backend.runOfflineFaceSwap({
        sourceFacePath: facePhotoPath,
        targetVideoPath: videoPath,
      });
      replaceClipAsset(kind, clipId, newAsset);
      showToast('success', bi('照片换脸完成，已原地替换当前片段！', 'Face swap complete! Clip replaced in place.'));
    } catch (err) {
      showToast('error', `${bi('离线换脸失败：', 'Offline face swap failed: ')}${String(err)}`);
    } finally {
      unlisten?.();
      setSwapping(false);
    }
  };

  const renderOfflineFaceSwapCard = (kind: 'main' | 'overlay', clipId: string, videoPath: string) => {
    const activeProv = hwReport
      ? hwReport.config.executionProvider === 'auto'
        ? hwReport.recommendedProvider
        : hwReport.config.executionProvider
      : 'auto';
    return (
      <div className="p-2.5 rounded-lg bg-[#131315] border border-[#252529] space-y-2">
        <div className="flex items-center justify-between gap-1.5">
          <span className="text-[11px] font-medium text-zinc-200 flex items-center gap-1.5">
            <ScanFace className="w-3.5 h-3.5 text-zinc-400" />
            <span>{bi('离线照片换脸', 'Offline Photo Face Swap')}</span>
          </span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#1f1f23] border border-[#2e2e34] text-zinc-300 uppercase">
            {activeProv}
          </span>
        </div>
        {hwReport && (
          <div className="text-[10px] text-zinc-500 leading-snug truncate" title={hwReport.gpuName}>
            {hwReport.gpuName}
            {hwReport.vramMb > 0 ? ` · ${(hwReport.vramMb / 1024).toFixed(0)}GB` : ''}
          </div>
        )}
        <div className="flex items-center gap-2">
          {facePhotoPath ? (
            <img
              src={toMediaUrl(facePhotoPath)}
              alt="Face"
              className="w-9 h-9 rounded-full object-cover border border-[#36363e] shrink-0"
            />
          ) : (
            <div className="w-9 h-9 rounded-full bg-[#1a1a1e] border border-dashed border-[#36363e] flex items-center justify-center text-zinc-500 shrink-0">
              <ScanFace className="w-4 h-4" />
            </div>
          )}
          <button
            disabled={swapping}
            onClick={async () => {
              const paths = await pickImageFiles(false);
              if (paths[0]) setFacePhotoPath(paths[0]);
            }}
            className="flex-1 py-1.5 px-2 rounded bg-[#1f1f23] hover:bg-[#2a2a30] border border-[#2e2e34] text-[11px] text-zinc-200 truncate transition"
          >
            {facePhotoPath
              ? bi('更换目标人脸照片', 'Change Face Photo')
              : bi('上传 1 张目标人脸照', 'Upload Face Photo')}
          </button>
        </div>
        <button
          disabled={swapping || !facePhotoPath}
          onClick={() => handleRunOfflineFaceSwap(kind, clipId, videoPath)}
          className="w-full py-1.5 rounded-md bg-zinc-100 hover:bg-white disabled:opacity-45 text-[#09090b] font-medium text-[11px] flex items-center justify-center gap-1.5 transition"
        >
          {swapping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ScanFace className="w-3.5 h-3.5" />}
          <span>
            {swapping
              ? bi('正在逐帧换脸...', 'Swapping faces...')
              : bi('一键离线换脸并替换片段', 'Run Offline Face Swap')}
          </span>
        </button>
        {swapping && swapProgress && (
          <div className="space-y-1">
            <div className="flex justify-between text-[10px] text-zinc-400">
              <span className="truncate">{swapProgress.message}</span>
              <span className="tabular-nums">{Math.round(swapProgress.percent)}%</span>
            </div>
            <div className="h-1.5 rounded-full bg-[#222226] overflow-hidden">
              <div
                className="h-full bg-zinc-200 transition-all"
                style={{ width: `${Math.max(4, Math.min(100, swapProgress.percent))}%` }}
              />
            </div>
          </div>
        )}
        <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-500">
          <span>{bi('请使用 AI 生成或已授权人像', 'Use AI or authorized portraits')}</span>
          {onOpenFaceSwapSettings && (
            <button
              onClick={onOpenFaceSwapSettings}
              className="text-zinc-300 hover:text-white flex items-center gap-0.5 shrink-0"
            >
              <Settings2 className="w-3 h-3" />
              <span>{bi('硬件/引擎', 'Engine')}</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  const handlePickCoverImage = async () => {
    try {
      const paths = await pickImageFiles(false);
      if (paths.length === 0) return;
      const [asset] = await backend.importImages(paths);
      if (asset) {
        setCoverAsset(asset);
        showToast('success', bi('已更新首页封面图片', 'Cover image updated'));
      }
    } catch (err) {
      showToast('error', bi(`设置封面失败：${String(err)}`, `Failed to set cover: ${String(err)}`));
    }
  };

  return (
    <aside className="w-[290px] shrink-0 bg-[#161618] border-l border-[#252529] flex flex-col min-h-0">
      <div className="h-9 shrink-0 px-3 border-b border-[#252529] flex items-center justify-between bg-[#131315]">
        <span className="text-[11px] font-semibold tracking-wide text-zinc-300 uppercase">
          {selection.kind === 'main'
            ? bi('画面属性', 'Clip Properties')
            : selection.kind === 'overlay'
              ? bi('水印 / 画中画属性', 'Overlay / PiP Properties')
              : selection.kind === 'voice'
                ? bi('配音属性', 'Voiceover Properties')
                : selection.kind === 'bgm'
                  ? bi('BGM 属性', 'BGM Properties')
                  : selection.kind === 'subtitle'
                    ? bi('字幕属性与样式', 'Subtitle Style')
                    : selection.kind === 'cover'
                      ? bi('封面片头属性', 'Cover & Intro')
                      : bi('工程属性', 'Project Settings')}
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-4 text-xs">
        {/* 选中主轨道 PPT / 图片片段 */}
        {selectedMain && (
          <>
            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400">{bi('片段名称', 'Clip Name')}</label>
              <input
                value={selectedMain.label}
                onChange={(e) => updateMainClip(selectedMain.id, { label: e.target.value }, false)}
                className="w-full bg-[#111113] border border-[#2e2e34] focus:border-zinc-400 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] text-zinc-400">{bi('停留时长（秒）', 'Duration (s)')}</label>
                <span className="text-[11px] text-zinc-300 tabular-nums">
                  {(selectedMain.durationMs / 1000).toFixed(1)}s
                </span>
              </div>
              <input
                type="number"
                min={0.5}
                max={3600}
                step={0.1}
                value={(selectedMain.durationMs / 1000).toFixed(1)}
                onChange={(e) => {
                  const val = Math.max(0.5, Number(e.target.value) || 0.5);
                  updateMainClip(selectedMain.id, { durationMs: Math.round(val * 1000) });
                }}
                className="w-full bg-[#111113] border border-[#2e2e34] focus:border-zinc-400 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 outline-none tabular-nums"
              />
              {selectedMain.linkedAudioClipId && (
                <button
                  onClick={() => syncSlideDurationToLinkedAudio(selectedMain.id)}
                  className="w-full py-1.5 rounded-md bg-[#222226] hover:bg-[#2c2c32] border border-[#323238] text-zinc-200 text-[11px] flex items-center justify-center gap-1.5 transition"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>{bi('贴合关联语音时长', 'Fit Linked Voiceover')}</span>
                </button>
              )}
            </div>

            <div className="h-px bg-[#252529]" />

            <div className="space-y-2">
              <label className="text-[11px] text-zinc-400 block">
                {bi('切至下一页转场', 'Transition Out')}
              </label>
              <select
                value={selectedMain.transitionOut.type}
                onChange={(e) =>
                  updateMainClip(selectedMain.id, {
                    transitionOut: {
                      ...selectedMain.transitionOut,
                      type: e.target.value as TransitionType,
                    },
                  })
                }
                className="w-full bg-[#111113] border border-[#2e2e34] focus:border-zinc-400 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
              >
                {(Object.keys(TRANSITION_LABELS) as TransitionType[]).map((k) => (
                  <option key={k} value={k}>
                    {TRANSITION_LABELS_I18N[locale][k]}
                  </option>
                ))}
              </select>
              {selectedMain.transitionOut.type !== 'none' && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>{bi('转场时长', 'Transition Duration')}</span>
                    <span className="tabular-nums text-zinc-200">
                      {(selectedMain.transitionOut.durationMs / 1000).toFixed(2)}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={100}
                    max={1500}
                    step={50}
                    value={selectedMain.transitionOut.durationMs}
                    onChange={(e) =>
                      updateMainClip(
                        selectedMain.id,
                        {
                          transitionOut: {
                            ...selectedMain.transitionOut,
                            durationMs: Number(e.target.value),
                          },
                        },
                        false
                      )
                    }
                    className="w-full"
                  />
                </div>
              )}
              <button
                onClick={() => applyTransitionToAllMainClips(selectedMain.transitionOut)}
                className="w-full py-1.5 rounded-md bg-[#222226] hover:bg-[#2a2a30] border border-[#323238] text-zinc-200 text-[11px] flex items-center justify-center gap-1.5 transition"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>{bi('应用当前转场到全部页面', 'Apply Transition to All')}</span>
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400 block">
                {bi('运镜预设（实时预览 + 导出平滑渲染）', 'Motion Preset (Live + Export)')}
              </label>
              <select
                value={selectedMain.motion}
                onChange={(e) =>
                  updateMainClip(selectedMain.id, {
                    motion: e.target.value as MotionPreset,
                  })
                }
                className="w-full bg-[#111113] border border-[#2e2e34] focus:border-zinc-400 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
              >
                {(Object.keys(MOTION_LABELS) as MotionPreset[]).map((k) => (
                  <option key={k} value={k}>
                    {MOTION_LABELS_I18N[locale][k]}
                  </option>
                ))}
              </select>
            </div>

            {selectedMainAsset?.kind === 'video' &&
              renderOfflineFaceSwapCard('main', selectedMain.id, selectedMainAsset.path)}

            {selectedMain.notes && (
              <div className="space-y-1.5">
                <label className="text-[11px] text-zinc-400 block">
                  {bi('PPT 提取文本 / 备注', 'Slide Text / Notes')}
                </label>
                <div className="bg-[#111113] border border-[#252529] rounded-md p-2 text-[11px] text-zinc-400 max-h-28 overflow-y-auto leading-relaxed whitespace-pre-wrap">
                  {selectedMain.notes}
                </div>
              </div>
            )}

            <div className="pt-2 grid grid-cols-2 gap-1.5">
              <button
                onClick={() => duplicateMainClip(selectedMain.id)}
                className="py-1.5 rounded-md bg-[#222226] hover:bg-[#2c2c32] text-zinc-200 text-[11px] flex items-center justify-center gap-1 transition"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>{bi('复制页', 'Duplicate')}</span>
              </button>
              <button
                onClick={() => deleteMainClip(selectedMain.id)}
                className="py-1.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[11px] flex items-center justify-center gap-1 transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{bi('删除页', 'Delete')}</span>
              </button>
            </div>
          </>
        )}

        {/* 选中配音或 BGM 音频片段 */}
        {selectedAudio && selectedAudioTrack && (
          <>
            <div className="space-y-1">
              <div className="text-[11px] text-zinc-400">{bi('音频名称', 'Audio Name')}</div>
              <div className="text-xs font-medium text-zinc-100 break-all">
                {selectedAudio.label}
              </div>
              <div className="text-[11px] text-zinc-500 tabular-nums">
                {bi('有效时长：', 'Duration: ')}
                {formatTimecode(audioClipDuration(selectedAudio))}
              </div>
            </div>

            <div className="h-px bg-[#252529]" />

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[11px] text-zinc-400">{bi('音量增益', 'Volume')}</label>
                <button
                  onClick={() =>
                    updateAudioClip(selectedAudioTrack, selectedAudio.id, {
                      muted: !selectedAudio.muted,
                    })
                  }
                  className={`px-2 py-0.5 rounded text-[10px] flex items-center gap-1 ${
                    selectedAudio.muted
                      ? 'bg-rose-500/20 text-rose-300'
                      : 'bg-white/5 text-zinc-300 hover:bg-white/10'
                  }`}
                >
                  {selectedAudio.muted ? (
                    <>
                      <VolumeX className="w-3 h-3" /> {bi('已静音', 'Muted')}
                    </>
                  ) : (
                    <>
                      <Volume2 className="w-3 h-3" />{' '}
                      {Math.round(selectedAudio.volume * 100)}%
                    </>
                  )}
                </button>
              </div>
              <input
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={selectedAudio.volume}
                onChange={(e) =>
                  updateAudioClip(
                    selectedAudioTrack,
                    selectedAudio.id,
                    { volume: Number(e.target.value), muted: false },
                    false
                  )
                }
                className="w-full"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">入点裁切 (s)</label>
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  value={(selectedAudio.trimInMs / 1000).toFixed(1)}
                  onChange={(e) => {
                    const maxMs = selectedAudio.trimOutMs - 200;
                    const next = Math.max(0, Math.min(maxMs, Math.round((Number(e.target.value) || 0) * 1000)));
                    updateAudioClip(selectedAudioTrack, selectedAudio.id, { trimInMs: next });
                  }}
                  className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-xs tabular-nums outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">出点裁切 (s)</label>
                <input
                  type="number"
                  min={0.2}
                  step={0.1}
                  value={(selectedAudio.trimOutMs / 1000).toFixed(1)}
                  onChange={(e) => {
                    const total = selectedAudioAsset?.durationMs ?? selectedAudio.trimOutMs;
                    const minMs = selectedAudio.trimInMs + 200;
                    const next = Math.max(minMs, Math.min(total, Math.round((Number(e.target.value) || 0) * 1000)));
                    updateAudioClip(selectedAudioTrack, selectedAudio.id, { trimOutMs: next });
                  }}
                  className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-xs tabular-nums outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">淡入 (ms)</label>
                <input
                  type="number"
                  min={0}
                  max={5000}
                  step={50}
                  value={selectedAudio.fadeInMs}
                  onChange={(e) =>
                    updateAudioClip(selectedAudioTrack, selectedAudio.id, {
                      fadeInMs: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-xs tabular-nums outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">淡出 (ms)</label>
                <input
                  type="number"
                  min={0}
                  max={5000}
                  step={50}
                  value={selectedAudio.fadeOutMs}
                  onChange={(e) =>
                    updateAudioClip(selectedAudioTrack, selectedAudio.id, {
                      fadeOutMs: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-xs tabular-nums outline-none"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">时间轴起始位置 (s)</label>
              <input
                type="number"
                min={0}
                step={0.1}
                value={(selectedAudio.startMs / 1000).toFixed(1)}
                onChange={(e) =>
                  updateAudioClip(selectedAudioTrack, selectedAudio.id, {
                    startMs: Math.max(0, Math.round((Number(e.target.value) || 0) * 1000)),
                  })
                }
                className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-xs tabular-nums outline-none"
              />
            </div>

            {selectedAudioTrack === 'bgm' && (
              <label className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-100 cursor-pointer">
                <input
                  type="checkbox"
                  checked={selectedAudio.duckingEnabled}
                  onChange={(e) =>
                    updateAudioClip('bgm', selectedAudio.id, {
                      duckingEnabled: e.target.checked,
                    })
                  }
                  className="rounded accent-zinc-200 mt-0.5"
                />
                <span>
                  <strong className="block">
                    {bi('人声自动闪避（导出生效）', 'Auto Voice Ducking (Export)')}
                  </strong>
                  <span className="text-[10px] text-amber-200/75">
                    {bi(
                      '检测到配音说话时自动温柔压低背景音乐，停顿时平滑回升',
                      'Gently lowers BGM during voiceover and fades back up during pauses'
                    )}
                  </span>
                </span>
              </label>
            )}

            <button
              onClick={() => deleteAudioClip(selectedAudioTrack, selectedAudio.id)}
              className="w-full py-1.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[11px] flex items-center justify-center gap-1 transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{bi('移除音频片段', 'Remove Audio Clip')}</span>
            </button>
          </>
        )}

        {/* 选中字幕条目 */}
        {selectedSubtitle && (
          <>
            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400">
                {bi('字幕文本（支持换行）', 'Subtitle Text (Multi-line)')}
              </label>
              <textarea
                rows={4}
                value={selectedSubtitle.text}
                onChange={(e) =>
                  updateSubtitle(selectedSubtitle.id, { text: e.target.value }, false)
                }
                className="w-full bg-[#111113] border border-[#2e2e34] focus:border-sky-400 rounded-md px-2.5 py-2 text-xs text-zinc-100 outline-none leading-relaxed resize-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">开始时间 (s)</label>
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  value={(selectedSubtitle.startMs / 1000).toFixed(2)}
                  onChange={(e) => {
                    const nextStart = Math.max(0, Math.round((Number(e.target.value) || 0) * 1000));
                    updateSubtitle(selectedSubtitle.id, {
                      startMs: Math.min(nextStart, selectedSubtitle.endMs - 200),
                    });
                  }}
                  className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-xs tabular-nums outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">结束时间 (s)</label>
                <input
                  type="number"
                  min={0.2}
                  step={0.1}
                  value={(selectedSubtitle.endMs / 1000).toFixed(2)}
                  onChange={(e) => {
                    const nextEnd = Math.max(
                      selectedSubtitle.startMs + 200,
                      Math.round((Number(e.target.value) || 0) * 1000)
                    );
                    updateSubtitle(selectedSubtitle.id, { endMs: nextEnd });
                  }}
                  className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-xs tabular-nums outline-none"
                />
              </div>
            </div>

            <div className="h-px bg-[#252529]" />

            <div className="space-y-2.5">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-zinc-400">
                  <span>字号大小</span>
                  <span className="tabular-nums text-zinc-300">{selectedSubtitle.fontSize}px</span>
                </div>
                <input
                  type="range"
                  min={22}
                  max={84}
                  step={2}
                  value={selectedSubtitle.fontSize}
                  onChange={(e) =>
                    updateSubtitle(
                      selectedSubtitle.id,
                      { fontSize: Number(e.target.value) },
                      false
                    )
                  }
                  className="w-full"
                />
              </div>

              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] text-zinc-400">文字颜色</label>
                <div className="flex items-center gap-1.5">
                  {['#ffffff', '#fde047', '#7dd3fc', '#86efac'].map((hex) => (
                    <button
                      key={hex}
                      onClick={() => updateSubtitle(selectedSubtitle.id, { color: hex })}
                      style={{ backgroundColor: hex }}
                      className={`w-5 h-5 rounded-full border ${
                        selectedSubtitle.color.toLowerCase() === hex
                          ? 'border-white scale-110'
                          : 'border-white/20'
                      }`}
                    />
                  ))}
                  <input
                    type="color"
                    value={selectedSubtitle.color}
                    onChange={(e) =>
                      updateSubtitle(selectedSubtitle.id, { color: e.target.value }, false)
                    }
                    className="w-6 h-5 bg-transparent border-0 cursor-pointer"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-zinc-400">
                  <span>底框不透明度</span>
                  <span className="tabular-nums text-zinc-200">
                    {Math.round(selectedSubtitle.backgroundOpacity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.95}
                  step={0.05}
                  value={selectedSubtitle.backgroundOpacity}
                  onChange={(e) =>
                    updateSubtitle(
                      selectedSubtitle.id,
                      { backgroundOpacity: Number(e.target.value) },
                      false
                    )
                  }
                  className="w-full"
                />
              </div>

              <button
                onClick={() => {
                  applySubtitleStyleToAll({
                    fontSize: selectedSubtitle.fontSize,
                    color: selectedSubtitle.color,
                    backgroundOpacity: selectedSubtitle.backgroundOpacity,
                  });
                  showToast('success', '已将当前字号/颜色/底框样式应用到全部字幕');
                }}
                className="w-full py-1.5 rounded-md bg-[#222226] hover:bg-[#2c2c32] border border-[#323238] text-zinc-200 text-[11px] transition"
              >
                应用样式到全部字幕
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5 pt-1">
              <button
                onClick={() => deleteSubtitle(selectedSubtitle.id)}
                className="py-1.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[11px] flex items-center justify-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>删除此条</span>
              </button>
              <button
                onClick={() => {
                  if (window.confirm('确定清空全部字幕轨道条目吗？')) {
                    clearSubtitles();
                  }
                }}
                className="py-1.5 rounded-md bg-[#222226] hover:bg-[#2e2e34] text-zinc-300 text-[11px]"
              >
                清空全部
              </button>
            </div>
          </>
        )}

        {/* 选中覆盖轨（Logo 水印 / 画中画视频） */}
        {selectedOverlay && (
          <>
            <div className="space-y-1">
              <div className="text-[11px] text-zinc-400">{bi('素材名称', 'Asset Name')}</div>
              <div className="text-xs font-medium text-zinc-100 break-all">
                {selectedOverlay.label}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] text-zinc-400 block">
                  {bi('画面形状（人像框）', 'Frame Shape')}
                </label>
                <button
                  onClick={() =>
                    updateOverlayClip(selectedOverlay.id, {
                      shape: 'circle',
                      x: 0.86,
                      y: 0.8,
                      scale: 0.22,
                      opacity: 1,
                      borderWidth: 5,
                      borderColor: '#ffffff',
                    })
                  }
                  className="text-[10px] text-zinc-300 hover:text-zinc-300 underline underline-offset-2"
                  title={bi('一键设为右下角圆形讲师出镜头像', 'Apply bottom-right speaker circle preset')}
                >
                  {bi('讲师圆形预设', 'Speaker Circle')}
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { value: 'rect', zh: '矩形', en: 'Rect' },
                    { value: 'rounded', zh: '圆角框', en: 'Rounded' },
                    { value: 'circle', zh: '圆形头像', en: 'Circle' },
                  ] as const
                ).map((item) => {
                  const active = (selectedOverlay.shape ?? 'rect') === item.value;
                  return (
                    <button
                      key={item.value}
                      onClick={() =>
                        updateOverlayClip(selectedOverlay.id, {
                          shape: item.value,
                          ...(item.value === 'circle' && !selectedOverlay.borderWidth
                            ? { borderWidth: 4, borderColor: '#ffffff' }
                            : {}),
                          ...(item.value === 'rounded' && selectedOverlay.borderRadius == null
                            ? { borderRadius: 0.14 }
                            : {}),
                        })
                      }
                      className={`py-1.5 rounded border text-[11px] transition ${
                        active
                          ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-medium'
                          : 'bg-[#1f1f23] hover:bg-white/5 border-[#2e2e34] text-zinc-300'
                      }`}
                    >
                      {bi(item.zh, item.en)}
                    </button>
                  );
                })}
              </div>

              {(selectedOverlay.shape ?? 'rect') === 'rounded' && (
                <div className="space-y-1 pt-1">
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>{bi('圆角弧度', 'Corner Radius')}</span>
                    <span className="tabular-nums text-zinc-200">
                      {Math.round((selectedOverlay.borderRadius ?? 0.12) * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.02}
                    max={0.45}
                    step={0.01}
                    value={selectedOverlay.borderRadius ?? 0.12}
                    onChange={(e) =>
                      updateOverlayClip(
                        selectedOverlay.id,
                        { borderRadius: Number(e.target.value) },
                        false
                      )
                    }
                    className="w-full"
                  />
                </div>
              )}

              <div className="grid grid-cols-[1fr_auto] gap-2 items-end pt-1">
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>{bi('边框描边', 'Border Stroke')}</span>
                    <span className="tabular-nums text-zinc-200">
                      {selectedOverlay.borderWidth ?? 0}px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={14}
                    step={1}
                    value={selectedOverlay.borderWidth ?? 0}
                    onChange={(e) =>
                      updateOverlayClip(
                        selectedOverlay.id,
                        { borderWidth: Number(e.target.value) },
                        false
                      )
                    }
                    className="w-full"
                  />
                </div>
                <div className="flex items-center gap-1 pb-0.5">
                  {['#ffffff', '#818cf8', '#38bdf8', '#fbbf24'].map((c) => (
                    <button
                      key={c}
                      onClick={() =>
                        updateOverlayClip(selectedOverlay.id, { borderColor: c })
                      }
                      style={{ backgroundColor: c }}
                      title={bi(`边框颜色 ${c}`, `Border color ${c}`)}
                      className={`w-4 h-4 rounded-full border transition ${
                        (selectedOverlay.borderColor || '#ffffff') === c
                          ? 'border-zinc-200 scale-110'
                          : 'border-white/25 opacity-75 hover:opacity-100'
                      }`}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400 block">
                {bi('快捷位置预设', 'Position Presets')}
              </label>
              <div className="grid grid-cols-3 gap-1">
                {[
                  { zh: '左上', en: 'Top L', x: 0.12, y: 0.12 },
                  { zh: '中上', en: 'Top C', x: 0.5, y: 0.12 },
                  { zh: '右上', en: 'Top R', x: 0.88, y: 0.12 },
                  { zh: '左中', en: 'Mid L', x: 0.12, y: 0.5 },
                  { zh: '居中', en: 'Center', x: 0.5, y: 0.5 },
                  { zh: '右中', en: 'Mid R', x: 0.88, y: 0.5 },
                  { zh: '左下', en: 'Bot L', x: 0.12, y: 0.82 },
                  { zh: '中下', en: 'Bot C', x: 0.5, y: 0.82 },
                  { zh: '右下', en: 'Bot R', x: 0.88, y: 0.82 },
                ].map((pos) => (
                  <button
                    key={pos.zh}
                    onClick={() =>
                      updateOverlayClip(selectedOverlay.id, { x: pos.x, y: pos.y })
                    }
                    className="py-1 rounded bg-[#1f1f23] hover:bg-[#2c2c32] border border-[#2e2e34] hover:border-zinc-500 text-[10px] text-zinc-200 transition"
                  >
                    {bi(pos.zh, pos.en)}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-zinc-400">
                  <span>{bi('大小（占画幅宽度）', 'Scale (% of Width)')}</span>
                  <span className="tabular-nums text-zinc-300">
                    {Math.round(selectedOverlay.scale * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.05}
                  max={0.85}
                  step={0.01}
                  value={selectedOverlay.scale}
                  onChange={(e) =>
                    updateOverlayClip(
                      selectedOverlay.id,
                      { scale: Number(e.target.value) },
                      false
                    )
                  }
                  className="w-full"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-zinc-400">
                  <span>不透明度</span>
                  <span className="tabular-nums text-zinc-200">
                    {Math.round(selectedOverlay.opacity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={selectedOverlay.opacity}
                  onChange={(e) =>
                    updateOverlayClip(
                      selectedOverlay.id,
                      { opacity: Number(e.target.value) },
                      false
                    )
                  }
                  className="w-full"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">水平 X</label>
                  <input
                    type="range"
                    min={0.05}
                    max={0.95}
                    step={0.01}
                    value={selectedOverlay.x}
                    onChange={(e) =>
                      updateOverlayClip(
                        selectedOverlay.id,
                        { x: Number(e.target.value) },
                        false
                      )
                    }
                    className="w-full"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">垂直 Y</label>
                  <input
                    type="range"
                    min={0.05}
                    max={0.95}
                    step={0.01}
                    value={selectedOverlay.y}
                    onChange={(e) =>
                      updateOverlayClip(
                        selectedOverlay.id,
                        { y: Number(e.target.value) },
                        false
                      )
                    }
                    className="w-full"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">开始时间 (s)</label>
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  value={(selectedOverlay.startMs / 1000).toFixed(1)}
                  onChange={(e) =>
                    updateOverlayClip(selectedOverlay.id, {
                      startMs: Math.max(0, Math.round((Number(e.target.value) || 0) * 1000)),
                    })
                  }
                  className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-xs tabular-nums outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">持续时长 (s)</label>
                <input
                  type="number"
                  min={0.3}
                  step={0.1}
                  value={(selectedOverlay.durationMs / 1000).toFixed(1)}
                  onChange={(e) =>
                    updateOverlayClip(selectedOverlay.id, {
                      durationMs: Math.max(300, Math.round((Number(e.target.value) || 1) * 1000)),
                    })
                  }
                  className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-xs tabular-nums outline-none"
                />
              </div>
            </div>

            {selectedOverlayAsset?.kind === 'video' &&
              renderOfflineFaceSwapCard('overlay', selectedOverlay.id, selectedOverlayAsset.path)}

            <button
              onClick={() => fitOverlayToFullTimeline(selectedOverlay.id)}
              className="w-full py-1.5 rounded-md bg-[#222226] hover:bg-[#2a2a30] border border-[#323238] text-zinc-200 text-[11px] transition"
            >
              {bi('一键铺满整片时长（常驻水印）', 'Fit Full Timeline Duration')}
            </button>

            <button
              onClick={() => deleteOverlayClip(selectedOverlay.id)}
              className="w-full py-1.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[11px] flex items-center justify-center gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{bi('移除水印 / 画中画', 'Remove Overlay / PiP')}</span>
            </button>
          </>
        )}

        {/* 选中封面或未选中片段 -> 展示封面与工程规格 */}
        {!selectedMain && !selectedAudio && !selectedSubtitle && !selectedOverlay && (
          <>
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="text-[11px] font-semibold text-zinc-300">
                  {bi('首页封面与片头', 'Cover & Intro')}
                </div>
                <button
                  onClick={handlePickCoverImage}
                  className="text-[10px] px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 transition"
                >
                  {coverAsset ? bi('更换封面', 'Replace') : bi('选择图片', 'Select')}
                </button>
              </div>
              {coverAsset ? (
                <>
                  <div className="rounded-lg overflow-hidden border border-amber-500/35 bg-[#09090b]">
                    <img
                      src={toMediaUrl(coverAsset.path)}
                      alt={bi('首页封面预览', 'Cover Preview')}
                      className="w-full aspect-video object-contain bg-[#090b10]"
                    />
                    <div className="px-2 py-1 text-[10px] text-zinc-400 truncate border-t border-[#222733] bg-[#131315]">
                      {coverAsset.name}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] text-zinc-400">
                      <span>{bi('片头停留时长', 'Intro Duration')}</span>
                      <span className="tabular-nums text-zinc-300">
                        {project.cover.introDurationMs === 0
                          ? bi('0s（仅缩略图）', '0s (Thumbnail only)')
                          : `${(project.cover.introDurationMs / 1000).toFixed(1)}s`}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={5000}
                      step={250}
                      value={project.cover.introDurationMs}
                      onChange={(e) =>
                        updateCover({ introDurationMs: Number(e.target.value) })
                      }
                      className="w-full"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">
                      {bi('封面进入正片转场', 'Intro Transition')}
                    </label>
                    <select
                      value={project.cover.transition.type}
                      onChange={(e) =>
                        updateCover({
                          transition: {
                            ...project.cover.transition,
                            type: e.target.value as TransitionType,
                          },
                        })
                      }
                      className="w-full bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 text-xs outline-none"
                    >
                      {(Object.keys(TRANSITION_LABELS) as TransitionType[]).map((k) => (
                        <option key={k} value={k}>
                          {TRANSITION_LABELS_I18N[locale][k]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={project.cover.embedAsThumbnail}
                      onChange={(e) =>
                        updateCover({ embedAsThumbnail: e.target.checked })
                      }
                      className="rounded accent-zinc-200"
                    />
                    <span>{bi('同时嵌入 MP4 封面元数据', 'Embed as MP4 Thumbnail')}</span>
                  </label>
                  <button
                    onClick={removeCover}
                    className="w-full py-1.5 rounded-md bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-[11px] transition"
                  >
                    {bi('清除封面图片', 'Remove Cover')}
                  </button>
                </>
              ) : (
                <button
                  onClick={handlePickCoverImage}
                  className="w-full py-4 px-3 rounded-lg border border-dashed border-[#35353c] hover:border-amber-400/50 bg-[#0e1117] hover:bg-amber-500/5 flex flex-col items-center justify-center gap-1.5 text-zinc-400 hover:text-amber-200 transition"
                >
                  <ImageIcon className="w-5 h-5 text-amber-300/80" />
                  <span className="text-[11px] font-medium">
                    {bi('点击设置首页封面图片', 'Set Cover Image')}
                  </span>
                  <span className="text-[10px] text-zinc-500">
                    {bi('可作片头展示并嵌入 MP4 缩略图', 'Used as intro & MP4 thumbnail')}
                  </span>
                </button>
              )}
            </div>

            <div className="h-px bg-[#252529]" />

            <div className="space-y-2.5">
              <div className="text-[11px] font-semibold text-zinc-300">
                {bi('视频画幅规格', 'Video Canvas')}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {([
                  { key: '16:9' as AspectRatio, zh: '16:9 横屏', en: '16:9 Wide' },
                  { key: '4:3' as AspectRatio, zh: '4:3 课件', en: '4:3 Slide' },
                  { key: '3:4' as AspectRatio, zh: '3:4 竖图', en: '3:4 Post' },
                  { key: '9:16' as AspectRatio, zh: '9:16 竖屏', en: '9:16 Short' },
                  { key: 'custom' as AspectRatio, zh: '自定义', en: 'Custom' },
                ]).map((r) => (
                  <button
                    key={r.key}
                    onClick={() => setAspectRatioPreset(r.key)}
                    className={`py-1.5 px-1 rounded-md text-[11px] border transition ${
                      project.meta.aspectRatio === r.key
                        ? 'bg-[#2a2a30] border-zinc-500 text-zinc-100 font-medium'
                        : 'bg-[#111113] border-[#2e2e34] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {bi(r.zh, r.en)}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">{bi('宽度 (px)', 'Width (px)')}</label>
                  <input
                    type="number"
                    min={320}
                    max={3840}
                    step={2}
                    value={project.meta.width}
                    onChange={(e) =>
                      updateMeta({
                        aspectRatio: 'custom',
                        width: Math.max(320, Number(e.target.value) || 1920),
                      })
                    }
                    className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-xs tabular-nums outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">{bi('高度 (px)', 'Height (px)')}</label>
                  <input
                    type="number"
                    min={240}
                    max={3840}
                    step={2}
                    value={project.meta.height}
                    onChange={(e) =>
                      updateMeta({
                        aspectRatio: 'custom',
                        height: Math.max(240, Number(e.target.value) || 1080),
                      })
                    }
                    className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-xs tabular-nums outline-none"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">{bi('输出帧率', 'Frame Rate')}</label>
                <select
                  value={project.meta.fps}
                  onChange={(e) => updateMeta({ fps: Number(e.target.value) })}
                  className="w-full bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5 text-xs outline-none"
                >
                  <option value={24}>{bi('24 fps（电影感）', '24 fps (Cinema)')}</option>
                  <option value={30}>{bi('30 fps（推荐标准）', '30 fps (Standard)')}</option>
                  <option value={60}>{bi('60 fps（超流畅）', '60 fps (Smooth)')}</option>
                </select>
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
