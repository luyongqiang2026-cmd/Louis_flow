import { Copy, Image as ImageIcon, Layers, Link2, Trash2, Volume2, VolumeX } from 'lucide-react';

import { backend, pickImageFiles, toMediaUrl } from '../lib/tauri';
import { audioClipDuration, formatTimecode } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import {
  MOTION_LABELS,
  TRANSITION_LABELS,
  type AspectRatio,
  type MotionPreset,
  type TransitionType,
} from '../types/project';

/**
 * 右侧上下文属性检查器面板
 * 根据当前选中的对象（主轨片段 / 音频片段 / 封面片头 / 全局工程规格）动态展示对应的精细编辑参数。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */
export function InspectorPanel() {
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
  const showToast = useProjectStore((s) => s.showToast);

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

  const coverAsset = project.cover.assetId
    ? project.assets.find((a) => a.id === project.cover.assetId)
    : undefined;

  const handlePickCoverImage = async () => {
    try {
      const paths = await pickImageFiles(false);
      if (paths.length === 0) return;
      const [asset] = await backend.importImages(paths);
      if (asset) {
        setCoverAsset(asset);
        showToast('success', '已更新首页封面图片');
      }
    } catch (err) {
      showToast('error', `设置封面失败：${String(err)}`);
    }
  };

  return (
    <aside className="w-[290px] shrink-0 bg-[#14171d] border-l border-[#252a35] flex flex-col min-h-0">
      <div className="h-9 shrink-0 px-3 border-b border-[#252a35] flex items-center justify-between bg-[#111318]">
        <span className="text-[11px] font-semibold tracking-wide text-zinc-300 uppercase">
          {selection.kind === 'main'
            ? '画面属性'
            : selection.kind === 'overlay'
              ? '水印 / 画中画属性'
              : selection.kind === 'voice'
                ? '配音属性'
                : selection.kind === 'bgm'
                  ? 'BGM 属性'
                  : selection.kind === 'subtitle'
                    ? '字幕属性与样式'
                    : selection.kind === 'cover'
                      ? '封面片头属性'
                      : '工程属性'}
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-4 text-xs">
        {/* 选中主轨道 PPT / 图片片段 */}
        {selectedMain && (
          <>
            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400">片段名称</label>
              <input
                value={selectedMain.label}
                onChange={(e) => updateMainClip(selectedMain.id, { label: e.target.value }, false)}
                className="w-full bg-[#0e1014] border border-[#2a303d] focus:border-violet-500 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] text-zinc-400">停留时长（秒）</label>
                <span className="text-[11px] text-violet-300 tabular-nums">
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
                className="w-full bg-[#0e1014] border border-[#2a303d] focus:border-violet-500 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 outline-none tabular-nums"
              />
              {selectedMain.linkedAudioClipId && (
                <button
                  onClick={() => syncSlideDurationToLinkedAudio(selectedMain.id)}
                  className="w-full py-1.5 rounded-md bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/30 text-teal-200 text-[11px] flex items-center justify-center gap-1.5 transition"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>贴合关联语音时长</span>
                </button>
              )}
            </div>

            <div className="h-px bg-[#252a35]" />

            <div className="space-y-2">
              <label className="text-[11px] text-zinc-400 block">切至下一页转场</label>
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
                className="w-full bg-[#0e1014] border border-[#2a303d] focus:border-violet-500 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
              >
                {(Object.keys(TRANSITION_LABELS) as TransitionType[]).map((k) => (
                  <option key={k} value={k}>
                    {TRANSITION_LABELS[k]}
                  </option>
                ))}
              </select>
              {selectedMain.transitionOut.type !== 'none' && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>转场时长</span>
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
                className="w-full py-1.5 rounded-md bg-violet-500/15 hover:bg-violet-500/25 border border-violet-500/30 text-violet-200 text-[11px] flex items-center justify-center gap-1.5 transition"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>应用当前转场到全部页面</span>
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400 block">
                运镜预设（实时预览 + 导出平滑渲染）
              </label>
              <select
                value={selectedMain.motion}
                onChange={(e) =>
                  updateMainClip(selectedMain.id, {
                    motion: e.target.value as MotionPreset,
                  })
                }
                className="w-full bg-[#0e1014] border border-[#2a303d] focus:border-violet-500 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
              >
                {(Object.keys(MOTION_LABELS) as MotionPreset[]).map((k) => (
                  <option key={k} value={k}>
                    {MOTION_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>

            {selectedMain.notes && (
              <div className="space-y-1.5">
                <label className="text-[11px] text-zinc-400 block">PPT 提取文本 / 备注</label>
                <div className="bg-[#0e1014] border border-[#252a35] rounded-md p-2 text-[11px] text-zinc-400 max-h-28 overflow-y-auto leading-relaxed whitespace-pre-wrap">
                  {selectedMain.notes}
                </div>
              </div>
            )}

            <div className="pt-2 grid grid-cols-2 gap-1.5">
              <button
                onClick={() => duplicateMainClip(selectedMain.id)}
                className="py-1.5 rounded-md bg-[#1f2430] hover:bg-[#293040] text-zinc-200 text-[11px] flex items-center justify-center gap-1 transition"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>复制页</span>
              </button>
              <button
                onClick={() => deleteMainClip(selectedMain.id)}
                className="py-1.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[11px] flex items-center justify-center gap-1 transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>删除页</span>
              </button>
            </div>
          </>
        )}

        {/* 选中配音或 BGM 音频片段 */}
        {selectedAudio && selectedAudioTrack && (
          <>
            <div className="space-y-1">
              <div className="text-[11px] text-zinc-400">音频名称</div>
              <div className="text-xs font-medium text-zinc-100 break-all">
                {selectedAudio.label}
              </div>
              <div className="text-[11px] text-zinc-500 tabular-nums">
                有效时长：{formatTimecode(audioClipDuration(selectedAudio))}
              </div>
            </div>

            <div className="h-px bg-[#252a35]" />

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[11px] text-zinc-400">音量增益</label>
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
                      <VolumeX className="w-3 h-3" /> 已静音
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
                  className="w-full bg-[#0e1014] border border-[#2a303d] rounded px-2 py-1 text-xs tabular-nums outline-none"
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
                  className="w-full bg-[#0e1014] border border-[#2a303d] rounded px-2 py-1 text-xs tabular-nums outline-none"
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
                  className="w-full bg-[#0e1014] border border-[#2a303d] rounded px-2 py-1 text-xs tabular-nums outline-none"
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
                  className="w-full bg-[#0e1014] border border-[#2a303d] rounded px-2 py-1 text-xs tabular-nums outline-none"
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
                className="w-full bg-[#0e1014] border border-[#2a303d] rounded px-2 py-1 text-xs tabular-nums outline-none"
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
                  className="rounded accent-amber-500 mt-0.5"
                />
                <span>
                  <strong className="block">人声自动闪避（导出生效）</strong>
                  <span className="text-[10px] text-amber-200/75">
                    检测到配音说话时自动温柔压低背景音乐，停顿时平滑回升
                  </span>
                </span>
              </label>
            )}

            <button
              onClick={() => deleteAudioClip(selectedAudioTrack, selectedAudio.id)}
              className="w-full py-1.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[11px] flex items-center justify-center gap-1 transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>移除音频片段</span>
            </button>
          </>
        )}

        {/* 选中字幕条目 */}
        {selectedSubtitle && (
          <>
            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400">字幕文本（支持换行）</label>
              <textarea
                rows={4}
                value={selectedSubtitle.text}
                onChange={(e) =>
                  updateSubtitle(selectedSubtitle.id, { text: e.target.value }, false)
                }
                className="w-full bg-[#0e1014] border border-[#2a303d] focus:border-sky-400 rounded-md px-2.5 py-2 text-xs text-zinc-100 outline-none leading-relaxed resize-none"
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
                  className="w-full bg-[#0e1014] border border-[#2a303d] rounded px-2 py-1 text-xs tabular-nums outline-none"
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
                  className="w-full bg-[#0e1014] border border-[#2a303d] rounded px-2 py-1 text-xs tabular-nums outline-none"
                />
              </div>
            </div>

            <div className="h-px bg-[#252a35]" />

            <div className="space-y-2.5">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-zinc-400">
                  <span>字号大小</span>
                  <span className="tabular-nums text-sky-300">{selectedSubtitle.fontSize}px</span>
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
                className="w-full py-1.5 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-200 text-[11px] transition"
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
                className="py-1.5 rounded-md bg-[#1f2430] hover:bg-[#2a3140] text-zinc-300 text-[11px]"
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
              <div className="text-[11px] text-zinc-400">素材名称</div>
              <div className="text-xs font-medium text-zinc-100 break-all">
                {selectedOverlay.label}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400 block">快捷位置预设</label>
              <div className="grid grid-cols-3 gap-1">
                {[
                  { label: '左上', x: 0.12, y: 0.12 },
                  { label: '中上', x: 0.5, y: 0.12 },
                  { label: '右上', x: 0.88, y: 0.12 },
                  { label: '左中', x: 0.12, y: 0.5 },
                  { label: '居中', x: 0.5, y: 0.5 },
                  { label: '右中', x: 0.88, y: 0.5 },
                  { label: '左下', x: 0.12, y: 0.82 },
                  { label: '中下', x: 0.5, y: 0.82 },
                  { label: '右下', x: 0.88, y: 0.82 },
                ].map((pos) => (
                  <button
                    key={pos.label}
                    onClick={() =>
                      updateOverlayClip(selectedOverlay.id, { x: pos.x, y: pos.y })
                    }
                    className="py-1 rounded bg-[#1b1f29] hover:bg-fuchsia-500/25 border border-[#2a3140] hover:border-fuchsia-400/50 text-[10px] text-zinc-200 transition"
                  >
                    {pos.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-zinc-400">
                  <span>大小（占画幅宽度）</span>
                  <span className="tabular-nums text-fuchsia-300">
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
                  className="w-full bg-[#0e1014] border border-[#2a303d] rounded px-2 py-1 text-xs tabular-nums outline-none"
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
                  className="w-full bg-[#0e1014] border border-[#2a303d] rounded px-2 py-1 text-xs tabular-nums outline-none"
                />
              </div>
            </div>

            <button
              onClick={() => fitOverlayToFullTimeline(selectedOverlay.id)}
              className="w-full py-1.5 rounded-md bg-fuchsia-500/15 hover:bg-fuchsia-500/25 border border-fuchsia-500/35 text-fuchsia-200 text-[11px] transition"
            >
              一键铺满整片时长（常驻水印）
            </button>

            <button
              onClick={() => deleteOverlayClip(selectedOverlay.id)}
              className="w-full py-1.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[11px] flex items-center justify-center gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>移除水印 / 画中画</span>
            </button>
          </>
        )}

        {/* 选中封面或未选中片段 -> 展示封面与工程规格 */}
        {!selectedMain && !selectedAudio && !selectedSubtitle && !selectedOverlay && (
          <>
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="text-[11px] font-semibold text-zinc-300">首页封面与片头</div>
                <button
                  onClick={handlePickCoverImage}
                  className="text-[10px] px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 transition"
                >
                  {coverAsset ? '更换封面' : '选择图片'}
                </button>
              </div>
              {coverAsset ? (
                <>
                  <div className="rounded-lg overflow-hidden border border-amber-500/35 bg-[#0b0d11]">
                    <img
                      src={toMediaUrl(coverAsset.path)}
                      alt="首页封面预览"
                      className="w-full aspect-video object-contain bg-[#090b10]"
                    />
                    <div className="px-2 py-1 text-[10px] text-zinc-400 truncate border-t border-[#222733] bg-[#11141c]">
                      {coverAsset.name}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] text-zinc-400">
                      <span>片头停留时长</span>
                      <span className="tabular-nums text-violet-300">
                        {project.cover.introDurationMs === 0
                          ? '0s（仅缩略图）'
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
                    <label className="text-[11px] text-zinc-400">封面进入正片转场</label>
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
                      className="w-full bg-[#0e1014] border border-[#2a303d] rounded-md px-2.5 py-1.5 text-xs outline-none"
                    >
                      {(Object.keys(TRANSITION_LABELS) as TransitionType[]).map((k) => (
                        <option key={k} value={k}>
                          {TRANSITION_LABELS[k]}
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
                      className="rounded accent-violet-500"
                    />
                    <span>同时嵌入 MP4 封面元数据</span>
                  </label>
                  <button
                    onClick={removeCover}
                    className="w-full py-1.5 rounded-md bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-[11px] transition"
                  >
                    清除封面图片
                  </button>
                </>
              ) : (
                <button
                  onClick={handlePickCoverImage}
                  className="w-full py-4 px-3 rounded-lg border border-dashed border-[#31384a] hover:border-amber-400/50 bg-[#0e1117] hover:bg-amber-500/5 flex flex-col items-center justify-center gap-1.5 text-zinc-400 hover:text-amber-200 transition"
                >
                  <ImageIcon className="w-5 h-5 text-amber-300/80" />
                  <span className="text-[11px] font-medium">点击设置首页封面图片</span>
                  <span className="text-[10px] text-zinc-500">可作片头展示并嵌入 MP4 缩略图</span>
                </button>
              )}
            </div>

            <div className="h-px bg-[#252a35]" />

            <div className="space-y-2.5">
              <div className="text-[11px] font-semibold text-zinc-300">视频画幅规格</div>
              <div className="grid grid-cols-3 gap-1.5">
                {([
                  { key: '16:9' as AspectRatio, label: '16:9 横屏' },
                  { key: '4:3' as AspectRatio, label: '4:3 课件' },
                  { key: '3:4' as AspectRatio, label: '3:4 竖图' },
                  { key: '9:16' as AspectRatio, label: '9:16 竖屏' },
                  { key: 'custom' as AspectRatio, label: '自定义' },
                ]).map((r) => (
                  <button
                    key={r.key}
                    onClick={() => setAspectRatioPreset(r.key)}
                    className={`py-1.5 px-1 rounded-md text-[11px] border transition ${
                      project.meta.aspectRatio === r.key
                        ? 'bg-violet-500/20 border-violet-500/50 text-violet-200 font-medium'
                        : 'bg-[#0e1014] border-[#2a303d] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">宽度 (px)</label>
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
                    className="w-full bg-[#0e1014] border border-[#2a303d] rounded px-2 py-1 text-xs tabular-nums outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">高度 (px)</label>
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
                    className="w-full bg-[#0e1014] border border-[#2a303d] rounded px-2 py-1 text-xs tabular-nums outline-none"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">输出帧率</label>
                <select
                  value={project.meta.fps}
                  onChange={(e) => updateMeta({ fps: Number(e.target.value) })}
                  className="w-full bg-[#0e1014] border border-[#2a303d] rounded-md px-2.5 py-1.5 text-xs outline-none"
                >
                  <option value={24}>24 fps（电影感）</option>
                  <option value={30}>30 fps（推荐标准）</option>
                  <option value={60}>60 fps（超流畅）</option>
                </select>
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
