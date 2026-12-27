import { useState } from 'react';
import {
  FileAudio,
  FileDown,
  FileUp,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  Music,
  PictureInPicture2,
  Plus,
  Presentation,
  Radio,
  Trash2,
  Video,
  Volume2,
  Wand2,
} from 'lucide-react';

import {
  backend,
  pickAudioFiles,
  pickImageFiles,
  pickPresentationFile,
  pickSrtOpenPath,
  pickSrtSavePath,
  pickVideoFiles,
  toMediaUrl,
} from '../lib/tauri';
import { useI18n } from '../lib/i18n';
import { formatTimecode } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';

/**
 * 左侧素材库组件
 * 按“PPT / 画面”、“语音 / 音乐”、“封面图”三类管理导入素材，
 * 支持一键调用 PowerPoint COM 导出高清页面、导入波形音频、PPT 备注 AI 配音、SRT 字幕导入导出与自动 1 对 1 语音对齐。
 *
 * @author luyongqiang
 * @date 2026-12-20
 */

type MediaTab = 'slides' | 'audio' | 'cover';

interface MediaBinProps {
  onOpenCueStudio: () => void;
  onOpenTtsStudio: () => void;
}

export function MediaBin({ onOpenCueStudio, onOpenTtsStudio }: MediaBinProps) {
  const { bi } = useI18n();
  const [activeTab, setActiveTab] = useState<MediaTab>('slides');
  const [busyText, setBusyText] = useState<string | null>(null);

  const project = useProjectStore((s) => s.project);
  const addAssetsAndSlides = useProjectStore((s) => s.addAssetsAndSlides);
  const addAudioAssets = useProjectStore((s) => s.addAudioAssets);
  const setCoverAsset = useProjectStore((s) => s.setCoverAsset);
  const removeCover = useProjectStore((s) => s.removeCover);
  const removeAsset = useProjectStore((s) => s.removeAsset);
  const appendAssetToMainTrack = useProjectStore((s) => s.appendAssetToMainTrack);
  const addOverlayClip = useProjectStore((s) => s.addOverlayClip);
  const appendAudioToTrack = useProjectStore((s) => s.appendAudioToTrack);
  const autoMatchAllVoiceToSlides = useProjectStore((s) => s.autoMatchAllVoiceToSlides);
  const replaceSubtitles = useProjectStore((s) => s.replaceSubtitles);
  const setSelection = useProjectStore((s) => s.setSelection);
  const showToast = useProjectStore((s) => s.showToast);

  const slideAssets = project.assets.filter(
    (a) => (a.kind === 'image' || a.kind === 'video') && a.id !== project.cover.assetId
  );
  const audioAssets = project.assets.filter((a) => a.kind === 'audio');
  const coverAsset = project.assets.find((a) => a.id === project.cover.assetId);

  // 导入 PPT / PPTX / PDF
  const handleImportPpt = async () => {
    try {
      const path = await pickPresentationFile();
      if (!path) return;
      setBusyText(bi('正在调用引擎导出高清幻灯片...', 'Exporting HD slides...'));
      const res = await backend.importPpt(path, project.meta.width, project.meta.height);
      addAssetsAndSlides(res.slideAssets, true);
      setActiveTab('slides');
      showToast(
        'success',
        bi(
          `已导入「${res.deckName}」，共 ${res.slideAssets.length} 页`,
          `Imported ${res.deckName} (${res.slideAssets.length} slides)`
        )
      );
    } catch (err) {
      showToast('error', bi(`导入 PPT 失败：${String(err)}`, `PPT import failed: ${String(err)}`));
    } finally {
      setBusyText(null);
    }
  };

  // 导入包含原生动画的 PPT（逐页导出独立 MP4 片段，播完自动末帧定格对齐语音）
  const handleImportAnimatedPpt = async () => {
    try {
      const path = await pickPresentationFile();
      if (!path) return;
      setBusyText(bi('正在逐页导出原生动画 MP4（请稍候）...', 'Exporting animated slides to MP4...'));
      const res = await backend.importAnimatedPpt(path, project.meta.height, project.meta.fps);
      addAssetsAndSlides(res.slideAssets, true);
      setActiveTab('slides');
      showToast(
        'success',
        bi(
          `已导入「${res.deckName}」原生动画版，共 ${res.slideAssets.length} 页视频片段`,
          `Imported animated ${res.deckName} (${res.slideAssets.length} clips)`
        )
      );
    } catch (err) {
      showToast('error', bi(`导入动画 PPT 失败：${String(err)}`, `Animated PPT import failed: ${String(err)}`));
    } finally {
      setBusyText(null);
    }
  };

  // 导入外部视频文件（可插入主轨道或作为画中画覆盖轨）
  const handleImportVideos = async () => {
    try {
      const paths = await pickVideoFiles(true);
      if (paths.length === 0) return;
      setBusyText(bi('正在读取视频素材时长...', 'Analyzing video files...'));
      const assets = await backend.importVideos(paths);
      addAssetsAndSlides(assets, false);
      setActiveTab('slides');
      showToast(
        'success',
        bi(
          `已导入 ${assets.length} 个视频素材，悬停卡片可添加到主轨道或画中画覆盖轨`,
          `Imported ${assets.length} video(s). Hover to add to Main or Overlay track.`
        )
      );
    } catch (err) {
      showToast('error', bi(`导入视频失败：${String(err)}`, `Video import failed: ${String(err)}`));
    } finally {
      setBusyText(null);
    }
  };

  // 导入多张图片作为幻灯片页面
  const handleImportImages = async () => {
    try {
      const paths = await pickImageFiles(true);
      if (paths.length === 0) return;
      setBusyText(bi('正在导入图片...', 'Importing images...'));
      const assets = await backend.importImages(paths);
      addAssetsAndSlides(assets, true);
      setActiveTab('slides');
      showToast(
        'success',
        bi(`已导入 ${assets.length} 张图片到主轨道`, `Added ${assets.length} image(s) to Main track`)
      );
    } catch (err) {
      showToast('error', bi(`导入图片失败：${String(err)}`, `Image import failed: ${String(err)}`));
    } finally {
      setBusyText(null);
    }
  };

  // 导入配音或背景音乐
  const handleImportAudio = async (asBgm: boolean) => {
    try {
      const paths = await pickAudioFiles(true);
      if (paths.length === 0) return;
      setBusyText(
        asBgm
          ? bi('正在解析背景音乐...', 'Analyzing BGM...')
          : bi('正在分析配音波形...', 'Analyzing voice waveform...')
      );
      const assets = await backend.importAudio(paths);
      addAudioAssets(assets, asBgm);
      setActiveTab('audio');
      showToast(
        'success',
        asBgm
          ? bi(`已添加 ${assets.length} 段背景音乐`, `Added ${assets.length} BGM track(s)`)
          : bi(`已导入 ${assets.length} 段语音并完成波形分析`, `Imported ${assets.length} voice clip(s)`)
      );
    } catch (err) {
      showToast('error', bi(`导入音频失败：${String(err)}`, `Audio import failed: ${String(err)}`));
    } finally {
      setBusyText(null);
    }
  };

  // 导入封面图片
  const handleImportCover = async () => {
    try {
      const paths = await pickImageFiles(false);
      if (paths.length === 0) return;
      setBusyText(bi('正在载入封面图片...', 'Loading cover image...'));
      const [asset] = await backend.importImages(paths);
      if (asset) {
        setCoverAsset(asset);
        setSelection({ kind: 'cover' });
        setActiveTab('cover');
        showToast(
          'success',
          bi(
            '封面图片已设置，可在右侧面板调整片头停留时长',
            'Cover set. Adjust intro duration in the Inspector panel.'
          )
        );
      }
    } catch (err) {
      showToast('error', bi(`设置封面失败：${String(err)}`, `Failed to set cover: ${String(err)}`));
    } finally {
      setBusyText(null);
    }
  };

  return (
    <aside className="w-[280px] shrink-0 bg-[#161618] border-r border-[#252529] flex flex-col min-h-0">
      {/* 顶部 Tab 切换 */}
      <div className="grid grid-cols-3 border-b border-[#252529] p-1 gap-1 bg-[#131315]">
        {[
          { key: 'slides' as const, label: bi('PPT/画面', 'Media'), icon: Layers, count: slideAssets.length },
          { key: 'audio' as const, label: bi('语音/BGM', 'Audio'), icon: FileAudio, count: audioAssets.length },
          { key: 'cover' as const, label: bi('封面图', 'Cover'), icon: ImageIcon, count: coverAsset ? 1 : 0 },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`py-1.5 px-1 rounded text-[11px] font-medium flex items-center justify-center gap-1 transition ${
                active
                  ? 'bg-[#25252a] text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-200 hover:bg-[#1d1d21]'
              }`}
            >
              <Icon className="w-3 h-3" />
              <span>{tab.label}</span>
              {tab.count > 0 && (
                <span className="text-[10px] px-1 rounded bg-white/10 text-zinc-300 tabular-nums">
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 导入操作区 */}
      <div className="p-2.5 border-b border-[#252529] space-y-1.5">
        {activeTab === 'slides' && (
          <div className="space-y-1.5">
            <button
              onClick={handleImportPpt}
              disabled={!!busyText}
              className="w-full py-1.5 px-2.5 rounded bg-zinc-100 hover:bg-white text-[#09090b] text-xs font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
            >
              <Presentation className="w-3.5 h-3.5" />
              <span>{bi('导入 PPT（高清静态）', 'Import PPT Slides')}</span>
            </button>
            <div className="grid grid-cols-3 gap-1">
              <button
                onClick={handleImportImages}
                disabled={!!busyText}
                className="py-1.5 px-1 rounded bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-zinc-200 text-[10px] font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
              >
                <ImageIcon className="w-3 h-3 text-zinc-400" />
                <span>{bi('图片', 'Images')}</span>
              </button>
              <button
                onClick={handleImportVideos}
                disabled={!!busyText}
                title={bi('导入外部 MP4/MOV/WebM 视频（可插主轨道或画中画）', 'Import external video (Main or PiP Overlay)')}
                className="py-1.5 px-1 rounded bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-zinc-200 text-[10px] font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
              >
                <Video className="w-3 h-3 text-zinc-400" />
                <span>{bi('视频', 'Videos')}</span>
              </button>
              <button
                onClick={onOpenCueStudio}
                disabled={!!busyText}
                title={bi('边听语音边按空格实时驱动 PPT 翻页/动画并记录卡点时长', 'Live Cue Studio: tap Space while listening to sync slides')}
                className="py-1.5 px-1 rounded bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-zinc-200 text-[10px] font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
              >
                <Radio className="w-3 h-3 text-zinc-400" />
                <span>{bi('卡点', 'Cue')}</span>
              </button>
            </div>
            <button
              onClick={handleImportAnimatedPpt}
              disabled={!!busyText}
              title={bi('调用 PowerPoint COM 逐页保留原生动画导出 MP4 片段，导出时自动定格末帧对齐语音', 'Export each animated PPT slide as MP4 with auto freeze-frame sync')}
              className="w-full py-1.5 px-2 rounded bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-zinc-300 text-[11px] font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
            >
              <Film className="w-3.5 h-3.5 text-zinc-400" />
              <span>{bi('导入原生动画 PPT（MP4）', 'Import Animated PPT (MP4)')}</span>
            </button>
          </div>
        )}

        {activeTab === 'audio' && (
          <div className="space-y-1.5">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                onClick={() => handleImportAudio(false)}
                disabled={!!busyText}
                className="py-1.5 px-2 rounded bg-zinc-100 hover:bg-white text-[#09090b] text-xs font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
              >
                <FileAudio className="w-3.5 h-3.5" />
                <span>{bi('导入配音', 'Import Voice')}</span>
              </button>
              <button
                onClick={() => handleImportAudio(true)}
                disabled={!!busyText}
                className="py-1.5 px-2 rounded bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-zinc-200 text-xs font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
              >
                <Music className="w-3.5 h-3.5 text-zinc-400" />
                <span>{bi('添加 BGM', 'Add BGM')}</span>
              </button>
            </div>
            <button
              onClick={onOpenTtsStudio}
              disabled={!!busyText}
              className="w-full py-1.5 px-2 rounded bg-[#222226] hover:bg-[#2c2c32] border border-[#34343c] text-[11px] text-zinc-100 font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
              title={bi(
                '读取 PPT 各页演讲者备注，一键离线/神经语音合成配音并自动对齐页面时长',
                'Synthesize narration from PPT speaker notes and auto-sync slide durations'
              )}
            >
              <Volume2 className="w-3.5 h-3.5 text-zinc-300" />
              <span>{bi('PPT 备注 AI 配音 (TTS)', 'PPT Notes AI Voice (TTS)')}</span>
            </button>
            <button
              onClick={autoMatchAllVoiceToSlides}
              className="w-full py-1.5 px-2 rounded bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-[11px] text-zinc-200 font-medium flex items-center justify-center gap-1.5 transition"
              title={bi('按文件名自然顺序将配音与各页 PPT 1 对 1 贴合时长', 'Auto-match voice clips 1:1 to slides in natural filename order')}
            >
              <Wand2 className="w-3.5 h-3.5 text-zinc-400" />
              <span>{bi('一键对齐语音与 PPT', 'Auto-Match Voice & Slides')}</span>
            </button>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                onClick={async () => {
                  try {
                    const path = await pickSrtOpenPath();
                    if (!path) return;
                    const items = await backend.importSrt(path);
                    replaceSubtitles(items);
                    showToast(
                      'success',
                      bi(`已导入 ${items.length} 条 SRT 字幕`, `Imported ${items.length} SRT subtitle(s)`)
                    );
                  } catch (err) {
                    showToast('error', bi(`导入 SRT 失败：${String(err)}`, `SRT import failed: ${String(err)}`));
                  }
                }}
                disabled={!!busyText}
                className="py-1.5 px-2 rounded bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-[10px] text-zinc-300 font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
              >
                <FileUp className="w-3 h-3 text-zinc-400" />
                <span>{bi('导入 SRT', 'Import SRT')}</span>
              </button>
              <button
                onClick={async () => {
                  if (project.timeline.subtitleTrack.length === 0) {
                    showToast('info', bi('当前字幕轨为空，无法导出 SRT', 'No subtitles to export'));
                    return;
                  }
                  try {
                    const path = await pickSrtSavePath(project.meta.name);
                    if (!path) return;
                    await backend.exportSrt(path, project.timeline.subtitleTrack);
                    showToast('success', bi(`已导出 SRT 字幕：${path}`, `Exported SRT: ${path}`));
                  } catch (err) {
                    showToast('error', bi(`导出 SRT 失败：${String(err)}`, `SRT export failed: ${String(err)}`));
                  }
                }}
                disabled={!!busyText}
                className="py-1.5 px-2 rounded bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-[10px] text-zinc-300 font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
              >
                <FileDown className="w-3 h-3 text-zinc-400" />
                <span>{bi('导出 SRT', 'Export SRT')}</span>
              </button>
            </div>
          </div>
        )}

        {activeTab === 'cover' && (
          <button
            onClick={handleImportCover}
            disabled={!!busyText}
            className="w-full py-1.5 px-2 rounded bg-zinc-100 hover:bg-white text-[#09090b] text-xs font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
          >
            <ImageIcon className="w-3.5 h-3.5" />
            <span>{coverAsset ? bi('更换封面图片', 'Replace Cover') : bi('选择封面图片', 'Choose Cover')}</span>
          </button>
        )}

        {busyText && (
          <div className="flex items-center gap-2 text-[11px] text-zinc-300 bg-[#1f1f23] rounded px-2.5 py-1.5 border border-[#2e2e34]">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-zinc-400" />
            <span className="truncate">{busyText}</span>
          </div>
        )}
      </div>

      {/* 素材列表区 */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
        {activeTab === 'slides' &&
          (slideAssets.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-4 text-zinc-500 gap-2">
              <Presentation className="w-9 h-9 stroke-[1.3] text-zinc-600" />
              <p className="text-xs leading-relaxed">
                {bi('导入 ', 'Import ')}
                <span className="text-zinc-300">.pptx / .ppt</span>
                {bi(' 自动转高清画面，', ' to auto-render HD slides,')}
                <br />
                {bi('或直接导入多张 PNG/JPG 图片。', 'or import PNG/JPG images directly.')}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {slideAssets.map((asset) => (
                <div
                  key={asset.id}
                  className="group bg-[#1c1c1f] border border-[#28282d] hover:border-zinc-500 rounded overflow-hidden transition"
                >
                  <div
                    data-keep-dark
                    className="relative aspect-video bg-[#09090b] overflow-hidden"
                  >
                    {asset.kind === 'video' ? (
                      <video
                        src={`${toMediaUrl(asset.path)}#t=0.5`}
                        muted
                        preload="metadata"
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <img
                        src={toMediaUrl(asset.path)}
                        alt={asset.name}
                        className="w-full h-full object-contain"
                        draggable={false}
                      />
                    )}
                    {asset.slideIndex && (
                      <span className="absolute left-1 top-1 text-[10px] font-medium px-1 py-0.5 rounded bg-black/75 text-zinc-200 tabular-nums">
                        {asset.slideIndex}
                      </span>
                    )}
                    {asset.kind === 'video' && (
                      <span className="absolute right-1 top-1 text-[9px] font-medium px-1 py-0.5 rounded bg-black/75 text-zinc-200 tabular-nums">
                        {((asset.durationMs ?? 0) / 1000).toFixed(1)}s
                      </span>
                    )}
                    <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 flex items-center justify-center gap-1 transition">
                      <button
                        onClick={() => appendAssetToMainTrack(asset.id)}
                        title={bi('追加到主轨道', 'Append to Main Track')}
                        className="p-1.5 rounded bg-zinc-100 text-[#09090b] hover:bg-white"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => addOverlayClip(asset.id)}
                        title={bi('添加到覆盖轨（Logo 水印 / 画中画）', 'Add to Overlay Track (Logo / PiP)')}
                        className="p-1.5 rounded bg-[#27272c] text-zinc-100 hover:bg-[#35353c] border border-white/10"
                      >
                        <PictureInPicture2 className="w-3.5 h-3.5" />
                      </button>
                      {asset.kind === 'image' && (
                        <button
                          onClick={() => setCoverAsset(asset)}
                          title={bi('设为封面', 'Set as Cover')}
                          className="p-1.5 rounded bg-[#27272c] text-zinc-100 hover:bg-[#35353c] border border-white/10"
                        >
                          <ImageIcon className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        onClick={() => removeAsset(asset.id)}
                        title={bi('从素材库移除', 'Remove from Media Bin')}
                        className="p-1.5 rounded bg-[#27272c] text-zinc-300 hover:bg-red-600 hover:text-white border border-white/10"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="px-1.5 py-1 text-[10px] text-zinc-400 truncate">
                    {asset.name}
                  </div>
                </div>
              ))}
            </div>
          ))}

        {activeTab === 'audio' &&
          (audioAssets.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-4 text-zinc-500 gap-2">
              <FileAudio className="w-8 h-8 stroke-[1.3] text-zinc-600" />
              <p className="text-xs leading-relaxed">
                {bi(
                  '支持导入多段 MP3/WAV/M4A 自动 1 对 1 贴合各页 PPT，也可叠加背景音乐 BGM。',
                  'Import MP3/WAV/M4A voice clips to auto-sync with slides, or layer background music.'
                )}
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {audioAssets.map((asset) => (
                <div
                  key={asset.id}
                  className="bg-[#1c1c1f] border border-[#28282d] hover:border-zinc-500 rounded p-2 space-y-1.5 transition"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-zinc-200 truncate">
                      {asset.name}
                    </span>
                    <span className="text-[10px] text-zinc-400 tabular-nums shrink-0">
                      {formatTimecode(asset.durationMs ?? 0)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => appendAudioToTrack(asset.id, 'voice')}
                      className="flex-1 py-1 text-[10px] rounded bg-[#25252a] hover:bg-[#303037] text-zinc-200 transition"
                    >
                      {bi('+ 配音轨', '+ Voice')}
                    </button>
                    <button
                      onClick={() => appendAudioToTrack(asset.id, 'bgm')}
                      className="flex-1 py-1 text-[10px] rounded bg-[#25252a] hover:bg-[#303037] text-zinc-300 transition"
                    >
                      {bi('+ BGM 轨', '+ BGM')}
                    </button>
                    <button
                      onClick={() => removeAsset(asset.id)}
                      className="p-1 rounded text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 transition"
                      title={bi('删除素材', 'Remove asset')}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ))}

        {activeTab === 'cover' &&
          (coverAsset ? (
            <div className="space-y-2.5">
              <div
                onClick={() => setSelection({ kind: 'cover' })}
                className="cursor-pointer rounded-lg overflow-hidden border border-violet-500/40 bg-[#0b0d11]"
              >
                <img
                  src={toMediaUrl(coverAsset.path)}
                  alt={bi('封面预览', 'Cover Preview')}
                  className="w-full aspect-video object-contain"
                />
                <div className="p-2 bg-[#1b1f28] flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-zinc-100 truncate">
                      {coverAsset.name}
                    </div>
                    <div className="text-[10px] text-zinc-400">
                      {bi('片头', 'Intro')} {(project.cover.introDurationMs / 1000).toFixed(1)}s
                      {project.cover.embedAsThumbnail ? bi(' · 嵌入封面元数据', ' · Embedded Thumbnail') : ''}
                    </div>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      removeCover();
                    }}
                    className="p-1.5 rounded text-zinc-400 hover:text-rose-400 hover:bg-rose-500/10"
                    title={bi('移除封面', 'Remove cover')}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-zinc-400 leading-relaxed">
                {bi(
                  '点击封面卡片即可在右侧属性面板调节片头停留时长（设为 0 秒时仅作为 MP4 文件缩略图封面）。',
                  'Click the cover card to adjust intro duration in the Inspector (set 0s for MP4 thumbnail only).'
                )}
              </p>
            </div>
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-center px-4 text-zinc-500 gap-2">
              <ImageIcon className="w-9 h-9 stroke-[1.3] text-zinc-600" />
              <p className="text-xs leading-relaxed">
                {bi(
                  '设置专属封面图：支持作为片头开场展示 0.5~5 秒，同时自动写入 MP4 封面元数据。',
                  'Set a cover image: show as a 0.5–5s intro and embed as MP4 thumbnail metadata.'
                )}
              </p>
            </div>
          ))}
      </div>
    </aside>
  );
}
