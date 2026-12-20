import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

import { AiAlignModal } from './components/AiAlignModal';
import { CueStudioModal } from './components/CueStudioModal';
import { ExportModal } from './components/ExportModal';
import { InspectorPanel } from './components/InspectorPanel';
import { MediaBin } from './components/MediaBin';
import { PreviewCanvas } from './components/PreviewCanvas';
import { RecordStudioModal } from './components/RecordStudioModal';
import { SettingsModal } from './components/SettingsModal';
import { Timeline } from './components/Timeline';
import { TopToolbar } from './components/TopToolbar';
import { usePlaybackEngine } from './hooks/usePlaybackEngine';
import { useI18n } from './lib/i18n';
import {
  backend,
  isTauriRuntime,
  pickProjectOpenPath,
  pickProjectSavePath,
} from './lib/tauri';
import { useProjectStore } from './store/useProjectStore';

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

  useEffect(() => {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    document.title =
      locale === 'zh'
        ? 'LouisFlow — PPT 语音视频剪辑工作室'
        : 'LouisFlow — PPT & Voice Video Studio';
  }, [locale]);

  const toast = useProjectStore((s) => s.toast);
  const clearToast = useProjectStore((s) => s.clearToast);
  const showToast = useProjectStore((s) => s.showToast);
  const setDepsStatus = useProjectStore((s) => s.setDepsStatus);
  const loadProject = useProjectStore((s) => s.loadProject);
  const markSaved = useProjectStore((s) => s.markSaved);

  // 启动时自动检测一次 FFmpeg / PowerPoint 依赖状态
  useEffect(() => {
    if (!isTauriRuntime()) return;
    backend
      .checkDeps()
      .then(setDepsStatus)
      .catch(() => {
        // 忽略启动检测偶发失败，用户可在设置面板重新检测
      });
  }, [setDepsStatus]);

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
      const proj = await backend.loadProject(path);
      loadProject(proj, path);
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
      showToast('success', bi('工程已保存', 'Project saved'));
    } catch (err) {
      showToast('error', bi(`保存工程失败：${String(err)}`, `Failed to save project: ${String(err)}`));
    }
  };

  // 全局剪辑快捷键
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const s = useProjectStore.getState();
      if (e.code === 'Space') {
        e.preventDefault();
        if (s.getTotalDurationMs() > 0) {
          if (!s.isPlaying && s.playheadMs >= s.getTotalDurationMs() - 50) {
            s.setPlayheadMs(0);
          }
          s.setIsPlaying(!s.isPlaying);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSaveProject();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        s.undo();
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))
      ) {
        e.preventDefault();
        s.redo();
      } else if (
        (e.key.toLowerCase() === 's' && !e.ctrlKey && !e.metaKey) ||
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b')
      ) {
        e.preventDefault();
        s.splitSelectedAtPlayhead();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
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
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (s.selection.kind === 'main') {
          s.deleteMainClip(s.selection.id);
        } else if (s.selection.kind === 'overlay') {
          s.deleteOverlayClip(s.selection.id);
        } else if (s.selection.kind === 'voice' || s.selection.kind === 'bgm') {
          s.deleteAudioClip(s.selection.kind, s.selection.id);
        } else if (s.selection.kind === 'subtitle') {
          s.deleteSubtitle(s.selection.id);
        }
      } else if (e.key === 'Home') {
        s.setPlayheadMs(0);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#111113] text-zinc-200 overflow-hidden">
      <TopToolbar
        onOpenProject={handleOpenProject}
        onSaveProject={handleSaveProject}
        onOpenSettings={() => {
          setSettingsTab('ffmpeg');
          setSettingsOpen(true);
        }}
        onOpenRecord={() => setRecordOpen(true)}
        onOpenExport={() => setExportOpen(true)}
      />

      <main className="flex-1 min-h-0 flex overflow-hidden">
        <MediaBin onOpenCueStudio={() => setCueStudioOpen(true)} />
        <PreviewCanvas />
        <InspectorPanel
          onOpenFaceSwapSettings={() => {
            setSettingsTab('faceswap');
            setSettingsOpen(true);
          }}
        />
      </main>

      <Timeline onOpenAiAlign={() => setAiAlignOpen(true)} />

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={() => setSettingsOpen(false)}
      />
      <AiAlignModal
        open={aiAlignOpen}
        onClose={() => setAiAlignOpen(false)}
        onOpenWhisperSettings={() => {
          setSettingsTab('whisper');
          setSettingsOpen(true);
        }}
      />
      <CueStudioModal
        open={cueStudioOpen}
        onClose={() => setCueStudioOpen(false)}
      />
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
      <ExportModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        onOpenSettings={() => {
          setSettingsTab('ffmpeg');
          setSettingsOpen(true);
        }}
      />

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
    </div>
  );
}
