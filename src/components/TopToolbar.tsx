import { useState } from 'react';
import {
  CircleDot,
  Download,
  FilePlus2,
  FolderArchive,
  FolderOpen,
  Languages,
  Redo2,
  Save,
  Settings,
  Undo2,
} from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { useProjectStore } from '../store/useProjectStore';

/**
 * 顶部主工具栏组件（专业桌面非编风格）
 * 中性炭黑顶栏 + 克制图标按钮 + 独立红点录制入口 + 高对比纯白导出主按钮。
 *
 * @author luyongqiang
 * @date 2026-12-20
 */

interface TopToolbarProps {
  onOpenProject: () => void;
  onSaveProject: () => void;
  onPackageProject: () => void;
  onOpenSettings: () => void;
  onOpenRecord: () => void;
  onOpenExport: () => void;
}

export function TopToolbar({
  onOpenProject,
  onSaveProject,
  onPackageProject,
  onOpenSettings,
  onOpenRecord,
  onOpenExport,
}: TopToolbarProps) {
  const { locale, toggleLocale, bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const dirty = useProjectStore((s) => s.dirty);
  const depsStatus = useProjectStore((s) => s.depsStatus);
  const canUndo = useProjectStore((s) => s.historyPast.length > 0);
  const canRedo = useProjectStore((s) => s.historyFuture.length > 0);
  const undo = useProjectStore((s) => s.undo);
  const redo = useProjectStore((s) => s.redo);
  const newProject = useProjectStore((s) => s.newProject);
  const updateMeta = useProjectStore((s) => s.updateMeta);

  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(project.meta.name);

  const commitName = () => {
    setEditingName(false);
    const trimmed = draftName.trim();
    if (trimmed && trimmed !== project.meta.name) {
      updateMeta({ name: trimmed });
    }
  };

  const ffmpegReady = depsStatus?.ffmpegAvailable ?? false;

  return (
    <header className="h-11 shrink-0 bg-[#161618] border-b border-[#252529] px-3 flex items-center justify-between gap-3">
      {/* 左侧：克制几何标志 + 工程名 */}
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="flex items-center gap-2 select-none">
          <div className="w-6 h-6 rounded bg-zinc-100 text-[#09090b] flex items-center justify-center">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.5" y="2.5" width="4" height="11" rx="1" fill="currentColor" />
              <rect x="7" y="2.5" width="7.5" height="4.5" rx="1" fill="currentColor" opacity="0.85" />
              <rect x="7" y="9" width="5" height="4.5" rx="1" fill="currentColor" opacity="0.45" />
            </svg>
          </div>
          <span className="font-semibold tracking-tight text-[13px] text-zinc-100">
            LouisFlow
          </span>
        </div>

        <span className="text-zinc-700 text-xs select-none">/</span>

        {editingName ? (
          <input
            autoFocus
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitName();
              if (e.key === 'Escape') setEditingName(false);
            }}
            className="bg-[#111113] border border-zinc-500 rounded px-2 py-0.5 text-xs text-zinc-100 outline-none w-48"
          />
        ) : (
          <button
            onClick={() => {
              setDraftName(project.meta.name);
              setEditingName(true);
            }}
            title={bi('点击重命名工程', 'Click to rename project')}
            className="text-xs text-zinc-300 hover:text-white px-1.5 py-1 rounded hover:bg-[#222226] truncate max-w-[220px] flex items-center gap-1.5 transition"
          >
            <span className="truncate">{project.meta.name}</span>
            {dirty && (
              <span
                className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"
                title={bi('有未保存修改', 'Unsaved changes')}
              />
            )}
          </button>
        )}
      </div>

      {/* 中间：文件与撤销/重做 */}
      <div className="flex items-center gap-0.5">
        <button
          onClick={() => {
            if (
              !dirty ||
              window.confirm(
                bi(
                  '当前工程有未保存修改，确定要新建空白工程吗？',
                  'You have unsaved changes. Create a new blank project?'
                )
              )
            ) {
              newProject();
            }
          }}
          className="px-2 py-1 rounded text-xs text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1.5 transition"
          title={bi('新建工程', 'New Project')}
        >
          <FilePlus2 className="w-3.5 h-3.5" />
          <span className="hidden md:inline">{bi('新建', 'New')}</span>
        </button>
        <button
          onClick={onOpenProject}
          className="px-2 py-1 rounded text-xs text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1.5 transition"
          title={bi('打开 .lflow 工程', 'Open .lflow Project')}
        >
          <FolderOpen className="w-3.5 h-3.5" />
          <span className="hidden md:inline">{bi('打开', 'Open')}</span>
        </button>
        <button
          onClick={onSaveProject}
          className="px-2 py-1 rounded text-xs text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1.5 transition"
          title={bi('保存工程 (Ctrl+S)', 'Save Project (Ctrl+S)')}
        >
          <Save className="w-3.5 h-3.5" />
          <span className="hidden md:inline">{bi('保存', 'Save')}</span>
        </button>
        <button
          onClick={onPackageProject}
          className="px-2 py-1 rounded text-xs text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1.5 transition"
          title={bi('离线打包工程与全部素材（防移动断链）', 'Consolidate & Package Project + Media')}
        >
          <FolderArchive className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">{bi('打包', 'Bundle')}</span>
        </button>

        <div className="h-3.5 w-px bg-[#28282d] mx-1.5" />

        <button
          onClick={undo}
          disabled={!canUndo}
          className="p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] disabled:opacity-25 disabled:pointer-events-none transition"
          title={bi('撤销 (Ctrl+Z)', 'Undo (Ctrl+Z)')}
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={redo}
          disabled={!canRedo}
          className="p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] disabled:opacity-25 disabled:pointer-events-none transition"
          title={bi('重做 (Ctrl+Y)', 'Redo (Ctrl+Y)')}
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 右侧：语言 / 引擎状态 / 录制 / 导出 */}
      <div className="flex items-center gap-1.5">
        <button
          onClick={toggleLocale}
          className="px-2 py-1 rounded text-[11px] font-medium text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1 transition"
          title={bi('切换界面语言（中文 / English）', 'Switch Language (中文 / English)')}
        >
          <Languages className="w-3.5 h-3.5" />
          <span>{locale === 'zh' ? 'EN' : '中文'}</span>
        </button>

        <button
          onClick={onOpenSettings}
          className="px-2 py-1 rounded text-[11px] text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1.5 transition"
          title={bi('管理 FFmpeg / PowerPoint 引擎依赖', 'Manage FFmpeg / PowerPoint Dependencies')}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              ffmpegReady ? 'bg-emerald-500' : 'bg-amber-400'
            }`}
          />
          <span className="hidden sm:inline">
            {ffmpegReady ? bi('引擎就绪', 'Ready') : bi('缺少 FFmpeg', 'No FFmpeg')}
          </span>
          <Settings className="w-3.5 h-3.5" />
        </button>

        <div className="h-3.5 w-px bg-[#28282d] mx-0.5" />

        <button
          onClick={onOpenRecord}
          className="px-2.5 py-1 rounded text-xs font-medium text-zinc-100 bg-[#222226] hover:bg-[#2c2c32] border border-[#323238] flex items-center gap-1.5 transition"
          title={bi('多路同步录制（录屏 / 摄像头人脸居中 / 麦克风）', 'Multi-track Studio Recording')}
        >
          <CircleDot className="w-3.5 h-3.5 text-red-500" />
          <span>{bi('录制', 'Record')}</span>
        </button>

        <button
          onClick={onOpenExport}
          className="px-3 py-1 rounded text-xs font-medium text-[#09090b] bg-zinc-100 hover:bg-white flex items-center gap-1.5 transition"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{bi('导出', 'Export')}</span>
        </button>
      </div>
    </header>
  );
}
