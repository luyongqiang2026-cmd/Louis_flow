import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileAudio,
  FileDown,
  FileUp,
  Film,
  Image as ImageIcon,
  Loader2,
  Music,
  Pause,
  PictureInPicture2,
  Play,
  Plus,
  Presentation,
  Radio,
  RefreshCw,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  Type,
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
import { BUILTIN_VISUAL_ASSETS, fetchUrlAsDataUrl, type BuiltinVisualAsset } from '../lib/builtinMedia';
import { useI18n } from '../lib/i18n';
import { formatTimecode } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import type { Asset } from '../types/project';

/**
 * 左侧素材库组件
 * 按“画面”、“素材库（内置贴纸/底图）”、“音频”、“封面”四类管理素材，
 * 支持一键调用 PowerPoint COM 导出高清页面、导入波形音频、PPT 备注 AI 配音、SRT 字幕导入导出与自动 1 对 1 语音对齐。
 *
 * @author luyongqiang
 * @date 2026-12-20
 */

type MediaTab = 'slides' | 'builtin' | 'audio' | 'cover';

interface MediaBinProps {
  onOpenCueStudio: () => void;
  onOpenTtsStudio: () => void;
  onOpenTitleCard: () => void;
  onOpenWidgets: () => void;
}

export function MediaBin({ onOpenCueStudio, onOpenTtsStudio, onOpenTitleCard, onOpenWidgets }: MediaBinProps) {
  const { bi } = useI18n();
  const [activeTab, setActiveTab] = useState<MediaTab>('slides');
  const [busyText, setBusyText] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [builtinVideos, setBuiltinVideos] = useState<Asset[]>([]);
  const [trimTarget, setTrimTarget] = useState<{
    asset: Asset;
    inMs: number;
    outMs: number;
  } | null>(null);
  const [trimPlaying, setTrimPlaying] = useState(false);
  const [trimWavePeaks, setTrimWavePeaks] = useState<number[] | null>(null);
  const trimVideoRef = useRef<HTMLVideoElement | null>(null);
  const trimAudioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    setTrimPlaying(false);
    setTrimWavePeaks(null);
    if (!trimTarget) return;
    const controller = new AbortController();
    const url = toMediaUrl(trimTarget.asset.path);
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    let audioCtx: AudioContext | null = null;
    (async () => {
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) return;
        const buf = await res.arrayBuffer();
        if (controller.signal.aborted) return;
        audioCtx = new Ctor();
        const decoded = await audioCtx.decodeAudioData(buf.slice(0));
        if (controller.signal.aborted) return;
        const ch = decoded.getChannelData(0);
        const bars = 64;
        const block = Math.max(1, Math.floor(ch.length / bars));
        const raw: number[] = [];
        let maxPeak = 0.001;
        for (let i = 0; i < bars; i += 1) {
          let sum = 0;
          const start = i * block;
          const end = Math.min(ch.length, start + block);
          const step = Math.max(1, Math.floor((end - start) / 128));
          let count = 0;
          for (let j = start; j < end; j += step) {
            const v = Math.abs(ch[j]);
            if (v > sum) sum = v;
            count += 1;
          }
          const peak = count > 0 ? sum : 0;
          raw.push(peak);
          if (peak > maxPeak) maxPeak = peak;
        }
        setTrimWavePeaks(raw.map((v) => Math.max(0.08, Math.min(1, v / maxPeak))));
      } catch {
        // 无音轨、跨域受限或无头环境静默回退为纯选区进度条
      } finally {
        audioCtx?.close().catch(() => {});
      }
    })();
    return () => {
      controller.abort();
      audioCtx?.close().catch(() => {});
    };
  }, [trimTarget?.asset.id]);

  const project = useProjectStore((s) => s.project);
  const addAssetsAndSlides = useProjectStore((s) => s.addAssetsAndSlides);
  const addAudioAssets = useProjectStore((s) => s.addAudioAssets);
  const setCoverAsset = useProjectStore((s) => s.setCoverAsset);
  const removeCover = useProjectStore((s) => s.removeCover);
  const removeAsset = useProjectStore((s) => s.removeAsset);
  const replaceAssetInProject = useProjectStore((s) => s.replaceAssetInProject);
  const appendAssetToMainTrack = useProjectStore((s) => s.appendAssetToMainTrack);
  const appendTrimmedAsset = useProjectStore((s) => s.appendTrimmedAsset);
  const addOverlayClip = useProjectStore((s) => s.addOverlayClip);
  const addOverlayAssetWithOptions = useProjectStore((s) => s.addOverlayAssetWithOptions);
  const insertMainAssetAt = useProjectStore((s) => s.insertMainAssetAt);
  const appendAudioToTrack = useProjectStore((s) => s.appendAudioToTrack);

  useEffect(() => {
    if (activeTab === 'builtin') {
      backend.listBuiltinVideos().then(setBuiltinVideos).catch(() => {});
    }
  }, [activeTab]);
  const autoMatchAllVoiceToSlides = useProjectStore((s) => s.autoMatchAllVoiceToSlides);
  const replaceSubtitles = useProjectStore((s) => s.replaceSubtitles);
  const setSelection = useProjectStore((s) => s.setSelection);
  const showToast = useProjectStore((s) => s.showToast);

  const usedAssetIds = useMemo(() => {
    const set = new Set<string>();
    if (project.cover.assetId) set.add(project.cover.assetId);
    project.timeline.mainTrack.forEach((c) => set.add(c.assetId));
    project.timeline.overlayTrack.forEach((c) => set.add(c.assetId));
    project.timeline.voiceTrack.forEach((c) => set.add(c.assetId));
    project.timeline.bgmTrack.forEach((c) => set.add(c.assetId));
    return set;
  }, [project.cover.assetId, project.timeline]);

  const q = searchQuery.trim().toLowerCase();
  const allSlideAssets = project.assets.filter(
    (a) => (a.kind === 'image' || a.kind === 'video') && a.id !== project.cover.assetId
  );
  const slideAssets = allSlideAssets.filter((a) => {
    if (unusedOnly && usedAssetIds.has(a.id)) return false;
    if (q && !a.name.toLowerCase().includes(q)) return false;
    return true;
  });
  const allAudioAssets = project.assets.filter((a) => a.kind === 'audio');
  const audioAssets = allAudioAssets.filter((a) => {
    if (unusedOnly && usedAssetIds.has(a.id)) return false;
    if (q && !a.name.toLowerCase().includes(q)) return false;
    return true;
  });
  const coverAsset = project.assets.find((a) => a.id === project.cover.assetId);

  // 原位热替换单个图片/视频素材（保留时长、转场、局部聚焦、备注和关联配音）
  const handleReplaceAsset = async (oldId: string, kind: 'image' | 'video') => {
    try {
      const paths = kind === 'video' ? await pickVideoFiles(false) : await pickImageFiles(false);
      if (paths.length === 0) return;
      setBusyText(bi('正在替换素材...', 'Replacing asset...'));
      const imported = kind === 'video'
        ? await backend.importVideos(paths)
        : await backend.importImages(paths);
      if (imported[0]) {
        replaceAssetInProject(oldId, imported[0]);
        showToast(
          'success',
          bi(
            `已原位替换为「${imported[0].name}」，时长/转场/聚焦点全部保留`,
            `Replaced in-place with ${imported[0].name}`
          )
        );
      }
    } catch (err) {
      showToast('error', bi(`替换素材失败：${String(err)}`, `Replace failed: ${String(err)}`));
    } finally {
      setBusyText(null);
    }
  };

  // 生成内置离线轻音效 / 片头片尾配乐并添加到素材库
  const handleGenerateSfx = async (
    sfxKind:
      | 'whoosh'
      | 'flip'
      | 'ding'
      | 'pop'
      | 'intro_tech'
      | 'intro_warm'
      | 'intro_cinematic'
      | 'intro_minimal'
      | 'outro_resolve'
      | 'outro_upbeat',
    label: string,
    asBgm = false
  ) => {
    try {
      setBusyText(bi(`正在合成音频「${label}」...`, `Generating ${sfxKind}...`));
      const asset = await backend.generateSfxAsset(sfxKind);
      addAudioAssets([asset], asBgm);
      showToast(
        'success',
        bi(
          `已添加「${label}」到${asBgm ? 'BGM 轨' : '配音轨'}`,
          `Added ${label} to ${asBgm ? 'BGM' : 'Voice'} track`
        )
      );
    } catch (err) {
      showToast('error', bi(`生成音频失败：${String(err)}`, `Audio generation failed: ${String(err)}`));
    } finally {
      setBusyText(null);
    }
  };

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

  // 导入内置视觉素材（16:9 通用底图或 3D 透明贴纸）并按目标轨道插入
  const handleUseBuiltinVisual = async (
    item: BuiltinVisualAsset,
    mode: 'main' | 'overlay' | 'cover'
  ) => {
    try {
      const label = bi(item.nameZh, item.nameEn);
      setBusyText(bi(`正在载入「${label}」...`, `Loading ${label}...`));
      const dataUrl = await fetchUrlAsDataUrl(item.url);
      const asset = await backend.importImageDataUrl(dataUrl, label);
      if (mode === 'overlay') {
        addOverlayAssetWithOptions(asset, {
          label,
          durationMs: 3000,
          x: 0.85,
          y: 0.22,
          scale: 0.16,
          opacity: 1,
          shape: 'rect',
          animation: 'pop',
        });
        showToast(
          'success',
          bi(
            `已将「${label}」贴纸添加到当前时间点覆盖轨（可直接在画面拖拽缩放）`,
            `Added ${label} sticker to Overlay track at playhead`
          )
        );
      } else if (mode === 'cover') {
        setCoverAsset(asset);
        setSelection({ kind: 'cover' });
        showToast('success', bi(`已将「${label}」设为视频封面`, `Set ${label} as cover`));
      } else {
        addAssetsAndSlides([asset], true);
        showToast('success', bi(`已将「${label}」追加到主轨道`, `Appended ${label} to Main track`));
      }
    } catch (err) {
      showToast('error', bi(`载入内置素材失败：${String(err)}`, `Failed to load built-in asset: ${String(err)}`));
    } finally {
      setBusyText(null);
    }
  };

  const handleAddBuiltinVideos = async () => {
    try {
      const paths = await pickVideoFiles(true);
      if (paths.length === 0) return;
      setBusyText(bi('正在收录动态片头/片尾视频...', 'Saving videos to built-in pack...'));
      const updated = await backend.addBuiltinVideos(paths);
      setBuiltinVideos(updated);
      showToast(
        'success',
        bi(
          `已将 ${paths.length} 个视频收录到常驻素材库（所有工程通用）`,
          `Saved ${paths.length} video(s) to persistent Built-in Pack`
        )
      );
    } catch (err) {
      showToast('error', bi(`收录视频失败：${String(err)}`, `Save failed: ${String(err)}`));
    } finally {
      setBusyText(null);
    }
  };

  const builtinStickers = BUILTIN_VISUAL_ASSETS.filter((a) => a.category === 'sticker');
  const builtinBgs = BUILTIN_VISUAL_ASSETS.filter((a) => a.category === 'background');

  return (
    <aside className="w-[280px] shrink-0 bg-[#161618] border-r border-[#252529] flex flex-col min-h-0">
      {/* 顶部 Tab 切换（留足文字宽度，避免截断） */}
      <div className="grid grid-cols-4 border-b border-[#252529] p-1 gap-1 bg-[#131315]">
        {[
          { key: 'slides' as const, label: bi('画面', 'Media'), count: allSlideAssets.length },
          { key: 'builtin' as const, label: bi('素材库', 'Pack'), count: 0 },
          { key: 'audio' as const, label: bi('音频', 'Audio'), count: allAudioAssets.length },
          { key: 'cover' as const, label: bi('封面', 'Cover'), count: coverAsset ? 1 : 0 },
        ].map((tab) => {
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`py-1.5 px-1 rounded-md text-[11px] font-medium flex items-center justify-center gap-1 transition ${
                active
                  ? 'bg-[#25252a] text-zinc-100 shadow-xs'
                  : 'text-zinc-400 hover:text-zinc-100 hover:bg-[#1d1d21]'
              }`}
            >
              <span className="whitespace-nowrap">{tab.label}</span>
              {tab.count > 0 && (
                <span className="text-[9px] px-1 rounded-full bg-white/10 text-zinc-300 tabular-nums">
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 导入操作区 */}
      <div className="p-2.5 border-b border-[#252529] space-y-2">
        {activeTab === 'slides' && (
          <div className="space-y-1.5">
            <button
              onClick={handleImportPpt}
              disabled={!!busyText}
              className="w-full py-1.5 px-2.5 rounded-md bg-zinc-100 hover:bg-white text-[#09090b] text-xs font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
            >
              <Presentation className="w-3.5 h-3.5" />
              <span>{bi('导入 PPT（高清静态）', 'Import PPT Slides')}</span>
            </button>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                onClick={handleImportImages}
                disabled={!!busyText}
                className="py-1.5 px-1 rounded-md bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-zinc-200 text-[11px] font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
              >
                <ImageIcon className="w-3 h-3 text-zinc-400" />
                <span>{bi('图片', 'Images')}</span>
              </button>
              <button
                onClick={handleImportVideos}
                disabled={!!busyText}
                title={bi('导入外部 MP4/MOV/WebM 视频（可插主轨道或画中画）', 'Import external video (Main or PiP Overlay)')}
                className="py-1.5 px-1 rounded-md bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-zinc-200 text-[11px] font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
              >
                <Video className="w-3 h-3 text-zinc-400" />
                <span>{bi('视频', 'Videos')}</span>
              </button>
              <button
                onClick={onOpenCueStudio}
                disabled={!!busyText}
                title={bi('边听语音边按空格实时驱动 PPT 翻页/动画并记录卡点时长', 'Live Cue Studio: tap Space while listening to sync slides')}
                className="py-1.5 px-1 rounded-md bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-zinc-200 text-[11px] font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
              >
                <Radio className="w-3 h-3 text-zinc-400" />
                <span>{bi('卡点', 'Cue')}</span>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                onClick={handleImportAnimatedPpt}
                disabled={!!busyText}
                title={bi('调用 PowerPoint COM 逐页保留原生动画导出 MP4 片段，导出时自动定格末帧对齐语音', 'Export each animated PPT slide as MP4 with auto freeze-frame sync')}
                className="py-1.5 px-1.5 rounded-md bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-zinc-200 text-[11px] font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
              >
                <Film className="w-3 h-3 text-zinc-400 shrink-0" />
                <span className="truncate">{bi('动画 PPT', 'Anim PPT')}</span>
              </button>
              <button
                onClick={onOpenTitleCard}
                disabled={!!busyText}
                title={bi('一键生成高清章节过场卡 / 标题页并插入素材库或主轨道', 'Generate a HD chapter title card')}
                className="py-1.5 px-1.5 rounded-md bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-zinc-200 text-[11px] font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
              >
                <Type className="w-3 h-3 text-indigo-400 shrink-0" />
                <span className="truncate">{bi('章节过场卡', 'Title Card')}</span>
              </button>
            </div>
            <button
              onClick={onOpenWidgets}
              disabled={!!busyText}
              title={bi('一键生成片头开场、个人信息弹出条、关注/订阅/三连弹窗、片尾引导卡', 'Open Creator Widgets: Intro, Lower-Third, Follow/Subscribe Pop-up, Outro')}
              className="w-full py-1.5 px-2 rounded-md bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-zinc-200 text-[11px] font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="truncate">{bi('片头 · 关注弹窗 · 片尾组件', 'Intro · Pop-ups · Outro')}</span>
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
            {/* 内置离线轻音效包 */}
            <div className="pt-1 space-y-1.5">
              <div className="text-[10px] text-zinc-500 flex items-center gap-1">
                <Sparkles className="w-2.5 h-2.5 text-amber-400" />
                <span>{bi('内置离线轻音效 (一键生成)', 'Built-in Offline SFX')}</span>
              </div>
              <div className="grid grid-cols-4 gap-1">
                {([
                  { k: 'whoosh', zh: '轻风', en: 'Whoosh' },
                  { k: 'flip', zh: '翻页', en: 'Flip' },
                  { k: 'ding', zh: '提示', en: 'Ding' },
                  { k: 'pop', zh: '气泡', en: 'Pop' },
                ] as const).map((sfx) => (
                  <button
                    key={sfx.k}
                    disabled={!!busyText}
                    onClick={() => handleGenerateSfx(sfx.k, bi(sfx.zh, sfx.en), false)}
                    className="py-1 rounded bg-[#1c1c21] hover:bg-[#282830] border border-[#2c2c34] text-[10px] text-zinc-300 hover:text-white transition disabled:opacity-50"
                  >
                    {bi(sfx.zh, sfx.en)}
                  </button>
                ))}
              </div>
              <div className="text-[10px] text-zinc-500 flex items-center gap-1 pt-0.5">
                <Music className="w-2.5 h-2.5 text-amber-400" />
                <span>{bi('内置片头 / 片尾配乐 (无版权)', 'Built-in Intro / Outro Stingers')}</span>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {([
                  { k: 'intro_tech', zh: '科技开场', en: 'Tech In' },
                  { k: 'intro_warm', zh: '温暖开场', en: 'Warm In' },
                  { k: 'intro_cinematic', zh: '震撼片头', en: 'Cine In' },
                  { k: 'intro_minimal', zh: '极简铃音', en: 'Mini In' },
                  { k: 'outro_resolve', zh: '舒缓片尾', en: 'Soft Out' },
                  { k: 'outro_upbeat', zh: '轻快片尾', en: 'Upbeat Out' },
                ] as const).map((stinger) => (
                  <button
                    key={stinger.k}
                    disabled={!!busyText}
                    onClick={() => handleGenerateSfx(stinger.k, bi(stinger.zh, stinger.en), true)}
                    className="py-1 rounded bg-[#1c1c21] hover:bg-[#282830] border border-[#2c2c34] text-[10px] text-amber-200/90 hover:text-amber-100 transition disabled:opacity-50"
                  >
                    {bi(stinger.zh, stinger.en)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'builtin' && (
          <div className="space-y-1">
            <div className="text-[11px] font-medium text-zinc-200 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              <span>{bi('内置离线视觉素材包', 'Built-in Visual Assets')}</span>
            </div>
            <p className="text-[10px] text-zinc-400 leading-relaxed">
              {bi(
                '点击 3D 透明贴纸直接弹出到当前播放头覆盖轨；底图可一键追加主轨或设为封面。',
                'Click a 3D sticker to pop it onto the Overlay track at the playhead; backdrops can be added to Main or Cover.'
              )}
            </p>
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

      {/* 搜索与未入轨筛选条 */}
      {(activeTab === 'slides' && allSlideAssets.length > 0) ||
      (activeTab === 'audio' && allAudioAssets.length > 0) ? (
        <div className="px-2.5 py-1.5 border-b border-[#222226] bg-[#141417] flex items-center gap-1.5">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3 h-3 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={bi('搜索素材名...', 'Search media...')}
              className="w-full bg-[#1a1a1e] border border-[#2a2a30] focus:border-zinc-500 rounded pl-6 pr-2 py-0.5 text-[10px] text-zinc-200 outline-none"
            />
          </div>
          <button
            onClick={() => setUnusedOnly((v) => !v)}
            className={`px-1.5 py-0.5 rounded text-[10px] border shrink-0 transition ${
              unusedOnly
                ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                : 'bg-[#1a1a1e] border-[#2a2a30] text-zinc-400 hover:text-zinc-200'
            }`}
            title={bi('仅显示尚未放入时间轴的素材', 'Show unused assets only')}
          >
            {bi('未入轨', 'Unused')}
          </button>
        </div>
      ) : null}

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
                      {asset.kind === 'video' && (
                        <button
                          onClick={() => {
                            const dur = Math.max(500, asset.durationMs ?? 5000);
                            setTrimTarget({ asset, inMs: 0, outMs: dur });
                          }}
                          title={bi('先选段再插入主轨道', 'Trim range before inserting')}
                          className="p-1.5 rounded bg-[#27272c] text-zinc-100 hover:bg-indigo-600 hover:text-white border border-white/10"
                        >
                          <Scissors className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        onClick={() =>
                          handleReplaceAsset(asset.id, asset.kind === 'video' ? 'video' : 'image')
                        }
                        title={bi('原位替换素材（保留时长/转场/聚焦/备注）', 'Replace asset in-place (keep timing & effects)')}
                        className="p-1.5 rounded bg-[#27272c] text-zinc-100 hover:bg-indigo-600 hover:text-white border border-white/10"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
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

        {activeTab === 'builtin' && (
          <div className="space-y-3">
            {/* 动态片头 / 片尾 MP4 视频素材 */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-medium text-zinc-400 flex items-center justify-between">
                <span>{bi('动态片头 / 片尾视频 (MP4)', 'Motion Intro / Outro Videos')}</span>
                <button
                  disabled={!!busyText}
                  onClick={handleAddBuiltinVideos}
                  className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 transition disabled:opacity-50"
                >
                  {bi('+ 收录 MP4', '+ Add MP4')}
                </button>
              </div>
              {builtinVideos.length === 0 ? (
                <button
                  disabled={!!busyText}
                  onClick={handleAddBuiltinVideos}
                  className="w-full py-2.5 px-2 rounded border border-dashed border-[#34343c] hover:border-amber-400/50 bg-[#1a1a1f] text-[10px] text-zinc-400 hover:text-zinc-200 transition text-center leading-relaxed"
                >
                  {bi(
                    '点击收录下载好的片头/片尾 MP4，或直接放进 public/builtin_media/videos/ 目录，即可永久一键插开头/插结尾',
                    'Click to add downloaded Intro/Outro MP4s (or drop into public/builtin_media/videos/) for 1-click reuse'
                  )}
                </button>
              ) : (
                <div className="space-y-2">
                  {builtinVideos.map((vid) => (
                    <div
                      key={vid.path}
                      className="group bg-[#1c1c1f] border border-[#28282d] hover:border-amber-400/60 rounded overflow-hidden transition"
                    >
                      <div data-keep-dark className="relative aspect-video bg-[#09090b] overflow-hidden">
                        <video
                          src={`${toMediaUrl(vid.path)}#t=0.5`}
                          muted
                          preload="metadata"
                          className="w-full h-full object-cover"
                        />
                        {vid.durationMs && (
                          <span className="absolute right-1 top-1 text-[9px] px-1 py-0.5 rounded bg-black/75 text-zinc-200 tabular-nums">
                            {(vid.durationMs / 1000).toFixed(1)}s
                          </span>
                        )}
                        <div className="absolute inset-0 bg-black/65 opacity-0 group-hover:opacity-100 flex items-center justify-center gap-1.5 transition">
                          <button
                            onClick={() => {
                              insertMainAssetAt(vid, 'start', vid.durationMs ?? 5000, {
                                type: 'fade',
                                durationMs: 500,
                              });
                              showToast('success', bi(`已将「${vid.name}」插到视频开头`, `Inserted ${vid.name} at start`));
                            }}
                            className="px-2 py-1 rounded bg-amber-400 hover:bg-amber-300 text-[#09090b] text-[10px] font-semibold"
                          >
                            {bi('插开头', 'Intro')}
                          </button>
                          <button
                            onClick={() => {
                              insertMainAssetAt(vid, 'end', vid.durationMs ?? 5000);
                              showToast('success', bi(`已将「${vid.name}」插到视频结尾`, `Inserted ${vid.name} at end`));
                            }}
                            className="px-2 py-1 rounded bg-zinc-100 hover:bg-white text-[#09090b] text-[10px] font-semibold"
                          >
                            {bi('插结尾', 'Outro')}
                          </button>
                          <button
                            onClick={() => {
                              const dur = Math.max(500, vid.durationMs ?? 5000);
                              setTrimTarget({ asset: vid, inMs: 0, outMs: dur });
                            }}
                            title={bi('先选段再插入主轨道', 'Trim range before inserting')}
                            className="p-1 rounded bg-[#27272c] hover:bg-indigo-600 text-zinc-100 border border-white/10"
                          >
                            <Scissors className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                      <div className="px-2 py-1 text-[10px] text-zinc-300 truncate">{vid.name}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 3D 玻璃拟态透明贴纸 */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-medium text-zinc-400 flex items-center justify-between">
                <span>{bi('3D 玻璃拟态透明贴纸 (点击加覆盖轨)', '3D Glass Stickers (Click to Overlay)')}</span>
                <span className="text-zinc-500 tabular-nums">{builtinStickers.length}</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {builtinStickers.map((item) => (
                  <button
                    key={item.id}
                    disabled={!!busyText}
                    onClick={() => handleUseBuiltinVisual(item, 'overlay')}
                    className="group text-left bg-[#1c1c1f] border border-[#28282d] hover:border-amber-400/60 rounded overflow-hidden transition disabled:opacity-50"
                    title={bi(`${item.nameZh}：点击弹出到当前播放头覆盖轨`, `${item.nameEn}: click to add to Overlay track`)}
                  >
                    <div
                      data-keep-dark
                      className="relative aspect-square bg-[#121216] p-2 flex items-center justify-center overflow-hidden"
                      style={{
                        backgroundImage:
                          'radial-gradient(circle at 1px 1px, rgba(255,255,255,0.08) 1px, transparent 0)',
                        backgroundSize: '10px 10px',
                      }}
                    >
                      <img
                        src={item.url}
                        alt={bi(item.nameZh, item.nameEn)}
                        className="w-full h-full object-contain group-hover:scale-105 transition-transform"
                        draggable={false}
                      />
                      <span className="absolute right-1 bottom-1 text-[9px] px-1.5 py-0.5 rounded bg-amber-500/90 text-[#09090b] font-semibold opacity-0 group-hover:opacity-100 transition">
                        {bi('+ 贴纸', '+ Add')}
                      </span>
                    </div>
                    <div className="px-1.5 py-1 text-[10px] text-zinc-300 truncate">
                      {bi(item.nameZh, item.nameEn)}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* 16:9 片头 / 片尾通用背景 */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-medium text-zinc-400 flex items-center justify-between">
                <span>{bi('16:9 片头 / 片尾通用底图', '16:9 Intro / Outro Backdrops')}</span>
                <span className="text-zinc-500 tabular-nums">{builtinBgs.length}</span>
              </div>
              <div className="space-y-2">
                {builtinBgs.map((item) => (
                  <div
                    key={item.id}
                    className="group bg-[#1c1c1f] border border-[#28282d] hover:border-zinc-500 rounded overflow-hidden transition"
                  >
                    <div data-keep-dark className="relative aspect-video bg-[#09090b] overflow-hidden">
                      <img
                        src={item.url}
                        alt={bi(item.nameZh, item.nameEn)}
                        className="w-full h-full object-cover"
                        draggable={false}
                      />
                      <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 flex items-center justify-center gap-1.5 transition">
                        <button
                          disabled={!!busyText}
                          onClick={() => handleUseBuiltinVisual(item, 'main')}
                          className="px-2 py-1 rounded bg-zinc-100 hover:bg-white text-[#09090b] text-[10px] font-semibold flex items-center gap-1"
                        >
                          <Plus className="w-3 h-3" />
                          <span>{bi('主轨', 'Main')}</span>
                        </button>
                        <button
                          disabled={!!busyText}
                          onClick={() => handleUseBuiltinVisual(item, 'cover')}
                          className="px-2 py-1 rounded bg-[#27272c] hover:bg-[#35353c] text-zinc-100 border border-white/15 text-[10px] font-medium"
                        >
                          {bi('设封面', 'Cover')}
                        </button>
                      </div>
                    </div>
                    <div className="px-2 py-1 flex items-center justify-between gap-1">
                      <span className="text-[10px] text-zinc-200 font-medium truncate">
                        {bi(item.nameZh, item.nameEn)}
                      </span>
                      <span className="text-[9px] text-zinc-500 truncate">
                        {bi(item.descZh, item.descEn)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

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
                      onClick={() => {
                        const dur = Math.max(500, asset.durationMs ?? 5000);
                        setTrimTarget({ asset, inMs: 0, outMs: dur });
                      }}
                      className="p-1 rounded text-zinc-400 hover:text-indigo-300 hover:bg-indigo-500/15 transition"
                      title={bi('先选段再插入时间轴', 'Trim range before inserting')}
                    >
                      <Scissors className="w-3 h-3" />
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

      {trimTarget && (() => {
        const total = Math.max(500, trimTarget.asset.durationMs ?? 5000);
        const selDur = Math.max(200, trimTarget.outMs - trimTarget.inMs);
        const isVideo = trimTarget.asset.kind === 'video';
        const mediaSrc = toMediaUrl(trimTarget.asset.path);
        const inPct = Math.max(0, Math.min(100, (trimTarget.inMs / total) * 100));
        const outPct = Math.max(inPct, Math.min(100, (trimTarget.outMs / total) * 100));
        const getMediaEl = () => (isVideo ? trimVideoRef.current : trimAudioRef.current);
        const seekToMs = (ms: number) => {
          const el = getMediaEl();
          if (el && Number.isFinite(ms)) {
            const target = Math.max(0, ms / 1000);
            try {
              el.currentTime = target;
            } catch {
              // metadata 未就绪时忽略
            }
          }
        };
        const handleTogglePlay = () => {
          const el = getMediaEl();
          if (!el) return;
          if (!el.paused) {
            el.pause();
            return;
          }
          const curMs = el.currentTime * 1000;
          if (curMs < trimTarget.inMs || curMs >= trimTarget.outMs - 100) {
            seekToMs(trimTarget.inMs);
          }
          el.play().catch(() => {
            setTrimPlaying(false);
          });
        };
        const handleTimeUpdate = (el: HTMLMediaElement) => {
          if (trimPlaying && el.currentTime * 1000 >= trimTarget.outMs) {
            el.pause();
            seekToMs(trimTarget.inMs);
          }
        };
        return (
          <div
            onClick={() => setTrimTarget(null)}
            className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md bg-[#18181b] border border-[#2e2e34] rounded-xl shadow-2xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Scissors className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span className="text-xs font-semibold text-zinc-100 truncate">
                    {trimTarget.asset.name}
                  </span>
                </div>
                <span className="text-[10px] text-zinc-400 tabular-nums shrink-0">
                  {formatTimecode(selDur)}
                </span>
              </div>

              {isVideo ? (
                <video
                  ref={trimVideoRef}
                  src={mediaSrc}
                  preload="metadata"
                  playsInline
                  onLoadedMetadata={() => seekToMs(trimTarget.inMs)}
                  onTimeUpdate={(e) => handleTimeUpdate(e.currentTarget)}
                  onPlay={() => setTrimPlaying(true)}
                  onPause={() => setTrimPlaying(false)}
                  onEnded={() => setTrimPlaying(false)}
                  onClick={handleTogglePlay}
                  className="w-full max-h-48 rounded-lg bg-black object-contain border border-[#2a2a33] cursor-pointer"
                />
              ) : (
                <audio
                  ref={trimAudioRef}
                  src={mediaSrc}
                  preload="metadata"
                  controls
                  onLoadedMetadata={() => seekToMs(trimTarget.inMs)}
                  onTimeUpdate={(e) => handleTimeUpdate(e.currentTarget)}
                  onPlay={() => setTrimPlaying(true)}
                  onPause={() => setTrimPlaying(false)}
                  onEnded={() => setTrimPlaying(false)}
                  className="w-full h-9"
                />
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleTogglePlay}
                  className="px-2.5 py-1 rounded-md bg-[#232329] hover:bg-[#2d2d35] border border-[#32323b] text-[10px] text-zinc-200 flex items-center gap-1 shrink-0 transition"
                >
                  {trimPlaying ? (
                    <Pause className="w-3 h-3 text-indigo-400" />
                  ) : (
                    <Play className="w-3 h-3 text-indigo-400" />
                  )}
                  <span>{trimPlaying ? bi('暂停', 'Pause') : bi('试播选区', 'Play Range')}</span>
                </button>
                {trimWavePeaks ? (
                  <div className="relative flex-1 h-7 rounded bg-[#1f1f25] border border-[#2c2c34] px-1 flex items-center gap-[1.5px] overflow-hidden">
                    <div
                      className="absolute top-0 bottom-0 bg-indigo-500/20 border-x border-indigo-400/70 pointer-events-none"
                      style={{ left: `${inPct}%`, width: `${Math.max(1, outPct - inPct)}%` }}
                    />
                    {trimWavePeaks.map((amp, i) => {
                      const pct = ((i + 0.5) / trimWavePeaks.length) * 100;
                      const inside = pct >= inPct && pct <= outPct;
                      return (
                        <span
                          key={i}
                          className={`flex-1 rounded-full ${inside ? 'bg-indigo-400/90' : 'bg-zinc-600/55'}`}
                          style={{ height: `${Math.round(amp * 82)}%` }}
                        />
                      );
                    })}
                  </div>
                ) : (
                  <div className="relative flex-1 h-2 rounded-full bg-[#232329] overflow-hidden">
                    <div
                      className="absolute top-0 bottom-0 bg-indigo-500/75 rounded-full"
                      style={{ left: `${inPct}%`, width: `${Math.max(1, outPct - inPct)}%` }}
                    />
                  </div>
                )}
                <span className="text-[10px] text-zinc-500 tabular-nums shrink-0">
                  {formatTimecode(total)}
                </span>
              </div>

              <label className="block space-y-1">
                <div className="flex justify-between text-[10px] text-zinc-400">
                  <span>{bi('入点 (In)', 'Trim In')}</span>
                  <span className="tabular-nums">{formatTimecode(trimTarget.inMs)}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, total - 200)}
                  step={100}
                  value={trimTarget.inMs}
                  onChange={(e) => {
                    const nextIn = Number(e.target.value);
                    setTrimTarget((prev) =>
                      prev ? { ...prev, inMs: nextIn, outMs: Math.max(nextIn + 200, prev.outMs) } : null
                    );
                    seekToMs(nextIn);
                  }}
                  className="w-full accent-indigo-400"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[10px] text-zinc-400">
                  <span>{bi('出点 (Out)', 'Trim Out')}</span>
                  <span className="tabular-nums">{formatTimecode(trimTarget.outMs)}</span>
                </div>
                <input
                  type="range"
                  min={200}
                  max={total}
                  step={100}
                  value={trimTarget.outMs}
                  onChange={(e) => {
                    const nextOut = Number(e.target.value);
                    setTrimTarget((prev) =>
                      prev ? { ...prev, outMs: nextOut, inMs: Math.min(prev.inMs, nextOut - 200) } : null
                    );
                    seekToMs(nextOut);
                  }}
                  className="w-full accent-indigo-400"
                />
              </label>

              <div className="flex items-center gap-2 pt-1">
                <button
                  onClick={() => setTrimTarget(null)}
                  className="px-3 py-1.5 rounded-md bg-[#232329] hover:bg-[#2d2d35] text-[11px] text-zinc-300"
                >
                  {bi('取消', 'Cancel')}
                </button>
                {isVideo ? (
                  <button
                    onClick={() => {
                      appendTrimmedAsset(trimTarget.asset.id, trimTarget.inMs, trimTarget.outMs, 'main', trimTarget.asset);
                      showToast('success', bi('已插入选中视频片段', 'Inserted trimmed video clip'));
                      setTrimTarget(null);
                    }}
                    className="flex-1 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-400 text-[11px] font-medium text-white"
                  >
                    {bi('插入主轨道', 'Insert to Main')}
                  </button>
                ) : (
                  <>
                    <button
                      onClick={() => {
                        appendTrimmedAsset(trimTarget.asset.id, trimTarget.inMs, trimTarget.outMs, 'voice');
                        showToast('success', bi('已插入选中配音片段', 'Inserted trimmed voice clip'));
                        setTrimTarget(null);
                      }}
                      className="flex-1 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-400 text-[11px] font-medium text-white"
                    >
                      {bi('+ 配音轨', '+ Voice')}
                    </button>
                    <button
                      onClick={() => {
                        appendTrimmedAsset(trimTarget.asset.id, trimTarget.inMs, trimTarget.outMs, 'bgm');
                        showToast('success', bi('已插入选中 BGM 片段', 'Inserted trimmed BGM clip'));
                        setTrimTarget(null);
                      }}
                      className="flex-1 py-1.5 rounded-md bg-[#2a2a33] hover:bg-[#353540] text-[11px] text-zinc-100"
                    >
                      {bi('+ BGM', '+ BGM')}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </aside>
  );
}
