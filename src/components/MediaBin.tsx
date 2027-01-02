import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  AudioLines,
  ChevronDown,
  Code2,
  EyeOff,
  FileAudio,
  FileDown,
  FileUp,
  Film,
  Focus,
  FolderHeart,
  FolderOpen,
  Highlighter,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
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
  Square,
  Trash2,
  Type,
  Video,
  Volume2,
  Wand2,
} from 'lucide-react';

import {
  backend,
  isTauriRuntime,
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
import type { Asset } from '../types/project';

/**
 * 左侧一级竖向图标导航栏 + 二级素材/工具面板（Camtasia 2026 / 剪映 / DogSC 风格）
 * - 素材：精简工程素材管理（+ 导入媒体下拉、全部/视频/图片/PPT 筛选、Camtasia 风格拖放区与缩略图网格）
 * - 音频：配音 / BGM 导入、TTS 备注配音、1对1 对齐 PPT、SRT 导入/导出
 * - 标注：聚光灯 / 荧光笔 / 打码 / 红框 / 箭头 / 文本标签快捷卡片
 * - 包装：HTML 动效卡片、透明弹出组件、章节过场卡、独立封面工坊
 * - AI 工具：脚本一键成片、智能 B-Roll、高光切片、卡点工坊
 * - 个人库：绑定本机 <app_data_dir>/library/ 文件夹，跨工程复用常用 Logo / 片头 / BGM
 *
 * @author luyongqiang
 * @date 2027-01-02
 */

type RailTab = 'media' | 'audio' | 'annotate' | 'widgets' | 'ai' | 'library';
type MediaFilter = 'all' | 'video' | 'image' | 'ppt';

interface MediaBinProps {
  onOpenCueStudio: () => void;
  onOpenTtsStudio: () => void;
  onOpenTitleCard: () => void;
  onOpenHtmlMotion: () => void;
  onEditHtmlAsset?: (asset: Asset) => void;
  onOpenWidgets: () => void;
  onOpenCoverStudio?: () => void;
  onOpenAutoVideoWizard?: () => void;
  onOpenAutoBroll?: () => void;
  onOpenAutoHighlights?: () => void;
}

export function MediaBin({
  onOpenCueStudio,
  onOpenTtsStudio,
  onOpenTitleCard,
  onOpenHtmlMotion,
  onEditHtmlAsset,
  onOpenWidgets,
  onOpenCoverStudio,
  onOpenAutoVideoWizard,
  onOpenAutoBroll,
  onOpenAutoHighlights,
}: MediaBinProps) {
  const { bi } = useI18n();
  const [activeTab, setActiveTab] = useState<RailTab>('media');
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>('all');
  const [showSearch, setShowSearch] = useState(false);
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [libAddMenuOpen, setLibAddMenuOpen] = useState(false);
  const [busyText, setBusyText] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [libraryDir, setLibraryDir] = useState('');
  const [libraryAssets, setLibraryAssets] = useState<Asset[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [trimTarget, setTrimTarget] = useState<{
    asset: Asset;
    inMs: number;
    outMs: number;
  } | null>(null);
  const [trimPlaying, setTrimPlaying] = useState(false);
  const [trimWavePeaks, setTrimWavePeaks] = useState<number[] | null>(null);
  const trimVideoRef = useRef<HTMLVideoElement | null>(null);
  const trimAudioRef = useRef<HTMLAudioElement | null>(null);
  const importMenuRef = useRef<HTMLDivElement | null>(null);
  const libAddMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!importMenuOpen && !libAddMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (importMenuRef.current && !importMenuRef.current.contains(e.target as Node)) {
        setImportMenuOpen(false);
      }
      if (libAddMenuRef.current && !libAddMenuRef.current.contains(e.target as Node)) {
        setLibAddMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setImportMenuOpen(false);
        setLibAddMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [importMenuOpen, libAddMenuOpen]);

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
  const removeAsset = useProjectStore((s) => s.removeAsset);
  const replaceAssetInProject = useProjectStore((s) => s.replaceAssetInProject);
  const appendAssetToMainTrack = useProjectStore((s) => s.appendAssetToMainTrack);
  const appendTrimmedAsset = useProjectStore((s) => s.appendTrimmedAsset);
  const addOverlayClip = useProjectStore((s) => s.addOverlayClip);
  const appendAudioToTrack = useProjectStore((s) => s.appendAudioToTrack);
  const addAnnotationClip = useProjectStore((s) => s.addAnnotationClip);
  const autoMatchAllVoiceToSlides = useProjectStore((s) => s.autoMatchAllVoiceToSlides);
  const replaceSubtitles = useProjectStore((s) => s.replaceSubtitles);
  const showToast = useProjectStore((s) => s.showToast);

  const usedAssetIds = useMemo(() => {
    const set = new Set<string>();
    project.timeline.mainTrack.forEach((c) => set.add(c.assetId));
    project.timeline.overlayTrack.forEach((c) => set.add(c.assetId));
    project.timeline.voiceTrack.forEach((c) => set.add(c.assetId));
    project.timeline.bgmTrack.forEach((c) => set.add(c.assetId));
    return set;
  }, [project.timeline]);

  const q = searchQuery.trim().toLowerCase();
  const allSlideAssets = project.assets.filter(
    (a) => a.kind === 'image' || a.kind === 'video'
  );
  const slideAssets = allSlideAssets.filter((a) => {
    if (mediaFilter === 'video' && a.kind !== 'video') return false;
    if (mediaFilter === 'image' && (a.kind !== 'image' || !!a.slideIndex)) return false;
    if (mediaFilter === 'ppt' && !a.slideIndex) return false;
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

  // 加载本机个人素材库目录（LouisFlow/library）
  const refreshPersonalLibrary = async () => {
    if (!isTauriRuntime()) return;
    setLibraryLoading(true);
    try {
      const [dir, items] = await Promise.all([
        backend.getPersonalLibraryDir(),
        backend.listPersonalLibrary(),
      ]);
      setLibraryDir(dir);
      setLibraryAssets(items);
    } catch (err) {
      showToast('error', bi(`读取个人素材库失败：${String(err)}`, `Failed to load library: ${String(err)}`));
    } finally {
      setLibraryLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'library') {
      void refreshPersonalLibrary();
    }
  }, [activeTab]);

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

  // 导入 PPT / PPTX / PDF
  const handleImportPpt = async () => {
    setImportMenuOpen(false);
    try {
      const path = await pickPresentationFile();
      if (!path) return;
      setBusyText(bi('正在调用引擎导出高清幻灯片...', 'Exporting HD slides...'));
      const res = await backend.importPpt(path, project.meta.width, project.meta.height);
      addAssetsAndSlides(res.slideAssets, true);
      setActiveTab('media');
      setMediaFilter('all');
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
    setImportMenuOpen(false);
    try {
      const path = await pickPresentationFile();
      if (!path) return;
      setBusyText(bi('正在逐页导出原生动画 MP4（请稍候）...', 'Exporting animated slides to MP4...'));
      const res = await backend.importAnimatedPpt(path, project.meta.height, project.meta.fps);
      addAssetsAndSlides(res.slideAssets, true);
      setActiveTab('media');
      setMediaFilter('all');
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
    setImportMenuOpen(false);
    try {
      const paths = await pickVideoFiles(true);
      if (paths.length === 0) return;
      setBusyText(bi('正在读取视频素材时长...', 'Analyzing video files...'));
      const assets = await backend.importVideos(paths);
      addAssetsAndSlides(assets, false);
      setActiveTab('media');
      setMediaFilter('all');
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
    setImportMenuOpen(false);
    try {
      const paths = await pickImageFiles(true);
      if (paths.length === 0) return;
      setBusyText(bi('正在导入图片...', 'Importing images...'));
      const assets = await backend.importImages(paths);
      addAssetsAndSlides(assets, true);
      setActiveTab('media');
      setMediaFilter('all');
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

  // 存入个人素材库（复制文件到 LouisFlow/library/）
  const handleAddToLibrary = async (kind: 'image' | 'video' | 'audio') => {
    setLibAddMenuOpen(false);
    if (!isTauriRuntime()) return;
    try {
      const paths =
        kind === 'image'
          ? await pickImageFiles(true)
          : kind === 'video'
          ? await pickVideoFiles(true)
          : await pickAudioFiles(true);
      if (paths.length === 0) return;
      setBusyText(bi('正在存入个人素材库...', 'Adding to personal library...'));
      const refreshed = await backend.addToPersonalLibrary(paths);
      setLibraryAssets(refreshed);
      showToast(
        'success',
        bi(`已存入 ${paths.length} 个常用素材`, `Saved ${paths.length} item(s) to Library`)
      );
    } catch (err) {
      showToast('error', bi(`存入个人素材库失败：${String(err)}`, `Save to library failed: ${String(err)}`));
    } finally {
      setBusyText(null);
    }
  };

  // 将个人库素材导入到当前工程并放到指定轨道
  const handleUseLibraryAsset = (asset: Asset, target: 'main' | 'overlay' | 'voice' | 'bgm') => {
    const existing = useProjectStore
      .getState()
      .project.assets.find((a) => a.path === asset.path);
    const useId = existing ? existing.id : asset.id;
    if (!existing) {
      if (asset.kind === 'audio') {
        addAudioAssets([asset], false);
      } else {
        addAssetsAndSlides([asset], false);
      }
    }
    if (target === 'main') appendAssetToMainTrack(useId);
    else if (target === 'overlay') addOverlayClip(useId);
    else if (target === 'voice') appendAudioToTrack(useId, 'voice');
    else appendAudioToTrack(useId, 'bgm');
    showToast(
      'success',
      bi(`已加入时间轴：${asset.name}`, `Added to timeline: ${asset.name}`)
    );
  };

  const mainRailItems: Array<{ key: RailTab; label: string; icon: typeof LayoutGrid; badge?: number }> = [
    { key: 'media', label: bi('素材', 'Media'), icon: LayoutGrid, badge: allSlideAssets.length },
    { key: 'audio', label: bi('音频', 'Audio'), icon: AudioLines, badge: allAudioAssets.length },
    { key: 'annotate', label: bi('标注', 'Marks'), icon: Highlighter },
    { key: 'widgets', label: bi('包装', 'Style'), icon: Layers },
    { key: 'ai', label: bi('AI 工具', 'AI'), icon: Sparkles },
  ];

  const headerMeta: Record<RailTab, { title: string; count?: number }> = {
    media: { title: bi('工程素材', 'Project Media'), count: allSlideAssets.length },
    audio: { title: bi('音频素材', 'Audio Tracks'), count: allAudioAssets.length },
    annotate: { title: bi('画面标注', 'Annotations') },
    widgets: { title: bi('包装与视觉', 'Motion & Style') },
    ai: { title: bi('AI 智能工具', 'AI Studio') },
    library: { title: bi('个人素材库', 'Personal Library'), count: libraryAssets.length },
  };

  const currentHeader = headerMeta[activeTab];

  return (
    <aside className="w-[308px] shrink-0 bg-[#161618] border-r border-[#252529] flex flex-row min-h-0">
      {/* 左侧一级竖向图标导航栏（Camtasia 2026 / 剪映 / DogSC 风格） */}
      <nav
        aria-label={bi('素材与工具导航', 'Media and tools navigation')}
        className="w-[58px] shrink-0 bg-[#131315] border-r border-[#252529] flex flex-col items-center py-2 px-1 gap-1 select-none"
      >
        {mainRailItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setActiveTab(item.key)}
              title={item.label}
              className={`relative w-full py-2 rounded-xl flex flex-col items-center justify-center gap-1 transition ${
                active
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                  : 'text-zinc-400 hover:text-zinc-100 hover:bg-[#222226]'
              }`}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full bg-[var(--accent)]"
                />
              )}
              <div className="relative">
                <Icon className="w-4 h-4 stroke-[1.8]" />
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 min-w-[14px] h-[14px] px-1 rounded-full bg-[var(--accent)] text-white text-[9px] font-semibold flex items-center justify-center tabular-nums">
                    {item.badge > 99 ? '99' : item.badge}
                  </span>
                )}
              </div>
              <span className="text-[10px] leading-none whitespace-nowrap">{item.label}</span>
            </button>
          );
        })}

        <div className="mt-auto w-8 h-px bg-[var(--border-subtle)] my-1.5" />

        <button
          type="button"
          onClick={() => setActiveTab('library')}
          title={bi('个人常用素材库（跨工程复用）', 'Personal reusable library folder')}
          className={`relative w-full py-2 rounded-xl flex flex-col items-center justify-center gap-1 transition ${
            activeTab === 'library'
              ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
              : 'text-zinc-400 hover:text-zinc-100 hover:bg-[#222226]'
          }`}
        >
          {activeTab === 'library' && (
            <span
              aria-hidden="true"
              className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full bg-[var(--accent)]"
            />
          )}
          <FolderHeart className="w-4 h-4 stroke-[1.8]" />
          <span className="text-[10px] leading-none whitespace-nowrap">
            {bi('个人库', 'Library')}
          </span>
        </button>
      </nav>

      {/* 右侧二级内容区 */}
      <div className="flex-1 min-w-0 flex flex-col min-h-0">
        {/* 简洁标题栏 */}
        <div className="h-10 shrink-0 px-3 border-b border-[#252529] flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-xs font-semibold text-zinc-100 truncate">
              {currentHeader.title}
            </span>
            {currentHeader.count !== undefined && currentHeader.count > 0 && (
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--bg-elevated)] text-zinc-400 tabular-nums shrink-0">
                {currentHeader.count}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {(activeTab === 'media' || activeTab === 'audio') && (
              <button
                type="button"
                onClick={() => setShowSearch((v) => !v)}
                title={bi('搜索与筛选', 'Search & filter')}
                className={`p-1 rounded-md transition ${
                  showSearch || searchQuery || unusedOnly
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-[#222226]'
                }`}
              >
                <Search className="w-3.5 h-3.5" />
              </button>
            )}
            {activeTab === 'media' && (
              <button
                type="button"
                onClick={handleImportVideos}
                disabled={!!busyText}
                title={bi('快速导入视频', 'Quick import video')}
                className="p-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] transition disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}
            {activeTab === 'library' && (
              <button
                type="button"
                onClick={() => void refreshPersonalLibrary()}
                disabled={libraryLoading}
                title={bi('刷新个人素材库', 'Refresh library')}
                className="p-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] transition disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${libraryLoading ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>
        </div>

        {/* 展开式搜索与未入轨筛选条 */}
        {showSearch && (activeTab === 'media' || activeTab === 'audio') && (
          <div className="px-2.5 py-2 border-b border-[#222226] bg-[var(--bg-well)] flex items-center gap-1.5">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3 h-3 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={bi('搜索素材名...', 'Search media...')}
                className="w-full bg-[var(--bg-panel)] border border-[var(--border-medium)] focus:border-[var(--accent)] rounded-md pl-6 pr-2 py-1 text-[11px] text-zinc-200 outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => setUnusedOnly((v) => !v)}
              className={`px-2 py-1 rounded-md text-[10px] border shrink-0 transition ${
                unusedOnly
                  ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                  : 'bg-[var(--bg-panel)] border-[var(--border-medium)] text-zinc-400 hover:text-zinc-200'
              }`}
              title={bi('仅显示尚未放入时间轴的素材', 'Show unused assets only')}
            >
              {bi('未入轨', 'Unused')}
            </button>
          </div>
        )}

        {/* 运行状态条 */}
        {busyText && (
          <div className="mx-2.5 mt-2 flex items-center gap-2 text-[11px] text-zinc-300 bg-[var(--bg-elevated)] rounded-lg px-2.5 py-1.5 border border-[var(--border-subtle)]">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-[var(--accent)]" />
            <span className="truncate">{busyText}</span>
          </div>
        )}

        {/* ====== TAB 1：工程素材（清爽无堆砌） ====== */}
        {activeTab === 'media' && (
          <>
            <div className="p-2.5 space-y-2 border-b border-[var(--border-subtle)]">
              {/* 拆分主导入按钮 + 下拉菜单 */}
              <div ref={importMenuRef} className="relative flex items-stretch gap-px rounded-lg overflow-visible">
                <button
                  type="button"
                  onClick={handleImportPpt}
                  disabled={!!busyText}
                  className="flex-1 py-2 px-2.5 rounded-l-lg lf-cta-btn text-xs font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" />
                  <span className="whitespace-nowrap">{bi('导入 PPT / 媒体', 'Import Media')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setImportMenuOpen((v) => !v)}
                  disabled={!!busyText}
                  aria-label={bi('展开更多导入方式', 'More import options')}
                  className="px-2 rounded-r-lg lf-cta-btn border-l border-white/20 flex items-center justify-center transition disabled:opacity-50"
                >
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>

                {importMenuOpen && (
                  <div className="absolute left-0 right-0 top-full mt-1.5 rounded-xl bg-[#161618] border border-[#2e2e34] shadow-xl p-1 z-40 space-y-0.5">
                    <button
                      type="button"
                      onClick={handleImportPpt}
                      className="w-full px-2.5 py-1.5 rounded-lg text-[11px] text-zinc-200 hover:bg-[#222226] flex items-center gap-2 text-left transition"
                    >
                      <Presentation className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      <span>{bi('导入 PPT / PDF（高清静态）', 'Import PPT / PDF (HD Slides)')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleImportAnimatedPpt}
                      className="w-full px-2.5 py-1.5 rounded-lg text-[11px] text-zinc-200 hover:bg-[#222226] flex items-center gap-2 text-left transition"
                    >
                      <Film className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                      <span>{bi('导入动画 PPT（逐页 MP4）', 'Import Animated PPT (MP4)')}</span>
                    </button>
                    <div className="h-px bg-[var(--border-subtle)] my-1" />
                    <button
                      type="button"
                      onClick={handleImportVideos}
                      className="w-full px-2.5 py-1.5 rounded-lg text-[11px] text-zinc-200 hover:bg-[#222226] flex items-center gap-2 text-left transition"
                    >
                      <Video className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                      <span>{bi('导入视频（MP4 / MOV / WebM）', 'Import Videos')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleImportImages}
                      className="w-full px-2.5 py-1.5 rounded-lg text-[11px] text-zinc-200 hover:bg-[#222226] flex items-center gap-2 text-left transition"
                    >
                      <ImageIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span>{bi('导入图片（PNG / JPG / WebP）', 'Import Images')}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* 简洁筛选胶囊 */}
              <div className="flex items-center gap-1">
                {(
                  [
                    { key: 'all', label: bi('全部', 'All') },
                    { key: 'video', label: bi('视频', 'Video') },
                    { key: 'image', label: bi('图片', 'Image') },
                    { key: 'ppt', label: 'PPT' },
                  ] as const
                ).map((f) => {
                  const active = mediaFilter === f.key;
                  return (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => setMediaFilter(f.key)}
                      className={`flex-1 py-1 rounded-md text-[11px] font-medium transition ${
                        active
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'text-zinc-400 hover:text-zinc-100 hover:bg-[#222226]'
                      }`}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2.5">
              {slideAssets.length === 0 ? (
                <div className="h-full min-h-[180px] flex flex-col items-center justify-center text-center px-3 py-6 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-well)] text-zinc-500 gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] flex items-center justify-center text-zinc-400">
                    <FileUp className="w-5 h-5 stroke-[1.6]" />
                  </div>
                  <p className="text-[11px] leading-relaxed">
                    {mediaFilter === 'all' && !searchQuery
                      ? bi('拖入视频 / 图片 / PPT / 音频', 'Drop video / image / PPT / audio')
                      : bi('当前筛选下暂无素材', 'No matching media')}
                    <br />
                    <span className="text-zinc-500">
                      {bi('或点击上方「导入 PPT / 媒体」', 'or click Import Media above')}
                    </span>
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {slideAssets.map((asset) => (
                    <div
                      key={asset.id}
                      className="group bg-[#1c1c1f] border border-[#28282d] hover:border-[var(--accent)] rounded-lg overflow-hidden transition"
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
                          <span className="absolute left-1 top-1 text-[9px] font-medium px-1 py-0.5 rounded bg-black/75 text-zinc-200 tabular-nums">
                            {asset.slideIndex}
                          </span>
                        )}
                        {asset.kind === 'video' && (
                          <span className="absolute right-1 bottom-1 text-[9px] font-medium px-1 py-0.5 rounded bg-black/75 text-zinc-200 tabular-nums">
                            {((asset.durationMs ?? 0) / 1000).toFixed(1)}s
                          </span>
                        )}
                        <div className="absolute inset-0 bg-black/65 opacity-0 group-hover:opacity-100 flex flex-wrap items-center justify-center gap-1 p-1 transition">
                          <button
                            onClick={() => appendAssetToMainTrack(asset.id)}
                            title={bi('追加到主轨道', 'Append to Main Track')}
                            className="p-1.5 rounded-md lf-cta-btn"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                          <button
                            onClick={() => addOverlayClip(asset.id)}
                            title={bi('添加到覆盖轨（Logo / 画中画）', 'Add to Overlay Track')}
                            className="p-1.5 rounded-md bg-[#27272c] text-zinc-100 hover:bg-[#35353c] border border-white/10"
                          >
                            <PictureInPicture2 className="w-3 h-3" />
                          </button>
                          {asset.kind === 'video' && (
                            <button
                              onClick={() => {
                                const dur = Math.max(500, asset.durationMs ?? 5000);
                                setTrimTarget({ asset, inMs: 0, outMs: dur });
                              }}
                              title={bi('先选段再插入主轨道', 'Trim range before inserting')}
                              className="p-1.5 rounded-md bg-[#27272c] text-zinc-100 hover:bg-indigo-600 hover:text-white border border-white/10"
                            >
                              <Scissors className="w-3 h-3" />
                            </button>
                          )}
                          {asset.htmlMeta && onEditHtmlAsset && (
                            <button
                              onClick={() => onEditHtmlAsset(asset)}
                              title={bi('编辑此 HTML 素材卡片并原位更新', 'Edit HTML card and update in-place')}
                              className="p-1.5 rounded-md bg-sky-600/85 text-white hover:bg-sky-500 border border-sky-400/40"
                            >
                              <Code2 className="w-3 h-3" />
                            </button>
                          )}
                          <button
                            onClick={() =>
                              handleReplaceAsset(asset.id, asset.kind === 'video' ? 'video' : 'image')
                            }
                            title={bi('原位替换素材（保留时长/转场/聚焦）', 'Replace asset in-place')}
                            className="p-1.5 rounded-md bg-[#27272c] text-zinc-100 hover:bg-indigo-600 hover:text-white border border-white/10"
                          >
                            <RefreshCw className="w-3 h-3" />
                          </button>
                          <button
                            onClick={() => removeAsset(asset.id)}
                            title={bi('从素材库移除', 'Remove from Media Bin')}
                            className="p-1.5 rounded-md bg-[#27272c] text-zinc-300 hover:bg-red-600 hover:text-white border border-white/10"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                      <div className="px-1.5 py-1 text-[10px] text-zinc-300 truncate">
                        {asset.name}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {/* ====== TAB 2：音频 ====== */}
        {activeTab === 'audio' && (
          <>
            <div className="p-2.5 space-y-1.5 border-b border-[var(--border-subtle)]">
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={() => handleImportAudio(false)}
                  disabled={!!busyText}
                  className="py-1.5 px-2 rounded-lg lf-cta-btn text-[11px] font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
                >
                  <FileAudio className="w-3.5 h-3.5 shrink-0" />
                  <span>{bi('导入配音', 'Voice')}</span>
                </button>
                <button
                  onClick={() => handleImportAudio(true)}
                  disabled={!!busyText}
                  className="py-1.5 px-2 rounded-lg bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-zinc-200 text-[11px] font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
                >
                  <Music className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                  <span>{bi('添加 BGM', 'BGM')}</span>
                </button>
              </div>
              <button
                onClick={onOpenTtsStudio}
                disabled={!!busyText}
                className="w-full py-1.5 px-2 rounded-lg bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-[11px] text-zinc-200 font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
                title={bi('读取 PPT 各页演讲者备注，一键合成配音并自动对齐', 'Synthesize narration from PPT speaker notes')}
              >
                <Volume2 className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span>{bi('PPT 备注 AI 配音 (TTS)', 'PPT Notes AI Voice')}</span>
              </button>
              <button
                onClick={autoMatchAllVoiceToSlides}
                className="w-full py-1.5 px-2 rounded-lg bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-[11px] text-zinc-300 font-medium flex items-center justify-center gap-1.5 transition"
                title={bi('按文件名自然顺序将配音与各页 PPT 1 对 1 贴合时长', 'Auto-match voice clips 1:1 to slides')}
              >
                <Wand2 className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span>{bi('一键对齐语音与 PPT', 'Auto-Match Voice & PPT')}</span>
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
                  className="py-1.5 px-2 rounded-lg bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-[10px] text-zinc-300 font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
                >
                  <FileUp className="w-3 h-3 text-zinc-400 shrink-0" />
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
                  className="py-1.5 px-2 rounded-lg bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-[10px] text-zinc-300 font-medium flex items-center justify-center gap-1 transition disabled:opacity-50"
                >
                  <FileDown className="w-3 h-3 text-zinc-400 shrink-0" />
                  <span>{bi('导出 SRT', 'Export SRT')}</span>
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2.5">
              {audioAssets.length === 0 ? (
                <div className="h-full min-h-[168px] flex flex-col items-center justify-center text-center px-3 py-6 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-well)] text-zinc-500 gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] flex items-center justify-center text-zinc-400">
                    <FileAudio className="w-5 h-5 stroke-[1.6]" />
                  </div>
                  <p className="text-[11px] leading-relaxed">
                    {bi('拖入 MP3 / WAV / M4A 音频', 'Drop MP3 / WAV / M4A audio')}
                    <br />
                    <span className="text-zinc-500">
                      {bi('可 1 对 1 自动对齐各页 PPT', 'auto-syncs with slides on timeline')}
                    </span>
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {audioAssets.map((asset) => (
                    <div
                      key={asset.id}
                      className="bg-[#1c1c1f] border border-[#28282d] hover:border-[var(--accent)] rounded-lg p-2 space-y-1.5 transition"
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
                          className="flex-1 py-1 text-[10px] rounded-md bg-[#25252a] hover:bg-[#303037] text-zinc-200 transition"
                        >
                          {bi('+ 配音轨', '+ Voice')}
                        </button>
                        <button
                          onClick={() => appendAudioToTrack(asset.id, 'bgm')}
                          className="flex-1 py-1 text-[10px] rounded-md bg-[#25252a] hover:bg-[#303037] text-zinc-300 transition"
                        >
                          {bi('+ BGM 轨', '+ BGM')}
                        </button>
                        <button
                          onClick={() => {
                            const dur = Math.max(500, asset.durationMs ?? 5000);
                            setTrimTarget({ asset, inMs: 0, outMs: dur });
                          }}
                          className="p-1 rounded-md text-zinc-400 hover:text-indigo-300 hover:bg-indigo-500/15 transition"
                          title={bi('先选段再插入时间轴', 'Trim range before inserting')}
                        >
                          <Scissors className="w-3 h-3" />
                        </button>
                        <button
                          onClick={() => removeAsset(asset.id)}
                          className="p-1 rounded-md text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 transition"
                          title={bi('删除素材', 'Remove asset')}
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {/* ====== TAB 3：画面标注 ====== */}
        {activeTab === 'annotate' && (
          <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { kind: 'spotlight' as const, zh: '聚光灯', en: 'Spotlight', desc: bi('压暗周围聚焦', 'Focus area'), icon: Focus, color: '#6366f1' },
                  { kind: 'highlight' as const, zh: '荧光笔', en: 'Highlight', desc: bi('醒目划重点', 'Marker band'), icon: Highlighter, color: '#eab308' },
                  { kind: 'blur' as const, zh: '隐私打码', en: 'Blur Mask', desc: bi('模糊敏感信息', 'Hide secrets'), icon: EyeOff, color: '#64748b' },
                  { kind: 'box' as const, zh: '红框标记', en: 'Red Box', desc: bi('圈出关键区域', 'Callout box'), icon: Square, color: '#ef4444' },
                  { kind: 'arrow' as const, zh: '指引箭头', en: 'Arrow', desc: bi('带动画指示', 'Animated arrow'), icon: ArrowUpRight, color: '#f97316' },
                  { kind: 'text' as const, zh: '文本标签', en: 'Text Label', desc: bi('画布直拖改字', 'Draggable text'), icon: Type, color: '#0ea5e9' },
                ]
              ).map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.kind}
                    type="button"
                    onClick={() => {
                      addAnnotationClip(item.kind);
                      showToast(
                        'success',
                        bi(`已在播放头添加「${item.zh}」，可在画布直接拖动`, `Added ${item.en} at playhead`)
                      );
                    }}
                    className="p-3 rounded-xl bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] hover:border-[var(--accent)] flex flex-col items-start gap-2 text-left transition"
                  >
                    <div
                      className="w-8 h-8 rounded-lg flex items-center justify-center"
                      style={{ backgroundColor: `${item.color}1f`, color: item.color }}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-zinc-100">
                        {bi(item.zh, item.en)}
                      </div>
                      <div className="text-[10px] text-zinc-500 mt-0.5 leading-tight">
                        {item.desc}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="rounded-xl p-2.5 bg-[var(--bg-well)] border border-[var(--border-subtle)] text-[10px] text-zinc-400 leading-relaxed">
              {bi(
                '提示：添加后直接在预览画布上点击并拖动位置；文本标签/箭头双击即可行内编辑文字。',
                'Tip: Drag any visible annotation directly on the preview canvas; double-click labels to edit text.'
              )}
            </div>
          </div>
        )}

        {/* ====== TAB 4：包装与视觉 ====== */}
        {activeTab === 'widgets' && (
          <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
            {[
              {
                key: 'html',
                title: bi('HTML 动效卡片', 'HTML Motion Cards'),
                desc: bi('代码终端 / KPI 指标 / 步骤清单 / 金句 / 自定义 HTML', 'Code, KPI, checklist & custom animated cards'),
                icon: Code2,
                color: '#0ea5e9',
                onClick: onOpenHtmlMotion,
              },
              {
                key: 'widgets',
                title: bi('透明弹出组件', 'Overlay Widgets'),
                desc: bi('个人信息弹出条（3套）· 关注/订阅弹窗（4平台）', 'Lower-thirds (3) & follow pop-ups (4 platforms)'),
                icon: Sparkles,
                color: '#f59e0b',
                onClick: onOpenWidgets,
              },
              {
                key: 'title',
                title: bi('章节过场卡', 'Chapter Title Card'),
                desc: bi('一键生成高清章节标题页插入主轨道', 'Generate HD chapter divider cards'),
                icon: Type,
                color: '#6366f1',
                onClick: onOpenTitleCard,
              },
              ...(onOpenCoverStudio
                ? [
                    {
                      key: 'cover',
                      title: bi('独立封面工坊', 'Cover Studio PNG'),
                      desc: bi('输出 B站 16:9 / 4:3 · 抖音 9:16 独立封面', 'Export standalone thumbnails for Bilibili / Douyin'),
                      icon: ImageIcon,
                      color: '#f97316',
                      onClick: onOpenCoverStudio,
                    },
                  ]
                : []),
            ].map((card) => {
              const Icon = card.icon;
              return (
                <button
                  key={card.key}
                  type="button"
                  disabled={!!busyText}
                  onClick={card.onClick}
                  className="w-full p-3 rounded-xl bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] hover:border-[var(--accent)] flex items-start gap-2.5 text-left transition disabled:opacity-50"
                >
                  <div
                    className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
                    style={{ backgroundColor: `${card.color}1f`, color: card.color }}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-zinc-100">{card.title}</div>
                    <div className="text-[10px] text-zinc-400 mt-0.5 leading-relaxed">
                      {card.desc}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* ====== TAB 5：AI 智能工具 ====== */}
        {activeTab === 'ai' && (
          <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
            {[
              ...(onOpenAutoVideoWizard
                ? [
                    {
                      key: 'wizard',
                      title: bi('脚本一键成片', 'Script to Video'),
                      desc: bi('粘贴 Markdown 大纲自动生成分镜、卡片与卡拉 OK 字幕', 'Generate scenes & subtitles from Markdown outline'),
                      icon: Wand2,
                      color: '#6366f1',
                      onClick: onOpenAutoVideoWizard,
                    },
                  ]
                : []),
              ...(onOpenAutoBroll
                ? [
                    {
                      key: 'broll',
                      title: bi('智能 B-Roll 推荐', 'Auto B-Roll Cards'),
                      desc: bi('扫描字幕关键词与量化数字，一键插入动效卡片', 'Scan captions and insert matching motion cards'),
                      icon: Sparkles,
                      color: '#10b981',
                      onClick: onOpenAutoBroll,
                    },
                  ]
                : []),
              ...(onOpenAutoHighlights
                ? [
                    {
                      key: 'highlights',
                      title: bi('高光切片识别', 'Highlight Reels'),
                      desc: bi('30–60s 滑动窗口识别高光区间，一键锁定 I/O 导出', 'Find top 30–60s highlight segments automatically'),
                      icon: Film,
                      color: '#f43f5e',
                      onClick: onOpenAutoHighlights,
                    },
                  ]
                : []),
              {
                key: 'cue',
                title: bi('卡点工坊 (Cue)', 'Live Cue Studio'),
                desc: bi('边听配音边按空格实时驱动 PPT 翻页与动画打点', 'Tap Space to sync slide timing with audio'),
                icon: Radio,
                color: '#0ea5e9',
                onClick: onOpenCueStudio,
              },
            ].map((card) => {
              const Icon = card.icon;
              return (
                <button
                  key={card.key}
                  type="button"
                  disabled={!!busyText}
                  onClick={card.onClick}
                  className="w-full p-3 rounded-xl bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] hover:border-[var(--accent)] flex items-start gap-2.5 text-left transition disabled:opacity-50"
                >
                  <div
                    className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
                    style={{ backgroundColor: `${card.color}1f`, color: card.color }}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-zinc-100">{card.title}</div>
                    <div className="text-[10px] text-zinc-400 mt-0.5 leading-relaxed">
                      {card.desc}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* ====== TAB 6：个人素材库（LouisFlow/library 跨工程复用） ====== */}
        {activeTab === 'library' && (
          <>
            <div className="p-2.5 space-y-1.5 border-b border-[var(--border-subtle)]">
              <div ref={libAddMenuRef} className="relative">
                <button
                  type="button"
                  disabled={!!busyText || !isTauriRuntime()}
                  onClick={() => setLibAddMenuOpen((v) => !v)}
                  className="w-full py-2 px-2.5 rounded-lg lf-cta-btn text-xs font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" />
                  <span>{bi('存入常用素材', 'Add to Library')}</span>
                  <ChevronDown className="w-3 h-3 opacity-80" />
                </button>
                {libAddMenuOpen && (
                  <div className="absolute left-0 right-0 top-full mt-1.5 rounded-xl bg-[#161618] border border-[#2e2e34] shadow-xl p-1 z-40 space-y-0.5">
                    <button
                      type="button"
                      onClick={() => void handleAddToLibrary('image')}
                      className="w-full px-2.5 py-1.5 rounded-lg text-[11px] text-zinc-200 hover:bg-[#222226] flex items-center gap-2 text-left"
                    >
                      <ImageIcon className="w-3.5 h-3.5 text-emerald-400" />
                      <span>{bi('存入常用图片 / Logo', 'Save Images / Logo')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleAddToLibrary('video')}
                      className="w-full px-2.5 py-1.5 rounded-lg text-[11px] text-zinc-200 hover:bg-[#222226] flex items-center gap-2 text-left"
                    >
                      <Video className="w-3.5 h-3.5 text-sky-400" />
                      <span>{bi('存入常用片头 / 视频', 'Save Intro / Videos')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleAddToLibrary('audio')}
                      className="w-full px-2.5 py-1.5 rounded-lg text-[11px] text-zinc-200 hover:bg-[#222226] flex items-center gap-2 text-left"
                    >
                      <Music className="w-3.5 h-3.5 text-amber-400" />
                      <span>{bi('存入常用 BGM / 音效', 'Save BGM / SFX')}</span>
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={!libraryDir}
                onClick={() => {
                  if (libraryDir) {
                    backend.revealPath(libraryDir).catch(() => {});
                  }
                }}
                className="w-full py-1.5 px-2 rounded-lg bg-[#1f1f23] hover:bg-[#27272c] border border-[#2c2c32] text-[11px] text-zinc-300 flex items-center justify-center gap-1.5 transition disabled:opacity-45"
                title={libraryDir || bi('仅桌面端可用', 'Desktop app only')}
              >
                <FolderOpen className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span>{bi('打开库文件夹', 'Open Folder')}</span>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-2.5">
              {!isTauriRuntime() ? (
                <div className="h-full min-h-[168px] flex flex-col items-center justify-center text-center px-3 py-6 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-well)] text-zinc-500 gap-2">
                  <FolderHeart className="w-6 h-6 text-zinc-500 stroke-[1.5]" />
                  <p className="text-[11px] leading-relaxed">
                    {bi('桌面端自动绑定本地目录', 'Desktop app binds local folder')}
                    <br />
                    <span className="text-[10px] font-mono text-zinc-400">LouisFlow/library/</span>
                  </p>
                </div>
              ) : libraryAssets.length === 0 ? (
                <div className="h-full min-h-[168px] flex flex-col items-center justify-center text-center px-3 py-6 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-well)] text-zinc-500 gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] flex items-center justify-center text-zinc-400">
                    <FolderHeart className="w-5 h-5 stroke-[1.6]" />
                  </div>
                  <p className="text-[11px] leading-relaxed">
                    {bi('这里还是空的', 'Your library is empty')}
                    <br />
                    <span className="text-zinc-500">
                      {bi('存入常用 Logo、片头或 BGM', 'Save reusable logos, intros & BGM')}
                      <br />
                      {bi('所有工程都能一键复用', 'across every project')}
                    </span>
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {libraryAssets.map((asset) => (
                    <div
                      key={asset.id}
                      className="bg-[#1c1c1f] border border-[#28282d] hover:border-[var(--accent)] rounded-lg p-2 space-y-1.5 transition"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {asset.kind === 'audio' ? (
                          <div className="w-9 h-9 rounded-md bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                            <Music className="w-4 h-4" />
                          </div>
                        ) : (
                          <div
                            data-keep-dark
                            className="w-12 aspect-video rounded-md bg-[#09090b] overflow-hidden shrink-0"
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
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <div className="text-[11px] font-medium text-zinc-200 truncate">
                            {asset.name}
                          </div>
                          <div className="text-[10px] text-zinc-500">
                            {asset.kind === 'audio'
                              ? formatTimecode(asset.durationMs ?? 0)
                              : asset.kind === 'video'
                              ? `${((asset.durationMs ?? 0) / 1000).toFixed(1)}s`
                              : bi('图片素材', 'Image')}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        {asset.kind === 'audio' ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleUseLibraryAsset(asset, 'voice')}
                              className="flex-1 py-1 text-[10px] rounded-md bg-[#25252a] hover:bg-[#303037] text-zinc-200 transition"
                            >
                              {bi('+ 配音轨', '+ Voice')}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleUseLibraryAsset(asset, 'bgm')}
                              className="flex-1 py-1 text-[10px] rounded-md bg-[#25252a] hover:bg-[#303037] text-zinc-300 transition"
                            >
                              {bi('+ BGM 轨', '+ BGM')}
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => handleUseLibraryAsset(asset, 'main')}
                              className="flex-1 py-1 text-[10px] rounded-md bg-[#25252a] hover:bg-[#303037] text-zinc-200 transition"
                            >
                              {bi('+ 主轨', '+ Main')}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleUseLibraryAsset(asset, 'overlay')}
                              className="flex-1 py-1 text-[10px] rounded-md bg-[#25252a] hover:bg-[#303037] text-zinc-300 transition"
                            >
                              {bi('+ 覆盖轨', '+ Overlay')}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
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
