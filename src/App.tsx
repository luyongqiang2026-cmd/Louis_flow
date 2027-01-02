import { lazy, Suspense, useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { listen } from '@tauri-apps/api/event';
import { AlertCircle, CheckCircle2, Info, Upload, X } from 'lucide-react';

import { InspectorPanel } from './components/InspectorPanel';
import { MediaBin } from './components/MediaBin';
import { PreviewCanvas } from './components/PreviewCanvas';
import { Timeline } from './components/Timeline';
import { TopToolbar } from './components/TopToolbar';
import { usePlaybackEngine } from './hooks/usePlaybackEngine';
import { executeAgentCommandAsync, type AgentCommandPayload } from './lib/commandBus';

const AiAlignModal = lazy(() =>
  import('./components/AiAlignModal').then((m) => ({ default: m.AiAlignModal }))
);
const AiCommandModal = lazy(() =>
  import('./components/AiCommandModal').then((m) => ({ default: m.AiCommandModal }))
);
const CreatorWidgetsModal = lazy(() =>
  import('./components/CreatorWidgetsModal').then((m) => ({ default: m.CreatorWidgetsModal }))
);
const CueStudioModal = lazy(() =>
  import('./components/CueStudioModal').then((m) => ({ default: m.CueStudioModal }))
);
const ExportModal = lazy(() =>
  import('./components/ExportModal').then((m) => ({ default: m.ExportModal }))
);
const PasteAttributesModal = lazy(() =>
  import('./components/PasteAttributesModal').then((m) => ({ default: m.PasteAttributesModal }))
);
const RecordStudioModal = lazy(() =>
  import('./components/RecordStudioModal').then((m) => ({ default: m.RecordStudioModal }))
);
const SettingsModal = lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const ShortcutsModal = lazy(() =>
  import('./components/ShortcutsModal').then((m) => ({ default: m.ShortcutsModal }))
);
const TemplateModal = lazy(() =>
  import('./components/TemplateModal').then((m) => ({ default: m.TemplateModal }))
);
const TitleCardModal = lazy(() =>
  import('./components/TitleCardModal').then((m) => ({ default: m.TitleCardModal }))
);
const HtmlMotionModal = lazy(() =>
  import('./components/HtmlMotionModal').then((m) => ({ default: m.HtmlMotionModal }))
);
const RecentProjectsModal = lazy(() =>
  import('./components/RecentProjectsModal').then((m) => ({ default: m.RecentProjectsModal }))
);
const CoverStudioModal = lazy(() =>
  import('./components/CoverStudioModal').then((m) => ({ default: m.CoverStudioModal }))
);
const AutoVideoWizardModal = lazy(() =>
  import('./components/AutoVideoWizardModal').then((m) => ({ default: m.AutoVideoWizardModal }))
);
const AutoBrollModal = lazy(() =>
  import('./components/AutoBrollModal').then((m) => ({ default: m.AutoBrollModal }))
);
const AutoHighlightsModal = lazy(() =>
  import('./components/AutoHighlightsModal').then((m) => ({ default: m.AutoHighlightsModal }))
);
const WelcomeHub = lazy(() =>
  import('./components/WelcomeHub').then((m) => ({ default: m.WelcomeHub }))
);
const TtsStudioModal = lazy(() =>
  import('./components/TtsStudioModal').then((m) => ({ default: m.TtsStudioModal }))
);
import { recordRecentProject } from './lib/recentProjects';
import { countMultiSelection } from './lib/multiSelection';
import { useI18n } from './lib/i18n';
import { loadCustomShortcuts, matchesShortcut } from './lib/shortcuts';
import {
  backend,
  isTauriRuntime,
  pickBundleTargetDir,
  pickDirectory,
  pickProjectOpenPath,
  pickProjectSavePath,
} from './lib/tauri';
import { buildMainSpans } from './lib/time';
import { useProjectStore } from './store/useProjectStore';
import type { Asset, Project } from './types/project';

const AUTOSAVE_KEY = 'louisflow_autosave_v1';

/**
 * LouisFlow 桌面视频剪辑器主界面
 * 组装四区专业深色剪辑器布局（顶部工具栏 / 左上素材库 / 中央预览 / 右侧属性 / 底部多轨时间轴），
 * 绑定常用剪辑快捷键（空格播放/暂停、Ctrl+S 保存、Ctrl+Z/Y 撤销重做、Delete 删除）。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */
export default function App() {
  usePlaybackEngine();
  const { locale, bi } = useI18n();

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'ffmpeg' | 'whisper' | 'cloud' | 'faceswap'>('ffmpeg');
  const [exportOpen, setExportOpen] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);
  const [aiAlignOpen, setAiAlignOpen] = useState(false);
  const [cueStudioOpen, setCueStudioOpen] = useState(false);
  const [ttsOpen, setTtsOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [titleCardOpen, setTitleCardOpen] = useState(false);
  const [htmlMotionOpen, setHtmlMotionOpen] = useState(false);
  const [editingHtmlAsset, setEditingHtmlAsset] = useState<Asset | null>(null);
  const [recentOpen, setRecentOpen] = useState(false);
  const [coverStudioOpen, setCoverStudioOpen] = useState(false);
  const [autoVideoOpen, setAutoVideoOpen] = useState(false);
  const [autoBrollOpen, setAutoBrollOpen] = useState(false);
  const [autoHighlightsOpen, setAutoHighlightsOpen] = useState(false);
  const [welcomeDismissed, setWelcomeDismissed] = useState(false);
  const [widgetsOpen, setWidgetsOpen] = useState(false);
  const [pasteAttributesOpen, setPasteAttributesOpen] = useState(false);
  const [aiCommandOpen, setAiCommandOpen] = useState(false);
  const [recoverableAutosave, setRecoverableAutosave] = useState<{ savedAt: string; project: Project } | null>(null);
  /** 当前工程中已丢失（文件不存在）的素材路径列表 */
  const [missingAssets, setMissingAssets] = useState<string[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);

  // 监听来自本地 MCP / AI Agent HTTP 桥接服务（127.0.0.1:47321）的结构化命令（含异步口播分析与抽帧）
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    listen<AgentCommandPayload & { requestId?: string }>('agent-command', (event) => {
      if (!event.payload?.tool) return;
      void (async () => {
        const res = await executeAgentCommandAsync(event.payload);
        if (event.payload.requestId) {
          backend.replyAgentCommand(event.payload.requestId, res).catch(() => {});
        }
        useProjectStore.getState().showToast(res.ok ? 'success' : 'info', `[MCP] ${res.message}`);
      })();
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    document.title =
      locale === 'zh'
        ? 'LouisFlow — PPT 语音视频剪辑工作室'
        : 'LouisFlow — PPT & Voice Video Studio';
  }, [locale]);

  const project = useProjectStore((s) => s.project);
  const isPlaying = useProjectStore((s) => s.isPlaying);
  const toast = useProjectStore((s) => s.toast);
  const clearToast = useProjectStore((s) => s.clearToast);
  const showToast = useProjectStore((s) => s.showToast);
  const setDepsStatus = useProjectStore((s) => s.setDepsStatus);
  const loadProject = useProjectStore((s) => s.loadProject);
  const markSaved = useProjectStore((s) => s.markSaved);
  const updateAssetPaths = useProjectStore((s) => s.updateAssetPaths);

  /** 扫描工程素材是否全部存在，缺失时在顶部提示条给出重新定位入口 */
  const checkMissingAssets = async (project: Project) => {
    if (!isTauriRuntime()) return;
    try {
      const missing = await backend.scanMissingAssets(project.assets.map((a) => a.path));
      setMissingAssets(missing);
    } catch {
      // 扫描失败不阻断主流程
    }
  };

  /** 让用户选择素材所在目录，按文件名批量重新链接 */
  const handleRelinkAssets = async () => {
    try {
      const dir = await pickDirectory(bi('选择素材所在文件夹（将按文件名自动匹配）', 'Choose the folder containing the missing media'));
      if (!dir) return;
      const pairs = await backend.relinkMissingAssets(missingAssets, dir);
      if (pairs.length === 0) {
        showToast('error', bi('该目录下未找到与丢失素材同名的文件', 'No matching files found in the selected folder'));
        return;
      }
      const mapping: Record<string, string> = {};
      for (const p of pairs) mapping[p.oldPath] = p.newPath;
      updateAssetPaths(mapping);
      showToast(
        'success',
        bi(`已重新链接 ${pairs.length} 个素材`, `Relinked ${pairs.length} media file(s)`)
      );
      // 重新扫描剩余仍未找到的素材
      const next = useProjectStore.getState().project;
      const remaining = await backend.scanMissingAssets(next.assets.map((a) => a.path));
      setMissingAssets(remaining);
    } catch (err) {
      showToast('error', bi(`重新定位素材失败：${String(err)}`, `Relink failed: ${String(err)}`));
    }
  };

  // 关闭窗口前拦截未保存修改，确认后才真正销毁窗口
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    const win = getCurrentWindow();
    win
      .onCloseRequested((event) => {
        const st = useProjectStore.getState();
        if (!st.dirty) return; // 无未保存修改，允许默认关闭
        event.preventDefault();
        if (
          window.confirm(
            bi(
              '当前工程有未保存的修改，关闭后将丢失，确定关闭吗？',
              'The project has unsaved changes that will be lost. Close anyway?'
            )
          )
        ) {
          win.destroy().catch(() => {});
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, []);

  // 启动时自动检测依赖状态 + 检查是否存在未保存崩溃恢复快照
  // 优先读取后端应用数据目录的 JSON 快照（无配额限制），并兼容迁移旧版 localStorage 快照
  useEffect(() => {
    let disposed = false;
    const restoreFromLocal = () => {
      try {
        const raw = localStorage.getItem(AUTOSAVE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw) as { savedAt?: string; project?: Project };
        if (
          parsed?.project?.timeline &&
          (parsed.project.timeline.mainTrack.length > 0 || parsed.project.assets.length > 0)
        ) {
          setRecoverableAutosave({ savedAt: parsed.savedAt || '', project: parsed.project });
        }
      } catch {
        // ignore invalid autosave
      }
    };
    if (isTauriRuntime()) {
      backend
        .loadAutosave()
        .then((snap) => {
          if (disposed) return;
          if (snap?.project?.timeline) {
            setRecoverableAutosave({ savedAt: snap.savedAt || '', project: snap.project });
          } else {
            restoreFromLocal();
          }
        })
        .catch(restoreFromLocal);
    } else {
      restoreFromLocal();
    }
    if (!isTauriRuntime()) return;
    backend
      .checkDeps()
      .then(setDepsStatus)
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [setDepsStatus]);

  // 每 30 秒自动保存未保存工程快照：桌面端写入后端 JSON 快照，浏览器调试模式退回 localStorage
  useEffect(() => {
    const timer = window.setInterval(() => {
      const st = useProjectStore.getState();
      if (!st.dirty) return;
      if (isTauriRuntime()) {
        backend.saveAutosave(st.project, st.projectFilePath).catch(() => {});
      } else {
        try {
          localStorage.setItem(
            AUTOSAVE_KEY,
            JSON.stringify({ savedAt: new Date().toLocaleTimeString(), project: st.project })
          );
        } catch {
          // ignore storage quota errors
        }
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // 自动关闭轻提示
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(clearToast, 3800);
    return () => window.clearTimeout(timer);
  }, [toast, clearToast]);

  const handleOpenProject = async () => {
    try {
      const path = await pickProjectOpenPath();
      if (!path) return;
      if (
        useProjectStore.getState().dirty &&
        !window.confirm(
          bi(
            '当前工程有未保存的修改，打开其他工程将丢失这些修改，确定继续吗？',
            'The current project has unsaved changes. Opening another project will discard them. Continue?'
          )
        )
      ) {
        return;
      }
      const proj = await backend.loadProject(path);
      loadProject(proj, path);
      recordRecentProject(path, proj.meta.name);
      checkMissingAssets(proj);
      showToast('success', bi(`已打开工程「${proj.meta.name}」`, `Opened project: ${proj.meta.name}`));
    } catch (err) {
      showToast('error', bi(`打开工程失败：${String(err)}`, `Failed to open project: ${String(err)}`));
    }
  };

  const handleSaveProject = async () => {
    try {
      const state = useProjectStore.getState();
      const targetPath =
        state.projectFilePath ??
        (await pickProjectSavePath(state.project.meta.name || 'LouisFlow'));
      if (!targetPath) return;
      const saved = await backend.saveProject(state.project, targetPath);
      markSaved(saved);
      recordRecentProject(saved, state.project.meta.name);
      // 正式保存成功后清理崩溃恢复快照（后端 JSON + 旧版 localStorage）
      backend.clearAutosave().catch(() => {});
      try { localStorage.removeItem(AUTOSAVE_KEY); } catch {}
      showToast('success', bi('工程已保存', 'Project saved'));
    } catch (err) {
      showToast('error', bi(`保存工程失败：${String(err)}`, `Failed to save project: ${String(err)}`));
    }
  };

  const handlePackageProject = async () => {
    try {
      const targetDir = await pickBundleTargetDir();
      if (!targetDir) return;
      const state = useProjectStore.getState();
      const res = await backend.packageProjectBundle(state.project, targetDir);
      showToast(
        'success',
        bi(
          `已离线打包工程与 ${res.copiedAssets} 个素材至：${res.projectFile}`,
          `Bundled project + ${res.copiedAssets} assets to: ${res.projectFile}`
        )
      );
    } catch (err) {
      showToast('error', bi(`离线打包失败：${String(err)}`, `Bundle failed: ${String(err)}`));
    }
  };

  // 将滑块拖拽 / 文本输入等无历史记录的连续交互在结束时统一压入一条历史记录
  useEffect(() => {
    const flush = () => useProjectStore.getState().flushHistory();
    window.addEventListener('pointerup', flush);
    window.addEventListener('blur', flush);
    document.addEventListener('focusout', flush);
    return () => {
      window.removeEventListener('pointerup', flush);
      window.removeEventListener('blur', flush);
      document.removeEventListener('focusout', flush);
    };
  }, []);

  // 全局剪辑快捷键
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isFormField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      // 所有剪辑快捷键均不使用 Alt，放行录制全局快捷键（Alt+Shift+P / Alt+Shift+S）
      if (e.altKey) return;
      // 输入框内仅放行全局保存/撤销/重做快捷键，其余编辑按键交给输入控件自身处理
      const allowInField = mod && (key === 's' || key === 'z' || key === 'y');
      if (isFormField && !allowInField) return;

      const s = useProjectStore.getState();
      const customKeys = loadCustomShortcuts();
      if (matchesShortcut(e, 'playPause', customKeys) || (!customKeys.playPause && e.code === 'Space')) {
        e.preventDefault();
        if (s.getTotalDurationMs() > 0) {
          if (!s.isPlaying && s.playheadMs >= s.getTotalDurationMs() - 50) {
            s.setPlayheadMs(0);
          }
          s.setIsPlaying(!s.isPlaying);
        }
      } else if (matchesShortcut(e, 'save', customKeys)) {
        e.preventDefault();
        handleSaveProject();
      } else if (matchesShortcut(e, 'undo', customKeys)) {
        e.preventDefault();
        s.undo();
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))
      ) {
        e.preventDefault();
        s.redo();
      } else if (
        matchesShortcut(e, 'split', customKeys) ||
        (!customKeys.split && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b')
      ) {
        e.preventDefault();
        s.splitSelectedAtPlayhead();
      } else if (matchesShortcut(e, 'duplicate', customKeys)) {
        if (s.selection.kind === 'main') {
          e.preventDefault();
          s.duplicateMainClip(s.selection.id);
        }
      } else if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        s.setPxPerSecond(s.pxPerSecond * 1.25);
      } else if ((e.ctrlKey || e.metaKey) && e.key === '-') {
        e.preventDefault();
        s.setPxPerSecond(s.pxPerSecond / 1.25);
      } else if (e.key === 'Escape') {
        if (countMultiSelection(s.multiSelection) > 0) {
          s.clearMultiSelection();
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (countMultiSelection(s.multiSelection) > 1) {
          const count = s.deleteMultiSelection();
          s.showToast(
            'success',
            bi(`已批量删除选中的 ${count} 个片段（可按 Ctrl+Z 撤销）`, `Deleted ${count} selected items`)
          );
        } else if (s.selection.kind === 'main') {
          s.deleteMainClip(s.selection.id);
        } else if (s.selection.kind === 'overlay') {
          s.deleteOverlayClip(s.selection.id);
        } else if (s.selection.kind === 'annotation') {
          s.deleteAnnotationClip(s.selection.id);
        } else if (s.selection.kind === 'voice' || s.selection.kind === 'bgm') {
          s.deleteAudioClip(s.selection.kind, s.selection.id);
        } else if (s.selection.kind === 'subtitle') {
          s.deleteSubtitle(s.selection.id);
        }
      } else if (e.key === 'Home') {
        s.setPlayheadMs(0);
      } else if (e.key === 'End') {
        s.setPlayheadMs(s.getTotalDurationMs());
      } else if (!mod && key === 'j') {
        e.preventDefault();
        s.setIsPlaying(false);
        s.setPlayheadMs(Math.max(0, s.playheadMs - 3000));
      } else if (!mod && key === 'k') {
        e.preventDefault();
        s.setIsPlaying(!s.isPlaying);
      } else if (!mod && key === 'l') {
        e.preventDefault();
        const maxMs = s.getTotalDurationMs();
        s.setPlayheadMs(Math.min(maxMs, s.playheadMs + 3000));
      } else if (!mod && e.key === 'ArrowLeft') {
        e.preventDefault();
        const step = e.shiftKey ? 1000 : Math.round(1000 / Math.max(1, s.project.meta.fps));
        s.setIsPlaying(false);
        s.setPlayheadMs(Math.max(0, s.playheadMs - step));
      } else if (!mod && e.key === 'ArrowRight') {
        e.preventDefault();
        const step = e.shiftKey ? 1000 : Math.round(1000 / Math.max(1, s.project.meta.fps));
        s.setIsPlaying(false);
        s.setPlayheadMs(Math.min(s.getTotalDurationMs(), s.playheadMs + step));
      } else if (matchesShortcut(e, 'rangeIn', customKeys)) {
        e.preventDefault();
        s.setExportRangeIn(s.playheadMs);
        s.showToast('info', bi('已标记试导出入点 (In)', 'Export In point set'));
      } else if (matchesShortcut(e, 'rangeOut', customKeys)) {
        e.preventDefault();
        s.setExportRangeOut(s.playheadMs);
        s.showToast('info', bi('已标记试导出出点 (Out)', 'Export Out point set'));
      } else if (matchesShortcut(e, 'aiPalette', customKeys)) {
        e.preventDefault();
        setAiCommandOpen((prev) => !prev);
      } else if (mod && e.shiftKey && key === 'c') {
        if (s.copySelectedAttributes()) {
          e.preventDefault();
          s.showToast(
            'success',
            bi('已复制片段属性，按 Ctrl+Shift+V 粘贴到其他片段', 'Attributes copied. Press Ctrl+Shift+V to paste.')
          );
        }
      } else if (mod && e.shiftKey && key === 'v') {
        if (s.copiedAttributes) {
          e.preventDefault();
          setPasteAttributesOpen(true);
        }
      } else if (matchesShortcut(e, 'trimStart', customKeys)) {
        e.preventDefault();
        if (s.trimSelectedStartToPlayhead()) {
          s.showToast('info', bi('已修剪片段开头至播放头', 'Trimmed clip start to playhead'));
        }
      } else if (matchesShortcut(e, 'trimEnd', customKeys)) {
        e.preventDefault();
        if (s.trimSelectedEndToPlayhead()) {
          s.showToast('info', bi('已修剪片段结尾至播放头', 'Trimmed clip end to playhead'));
        }
      } else if (!mod && key === 'm' && e.shiftKey) {
        e.preventDefault();
        s.addRangeMarker();
        s.showToast('info', bi('已添加范围标记 (Shift+M)', 'Range marker added (Shift+M)'));
      } else if (matchesShortcut(e, 'marker', customKeys)) {
        e.preventDefault();
        s.addMarkerAtPlayhead();
        s.showToast('info', bi('已在当前指针处添加标记点', 'Timeline marker added'));
      } else if (e.altKey && !mod && key === 'x') {
        const sel = s.selection;
        if (sel.kind === 'main') {
          const spans = buildMainSpans(s.project.cover, s.project.timeline.mainTrack);
          const sp = spans.find((item) => item.kind === 'main' && item.id === sel.id);
          if (sp) {
            e.preventDefault();
            s.setExportRangeIn(sp.startMs);
            s.setExportRangeOut(sp.endMs);
            setExportOpen(true);
            s.showToast('info', bi('已将导出区间锁定到选中片段', 'Export range locked to selected clip'));
          }
        }
      } else if (!mod && (e.key === '?' || (e.shiftKey && e.key === '/'))) {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // 全局剪贴板截图粘贴（Ctrl+V 直接导入图片到主轨道）
  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (!blob) continue;
          e.preventDefault();
          const reader = new FileReader();
          reader.onload = async () => {
            try {
              const dataUrl = String(reader.result || '');
              if (!dataUrl.startsWith('data:image/')) return;
              const asset = await backend.importImageDataUrl(dataUrl, '剪贴板截图');
              const st = useProjectStore.getState();
              st.addAssetsAndSlides([asset], true);
              st.showToast('success', bi('已粘贴剪贴板截图并加入主轨道', 'Pasted screenshot to Main track'));
            } catch (err) {
              useProjectStore
                .getState()
                .showToast('error', bi(`粘贴截图失败：${String(err)}`, `Paste image failed: ${String(err)}`));
            }
          };
          reader.readAsDataURL(blob);
          break;
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  // 编辑间隙（停顿 >= 3s 且未在播放/导出）低优先级后台预渲染耗时片段
  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (isPlaying || exportOpen) {
      backend.cancelPrerender().catch(() => {});
      return;
    }
    const hasHeavy = project.timeline.mainTrack.some(
      (c) =>
        (c.motion === 'none' || !c.motion) &&
        ((c.zoomKeyframes?.length ?? 0) > 0 ||
          ((c.clipType === 'video' || c.clipType === 'animatedSlide') &&
            Math.abs((c.speed ?? 1) - 1) >= 0.01))
    );
    if (!hasHeavy) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || useProjectStore.getState().isPlaying) return;
      backend.prerenderHeavySegments(useProjectStore.getState().project).catch(() => {});
    }, 3000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      backend.cancelPrerender().catch(() => {});
    };
  }, [project.timeline.mainTrack, project.meta.width, project.meta.height, project.meta.fps, isPlaying, exportOpen]);

  // 桌面原生文件拖放导入（支持直接拖入 PPT/PDF、图片、视频、音频）
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    getCurrentWindow()
      .onDragDropEvent(async (event) => {
        if (event.payload.type === 'enter' || event.payload.type === 'over') {
          setIsDragOver(true);
          return;
        }
        if (event.payload.type === 'leave') {
          setIsDragOver(false);
          return;
        }
        if (event.payload.type !== 'drop') return;
        setIsDragOver(false);
        const paths = event.payload.paths ?? [];
        if (paths.length === 0) return;
        const st = useProjectStore.getState();
        const pptPaths: string[] = [];
        const imgPaths: string[] = [];
        const vidPaths: string[] = [];
        const audPaths: string[] = [];
        for (const p of paths) {
          const ext = p.split('.').pop()?.toLowerCase() ?? '';
          if (['pptx', 'ppt', 'pdf'].includes(ext)) pptPaths.push(p);
          else if (['png', 'jpg', 'jpeg', 'webp', 'bmp'].includes(ext)) imgPaths.push(p);
          else if (['mp4', 'mov', 'mkv', 'webm', 'avi'].includes(ext)) vidPaths.push(p);
          else if (['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'].includes(ext)) audPaths.push(p);
        }
        let importedCount = 0;
        try {
          for (const ppt of pptPaths) {
            const res = await backend.importPpt(ppt, st.project.meta.width, st.project.meta.height);
            st.addAssetsAndSlides(res.slideAssets, true);
            importedCount += res.slideAssets.length;
          }
          if (imgPaths.length > 0) {
            const imgs = await backend.importImages(imgPaths);
            st.addAssetsAndSlides(imgs, true);
            importedCount += imgs.length;
          }
          if (vidPaths.length > 0) {
            const vids = await backend.importVideos(vidPaths);
            st.addAssetsAndSlides(vids, true);
            importedCount += vids.length;
          }
          if (audPaths.length > 0) {
            const auds = await backend.importAudio(audPaths);
            st.addAudioAssets(auds, false);
            importedCount += auds.length;
          }
          if (importedCount > 0) {
            st.showToast(
              'success',
              bi(`已通过拖放导入 ${importedCount} 个素材`, `Imported ${importedCount} dropped file(s)`)
            );
          }
        } catch (err) {
          st.showToast('error', bi(`拖放导入失败：${String(err)}`, `Drag & drop import failed: ${String(err)}`));
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, []);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#111113] text-zinc-200 overflow-hidden">
      <TopToolbar
        onOpenProject={handleOpenProject}
        onOpenRecent={() => setRecentOpen(true)}
        onSaveProject={handleSaveProject}
        onPackageProject={handlePackageProject}
        onOpenTemplates={() => setTemplatesOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onOpenAiAssistant={() => setAiCommandOpen((v) => !v)}
        onOpenSettings={() => {
          setSettingsTab('ffmpeg');
          setSettingsOpen(true);
        }}
        onOpenRecord={() => setRecordOpen(true)}
        onOpenExport={() => setExportOpen(true)}
      />

      {recoverableAutosave && (
        <div className="px-3 py-1.5 bg-amber-500/15 border-b border-amber-500/30 flex items-center justify-between text-[11px] text-amber-200">
          <span>
            {bi(
              `检测到上次未保存的自动快照「${recoverableAutosave.project.meta.name}」（${recoverableAutosave.savedAt}），是否恢复？`,
              `Unsaved autosave snapshot found: "${recoverableAutosave.project.meta.name}" (${recoverableAutosave.savedAt}). Restore?`
            )}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                const restored = recoverableAutosave.project;
                loadProject(restored, null);
                setRecoverableAutosave(null);
                backend.clearAutosave().catch(() => {});
                try { localStorage.removeItem(AUTOSAVE_KEY); } catch {}
                checkMissingAssets(restored);
                showToast('success', bi('已从自动快照恢复工程', 'Project restored from autosave'));
              }}
              className="px-2.5 py-0.5 rounded bg-amber-400 text-[#09090b] font-semibold hover:bg-amber-300"
            >
              {bi('立即恢复', 'Restore')}
            </button>
            <button
              onClick={() => {
                setRecoverableAutosave(null);
                backend.clearAutosave().catch(() => {});
                try { localStorage.removeItem(AUTOSAVE_KEY); } catch {}
              }}
              className="px-2 py-0.5 rounded bg-[#222226] text-zinc-300 hover:text-white"
            >
              {bi('忽略', 'Dismiss')}
            </button>
          </div>
        </div>
      )}

      {/* 素材丢失提示：按文件名批量重新定位，避免导出时才发现断链 */}
      {missingAssets.length > 0 && (
        <div className="px-3 py-1.5 bg-rose-500/15 border-b border-rose-500/30 flex items-center justify-between text-[11px] text-rose-200">
          <span className="truncate">
            {bi(
              `检测到 ${missingAssets.length} 个素材文件丢失（已被移动或删除），导出前请重新定位：${missingAssets[0]}`,
              `${missingAssets.length} media file(s) missing (moved or deleted). Relink before export: ${missingAssets[0]}`
            )}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={handleRelinkAssets}
              className="px-2.5 py-0.5 rounded bg-rose-400 text-[#09090b] font-semibold hover:bg-rose-300"
            >
              {bi('重新定位', 'Relink')}
            </button>
            <button
              onClick={() => setMissingAssets([])}
              className="px-2 py-0.5 rounded bg-[#222226] text-zinc-300 hover:text-white"
            >
              {bi('忽略', 'Dismiss')}
            </button>
          </div>
        </div>
      )}

      <main className="flex-1 min-h-0 flex overflow-hidden">
        <MediaBin
          onOpenCueStudio={() => setCueStudioOpen(true)}
          onOpenTtsStudio={() => setTtsOpen(true)}
          onOpenTitleCard={() => setTitleCardOpen(true)}
          onOpenHtmlMotion={() => {
            setEditingHtmlAsset(null);
            setHtmlMotionOpen(true);
          }}
          onEditHtmlAsset={(asset) => {
            setEditingHtmlAsset(asset);
            setHtmlMotionOpen(true);
          }}
          onOpenWidgets={() => setWidgetsOpen(true)}
          onOpenCoverStudio={() => setCoverStudioOpen(true)}
          onOpenAutoVideoWizard={() => setAutoVideoOpen(true)}
          onOpenAutoBroll={() => setAutoBrollOpen(true)}
          onOpenAutoHighlights={() => setAutoHighlightsOpen(true)}
        />
        <div className="relative flex-1 min-w-0 flex">
          <PreviewCanvas />
          {project.timeline.mainTrack.length === 0 && !welcomeDismissed && (
            <Suspense fallback={null}>
              <WelcomeHub
                onRecord={() => setRecordOpen(true)}
                onImportPpt={() => setCueStudioOpen(true)}
                onOpenAutoWizard={() => setAutoVideoOpen(true)}
                onOpenCoverStudio={() => setCoverStudioOpen(true)}
                onOpenRecent={() => setRecentOpen(true)}
                onDismiss={() => setWelcomeDismissed(true)}
              />
            </Suspense>
          )}
        </div>
        <InspectorPanel
          onOpenFaceSwapSettings={() => {
            setSettingsTab('faceswap');
            setSettingsOpen(true);
          }}
          onEditHtmlAsset={(asset) => {
            setEditingHtmlAsset(asset);
            setHtmlMotionOpen(true);
          }}
        />
      </main>

      <Timeline onOpenAiAlign={() => setAiAlignOpen(true)} />

      <Suspense fallback={null}>
        {settingsOpen && (
          <SettingsModal
            open={settingsOpen}
            initialTab={settingsTab}
            onClose={() => setSettingsOpen(false)}
          />
        )}
        {aiAlignOpen && (
          <AiAlignModal
            open={aiAlignOpen}
            onClose={() => setAiAlignOpen(false)}
            onOpenWhisperSettings={() => {
              setSettingsTab('whisper');
              setSettingsOpen(true);
            }}
          />
        )}
        {cueStudioOpen && (
          <CueStudioModal
            open={cueStudioOpen}
            onClose={() => setCueStudioOpen(false)}
          />
        )}
        {ttsOpen && (
          <TtsStudioModal
            open={ttsOpen}
            onClose={() => setTtsOpen(false)}
          />
        )}
        {recordOpen && (
          <RecordStudioModal
            open={recordOpen}
            onClose={() => setRecordOpen(false)}
            onOpenSettings={() => {
              setSettingsTab('ffmpeg');
              setSettingsOpen(true);
            }}
            onOpenFaceSwapSettings={() => {
              setSettingsTab('faceswap');
              setSettingsOpen(true);
            }}
          />
        )}
        {exportOpen && (
          <ExportModal
            open={exportOpen}
            onClose={() => setExportOpen(false)}
            onOpenSettings={() => {
              setSettingsTab('ffmpeg');
              setSettingsOpen(true);
            }}
          />
        )}
        {templatesOpen && (
          <TemplateModal
            open={templatesOpen}
            onClose={() => setTemplatesOpen(false)}
          />
        )}
        {shortcutsOpen && (
          <ShortcutsModal
            open={shortcutsOpen}
            onClose={() => setShortcutsOpen(false)}
          />
        )}
        {titleCardOpen && (
          <TitleCardModal
            open={titleCardOpen}
            onClose={() => setTitleCardOpen(false)}
          />
        )}
        {htmlMotionOpen && (
          <HtmlMotionModal
            open={htmlMotionOpen}
            editingAsset={editingHtmlAsset}
            onClose={() => {
              setHtmlMotionOpen(false);
              setEditingHtmlAsset(null);
            }}
          />
        )}
        {recentOpen && (
          <RecentProjectsModal
            open={recentOpen}
            onClose={() => setRecentOpen(false)}
          />
        )}
        {coverStudioOpen && (
          <CoverStudioModal
            open={coverStudioOpen}
            onClose={() => setCoverStudioOpen(false)}
          />
        )}
        {autoVideoOpen && (
          <AutoVideoWizardModal
            open={autoVideoOpen}
            onClose={() => setAutoVideoOpen(false)}
            onOpenTtsAfter={() => setTtsOpen(true)}
          />
        )}
        {autoBrollOpen && (
          <AutoBrollModal
            open={autoBrollOpen}
            onClose={() => setAutoBrollOpen(false)}
          />
        )}
        {autoHighlightsOpen && (
          <AutoHighlightsModal
            open={autoHighlightsOpen}
            onClose={() => setAutoHighlightsOpen(false)}
          />
        )}
        {widgetsOpen && (
          <CreatorWidgetsModal
            open={widgetsOpen}
            onClose={() => setWidgetsOpen(false)}
          />
        )}
        {pasteAttributesOpen && (
          <PasteAttributesModal
            open={pasteAttributesOpen}
            onClose={() => setPasteAttributesOpen(false)}
          />
        )}
        {aiCommandOpen && (
          <AiCommandModal
            open={aiCommandOpen}
            onClose={() => setAiCommandOpen(false)}
          />
        )}
      </Suspense>

      {/* 全局悬浮消息提示 */}
      {toast && (
        <div
          className={`fixed top-12 left-1/2 -translate-x-1/2 z-[60] px-3.5 py-2 rounded-md border shadow-2xl flex items-center gap-2 text-xs ${
            toast.type === 'success'
              ? 'bg-[#18181b] border-emerald-500/40 text-zinc-100'
              : toast.type === 'error'
                ? 'bg-[#1c1517] border-red-500/45 text-red-100'
                : 'bg-[#18181b] border-[#323238] text-zinc-100'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          ) : toast.type === 'error' ? (
            <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
          ) : (
            <Info className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          )}
          <span className="max-w-[520px]">{toast.text}</span>
          <button
            onClick={clearToast}
            className="ml-1 text-zinc-500 hover:text-zinc-200"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {/* Camtasia 风格全局文件拖放导入提示遮罩 */}
      {isDragOver && (
        <div className="pointer-events-none fixed inset-3 z-50 rounded-2xl border-2 border-dashed border-sky-400 bg-sky-500/12 backdrop-blur-[2px] flex flex-col items-center justify-center gap-3 shadow-2xl">
          <div className="w-14 h-14 rounded-2xl bg-sky-500/20 border border-sky-400/40 flex items-center justify-center text-sky-300">
            <Upload className="w-7 h-7" />
          </div>
          <div className="text-center space-y-1">
            <p className="text-base font-semibold text-sky-100">
              {bi('松开以导入到素材库', 'Drop files to import into Media Bin')}
            </p>
            <p className="text-xs text-sky-200/80">
              {bi(
                '支持 PPT / PDF / 图片 / 视频 / 音频',
                'Supports PPT / PDF / Images / Video / Audio'
              )}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
