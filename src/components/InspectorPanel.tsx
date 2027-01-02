import { Suspense, lazy, useEffect, useState } from 'react';
import {
  Copy,
  FileDown,
  FileUp,
  Focus,
  Gauge,
  Layers,
  Link2,
  Loader2,
  Plus,
  ScanFace,
  Scissors,
  Settings2,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';

import {
  CANVAS_SCENE_PRESETS,
  SCREEN_3D_PRESETS,
  deleteCustomScenePreset,
  getDefaultRecordPresetId,
  getSpeakerCircleOverlaySpec,
  loadCustomScenePresets,
  resolveCanvasStyle,
  saveCustomScenePreset,
  setDefaultRecordPresetId,
  type CustomScenePreset,
} from '../lib/canvasPresets';
import { MOTION_LABELS_I18N, TRANSITION_LABELS_I18N, useI18n } from '../lib/i18n';
import { playSfxPreview } from '../lib/sfxPreview';
import {
  backend,
  isTauriRuntime,
  onProgress,
  pickImageFiles,
  pickSrtOpenPath,
  pickSrtSavePath,
  toMediaUrl,
} from '../lib/tauri';
import { audioClipDuration, buildMainSpans, formatTimecode } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import { BezierCurveEditor } from './inspector/BezierCurveEditor';
import {
  MOTION_LABELS,
  TRANSITION_LABELS,
  type AspectRatio,
  type Asset,
  type FaceSwapHardwareReport,
  type FocusZoomKeyframe,
  type MotionPreset,
  type ProgressEvent,
  type TransitionSfxType,
  type TransitionType,
} from '../types/project';

const AutoChapterCoverModal = lazy(() =>
  import('./AutoChapterCoverModal').then((m) => ({ default: m.AutoChapterCoverModal }))
);

interface InspectorPanelProps {
  onOpenFaceSwapSettings?: () => void;
  onEditHtmlAsset?: (asset: Asset) => void;
}

/**
 * 右侧上下文属性检查器面板
 * 根据当前选中的对象（主轨片段 / 音频片段 / 标注打码 / 字幕 / 全局工程规格）动态展示对应的精细编辑参数，
 * 支持片段倍速、录屏局部放大聚焦关键帧、人声降噪与响度标准化、一键剪气口、双语字幕与离线照片换脸。
 *
 * @author luyongqiang
 * @date 2026-12-20
 */
export function InspectorPanel({
  onOpenFaceSwapSettings,
  onEditHtmlAsset,
}: InspectorPanelProps = {}) {
  const { bi, locale } = useI18n();
  const [autoChapterOpen, setAutoChapterOpen] = useState(false);
  const [ripplePreviewId, setRipplePreviewId] = useState(0);
  const [customPresets, setCustomPresets] = useState<CustomScenePreset[]>(() =>
    loadCustomScenePresets()
  );
  const [defaultPresetId, setDefaultPresetId] = useState<string | null>(() =>
    getDefaultRecordPresetId()
  );
  const [savingPresetOpen, setSavingPresetOpen] = useState(false);
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const project = useProjectStore((s) => s.project);
  const selection = useProjectStore((s) => s.selection);
  const playheadMs = useProjectStore((s) => s.playheadMs);
  const updateMeta = useProjectStore((s) => s.updateMeta);
  const setAspectRatioPreset = useProjectStore((s) => s.setAspectRatioPreset);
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
  const removeVoiceSilences = useProjectStore((s) => s.removeVoiceSilences);
  const updateSubtitle = useProjectStore((s) => s.updateSubtitle);
  const replaceSubtitles = useProjectStore((s) => s.replaceSubtitles);
  const applySubtitleStyleToAll = useProjectStore((s) => s.applySubtitleStyleToAll);
  const deleteSubtitle = useProjectStore((s) => s.deleteSubtitle);
  const clearSubtitles = useProjectStore((s) => s.clearSubtitles);
  const updateAnnotationClip = useProjectStore((s) => s.updateAnnotationClip);
  const deleteAnnotationClip = useProjectStore((s) => s.deleteAnnotationClip);
  const replaceClipAsset = useProjectStore((s) => s.replaceClipAsset);
  const showToast = useProjectStore((s) => s.showToast);

  const [facePhotoPath, setFacePhotoPath] = useState<string | null>(null);
  const [hwReport, setHwReport] = useState<FaceSwapHardwareReport | null>(null);
  const [swapping, setSwapping] = useState(false);
  const [swapProgress, setSwapProgress] = useState<ProgressEvent | null>(null);
  const [detectingSilence, setDetectingSilence] = useState(false);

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

  const selectedAnnotation =
    selection.kind === 'annotation'
      ? (project.timeline.annotationTrack ?? []).find((item) => item.id === selection.id)
      : undefined;

  const selectedMainAsset = selectedMain
    ? project.assets.find((a) => a.id === selectedMain.assetId)
    : undefined;
  const selectedOverlayAsset = selectedOverlay
    ? project.assets.find((a) => a.id === selectedOverlay.assetId)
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

  return (
    <aside className="w-[290px] shrink-0 bg-[#161618] border-l border-[#252529] flex flex-col min-h-0">
      <div className="h-9 shrink-0 px-3 border-b border-[#252529] flex items-center justify-between bg-[#131315]">
        <span className="text-[11px] font-semibold tracking-wide text-zinc-300 uppercase">
          {selection.kind === 'main'
            ? bi('画面属性', 'Clip Properties')
            : selection.kind === 'overlay'
              ? bi('水印 / 画中画属性', 'Overlay / PiP Properties')
              : selection.kind === 'annotation'
                ? bi('隐私打码 / 标注属性', 'Blur & Annotation')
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
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400 block">
                  {bi('翻页轻音效 (SFX)', 'Page-Turn SFX')}
                </label>
                <div className="grid grid-cols-4 gap-1">
                  {([
                    { v: 'none', zh: '无', en: 'None' },
                    { v: 'whoosh', zh: '轻风', en: 'Whoosh' },
                    { v: 'flip', zh: '翻纸', en: 'Flip' },
                    { v: 'pop', zh: '气泡', en: 'Pop' },
                  ] as { v: TransitionSfxType; zh: string; en: string }[]).map((opt) => {
                    const active = (selectedMain.transitionOut.sfx ?? 'none') === opt.v;
                    return (
                      <button
                        key={opt.v}
                        onClick={() =>
                          updateMainClip(selectedMain.id, {
                            transitionOut: { ...selectedMain.transitionOut, sfx: opt.v },
                          })
                        }
                        className={`py-1 rounded border text-[10px] transition ${
                          active
                            ? 'bg-amber-400 border-amber-400 text-[#09090b] font-semibold'
                            : 'bg-[#1a1a1e] border-[#2c2c32] text-zinc-300 hover:text-white'
                        }`}
                      >
                        {bi(opt.zh, opt.en)}
                      </button>
                    );
                  })}
                </div>
              </div>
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

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] text-zinc-400 flex items-center gap-1">
                  <Gauge className="w-3 h-3" />
                  <span>{bi('播放倍速', 'Playback Speed')}</span>
                </label>
                <span className="text-[11px] text-zinc-200 tabular-nums">
                  {(selectedMain.speed ?? 1).toFixed(2).replace(/\.00$/, '')}x
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {[0.5, 1, 1.25, 1.5, 2].map((spd) => {
                  const active = Math.abs((selectedMain.speed ?? 1) - spd) < 0.01;
                  return (
                    <button
                      key={spd}
                      onClick={() => updateMainClip(selectedMain.id, { speed: spd })}
                      className={`py-1 rounded border text-[10px] tabular-nums transition ${
                        active
                          ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-semibold'
                          : 'bg-[#1a1a1e] border-[#2c2c32] text-zinc-300 hover:text-white'
                      }`}
                    >
                      {spd}x
                    </button>
                  );
                })}
              </div>
              <div className="pt-1 space-y-1">
                <div className="text-[10px] text-zinc-400">
                  {bi('曲线变速（不改总时长）', 'Speed Ramp Curve')}
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {(
                    [
                      { id: 'none', label: bi('匀速', 'Flat') },
                      { id: 'montage', label: bi('快慢快', 'Montage') },
                      { id: 'hero', label: bi('慢→快', 'Hero') },
                      { id: 'flash', label: bi('快→慢', 'Flash') },
                      { id: 'bullet', label: bi('子弹', 'Bullet') },
                    ] as const
                  ).map((preset) => {
                    const active = (selectedMain.speedRampPreset ?? 'none') === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          updateMainClip(selectedMain.id, {
                            speedRampPreset: preset.id === 'none' ? undefined : preset.id,
                          })
                        }
                        className={`py-1 rounded border text-[9px] transition ${
                          active
                            ? 'bg-indigo-500/25 border-indigo-400/70 text-indigo-100 font-semibold'
                            : 'bg-[#1a1a1e] border-[#2c2c32] text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* HTML 卡片二次编辑入口 */}
            {(() => {
              const mainAsset = project.assets.find((a) => a.id === selectedMain.assetId);
              if (!mainAsset?.htmlMeta || !onEditHtmlAsset) return null;
              return (
                <button
                  type="button"
                  onClick={() => onEditHtmlAsset(mainAsset)}
                  className="w-full py-1.5 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/40 text-sky-200 text-[11px] font-medium transition"
                >
                  {bi('重新编辑此 HTML 素材卡片', 'Re-edit HTML Card')}
                </button>
              );
            })()}

            {/* 单片段级 3D 屏幕倾斜覆盖 */}
            <div className="p-2.5 rounded-lg bg-[#131315] border border-[#252529] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-zinc-200">
                  {bi('片段 3D 覆盖', 'Clip 3D Override')}
                </span>
                {selectedMain.screen3d ? (
                  <button
                    type="button"
                    onClick={() => updateMainClip(selectedMain.id, { screen3d: null })}
                    className="text-[10px] text-zinc-400 hover:text-rose-300"
                  >
                    {bi('跟随全局', 'Use Global')}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      updateMainClip(selectedMain.id, {
                        screen3d: {
                          tiltX: 6,
                          tiltY: 3,
                          tiltZ: 0,
                          perspectiveDepth: 1150,
                          preset: 'leftFloat',
                          easing: 'easeOut',
                        },
                      })
                    }
                    className="text-[10px] text-indigo-300 hover:text-indigo-200"
                  >
                    {bi('启用覆盖', 'Override')}
                  </button>
                )}
              </div>
              {selectedMain.screen3d && (
                <div className="space-y-2">
                  <div className="grid grid-cols-3 gap-1">
                    {SCREEN_3D_PRESETS.map((p) => {
                      const active = (selectedMain.screen3d?.preset ?? 'none') === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() =>
                            updateMainClip(selectedMain.id, {
                              screen3d: {
                                ...selectedMain.screen3d!,
                                preset: p.id,
                                tiltX: p.tiltX,
                                tiltY: p.tiltY,
                                tiltZ: p.tiltZ,
                                perspectiveDepth: p.perspectiveDepth,
                              },
                            })
                          }
                          className={`py-0.5 rounded border text-[10px] ${
                            active
                              ? 'bg-indigo-500/20 border-indigo-400/70 text-indigo-100'
                              : 'bg-[#111113] border-[#292930] text-zinc-400'
                          }`}
                        >
                          {bi(p.zh, p.en)}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-400">
                    <span>{bi('缓动曲线', 'Easing')}</span>
                    <select
                      value={selectedMain.screen3d.easing ?? 'easeOut'}
                      onChange={(e) =>
                        updateMainClip(selectedMain.id, {
                          screen3d: {
                            ...selectedMain.screen3d!,
                            easing: e.target.value as 'linear' | 'easeOut' | 'spring',
                          },
                        })
                      }
                      className="bg-[#111113] border border-[#2e2e34] rounded px-1.5 py-0.5 text-[10px] text-zinc-200 outline-none"
                    >
                      <option value="easeOut">{bi('柔和减速', 'Ease Out')}</option>
                      <option value="spring">{bi('弹性弹簧', 'Spring')}</option>
                      <option value="linear">{bi('匀速线性', 'Linear')}</option>
                    </select>
                  </div>
                  <BezierCurveEditor
                    label={bi('3D 自定义贝塞尔曲线', '3D Bezier Curve')}
                    value={selectedMain.screen3d.bezier ?? [0.22, 1, 0.36, 1]}
                    onChange={(next) =>
                      updateMainClip(selectedMain.id, {
                        screen3d: {
                          ...selectedMain.screen3d!,
                          bezier: next,
                        },
                      })
                    }
                  />
                  <div className="grid grid-cols-2 gap-2 text-[10px] text-zinc-400">
                    <label className="space-y-0.5">
                      <div className="flex justify-between">
                        <span>X</span>
                        <span className="tabular-nums">{selectedMain.screen3d.tiltX}°</span>
                      </div>
                      <input
                        type="range"
                        min={-12}
                        max={12}
                        step={0.5}
                        value={selectedMain.screen3d.tiltX}
                        onChange={(e) =>
                          updateMainClip(selectedMain.id, {
                            screen3d: {
                              ...selectedMain.screen3d!,
                              tiltX: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full accent-indigo-400"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <div className="flex justify-between">
                        <span>Y</span>
                        <span className="tabular-nums">{selectedMain.screen3d.tiltY}°</span>
                      </div>
                      <input
                        type="range"
                        min={-12}
                        max={12}
                        step={0.5}
                        value={selectedMain.screen3d.tiltY}
                        onChange={(e) =>
                          updateMainClip(selectedMain.id, {
                            screen3d: {
                              ...selectedMain.screen3d!,
                              tiltY: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full accent-indigo-400"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <div className="flex justify-between">
                        <span>Z</span>
                        <span className="tabular-nums">{selectedMain.screen3d.tiltZ}°</span>
                      </div>
                      <input
                        type="range"
                        min={-15}
                        max={15}
                        step={0.5}
                        value={selectedMain.screen3d.tiltZ}
                        onChange={(e) =>
                          updateMainClip(selectedMain.id, {
                            screen3d: {
                              ...selectedMain.screen3d!,
                              tiltZ: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full accent-indigo-400"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <div className="flex justify-between">
                        <span>{bi('透视', 'Depth')}</span>
                        <span className="tabular-nums">{selectedMain.screen3d.perspectiveDepth}</span>
                      </div>
                      <input
                        type="range"
                        min={600}
                        max={2000}
                        step={50}
                        value={selectedMain.screen3d.perspectiveDepth}
                        onChange={(e) =>
                          updateMainClip(selectedMain.id, {
                            screen3d: {
                              ...selectedMain.screen3d!,
                              perspectiveDepth: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full accent-indigo-400"
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>

            {/* 录屏局部放大聚焦关键帧 */}
            <div className="p-2.5 rounded-lg bg-[#131315] border border-[#252529] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-zinc-200 flex items-center gap-1">
                  <Focus className="w-3.5 h-3.5 text-zinc-400" />
                  <span>{bi('局部放大聚焦', 'Focus Zoom')}</span>
                </span>
                <div className="flex items-center gap-1">
                  {selectedMain.pointerEvents && selectedMain.pointerEvents.length > 0 && (
                    <button
                      onClick={() => {
                        const count = useProjectStore
                          .getState()
                          .applyAutoZoomToMainClip(selectedMain.id, 1.6);
                        showToast(
                          count > 0 ? 'success' : 'info',
                          count > 0
                            ? bi(
                                `已按鼠标点击自动生成 ${count} 段平滑聚焦缩放`,
                                `Generated ${count} auto-zoom keyframe(s) from clicks`
                              )
                            : bi('未检测到有效点击事件', 'No valid clicks found')
                        );
                      }}
                      className="px-2 py-0.5 rounded bg-indigo-500/20 hover:bg-indigo-500/35 border border-indigo-500/40 text-[10px] text-indigo-200 transition"
                      title={bi(
                        '参考录屏时记录的鼠标点击重新规划平滑缩放镜头',
                        'Regenerate smooth zoom keyframes from recorded clicks'
                      )}
                    >
                      {bi('智能聚焦', 'Auto Zoom')}
                    </button>
                  )}
                  <button
                    onClick={() => {
                      const span = buildMainSpans(project.cover, project.timeline.mainTrack).find(
                        (sp) => sp.kind === 'main' && sp.id === selectedMain.id
                      );
                      const localStart = span
                        ? Math.max(0, Math.min(selectedMain.durationMs - 600, Math.round(playheadMs - span.startMs)))
                        : 0;
                      const localEnd = Math.min(selectedMain.durationMs, localStart + 2200);
                      const nextKf: FocusZoomKeyframe = {
                        id: `zf_${Date.now().toString(36)}`,
                        startMs: localStart,
                        endMs: Math.max(localStart + 400, localEnd),
                        zoom: 1.8,
                        centerX: 0.5,
                        centerY: 0.5,
                        transitionMs: 320,
                      };
                      updateMainClip(selectedMain.id, {
                        zoomKeyframes: [...(selectedMain.zoomKeyframes ?? []), nextKf],
                      });
                    }}
                    className="px-2 py-0.5 rounded bg-[#222226] hover:bg-[#2d2d34] border border-[#34343c] text-[10px] text-zinc-200 flex items-center gap-1 transition"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{bi('加聚焦点', 'Add Zoom')}</span>
                  </button>
                </div>
              </div>
              {(selectedMain.zoomKeyframes ?? []).length === 0 ? (
                <div className="text-[10px] text-zinc-500">
                  {bi(
                    '可在演示操作/代码细节处添加局部平滑放大，支持实时预览与 FFmpeg 导出。',
                    'Add smooth zoom-in callouts for screen demos & code details.'
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  {(selectedMain.zoomKeyframes ?? []).map((kf, idx) => {
                    const patchKf = (patch: Partial<FocusZoomKeyframe>, record = true) => {
                      updateMainClip(
                        selectedMain.id,
                        {
                          zoomKeyframes: (selectedMain.zoomKeyframes ?? []).map((item) =>
                            item.id === kf.id ? { ...item, ...patch } : item
                          ),
                        },
                        record
                      );
                    };
                    return (
                      <div
                        key={kf.id}
                        className="p-2 rounded bg-[#18181c] border border-[#2a2a31] space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-[10px] text-zinc-300">
                          <span className="font-medium">
                            {bi(`聚焦 #${idx + 1}`, `Zoom #${idx + 1}`)} · {kf.zoom.toFixed(1)}x
                          </span>
                          <button
                            onClick={() =>
                              updateMainClip(selectedMain.id, {
                                zoomKeyframes: (selectedMain.zoomKeyframes ?? []).filter(
                                  (item) => item.id !== kf.id
                                ),
                              })
                            }
                            className="text-zinc-500 hover:text-rose-400"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <input
                            type="number"
                            min={0}
                            step={0.1}
                            value={(kf.startMs / 1000).toFixed(1)}
                            onChange={(e) =>
                              patchKf({ startMs: Math.max(0, Math.round((Number(e.target.value) || 0) * 1000)) })
                            }
                            title={bi('开始秒（相对本片段）', 'Start (s, relative)')}
                            className="bg-[#111113] border border-[#2e2e34] rounded px-1.5 py-0.5 text-[10px] tabular-nums outline-none"
                          />
                          <input
                            type="number"
                            min={0.3}
                            step={0.1}
                            value={(kf.endMs / 1000).toFixed(1)}
                            onChange={(e) =>
                              patchKf({
                                endMs: Math.max(
                                  kf.startMs + 300,
                                  Math.round((Number(e.target.value) || 0) * 1000)
                                ),
                              })
                            }
                            title={bi('结束秒（相对本片段）', 'End (s, relative)')}
                            className="bg-[#111113] border border-[#2e2e34] rounded px-1.5 py-0.5 text-[10px] tabular-nums outline-none"
                          />
                        </div>
                        <input
                          type="range"
                          min={1.2}
                          max={3.0}
                          step={0.1}
                          value={kf.zoom}
                          onChange={(e) => patchKf({ zoom: Number(e.target.value) }, false)}
                          className="w-full"
                        />
                        <div className="grid grid-cols-3 gap-1">
                          {[
                            { x: 0.25, y: 0.25, l: '↖' },
                            { x: 0.5, y: 0.25, l: '↑' },
                            { x: 0.75, y: 0.25, l: '↗' },
                            { x: 0.25, y: 0.5, l: '←' },
                            { x: 0.5, y: 0.5, l: '•' },
                            { x: 0.75, y: 0.5, l: '→' },
                            { x: 0.25, y: 0.75, l: '↙' },
                            { x: 0.5, y: 0.75, l: '↓' },
                            { x: 0.75, y: 0.75, l: '↘' },
                          ].map((pt) => {
                            const active =
                              Math.abs(kf.centerX - pt.x) < 0.06 && Math.abs(kf.centerY - pt.y) < 0.06;
                            return (
                              <button
                                key={`${pt.x}_${pt.y}`}
                                onClick={() => patchKf({ centerX: pt.x, centerY: pt.y })}
                                className={`py-0.5 rounded text-[10px] border transition ${
                                  active
                                    ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-semibold'
                                    : 'bg-[#131315] border-[#2c2c32] text-zinc-400 hover:text-white'
                                }`}
                              >
                                {pt.l}
                              </button>
                            );
                          })}
                        </div>
                        <BezierCurveEditor
                          label={bi('聚焦缓动曲线', 'Zoom Easing Curve')}
                          value={kf.bezier ?? [0.22, 1, 0.36, 1]}
                          onChange={(next) => patchKf({ bezier: next })}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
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
                <label className="text-[11px] text-zinc-400">{bi('入点裁切 (s)', 'Trim In (s)')}</label>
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
                <label className="text-[11px] text-zinc-400">{bi('出点裁切 (s)', 'Trim Out (s)')}</label>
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
                <label className="text-[11px] text-zinc-400">{bi('淡入 (ms)', 'Fade In (ms)')}</label>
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
                <label className="text-[11px] text-zinc-400">{bi('淡出 (ms)', 'Fade Out (ms)')}</label>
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
              <label className="text-[11px] text-zinc-400">{bi('时间轴起始位置 (s)', 'Timeline Start (s)')}</label>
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

            {/* 音频倍速 */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] text-zinc-400 flex items-center gap-1">
                  <Gauge className="w-3 h-3" />
                  <span>{bi('音频倍速', 'Audio Speed')}</span>
                </label>
                <span className="text-[11px] text-zinc-200 tabular-nums">
                  {(selectedAudio.speed ?? 1).toFixed(2).replace(/\.00$/, '')}x
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {[0.5, 1, 1.25, 1.5, 2].map((spd) => {
                  const active = Math.abs((selectedAudio.speed ?? 1) - spd) < 0.01;
                  return (
                    <button
                      key={spd}
                      onClick={() => updateAudioClip(selectedAudioTrack, selectedAudio.id, { speed: spd })}
                      className={`py-1 rounded border text-[10px] tabular-nums transition ${
                        active
                          ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-semibold'
                          : 'bg-[#1a1a1e] border-[#2c2c32] text-zinc-300 hover:text-white'
                      }`}
                    >
                      {spd}x
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 人声降噪、响度标准化与一键剪气口 */}
            <div className="p-2.5 rounded-lg bg-[#131315] border border-[#252529] space-y-2.5">
              <div className="text-[11px] font-medium text-zinc-200 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-zinc-400" />
                <span>{bi('音频后期增强（导出生效）', 'Audio Polish (Export)')}</span>
              </div>

              <label className="flex items-center justify-between gap-2 text-[11px] text-zinc-300 cursor-pointer">
                <span>{bi('人声智能降噪 (afftdn)', 'Voice Denoise (afftdn)')}</span>
                <input
                  type="checkbox"
                  checked={Boolean(selectedAudio.denoiseEnabled)}
                  onChange={(e) =>
                    updateAudioClip(selectedAudioTrack, selectedAudio.id, {
                      denoiseEnabled: e.target.checked,
                    })
                  }
                  className="accent-zinc-200"
                />
              </label>

              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400 block">
                  {bi('响度标准化 (LUFS)', 'Loudness Normalization')}
                </label>
                <select
                  value={selectedAudio.normalizeLufs ?? 0}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    updateAudioClip(selectedAudioTrack, selectedAudio.id, {
                      normalizeLufs: val === 0 ? null : val,
                    });
                  }}
                  className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-[11px] text-zinc-200 outline-none"
                >
                  <option value={0}>{bi('关闭（保留原始音量）', 'Off (Original)')}</option>
                  <option value={-16}>{bi('-16 LUFS（播客 / B站 / 课程推荐）', '-16 LUFS (Podcast / Course)')}</option>
                  <option value={-14}>{bi('-14 LUFS（抖音 / YouTube 推荐）', '-14 LUFS (YouTube / Shorts)')}</option>
                </select>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>{bi('音画同步微调', 'A/V Sync Offset')}</span>
                  <span className="tabular-nums text-zinc-200">
                    {(selectedAudio.syncOffsetMs ?? 0) > 0
                      ? `+${selectedAudio.syncOffsetMs}ms`
                      : `${selectedAudio.syncOffsetMs ?? 0}ms`}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      updateAudioClip(selectedAudioTrack, selectedAudio.id, {
                        syncOffsetMs: Math.max(-500, (selectedAudio.syncOffsetMs ?? 0) - 33),
                      })
                    }
                    className="px-1.5 py-0.5 rounded bg-[#1a1a1f] border border-[#2c2c34] text-[10px] text-zinc-300 hover:text-white"
                  >
                    -33ms
                  </button>
                  <input
                    type="range"
                    min={-500}
                    max={500}
                    step={5}
                    value={selectedAudio.syncOffsetMs ?? 0}
                    onChange={(e) =>
                      updateAudioClip(selectedAudioTrack, selectedAudio.id, {
                        syncOffsetMs: Number(e.target.value),
                      })
                    }
                    className="flex-1 accent-indigo-400"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      updateAudioClip(selectedAudioTrack, selectedAudio.id, {
                        syncOffsetMs: Math.min(500, (selectedAudio.syncOffsetMs ?? 0) + 33),
                      })
                    }
                    className="px-1.5 py-0.5 rounded bg-[#1a1a1f] border border-[#2c2c34] text-[10px] text-zinc-300 hover:text-white"
                  >
                    +33ms
                  </button>
                </div>
              </div>

              {selectedAudioTrack === 'voice' && selectedAudioAsset && (
                <button
                  disabled={detectingSilence}
                  onClick={async () => {
                    setDetectingSilence(true);
                    try {
                      const silences = await backend.detectAudioSilences(
                        selectedAudioAsset.path,
                        -38,
                        450,
                        120
                      );
                      if (silences.length === 0) {
                        showToast('info', bi('未检测到超过 0.45 秒的明显气口/静音段', 'No silence gaps (>0.45s) detected'));
                      } else {
                        const kept = removeVoiceSilences(selectedAudio.id, silences);
                        if (kept === 0) {
                          showToast(
                            'info',
                            bi(
                              '检测到的静音气口无需剪除（片段过短或已足够紧凑）',
                              'Detected silence gaps do not need trimming'
                            )
                          );
                        } else {
                          showToast(
                            'success',
                            bi(
                              `已自动切除 ${silences.length} 处静音气口，保留 ${kept} 段紧凑人声！`,
                              `Removed ${silences.length} silence gap(s), kept ${kept} tight clip(s)!`
                            )
                          );
                        }
                      }
                    } catch (err) {
                      showToast('error', bi(`静音检测失败：${String(err)}`, `Silence detection failed: ${String(err)}`));
                    } finally {
                      setDetectingSilence(false);
                    }
                  }}
                  className="w-full py-1.5 rounded-md bg-zinc-100 hover:bg-white disabled:opacity-50 text-[#09090b] font-medium text-[11px] flex items-center justify-center gap-1.5 transition"
                >
                  {detectingSilence ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Scissors className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {detectingSilence
                      ? bi('正在分析波形气口...', 'Detecting silences...')
                      : bi('一键剪气口 / 自动去静音', 'Auto-Cut Silences (Jump Cut)')}
                  </span>
                </button>
              )}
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
                {bi('主字幕文本（支持换行）', 'Primary Subtitle Text')}
              </label>
              <textarea
                rows={3}
                value={selectedSubtitle.text}
                onChange={(e) =>
                  updateSubtitle(selectedSubtitle.id, { text: e.target.value }, false)
                }
                className="w-full bg-[#111113] border border-[#2e2e34] focus:border-sky-400 rounded-md px-2.5 py-2 text-xs text-zinc-100 outline-none leading-relaxed resize-none"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400">
                {bi('双语副字幕（选填，第二行显示）', 'Secondary Bilingual Line (Optional)')}
              </label>
              <textarea
                rows={2}
                value={selectedSubtitle.secondaryText ?? ''}
                placeholder={bi('例如输入英文翻译，预览与导出自动双行排版', 'e.g. English translation shown below')}
                onChange={(e) =>
                  updateSubtitle(selectedSubtitle.id, { secondaryText: e.target.value }, false)
                }
                className="w-full bg-[#111113] border border-[#2e2e34] focus:border-sky-400 rounded-md px-2.5 py-1.5 text-xs text-zinc-200 outline-none leading-relaxed resize-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                onClick={async () => {
                  try {
                    const path = await pickSrtOpenPath();
                    if (!path) return;
                    const items = await backend.importSrt(path);
                    replaceSubtitles(items);
                    showToast('success', bi(`已导入 ${items.length} 条 SRT 字幕`, `Imported ${items.length} SRT items`));
                  } catch (err) {
                    showToast('error', bi(`导入 SRT 失败：${String(err)}`, `SRT import failed: ${String(err)}`));
                  }
                }}
                className="py-1.5 rounded bg-[#1f1f23] hover:bg-[#2a2a30] border border-[#2e2e34] text-[10px] text-zinc-300 flex items-center justify-center gap-1 transition"
              >
                <FileUp className="w-3 h-3" />
                <span>{bi('导入 SRT', 'Import SRT')}</span>
              </button>
              <button
                onClick={async () => {
                  try {
                    const path = await pickSrtSavePath(project.meta.name);
                    if (!path) return;
                    await backend.exportSrt(path, project.timeline.subtitleTrack);
                    showToast('success', bi(`已导出 SRT：${path}`, `Exported SRT: ${path}`));
                  } catch (err) {
                    showToast('error', bi(`导出 SRT 失败：${String(err)}`, `SRT export failed: ${String(err)}`));
                  }
                }}
                className="py-1.5 rounded bg-[#1f1f23] hover:bg-[#2a2a30] border border-[#2e2e34] text-[10px] text-zinc-300 flex items-center justify-center gap-1 transition"
              >
                <FileDown className="w-3 h-3" />
                <span>{bi('导出 SRT', 'Export SRT')}</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">{bi('开始时间 (s)', 'Start Time (s)')}</label>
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
                <label className="text-[11px] text-zinc-400">{bi('结束时间 (s)', 'End Time (s)')}</label>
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
              {/* 一键字幕样式预设 */}
              <div className="space-y-1">
                <div className="text-[11px] text-zinc-400">
                  {bi('一键字幕样式预设（应用全局）', 'One-Click Subtitle Presets')}
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {([
                    { zh: '知识口播', en: 'Creator', fontSize: 42, color: '#ffffff', backgroundOpacity: 0.62 },
                    { zh: '极简黑底', en: 'Minimal', fontSize: 38, color: '#f4f4f5', backgroundOpacity: 0.82 },
                    { zh: '暖黄高亮', en: 'Amber', fontSize: 44, color: '#fde047', backgroundOpacity: 0.55 },
                    { zh: '电影双语', en: 'Cinema', fontSize: 34, color: '#ffffff', backgroundOpacity: 0.0 },
                    { zh: '科技青', en: 'Cyber', fontSize: 40, color: '#7dd3fc', backgroundOpacity: 0.68 },
                  ] as const).map((preset) => (
                    <button
                      key={preset.en}
                      onClick={() => {
                        applySubtitleStyleToAll({
                          fontSize: preset.fontSize,
                          color: preset.color,
                          backgroundOpacity: preset.backgroundOpacity,
                        });
                        showToast(
                          'success',
                          bi(`已应用「${preset.zh}」字幕预设`, `Applied ${preset.en} subtitle preset`)
                        );
                      }}
                      className="py-1 px-1.5 rounded bg-[#18181c] hover:bg-[#24242b] border border-[#2c2c34] text-[10px] text-zinc-200 flex items-center justify-center gap-1 transition"
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0 border border-white/25"
                        style={{ backgroundColor: preset.color }}
                      />
                      <span className="truncate">{bi(preset.zh, preset.en)}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>{bi('花字 / 卡拉 OK 模式', 'Style Mode / Karaoke')}</span>
                  <button
                    type="button"
                    onClick={() => {
                      applySubtitleStyleToAll({
                        fontSize: selectedSubtitle.fontSize,
                        color: selectedSubtitle.color,
                        backgroundOpacity: selectedSubtitle.backgroundOpacity,
                        stylePreset: selectedSubtitle.stylePreset ?? 'classic',
                        highlightColor: selectedSubtitle.highlightColor ?? '#facc15',
                      });
                      showToast('success', bi('已将当前字幕花字样式应用至全局', 'Applied style to all subtitles'));
                    }}
                    className="text-[10px] text-indigo-300 hover:text-indigo-200"
                  >
                    {bi('应用全局', 'Apply All')}
                  </button>
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {([
                    { v: 'classic', zh: '经典', en: 'Classic' },
                    { v: 'karaoke', zh: '逐词', en: 'Karaoke' },
                    { v: 'pill', zh: '胶囊', en: 'Pill' },
                    { v: 'neon', zh: '霓虹', en: 'Neon' },
                    { v: 'outline', zh: '描边', en: 'Outline' },
                  ] as const).map((opt) => {
                    const active = (selectedSubtitle.stylePreset ?? 'classic') === opt.v;
                    return (
                      <button
                        key={opt.v}
                        type="button"
                        onClick={() =>
                          updateSubtitle(selectedSubtitle.id, { stylePreset: opt.v })
                        }
                        className={`py-1 rounded border text-[10px] transition ${
                          active
                            ? 'bg-indigo-500/25 border-indigo-400 text-indigo-100 font-semibold'
                            : 'bg-[#18181c] border-[#2c2c34] text-zinc-300 hover:text-white'
                        }`}
                      >
                        {bi(opt.zh, opt.en)}
                      </button>
                    );
                  })}
                </div>
                {((selectedSubtitle.stylePreset ?? 'classic') === 'karaoke' ||
                  (selectedSubtitle.stylePreset ?? 'classic') === 'neon') && (
                  <label className="flex items-center justify-between text-[10px] text-zinc-400 pt-0.5">
                    <span>{bi('高亮色 / 发光色', 'Highlight / Glow Color')}</span>
                    <input
                      type="color"
                      value={selectedSubtitle.highlightColor ?? '#facc15'}
                      onChange={(e) =>
                        updateSubtitle(selectedSubtitle.id, { highlightColor: e.target.value })
                      }
                      className="w-7 h-5 rounded border border-[#2e2e34] bg-transparent cursor-pointer"
                    />
                  </label>
                )}
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-zinc-400">
                  <span>{bi('字号大小', 'Font Size')}</span>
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
                <label className="text-[11px] text-zinc-400">{bi('文字颜色', 'Text Color')}</label>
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
                  <span>{bi('底框不透明度', 'Background Opacity')}</span>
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
                  showToast(
                    'success',
                    bi(
                      '已将当前字号/颜色/底框样式应用到全部字幕',
                      'Applied current style to all subtitles'
                    )
                  );
                }}
                className="w-full py-1.5 rounded-md bg-[#222226] hover:bg-[#2c2c32] border border-[#323238] text-zinc-200 text-[11px] transition"
              >
                {bi('应用样式到全部字幕', 'Apply Style to All Subtitles')}
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5 pt-1">
              <button
                onClick={() => deleteSubtitle(selectedSubtitle.id)}
                className="py-1.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[11px] flex items-center justify-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{bi('删除此条', 'Delete')}</span>
              </button>
              <button
                onClick={() => {
                  if (
                    window.confirm(
                      bi('确定清空全部字幕轨道条目吗？', 'Clear all subtitle entries?')
                    )
                  ) {
                    clearSubtitles();
                  }
                }}
                className="py-1.5 rounded-md bg-[#222226] hover:bg-[#2e2e34] text-zinc-300 text-[11px]"
              >
                {bi('清空全部', 'Clear All')}
              </button>
            </div>
          </>
        )}

        {/* 选中隐私打码或画面标注 */}
        {selectedAnnotation && (
          <>
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-zinc-400">{bi('标注类型', 'Annotation Type')}</span>
              <span className="px-2 py-0.5 rounded bg-[#222226] border border-[#32323a] text-[10px] text-zinc-200 uppercase">
                {selectedAnnotation.kind}
              </span>
            </div>

            {(selectedAnnotation.kind === 'arrow' || selectedAnnotation.kind === 'text') && (
              <div className="space-y-1.5">
                <label className="text-[11px] text-zinc-400">{bi('标注文字', 'Callout Text')}</label>
                <input
                  value={selectedAnnotation.text ?? ''}
                  onChange={(e) =>
                    updateAnnotationClip(selectedAnnotation.id, { text: e.target.value }, false)
                  }
                  className="w-full bg-[#111113] border border-[#2e2e34] focus:border-zinc-400 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
                />
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">{bi('开始时间 (s)', 'Start (s)')}</label>
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  value={(selectedAnnotation.startMs / 1000).toFixed(1)}
                  onChange={(e) =>
                    updateAnnotationClip(selectedAnnotation.id, {
                      startMs: Math.max(0, Math.round((Number(e.target.value) || 0) * 1000)),
                    })
                  }
                  className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-xs tabular-nums outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">{bi('持续时长 (s)', 'Duration (s)')}</label>
                <input
                  type="number"
                  min={0.3}
                  step={0.1}
                  value={(selectedAnnotation.durationMs / 1000).toFixed(1)}
                  onChange={(e) =>
                    updateAnnotationClip(selectedAnnotation.id, {
                      durationMs: Math.max(300, Math.round((Number(e.target.value) || 0.3) * 1000)),
                    })
                  }
                  className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-xs tabular-nums outline-none"
                />
              </div>
            </div>

            <div className="space-y-2">
              {(
                [
                  { key: 'x', zh: '水平位置 X', en: 'Pos X', min: 0, max: 0.95 },
                  { key: 'y', zh: '垂直位置 Y', en: 'Pos Y', min: 0, max: 0.95 },
                  { key: 'width', zh: '区域宽度', en: 'Width', min: 0.04, max: 1 },
                  { key: 'height', zh: '区域高度', en: 'Height', min: 0.04, max: 1 },
                ] as const
              ).map((field) => (
                <div key={field.key} className="space-y-1">
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>{bi(field.zh, field.en)}</span>
                    <span className="tabular-nums text-zinc-200">
                      {Math.round(selectedAnnotation[field.key] * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={field.min}
                    max={field.max}
                    step={0.01}
                    value={selectedAnnotation[field.key]}
                    onChange={(e) =>
                      updateAnnotationClip(
                        selectedAnnotation.id,
                        { [field.key]: Number(e.target.value) },
                        false
                      )
                    }
                    className="w-full"
                  />
                </div>
              ))}
            </div>

            {selectedAnnotation.kind === 'blur' ? (
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-zinc-400">
                  <span>{bi('马赛克模糊强度', 'Blur Strength')}</span>
                  <span className="tabular-nums text-zinc-200">{selectedAnnotation.blurStrength}</span>
                </div>
                <input
                  type="range"
                  min={6}
                  max={50}
                  step={2}
                  value={selectedAnnotation.blurStrength}
                  onChange={(e) =>
                    updateAnnotationClip(
                      selectedAnnotation.id,
                      { blurStrength: Number(e.target.value) },
                      false
                    )
                  }
                  className="w-full"
                />
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[11px] text-zinc-400">{bi('标注颜色', 'Color')}</label>
                  <div className="flex items-center gap-1.5">
                    {['#ef4444', '#f59e0b', '#22c55e', '#38bdf8', '#ffffff'].map((hex) => (
                      <button
                        key={hex}
                        onClick={() => updateAnnotationClip(selectedAnnotation.id, { color: hex })}
                        style={{ backgroundColor: hex }}
                        className={`w-5 h-5 rounded-full border ${
                          selectedAnnotation.color.toLowerCase() === hex
                            ? 'border-white scale-110'
                            : 'border-white/20'
                        }`}
                      />
                    ))}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>{bi('线框粗细', 'Stroke Width')}</span>
                    <span className="tabular-nums text-zinc-200">{selectedAnnotation.strokeWidth}px</span>
                  </div>
                  <input
                    type="range"
                    min={2}
                    max={14}
                    step={1}
                    value={selectedAnnotation.strokeWidth}
                    onChange={(e) =>
                      updateAnnotationClip(
                        selectedAnnotation.id,
                        { strokeWidth: Number(e.target.value) },
                        false
                      )
                    }
                    className="w-full"
                  />
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400 block">
                {bi('入场 / 出场动画', 'In / Out Animation')}
              </label>
              <div className="grid grid-cols-4 gap-1">
                {([
                  { v: 'none', zh: '无', en: 'None' },
                  { v: 'fade', zh: '淡入', en: 'Fade' },
                  { v: 'pop', zh: '弹出', en: 'Pop' },
                  { v: 'slideUp', zh: '上滑', en: 'Slide' },
                ] as const).map((opt) => {
                  const active = (selectedAnnotation.animation ?? 'none') === opt.v;
                  return (
                    <button
                      key={opt.v}
                      onClick={() =>
                        updateAnnotationClip(selectedAnnotation.id, { animation: opt.v })
                      }
                      className={`py-1 rounded border text-[10px] transition ${
                        active
                          ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-semibold'
                          : 'bg-[#1a1a1e] border-[#2c2c32] text-zinc-300 hover:text-white'
                      }`}
                    >
                      {bi(opt.zh, opt.en)}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              onClick={() => deleteAnnotationClip(selectedAnnotation.id)}
              className="w-full py-1.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[11px] flex items-center justify-center gap-1 transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{bi('删除此标注 / 打码', 'Delete Annotation')}</span>
            </button>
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
                      ...getSpeakerCircleOverlaySpec(
                        project.meta.width,
                        project.meta.height,
                        project.meta.canvasStyle
                      ),
                      opacity: 1,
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
                  <span>{bi('不透明度', 'Opacity')}</span>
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
                  <label className="text-[11px] text-zinc-400">{bi('水平 X', 'Pos X')}</label>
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
                  <label className="text-[11px] text-zinc-400">{bi('垂直 Y', 'Pos Y')}</label>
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
                <label className="text-[11px] text-zinc-400">{bi('开始时间 (s)', 'Start Time (s)')}</label>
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
                <label className="text-[11px] text-zinc-400">{bi('持续时长 (s)', 'Duration (s)')}</label>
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

            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400 block">
                {bi('入场 / 出场动画', 'In / Out Animation')}
              </label>
              <div className="grid grid-cols-5 gap-1">
                {([
                  { v: 'none', zh: '无', en: 'None' },
                  { v: 'fade', zh: '淡入', en: 'Fade' },
                  { v: 'pop', zh: '弹出', en: 'Pop' },
                  { v: 'slideUp', zh: '上滑', en: 'Up' },
                  { v: 'slideLeft', zh: '左滑', en: 'Left' },
                ] as const).map((opt) => {
                  const active = (selectedOverlay.animation ?? 'none') === opt.v;
                  return (
                    <button
                      key={opt.v}
                      onClick={() =>
                        updateOverlayClip(selectedOverlay.id, { animation: opt.v })
                      }
                      className={`py-1 rounded border text-[10px] transition ${
                        active
                          ? 'bg-zinc-100 border-zinc-100 text-[#09090b] font-semibold'
                          : 'bg-[#1a1a1e] border-[#2c2c32] text-zinc-300 hover:text-white'
                      }`}
                    >
                      {bi(opt.zh, opt.en)}
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedOverlayAsset?.htmlMeta && onEditHtmlAsset && (
              <button
                type="button"
                onClick={() => onEditHtmlAsset(selectedOverlayAsset)}
                className="w-full py-1.5 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/40 text-sky-200 text-[11px] font-medium transition"
              >
                {bi('重新编辑此 HTML 素材卡片', 'Re-edit HTML Card')}
              </button>
            )}

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>{bi('音画同步微调', 'A/V Sync Offset')}</span>
                <span className="tabular-nums text-zinc-200">
                  {(selectedOverlay.syncOffsetMs ?? 0) > 0
                    ? `+${selectedOverlay.syncOffsetMs}ms`
                    : `${selectedOverlay.syncOffsetMs ?? 0}ms`}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    updateOverlayClip(selectedOverlay.id, {
                      syncOffsetMs: Math.max(-500, (selectedOverlay.syncOffsetMs ?? 0) - 33),
                    })
                  }
                  className="px-1.5 py-0.5 rounded bg-[#1a1a1f] border border-[#2c2c34] text-[10px] text-zinc-300 hover:text-white"
                >
                  -33ms
                </button>
                <input
                  type="range"
                  min={-500}
                  max={500}
                  step={5}
                  value={selectedOverlay.syncOffsetMs ?? 0}
                  onChange={(e) =>
                    updateOverlayClip(selectedOverlay.id, {
                      syncOffsetMs: Number(e.target.value),
                    })
                  }
                  className="flex-1 accent-indigo-400"
                />
                <button
                  type="button"
                  onClick={() =>
                    updateOverlayClip(selectedOverlay.id, {
                      syncOffsetMs: Math.min(500, (selectedOverlay.syncOffsetMs ?? 0) + 33),
                    })
                  }
                  className="px-1.5 py-0.5 rounded bg-[#1a1a1f] border border-[#2c2c34] text-[10px] text-zinc-300 hover:text-white"
                >
                  +33ms
                </button>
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

        {/* 未选中片段 -> 展示工程规格 */}
        {!selectedMain && !selectedAudio && !selectedSubtitle && !selectedOverlay && (
          <>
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

              <div className="h-px bg-[#252529] my-1" />

              {/* 知识视频章节功能：顶部进度条 + B站/YouTube 章节时间戳导出 */}
              <div className="space-y-2">
                <label className="flex items-center justify-between gap-2 text-[11px] text-zinc-300 cursor-pointer select-none">
                  <span>{bi('显示顶部章节进度条', 'Top Chapter Progress Bar')}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(project.meta.showChapterBar)}
                    onChange={(e) => updateMeta({ showChapterBar: e.target.checked })}
                    className="accent-indigo-400 w-3.5 h-3.5"
                  />
                </label>
                <button
                  onClick={() => {
                    const spans = buildMainSpans(project.cover, project.timeline.mainTrack);
                    if (spans.length === 0) {
                      showToast('info', bi('主轨道暂无页面可生成章节', 'No slides on main track yet'));
                      return;
                    }
                    const lines = spans.map((sp) => {
                      const sec = Math.max(0, Math.floor(sp.startMs / 1000));
                      const mm = String(Math.floor(sec / 60)).padStart(2, '0');
                      const ss = String(sec % 60).padStart(2, '0');
                      const title = sp.kind === 'cover' ? bi('片头封面', 'Intro') : sp.label;
                      return `${mm}:${ss} ${title}`;
                    });
                    navigator.clipboard?.writeText(lines.join('\n'));
                    showToast(
                      'success',
                      bi(
                        `已复制 ${lines.length} 条 B站/YouTube 章节时间戳`,
                        `Copied ${lines.length} YouTube/Bilibili chapter timestamps`
                      )
                    );
                  }}
                  className="w-full py-1.5 rounded-md bg-[#1c1c22] hover:bg-[#26262f] border border-[#2f2f38] text-[11px] text-zinc-200 flex items-center justify-center gap-1.5 transition"
                >
                  <Copy className="w-3.5 h-3.5 text-zinc-400" />
                  <span>{bi('复制 B站 / YouTube 章节时间戳', 'Copy Chapter Timestamps')}</span>
                </button>
                <button
                  onClick={() => setAutoChapterOpen(true)}
                  className="w-full py-1.5 rounded-md bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/30 text-[11px] text-indigo-200 flex items-center justify-center gap-1.5 transition"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{bi('AI 自动章节标记', 'AI Auto Chapters')}</span>
                </button>
                {autoChapterOpen && (
                  <Suspense fallback={null}>
                    <AutoChapterCoverModal open onClose={() => setAutoChapterOpen(false)} />
                  </Suspense>
                )}
              </div>

              <div className="h-px bg-[#252529] my-1" />

              {/* 画布包装与录屏演示外观（背景 / 留白 / 圆角 / 阴影 / 样机框 / 平滑光标与点击波纹） */}
              {(() => {
                const cs = resolveCanvasStyle(project.meta.canvasStyle);
                const patchStyle = (patch: Partial<typeof cs>) =>
                  updateMeta({ canvasStyle: { ...cs, ...patch } });
                return (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-zinc-200">
                        {bi('画布包装与光标效果', 'Canvas Framing & Cursor')}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          onPointerDown={() => useProjectStore.getState().setCompareOriginal(true)}
                          onPointerUp={() => useProjectStore.getState().setCompareOriginal(false)}
                          onPointerLeave={() => useProjectStore.getState().setCompareOriginal(false)}
                          onPointerCancel={() => useProjectStore.getState().setCompareOriginal(false)}
                          onBlur={() => useProjectStore.getState().setCompareOriginal(false)}
                          className="text-[10px] px-1.5 py-0.5 rounded bg-[#23232a] hover:bg-[#30303a] border border-white/10 text-zinc-200 select-none"
                          title={bi('按住预览未加包装与特效的原画', 'Hold to compare original frame')}
                        >
                          {bi('按住对比原画', 'Hold Original')}
                        </button>
                        {(cs.backgroundType !== 'none' || cs.padding > 0 || cs.frameStyle !== 'none' || cs.clickRipple || cs.cursorStyle !== 'hidden' || (cs.vignette ?? 0) > 0 || (cs.grain ?? 0) > 0 || cs.motionBlur || Math.abs(cs.tiltX ?? 0) > 0.2 || Math.abs(cs.tiltY ?? 0) > 0.2) && (
                          <button
                            onClick={() => updateMeta({ canvasStyle: null })}
                            className="text-[10px] text-zinc-500 hover:text-zinc-300"
                          >
                            {bi('重置', 'Reset')}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* 一键场景预设 */}
                    <div className="grid grid-cols-3 gap-1.5">
                      {CANVAS_SCENE_PRESETS.map((preset) => {
                        const isActive =
                          cs.backgroundType === preset.style.backgroundType &&
                          cs.frameStyle === preset.style.frameStyle &&
                          cs.backgroundStart === preset.style.backgroundStart &&
                          Math.abs(cs.padding - preset.style.padding) < 0.005;
                        return (
                          <button
                            key={preset.id}
                            onClick={() => updateMeta({ canvasStyle: { ...preset.style } })}
                            className={`rounded-md p-1 border text-left transition ${
                              isActive
                                ? 'border-indigo-400 bg-indigo-500/10'
                                : 'border-[#2a2a31] bg-[#131316] hover:border-[#3c3c46]'
                            }`}
                          >
                            <div
                              className="h-5 w-full rounded-sm mb-1 border border-white/10"
                              style={{ background: preset.swatch }}
                            />
                            <div className="text-[10px] text-zinc-200 truncate text-center">
                              {bi(preset.zh, preset.en)}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {/* 自定义场景预设与默认录制预设 */}
                    <div className="space-y-1.5 pt-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] text-zinc-400">
                          {bi('自定义预设 / 新录制默认', 'Custom & Default Preset')}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setPresetNameDraft(bi('我的录屏风格', 'My Studio Preset'));
                            setSavingPresetOpen((v) => !v);
                          }}
                          className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/20 hover:bg-indigo-500/35 border border-indigo-400/40 text-indigo-200 transition"
                        >
                          {savingPresetOpen ? bi('取消', 'Cancel') : bi('保存当前', 'Save Current')}
                        </button>
                      </div>
                      {savingPresetOpen && (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            autoFocus
                            value={presetNameDraft}
                            onChange={(e) => setPresetNameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && presetNameDraft.trim()) {
                                const name = presetNameDraft.trim();
                                setCustomPresets(saveCustomScenePreset(name, cs));
                                showToast('success', bi(`已保存预设「${name}」`, `Saved preset "${name}"`));
                                setSavingPresetOpen(false);
                              }
                              if (e.key === 'Escape') setSavingPresetOpen(false);
                            }}
                            placeholder={bi('预设名称…', 'Preset name…')}
                            className="flex-1 bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-[10px] text-zinc-100 outline-none focus:border-indigo-400/70"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const name = presetNameDraft.trim();
                              if (!name) return;
                              setCustomPresets(saveCustomScenePreset(name, cs));
                              showToast('success', bi(`已保存预设「${name}」`, `Saved preset "${name}"`));
                              setSavingPresetOpen(false);
                            }}
                            className="px-2 py-1 rounded bg-indigo-500 hover:bg-indigo-400 text-[10px] text-white font-medium"
                          >
                            {bi('保存', 'Save')}
                          </button>
                        </div>
                      )}
                      {customPresets.length > 0 && (
                        <div className="space-y-1">
                          {customPresets.map((cp) => {
                            const isPinned = defaultPresetId === cp.id;
                            return (
                              <div
                                key={cp.id}
                                className="flex items-center gap-1 px-2 py-1 rounded bg-[#131316] border border-[#2a2a31]"
                              >
                                <button
                                  type="button"
                                  onClick={() => updateMeta({ canvasStyle: { ...cp.style } })}
                                  className="flex-1 text-left text-[10px] text-zinc-200 hover:text-white truncate"
                                >
                                  {cp.name}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const nextId = isPinned ? null : cp.id;
                                    setDefaultRecordPresetId(nextId);
                                    setDefaultPresetId(nextId);
                                    showToast(
                                      'info',
                                      nextId
                                        ? bi(`已设为新录制默认预设`, `Pinned as default for new recordings`)
                                        : bi('已取消默认预设', 'Unpinned default preset')
                                    );
                                  }}
                                  className={`px-1 py-0.5 rounded text-[9px] border ${
                                    isPinned
                                      ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                                      : 'border-[#2e2e36] text-zinc-400 hover:text-zinc-200'
                                  }`}
                                  title={bi('新录制完成后自动套用此预设', 'Auto-apply on new recordings')}
                                >
                                  {isPinned ? bi('默认', 'Def') : bi('设为默认', 'Pin')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const next = deleteCustomScenePreset(cp.id);
                                    setCustomPresets(next);
                                    if (defaultPresetId === cp.id) setDefaultPresetId(null);
                                  }}
                                  className="p-0.5 rounded text-zinc-500 hover:text-rose-300"
                                  title={bi('删除预设', 'Delete preset')}
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1">
                        <span className="text-[10px] text-zinc-400">{bi('背景类型', 'Backdrop')}</span>
                        <select
                          value={cs.backgroundType}
                          onChange={(e) =>
                            patchStyle({ backgroundType: e.target.value as typeof cs.backgroundType })
                          }
                          className="w-full bg-[#111113] border border-[#2e2e34] rounded px-1.5 py-1 text-[11px] outline-none"
                        >
                          <option value="none">{bi('无（原画）', 'None')}</option>
                          <option value="solid">{bi('纯色', 'Solid')}</option>
                          <option value="gradient">{bi('渐变色', 'Gradient')}</option>
                          <option value="wallpaper">{bi('模糊壁纸', 'Wallpaper')}</option>
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="text-[10px] text-zinc-400">{bi('样机外框', 'Frame Chrome')}</span>
                        <select
                          value={cs.frameStyle}
                          onChange={(e) =>
                            patchStyle({ frameStyle: e.target.value as typeof cs.frameStyle })
                          }
                          className="w-full bg-[#111113] border border-[#2e2e34] rounded px-1.5 py-1 text-[11px] outline-none"
                        >
                          <option value="none">{bi('无外框', 'None')}</option>
                          <option value="macos">{bi('macOS 窗口', 'macOS Window')}</option>
                          <option value="browser">{bi('浏览器样机', 'Browser')}</option>
                        </select>
                      </label>
                    </div>

                    {cs.backgroundType !== 'none' && (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <label className="flex items-center gap-1.5 flex-1 text-[10px] text-zinc-400">
                            <input
                              type="color"
                              value={cs.backgroundStart}
                              onChange={(e) => patchStyle({ backgroundStart: e.target.value })}
                              className="w-6 h-5 rounded border border-[#2e2e34] bg-transparent cursor-pointer"
                            />
                            <span>{bi('主色', 'Start')}</span>
                          </label>
                          {(cs.backgroundType === 'gradient' || cs.backgroundType === 'wallpaper') && (
                            <label className="flex items-center gap-1.5 flex-1 text-[10px] text-zinc-400">
                              <input
                                type="color"
                                value={cs.backgroundEnd}
                                onChange={(e) => patchStyle({ backgroundEnd: e.target.value })}
                                className="w-6 h-5 rounded border border-[#2e2e34] bg-transparent cursor-pointer"
                              />
                              <span>{bi('副色', 'End')}</span>
                            </label>
                          )}
                        </div>
                        {cs.backgroundType === 'wallpaper' && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={async () => {
                                const paths = await pickImageFiles(false);
                                if (paths?.[0]) patchStyle({ wallpaperPath: paths[0] });
                              }}
                              className="flex-1 px-2 py-1 rounded bg-[#1f1f24] hover:bg-[#2a2a31] border border-[#2e2e34] text-[10px] text-zinc-200 truncate text-left"
                              title={cs.wallpaperPath ?? bi('选择自定义图片并自动高斯模糊', 'Pick custom image to blur')}
                            >
                              {cs.wallpaperPath
                                ? cs.wallpaperPath.split(/[\\/]/).pop()
                                : bi('使用自定义壁纸图片（默认极光）', 'Custom image (default Aurora)')}
                            </button>
                            {cs.wallpaperPath && (
                              <button
                                type="button"
                                onClick={() => patchStyle({ wallpaperPath: null })}
                                className="px-2 py-1 rounded bg-[#1f1f24] hover:bg-[#2a2a31] border border-[#2e2e34] text-[10px] text-zinc-400 hover:text-zinc-200"
                              >
                                {bi('清除', 'Clear')}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    <label className="block space-y-1">
                      <div className="flex justify-between text-[10px] text-zinc-400">
                        <span>{bi('画面留白', 'Padding')}</span>
                        <span className="tabular-nums">{Math.round(cs.padding * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={16}
                        step={0.5}
                        value={cs.padding * 100}
                        onChange={(e) => patchStyle({ padding: Number(e.target.value) / 100 })}
                        className="w-full accent-indigo-400"
                      />
                    </label>

                    <label className="block space-y-1">
                      <div className="flex justify-between text-[10px] text-zinc-400">
                        <span>{bi('圆角大小', 'Corner Radius')}</span>
                        <span className="tabular-nums">{cs.cornerRadius}px</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={48}
                        step={2}
                        value={cs.cornerRadius}
                        onChange={(e) => patchStyle({ cornerRadius: Number(e.target.value) })}
                        className="w-full accent-indigo-400"
                      />
                    </label>

                    <label className="flex items-center justify-between text-[11px] text-zinc-300 cursor-pointer select-none">
                      <span>{bi('柔和外阴影', 'Drop Shadow')}</span>
                      <input
                        type="checkbox"
                        checked={cs.shadow}
                        onChange={(e) => patchStyle({ shadow: e.target.checked })}
                        className="accent-indigo-400 w-3.5 h-3.5"
                      />
                    </label>

                    <div className="h-px bg-[#252529]" />

                    <label className="space-y-1 block">
                      <span className="text-[10px] text-zinc-400">{bi('平滑光标样式（需录屏轨迹）', 'Cursor Style (recorded track)')}</span>
                      <select
                        value={cs.cursorStyle}
                        onChange={(e) =>
                          patchStyle({ cursorStyle: e.target.value as typeof cs.cursorStyle })
                        }
                        className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1 text-[11px] outline-none"
                      >
                        <option value="hidden">{bi('隐藏（保留原录屏光标）', 'Off (keep raw cursor)')}</option>
                        <option value="auto">{bi('自动跟随录屏光标形态（Windows）', 'Auto (captured shape)')}</option>
                        <option value="default">{bi('矢量箭头', 'Vector Arrow')}</option>
                        <option value="highlight">{bi('高亮光圈箭头', 'Spotlight Halo Arrow')}</option>
                        <option value="pointer">{bi('点击手势', 'Pointer Hand')}</option>
                        <option value="ibeam">{bi('文本 I 型', 'Text I-Beam')}</option>
                        <option value="crosshair">{bi('十字准星', 'Crosshair')}</option>
                        <option value="touch">{bi('触控圆点', 'Touch Dot')}</option>
                      </select>
                    </label>

                    {cs.cursorStyle !== 'hidden' && (
                      <div className="grid grid-cols-2 gap-2">
                        <label className="block space-y-1">
                          <div className="flex justify-between text-[10px] text-zinc-400">
                            <span>{bi('光标大小', 'Cursor Size')}</span>
                            <span className="tabular-nums">{(cs.cursorSize ?? 1).toFixed(1)}×</span>
                          </div>
                          <input
                            type="range"
                            min={0.7}
                            max={2.2}
                            step={0.1}
                            value={cs.cursorSize ?? 1}
                            onChange={(e) => patchStyle({ cursorSize: Number(e.target.value) })}
                            className="w-full accent-indigo-400"
                          />
                        </label>
                        <label className="block space-y-1">
                          <div className="flex justify-between text-[10px] text-zinc-400">
                            <span>{bi('平滑度', 'Smoothing')}</span>
                            <span className="tabular-nums">{Math.round((1 - (cs.cursorSmoothing ?? 0.32)) * 100)}%</span>
                          </div>
                          <input
                            type="range"
                            min={0.08}
                            max={0.85}
                            step={0.02}
                            value={0.93 - (cs.cursorSmoothing ?? 0.32)}
                            onChange={(e) =>
                              patchStyle({ cursorSmoothing: Number((0.93 - Number(e.target.value)).toFixed(2)) })
                            }
                            className="w-full accent-indigo-400"
                          />
                        </label>
                      </div>
                    )}

                    <label className="flex items-center justify-between text-[11px] text-zinc-300 cursor-pointer select-none">
                      <span>{bi('光标动态拖尾（运动残影）', 'Cursor Motion Trail')}</span>
                      <input
                        type="checkbox"
                        checked={Boolean(cs.cursorTrail)}
                        onChange={(e) => patchStyle({ cursorTrail: e.target.checked })}
                        className="accent-indigo-400 w-3.5 h-3.5"
                      />
                    </label>

                    <label className="flex items-center justify-between text-[11px] text-zinc-300 cursor-pointer select-none">
                      <span>{bi('点击波纹扩散动画', 'Click Ripple Feedback')}</span>
                      <input
                        type="checkbox"
                        checked={cs.clickRipple}
                        onChange={(e) => patchStyle({ clickRipple: e.target.checked })}
                        className="accent-indigo-400 w-3.5 h-3.5"
                      />
                    </label>

                    <button
                      type="button"
                      onClick={() => {
                        setRipplePreviewId((v) => v + 1);
                        if (cs.clickSfx) {
                          playSfxPreview('click', cs.clickSfxVariant ?? 'crisp', cs.clickSfxVolume ?? 0.7);
                        }
                      }}
                      className="relative w-full h-11 rounded-md bg-[#111113] hover:bg-[#16161c] border border-[#2a2a33] flex items-center justify-center gap-2 overflow-hidden text-[10px] text-zinc-400 hover:text-zinc-200 transition"
                    >
                      {ripplePreviewId > 0 && (
                        <span
                          key={ripplePreviewId}
                          className="pointer-events-none absolute w-8 h-8 rounded-full border-2 border-sky-400 bg-sky-400/20 animate-ping"
                        />
                      )}
                      <span className="relative z-10">
                        {bi('点击此处预览光标与波纹反馈', 'Click to preview cursor & ripple')}
                      </span>
                    </button>

                    <div className="h-px bg-[#252529]" />

                    <label className="block space-y-1">
                      <div className="flex justify-between text-[10px] text-zinc-400">
                        <span>{bi('镜头暗角', 'Vignette')}</span>
                        <span className="tabular-nums">{Math.round((cs.vignette ?? 0) * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={Math.round((cs.vignette ?? 0) * 100)}
                        onChange={(e) => patchStyle({ vignette: Number(e.target.value) / 100 })}
                        className="w-full accent-indigo-400"
                      />
                    </label>

                    <label className="block space-y-1">
                      <div className="flex justify-between text-[10px] text-zinc-400">
                        <span>{bi('胶片颗粒质感', 'Film Grain')}</span>
                        <span className="tabular-nums">{Math.round((cs.grain ?? 0) * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={Math.round((cs.grain ?? 0) * 100)}
                        onChange={(e) => patchStyle({ grain: Number(e.target.value) / 100 })}
                        className="w-full accent-indigo-400"
                      />
                    </label>

                    <label className="block space-y-1">
                      <div className="flex justify-between text-[10px] text-zinc-400">
                        <span>{bi('模拟景深（边缘柔化）', 'Depth of Field (Edge Blur)')}</span>
                        <span className="tabular-nums">{Math.round((cs.depthOfField ?? 0) * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={Math.round((cs.depthOfField ?? 0) * 100)}
                        onChange={(e) => patchStyle({ depthOfField: Number(e.target.value) / 100 })}
                        className="w-full accent-indigo-400"
                      />
                    </label>

                    {/* 多音色音效库 + 独立音量 */}
                    <div className="space-y-2 pt-0.5 p-2 rounded-md bg-[#111114] border border-[#25252b]">
                      <div className="text-[10px] font-medium text-zinc-300">
                        {bi('交互音效库（导出自动混音）', 'Interactive SFX Library')}
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-300">
                          <label className="flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(cs.clickSfx)}
                              onChange={(e) => patchStyle({ clickSfx: e.target.checked })}
                              className="accent-indigo-400 w-3.5 h-3.5"
                            />
                            <span>{bi('点击音效', 'Click SFX')}</span>
                          </label>
                          <div className="flex items-center gap-1">
                            <select
                              value={cs.clickSfxVariant ?? 'crisp'}
                              onChange={(e) =>
                                patchStyle({ clickSfxVariant: e.target.value as 'crisp' | 'soft' | 'mechanical' })
                              }
                              className="bg-[#18181d] border border-[#2c2c34] rounded px-1 py-0.5 text-[10px] text-zinc-200 outline-none"
                            >
                              <option value="crisp">{bi('清脆', 'Crisp')}</option>
                              <option value="soft">{bi('柔和', 'Soft')}</option>
                              <option value="mechanical">{bi('微动机械', 'Mech')}</option>
                            </select>
                            <button
                              type="button"
                              onClick={() =>
                                playSfxPreview('click', cs.clickSfxVariant ?? 'crisp', cs.clickSfxVolume ?? 0.7)
                              }
                              className="px-1.5 py-0.5 rounded bg-[#1d1d24] hover:bg-[#272731] border border-[#2c2c34] text-[9px] text-zinc-300 transition"
                            >
                              {bi('试听', 'Test')}
                            </button>
                          </div>
                        </div>
                        {cs.clickSfx && (
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={5}
                            value={Math.round((cs.clickSfxVolume ?? 0.7) * 100)}
                            onChange={(e) => patchStyle({ clickSfxVolume: Number(e.target.value) / 100 })}
                            className="w-full accent-indigo-400"
                          />
                        )}
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-300">
                          <label className="flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(cs.keySfx)}
                              onChange={(e) => patchStyle({ keySfx: e.target.checked })}
                              className="accent-indigo-400 w-3.5 h-3.5"
                            />
                            <span>{bi('敲击音效', 'Key SFX')}</span>
                          </label>
                          <div className="flex items-center gap-1">
                            <select
                              value={cs.keySfxVariant ?? 'laptop'}
                              onChange={(e) =>
                                patchStyle({
                                  keySfxVariant: e.target.value as 'laptop' | 'mechanical' | 'typewriter' | 'soft',
                                })
                              }
                              className="bg-[#18181d] border border-[#2c2c34] rounded px-1 py-0.5 text-[10px] text-zinc-200 outline-none"
                            >
                              <option value="laptop">{bi('轻薄本', 'Laptop')}</option>
                              <option value="mechanical">{bi('机械轴', 'Mech')}</option>
                              <option value="typewriter">{bi('打字机', 'Typewriter')}</option>
                              <option value="soft">{bi('静音', 'Soft')}</option>
                            </select>
                            <button
                              type="button"
                              onClick={() =>
                                playSfxPreview('key', cs.keySfxVariant ?? 'laptop', cs.keySfxVolume ?? 0.55)
                              }
                              className="px-1.5 py-0.5 rounded bg-[#1d1d24] hover:bg-[#272731] border border-[#2c2c34] text-[9px] text-zinc-300 transition"
                            >
                              {bi('试听', 'Test')}
                            </button>
                          </div>
                        </div>
                        {cs.keySfx && (
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={5}
                            value={Math.round((cs.keySfxVolume ?? 0.55) * 100)}
                            onChange={(e) => patchStyle({ keySfxVolume: Number(e.target.value) / 100 })}
                            className="w-full accent-indigo-400"
                          />
                        )}
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-300">
                          <label className="flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(cs.zoomSfx)}
                              onChange={(e) => patchStyle({ zoomSfx: e.target.checked })}
                              className="accent-indigo-400 w-3.5 h-3.5"
                            />
                            <span>{bi('运镜音效', 'Zoom SFX')}</span>
                          </label>
                          <div className="flex items-center gap-1">
                            <select
                              value={cs.zoomSfxVariant ?? 'whoosh'}
                              onChange={(e) =>
                                patchStyle({ zoomSfxVariant: e.target.value as 'whoosh' | 'air' })
                              }
                              className="bg-[#18181d] border border-[#2c2c34] rounded px-1 py-0.5 text-[10px] text-zinc-200 outline-none"
                            >
                              <option value="whoosh">{bi('呼啸', 'Whoosh')}</option>
                              <option value="air">{bi('轻风', 'Air')}</option>
                            </select>
                            <button
                              type="button"
                              onClick={() =>
                                playSfxPreview('zoom', cs.zoomSfxVariant ?? 'whoosh', cs.zoomSfxVolume ?? 0.45)
                              }
                              className="px-1.5 py-0.5 rounded bg-[#1d1d24] hover:bg-[#272731] border border-[#2c2c34] text-[9px] text-zinc-300 transition"
                            >
                              {bi('试听', 'Test')}
                            </button>
                          </div>
                        </div>
                        {cs.zoomSfx && (
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={5}
                            value={Math.round((cs.zoomSfxVolume ?? 0.45) * 100)}
                            onChange={(e) => patchStyle({ zoomSfxVolume: Number(e.target.value) / 100 })}
                            className="w-full accent-indigo-400"
                          />
                        )}
                      </div>
                    </div>

                    <div className="h-px bg-[#252529]" />

                    <label className="flex items-center justify-between text-[11px] text-zinc-300 cursor-pointer select-none">
                      <span>{bi('镜头过渡运动模糊', 'Transition Motion Blur')}</span>
                      <input
                        type="checkbox"
                        checked={Boolean(cs.motionBlur)}
                        onChange={(e) => patchStyle({ motionBlur: e.target.checked })}
                        className="accent-indigo-400 w-3.5 h-3.5"
                      />
                    </label>

                    <div className="space-y-1.5">
                      <div className="text-[10px] text-zinc-400">{bi('屏幕 3D 透视预设', 'Screen 3D Presets')}</div>
                      <div className="grid grid-cols-3 gap-1">
                        {SCREEN_3D_PRESETS.map((p) => {
                          const active = (cs.screen3dPreset ?? 'none') === p.id;
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() =>
                                patchStyle({
                                  screen3dPreset: p.id,
                                  tiltX: p.tiltX,
                                  tiltY: p.tiltY,
                                  tiltZ: p.tiltZ,
                                  perspectiveDepth: p.perspectiveDepth,
                                })
                              }
                              className={`py-1 rounded border text-[10px] transition ${
                                active
                                  ? 'bg-indigo-500/20 border-indigo-400/70 text-indigo-100 font-medium'
                                  : 'bg-[#111113] border-[#292930] text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              {bi(p.zh, p.en)}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <label className="block space-y-1">
                        <div className="flex justify-between text-[10px] text-zinc-400">
                          <span>{bi('水平倾斜 X', 'Tilt X')}</span>
                          <span className="tabular-nums">{(cs.tiltX ?? 0).toFixed(0)}°</span>
                        </div>
                        <input
                          type="range"
                          min={-12}
                          max={12}
                          step={1}
                          value={cs.tiltX ?? 0}
                          onChange={(e) =>
                            patchStyle({
                              tiltX: Number(e.target.value),
                              screen3dPreset: cs.screen3dPreset === 'breath' ? 'breath' : 'none',
                            })
                          }
                          className="w-full accent-indigo-400"
                        />
                      </label>
                      <label className="block space-y-1">
                        <div className="flex justify-between text-[10px] text-zinc-400">
                          <span>{bi('垂直倾斜 Y', 'Tilt Y')}</span>
                          <span className="tabular-nums">{(cs.tiltY ?? 0).toFixed(0)}°</span>
                        </div>
                        <input
                          type="range"
                          min={-12}
                          max={12}
                          step={1}
                          value={cs.tiltY ?? 0}
                          onChange={(e) =>
                            patchStyle({
                              tiltY: Number(e.target.value),
                              screen3dPreset: cs.screen3dPreset === 'breath' ? 'breath' : 'none',
                            })
                          }
                          className="w-full accent-indigo-400"
                        />
                      </label>
                      <label className="block space-y-1">
                        <div className="flex justify-between text-[10px] text-zinc-400">
                          <span>{bi('平面旋转 Z', 'Roll Z')}</span>
                          <span className="tabular-nums">{(cs.tiltZ ?? 0).toFixed(0)}°</span>
                        </div>
                        <input
                          type="range"
                          min={-15}
                          max={15}
                          step={0.5}
                          value={cs.tiltZ ?? 0}
                          onChange={(e) =>
                            patchStyle({
                              tiltZ: Number(e.target.value),
                              screen3dPreset: cs.screen3dPreset === 'breath' ? 'breath' : 'none',
                            })
                          }
                          className="w-full accent-indigo-400"
                        />
                      </label>
                      <label className="block space-y-1">
                        <div className="flex justify-between text-[10px] text-zinc-400">
                          <span>{bi('透视深度', 'Perspective')}</span>
                          <span className="tabular-nums">{Math.round(cs.perspectiveDepth ?? 1200)}</span>
                        </div>
                        <input
                          type="range"
                          min={600}
                          max={2000}
                          step={50}
                          value={cs.perspectiveDepth ?? 1200}
                          onChange={(e) => patchStyle({ perspectiveDepth: Number(e.target.value) })}
                          className="w-full accent-indigo-400"
                        />
                      </label>
                    </div>
                  </div>
                );
              })()}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
