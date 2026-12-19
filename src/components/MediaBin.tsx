import { useState } from 'react';
import {
  FileAudio,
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
  Wand2,
} from 'lucide-react';

import {
  backend,
  pickAudioFiles,
  pickImageFiles,
  pickPresentationFile,
  pickVideoFiles,
  toMediaUrl,
} from '../lib/tauri';
import { formatTimecode } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';

/**
 * 左侧素材库组件
 * 按“PPT / 画面”、“语音 / 音乐”、“封面图”三类管理导入素材，
 * 支持一键调用 PowerPoint COM 导出高清页面、导入波形音频与自动 1 对 1 语音对齐。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

type MediaTab = 'slides' | 'audio' | 'cover';

interface MediaBinProps {
  onOpenCueStudio: () => void;
}

export function MediaBin({ onOpenCueStudio }: MediaBinProps) {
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
      setBusyText('正在调用引擎导出高清幻灯片...');
      const res = await backend.importPpt(path, project.meta.width, project.meta.height);
      addAssetsAndSlides(res.slideAssets, true);
      setActiveTab('slides');
      showToast(
        'success',
        `已导入「${res.deckName}」，共 ${res.slideAssets.length} 页`
      );
    } catch (err) {
      showToast('error', `导入 PPT 失败：${String(err)}`);
    } finally {
      setBusyText(null);
    }
  };

  // 导入包含原生动画的 PPT（逐页导出独立 MP4 片段，播完自动末帧定格对齐语音）
  const handleImportAnimatedPpt = async () => {
    try {
      const path = await pickPresentationFile();
      if (!path) return;
      setBusyText('正在逐页导出原生动画 MP4（请稍候）...');
      const res = await backend.importAnimatedPpt(path, project.meta.height, project.meta.fps);
      addAssetsAndSlides(res.slideAssets, true);
      setActiveTab('slides');
      showToast(
        'success',
        `已导入「${res.deckName}」原生动画版，共 ${res.slideAssets.length} 页视频片段`
      );
    } catch (err) {
      showToast('error', `导入动画 PPT 失败：${String(err)}`);
    } finally {
      setBusyText(null);
    }
  };

  // 导入外部视频文件（可插入主轨道或作为画中画覆盖轨）
  const handleImportVideos = async () => {
    try {
      const paths = await pickVideoFiles(true);
      if (paths.length === 0) return;
      setBusyText('正在读取视频素材时长...');
      const assets = await backend.importVideos(paths);
      addAssetsAndSlides(assets, false);
      setActiveTab('slides');
      showToast('success', `已导入 ${assets.length} 个视频素材，悬停卡片可添加到主轨道或画中画覆盖轨`);
    } catch (err) {
      showToast('error', `导入视频失败：${String(err)}`);
    } finally {
      setBusyText(null);
    }
  };

  // 导入多张图片作为幻灯片页面
  const handleImportImages = async () => {
    try {
      const paths = await pickImageFiles(true);
      if (paths.length === 0) return;
      setBusyText('正在导入图片...');
      const assets = await backend.importImages(paths);
      addAssetsAndSlides(assets, true);
      setActiveTab('slides');
      showToast('success', `已导入 ${assets.length} 张图片到主轨道`);
    } catch (err) {
      showToast('error', `导入图片失败：${String(err)}`);
    } finally {
      setBusyText(null);
    }
  };

  // 导入配音或背景音乐
  const handleImportAudio = async (asBgm: boolean) => {
    try {
      const paths = await pickAudioFiles(true);
      if (paths.length === 0) return;
      setBusyText(asBgm ? '正在解析背景音乐...' : '正在分析配音波形...');
      const assets = await backend.importAudio(paths);
      addAudioAssets(assets, asBgm);
      setActiveTab('audio');
      showToast(
        'success',
        asBgm
          ? `已添加 ${assets.length} 段背景音乐`
          : `已导入 ${assets.length} 段语音并完成波形分析`
      );
    } catch (err) {
      showToast('error', `导入音频失败：${String(err)}`);
    } finally {
      setBusyText(null);
    }
  };

  // 导入封面图片
  const handleImportCover = async () => {
    try {
      const paths = await pickImageFiles(false);
      if (paths.length === 0) return;
      setBusyText('正在载入封面图片...');
      const [asset] = await backend.importImages(paths);
      if (asset) {
        setCoverAsset(asset);
        setSelection({ kind: 'cover' });
        setActiveTab('cover');
        showToast('success', '封面图片已设置，可在右侧面板调整片头停留时长');
      }
    } catch (err) {
      showToast('error', `设置封面失败：${String(err)}`);
    } finally {
      setBusyText(null);
    }
  };

  return (
    <aside className="w-[290px] shrink-0 bg-[#14171d] border-r border-[#252a35] flex flex-col min-h-0">
      {/* 顶部 Tab 切换 */}
      <div className="grid grid-cols-3 border-b border-[#252a35] p-1.5 gap-1 bg-[#111318]">
        {[
          { key: 'slides' as const, label: 'PPT/画面', icon: Layers, count: slideAssets.length },
          { key: 'audio' as const, label: '语音/BGM', icon: FileAudio, count: audioAssets.length },
          { key: 'cover' as const, label: '封面图', icon: ImageIcon, count: coverAsset ? 1 : 0 },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`py-1.5 px-1 rounded-md text-[11px] font-medium flex items-center justify-center gap-1 transition ${
                active
                  ? 'bg-[#232836] text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/5'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
              {tab.count > 0 && (
                <span className="text-[10px] px-1 rounded bg-white/10 text-zinc-300">
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 导入操作区 */}
      <div className="p-2.5 border-b border-[#252a35] space-y-2">
        {activeTab === 'slides' && (
          <div className="space-y-1.5">
            <button
              onClick={handleImportPpt}
              disabled={!!busyText}
              className="w-full py-2 px-2 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/40 text-violet-100 text-xs font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
            >
              <Presentation className="w-3.5 h-3.5" />
              <span>导入 PPT（高清静态快剪）</span>
            </button>
            <div className="grid grid-cols-3 gap-1">
              <button
                onClick={handleImportImages}
                disabled={!!busyText}
                className="py-1.5 px-1 rounded-lg bg-[#1c202a] hover:bg-[#242a37] border border-[#2d3342] text-zinc-200 text-[10px] font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
              >
                <ImageIcon className="w-3 h-3" />
                <span>图片/Logo</span>
              </button>
              <button
                onClick={handleImportVideos}
                disabled={!!busyText}
                title="导入外部 MP4/MOV/WebM 视频（可插主轨道或画中画）"
                className="py-1.5 px-1 rounded-lg bg-[#1c202a] hover:bg-[#242a37] border border-[#2d3342] text-zinc-200 text-[10px] font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
              >
                <Video className="w-3 h-3" />
                <span>外部视频</span>
              </button>
              <button
                onClick={onOpenCueStudio}
                disabled={!!busyText}
                title="边听语音边按空格实时驱动 PPT 翻页/动画并记录卡点时长"
                className="py-1.5 px-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-200 text-[10px] font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
              >
                <Radio className="w-3 h-3" />
                <span>听音卡点</span>
              </button>
            </div>
            <button
              onClick={handleImportAnimatedPpt}
              disabled={!!busyText}
              title="调用 PowerPoint COM 逐页保留原生动画导出 MP4 片段，导出时自动定格末帧对齐语音"
              className="w-full py-1.5 px-2 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 text-indigo-200 text-[11px] font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
            >
              <Film className="w-3.5 h-3.5" />
              <span>导入原生动画 PPT（保留动画）</span>
            </button>
          </div>
        )}

        {activeTab === 'audio' && (
          <div className="space-y-1.5">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                onClick={() => handleImportAudio(false)}
                disabled={!!busyText}
                className="py-2 px-2 rounded-lg bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/35 text-teal-200 text-xs font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
              >
                <FileAudio className="w-3.5 h-3.5" />
                <span>导入配音</span>
              </button>
              <button
                onClick={() => handleImportAudio(true)}
                disabled={!!busyText}
                className="py-2 px-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 text-xs font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
              >
                <Music className="w-3.5 h-3.5" />
                <span>添加 BGM</span>
              </button>
            </div>
            <button
              onClick={autoMatchAllVoiceToSlides}
              className="w-full py-1.5 px-2 rounded-lg bg-gradient-to-r from-indigo-500/20 to-teal-500/20 hover:from-indigo-500/30 hover:to-teal-500/30 border border-indigo-400/30 text-[11px] text-zinc-100 font-medium flex items-center justify-center gap-1.5 transition"
              title="按文件名自然顺序将配音与各页 PPT 1 对 1 贴合时长"
            >
              <Wand2 className="w-3.5 h-3.5 text-teal-300" />
              <span>一键对齐语音与 PPT</span>
            </button>
          </div>
        )}

        {activeTab === 'cover' && (
          <button
            onClick={handleImportCover}
            disabled={!!busyText}
            className="w-full py-2 px-2 rounded-lg bg-violet-500/15 hover:bg-violet-500/25 border border-violet-500/35 text-violet-200 text-xs font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
          >
            <ImageIcon className="w-3.5 h-3.5" />
            <span>{coverAsset ? '更换封面图片' : '选择封面图片'}</span>
          </button>
        )}

        {busyText && (
          <div className="flex items-center gap-2 text-[11px] text-violet-300 bg-violet-500/10 rounded-md px-2.5 py-1.5 border border-violet-500/20">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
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
                导入 <span className="text-zinc-300">.pptx / .ppt</span> 自动转高清画面，
                <br />
                或直接导入多张 PNG/JPG 图片。
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {slideAssets.map((asset) => (
                <div
                  key={asset.id}
                  className="group bg-[#1b1f28] border border-[#282e3c] hover:border-violet-500/60 rounded-lg overflow-hidden transition"
                >
                  <div className="relative aspect-video bg-[#0b0d11] overflow-hidden">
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
                      <span className="absolute left-1 top-1 text-[10px] font-medium px-1.5 py-0.5 rounded bg-black/70 text-zinc-100">
                        P{asset.slideIndex}
                      </span>
                    )}
                    {asset.kind === 'video' && (
                      <span className="absolute right-1 top-1 text-[9px] font-medium px-1.5 py-0.5 rounded bg-indigo-600/85 text-white tabular-nums">
                        动画 {((asset.durationMs ?? 0) / 1000).toFixed(1)}s
                      </span>
                    )}
                    <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 flex items-center justify-center gap-1.5 transition">
                      <button
                        onClick={() => appendAssetToMainTrack(asset.id)}
                        title="追加到主轨道"
                        className="p-1.5 rounded-full bg-violet-500 text-white hover:bg-violet-400"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => addOverlayClip(asset.id)}
                        title="添加到覆盖轨（Logo 水印 / 画中画）"
                        className="p-1.5 rounded-full bg-fuchsia-600 text-white hover:bg-fuchsia-500"
                      >
                        <PictureInPicture2 className="w-3.5 h-3.5" />
                      </button>
                      {asset.kind === 'image' && (
                        <button
                          onClick={() => setCoverAsset(asset)}
                          title="设为封面"
                          className="p-1.5 rounded-full bg-zinc-700 text-white hover:bg-zinc-600"
                        >
                          <ImageIcon className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        onClick={() => removeAsset(asset.id)}
                        title="从素材库移除"
                        className="p-1.5 rounded-full bg-rose-500/80 text-white hover:bg-rose-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="px-1.5 py-1 text-[10px] text-zinc-300 truncate">
                    {asset.name}
                  </div>
                </div>
              ))}
            </div>
          ))}

        {activeTab === 'audio' &&
          (audioAssets.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-4 text-zinc-500 gap-2">
              <FileAudio className="w-9 h-9 stroke-[1.3] text-zinc-600" />
              <p className="text-xs leading-relaxed">
                支持导入多段 MP3/WAV/M4A 自动 1 对 1 贴合各页 PPT，也可叠加背景音乐 BGM。
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {audioAssets.map((asset) => (
                <div
                  key={asset.id}
                  className="bg-[#1b1f28] border border-[#282e3c] hover:border-teal-500/50 rounded-lg p-2 space-y-1.5 transition"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-zinc-200 truncate">
                      {asset.name}
                    </span>
                    <span className="text-[10px] text-teal-300 tabular-nums shrink-0">
                      {formatTimecode(asset.durationMs ?? 0)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => appendAudioToTrack(asset.id, 'voice')}
                      className="flex-1 py-1 text-[10px] rounded bg-teal-500/15 hover:bg-teal-500/25 text-teal-200 transition"
                    >
                      + 配音轨
                    </button>
                    <button
                      onClick={() => appendAudioToTrack(asset.id, 'bgm')}
                      className="flex-1 py-1 text-[10px] rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 transition"
                    >
                      + BGM 轨
                    </button>
                    <button
                      onClick={() => removeAsset(asset.id)}
                      className="p-1 rounded text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 transition"
                      title="删除素材"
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
                  alt="封面预览"
                  className="w-full aspect-video object-contain"
                />
                <div className="p-2 bg-[#1b1f28] flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-zinc-100 truncate">
                      {coverAsset.name}
                    </div>
                    <div className="text-[10px] text-zinc-400">
                      片头 {(project.cover.introDurationMs / 1000).toFixed(1)}s
                      {project.cover.embedAsThumbnail ? ' · 嵌入封面元数据' : ''}
                    </div>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      removeCover();
                    }}
                    className="p-1.5 rounded text-zinc-400 hover:text-rose-400 hover:bg-rose-500/10"
                    title="移除封面"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-zinc-400 leading-relaxed">
                点击封面卡片即可在右侧属性面板调节片头停留时长（设为 0 秒时仅作为 MP4 文件缩略图封面）。
              </p>
            </div>
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-center px-4 text-zinc-500 gap-2">
              <ImageIcon className="w-9 h-9 stroke-[1.3] text-zinc-600" />
              <p className="text-xs leading-relaxed">
                设置专属封面图：支持作为片头开场展示 0.5~5 秒，同时自动写入 MP4 封面元数据。
              </p>
            </div>
          ))}
      </div>
    </aside>
  );
}
