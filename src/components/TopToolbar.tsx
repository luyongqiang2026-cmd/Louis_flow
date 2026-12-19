import { useState } from 'react';
import {
  CheckCircle2,
  Download,
  FilePlus2,
  FolderOpen,
  Redo2,
  Save,
  Settings,
  Sparkles,
  Undo2,
  AlertTriangle,
} from 'lucide-react';

import { useProjectStore } from '../store/useProjectStore';

/**
 * 顶部主工具栏组件
 * 提供工程新建/打开/保存、撤销/重做、工程名快捷重命名、外部依赖状态指示以及导出视频入口。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

interface TopToolbarProps {
  onOpenProject: () => void;
  onSaveProject: () => void;
  onOpenSettings: () => void;
  onOpenExport: () => void;
}

export function TopToolbar({
  onOpenProject,
  onSaveProject,
  onOpenSettings,
  onOpenExport,
}: TopToolbarProps) {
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
    <header className="h-12 shrink-0 bg-[#14171d] border-b border-[#252a35] px-3 flex items-center justify-between gap-3">
      {/* 左侧品牌与工程名称 */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2 select-none">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-indigo-500 to-violet-500 flex items-center justify-center shadow-lg shadow-violet-900/30">
            <Sparkles className="w-4 h-4 text-white" />
          </div>
          <span className="font-semibold tracking-tight text-sm text-white">
            LouisFlow
          </span>
        </div>

        <div className="h-4 w-px bg-[#252a35]" />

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
            className="bg-[#0e1014] border border-violet-500/70 rounded px-2 py-0.5 text-xs text-zinc-100 outline-none w-48"
          />
        ) : (
          <button
            onClick={() => {
              setDraftName(project.meta.name);
              setEditingName(true);
            }}
            title="点击重命名工程"
            className="text-xs text-zinc-200 hover:text-white px-2 py-1 rounded hover:bg-white/5 truncate max-w-[220px] flex items-center gap-1.5"
          >
            <span className="truncate">{project.meta.name}</span>
            {dirty && (
              <span
                className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"
                title="有未保存修改"
              />
            )}
          </button>
        )}
      </div>

      {/* 中间文件与历史快捷操作 */}
      <div className="flex items-center gap-1">
        <button
          onClick={() => {
            if (!dirty || window.confirm('当前工程有未保存修改，确定要新建空白工程吗？')) {
              newProject();
            }
          }}
          className="px-2.5 py-1.5 rounded-md text-xs text-zinc-300 hover:text-white hover:bg-white/5 flex items-center gap-1.5 transition"
          title="新建工程"
        >
          <FilePlus2 className="w-3.5 h-3.5" />
          <span className="hidden md:inline">新建</span>
        </button>
        <button
          onClick={onOpenProject}
          className="px-2.5 py-1.5 rounded-md text-xs text-zinc-300 hover:text-white hover:bg-white/5 flex items-center gap-1.5 transition"
          title="打开 .lflow 工程"
        >
          <FolderOpen className="w-3.5 h-3.5" />
          <span className="hidden md:inline">打开</span>
        </button>
        <button
          onClick={onSaveProject}
          className="px-2.5 py-1.5 rounded-md text-xs text-zinc-300 hover:text-white hover:bg-white/5 flex items-center gap-1.5 transition"
          title="保存工程 (Ctrl+S)"
        >
          <Save className="w-3.5 h-3.5" />
          <span className="hidden md:inline">保存</span>
        </button>

        <div className="h-4 w-px bg-[#252a35] mx-1.5" />

        <button
          onClick={undo}
          disabled={!canUndo}
          className="p-1.5 rounded-md text-zinc-300 hover:text-white hover:bg-white/5 disabled:opacity-30 disabled:pointer-events-none transition"
          title="撤销 (Ctrl+Z)"
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={redo}
          disabled={!canRedo}
          className="p-1.5 rounded-md text-zinc-300 hover:text-white hover:bg-white/5 disabled:opacity-30 disabled:pointer-events-none transition"
          title="重做 (Ctrl+Y)"
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 右侧依赖状态与导出按钮 */}
      <div className="flex items-center gap-2">
        <button
          onClick={onOpenSettings}
          className={`px-2.5 py-1.5 rounded-full text-[11px] font-medium border flex items-center gap-1.5 transition ${
            ffmpegReady
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20'
              : 'bg-amber-500/10 border-amber-500/35 text-amber-300 hover:bg-amber-500/20'
          }`}
          title="管理 FFmpeg / PowerPoint 引擎依赖"
        >
          {ffmpegReady ? (
            <CheckCircle2 className="w-3.5 h-3.5" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5" />
          )}
          <span>{ffmpegReady ? '引擎就绪' : '缺少 FFmpeg'}</span>
          <Settings className="w-3 h-3 opacity-70" />
        </button>

        <button
          onClick={onOpenExport}
          className="px-3.5 py-1.5 rounded-md text-xs font-medium text-white bg-gradient-to-r from-indigo-500 to-violet-500 hover:from-indigo-400 hover:to-violet-400 shadow-lg shadow-violet-900/30 flex items-center gap-1.5 transition active:scale-[0.98]"
        >
          <Download className="w-3.5 h-3.5" />
          <span>导出视频</span>
        </button>
      </div>
    </header>
  );
}
