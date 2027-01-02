import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Check,
  CircleDot,
  Clock,
  Contrast,
  Download,
  FilePlus2,
  FolderArchive,
  FolderOpen,
  Keyboard,
  Languages,
  LayoutTemplate,
  Moon,
  Redo2,
  Save,
  Settings,
  Sparkles,
  Sun,
  Undo2,
} from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { isTauriRuntime } from '../lib/tauri';
import { useTheme, type ThemeId } from '../lib/theme';
import { useProjectStore } from '../store/useProjectStore';

/**
 * 顶部主工具栏与一体化自定义标题栏组件（专业桌面非编风格）
 * 移除原生标题栏后，承担窗口空白区拖拽、双击最大化/还原及最小化/最大化/关闭控制，
 * 搭配中性炭黑顶栏、克制图标按钮、独立红点录制入口与高对比纯白导出主按钮。
 *
 * @author luyongqiang
 * @date 2026-12-26
 */

interface TopToolbarProps {
  onOpenProject: () => void;
  onOpenRecent?: () => void;
  onSaveProject: () => void;
  onPackageProject: () => void;
  onOpenTemplates: () => void;
  onOpenShortcuts: () => void;
  onOpenAiAssistant: () => void;
  onOpenSettings: () => void;
  onOpenRecord: () => void;
  onOpenExport: () => void;
}

export function TopToolbar({
  onOpenProject,
  onOpenRecent,
  onSaveProject,
  onPackageProject,
  onOpenTemplates,
  onOpenShortcuts,
  onOpenAiAssistant,
  onOpenSettings,
  onOpenRecord,
  onOpenExport,
}: TopToolbarProps) {
  const { locale, toggleLocale, bi } = useI18n();
  const { theme, currentOption: currentThemeOption, options: themeOptions, setTheme } = useTheme();
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);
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
  const inTauri = isTauriRuntime();
  const [isMaximized, setIsMaximized] = useState(false);

  // 点击外部或按 Escape 时自动收起主题切换菜单
  useEffect(() => {
    if (!themeMenuOpen) return;
    const handlePointerDown = (e: globalThis.MouseEvent) => {
      if (themeMenuRef.current && !themeMenuRef.current.contains(e.target as Node)) {
        setThemeMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setThemeMenuOpen(false);
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [themeMenuOpen]);

  const renderThemeIcon = (id: ThemeId) => {
    if (id === 'light') return <Sun className="w-3.5 h-3.5 text-amber-500" />;
    if (id === 'slate') return <Contrast className="w-3.5 h-3.5 text-sky-400" />;
    return <Moon className="w-3.5 h-3.5 text-indigo-400" />;
  };

  // 同步 Tauri 窗口的最大化状态，用于切换最大化/向下还原图标
  useEffect(() => {
    if (!inTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const win = getCurrentWindow();

    const syncMaximized = () => {
      win
        .isMaximized()
        .then((maximized) => {
          if (!disposed) setIsMaximized(maximized);
        })
        .catch(() => {});
    };

    syncMaximized();
    win
      .onResized(syncMaximized)
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [inTauri]);

  // 顶栏空白与标识区域支持按住拖拽移动窗口、双击切换最大化/还原（放行交互控件）
  const handleHeaderMouseDown = (e: MouseEvent<HTMLElement>) => {
    if (!inTauri || e.buttons !== 1) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, textarea, select, a, [data-no-drag]')) {
      return;
    }
    const win = getCurrentWindow();
    if (e.detail === 2) {
      win.toggleMaximize().catch(() => {});
    } else {
      win.startDragging().catch(() => {});
    }
  };

  const commitName = () => {
    setEditingName(false);
    const trimmed = draftName.trim();
    if (trimmed && trimmed !== project.meta.name) {
      updateMeta({ name: trimmed });
    }
  };

  const ffmpegReady = depsStatus?.ffmpegAvailable ?? false;
  const isMac =
    typeof navigator !== 'undefined' && /Mac|Darwin/i.test(navigator.platform || navigator.userAgent);

  return (
    <header
      onMouseDown={handleHeaderMouseDown}
      className={`h-11 shrink-0 bg-[#161618] border-b border-[#252529] pl-3 ${
        inTauri && !isMac ? 'pr-0' : 'pr-3'
      } flex items-center justify-between gap-2 whitespace-nowrap`}
    >
      {/* 左侧：macOS 交通灯窗口按钮（仅 macOS 桌面端）+ 梅花鹿应用标志 + 工程名 */}
      <div className="flex items-center gap-2.5 min-w-0">
        {inTauri && isMac && (
          <div className="flex items-center gap-1.5 mr-1 shrink-0">
            <button
              type="button"
              onClick={() => getCurrentWindow().close().catch(() => {})}
              title={bi('关闭', 'Close')}
              aria-label={bi('关闭', 'Close')}
              className="w-3 h-3 rounded-full bg-[#ff5f57] hover:brightness-90 border border-black/15 transition"
            />
            <button
              type="button"
              onClick={() => getCurrentWindow().minimize().catch(() => {})}
              title={bi('最小化', 'Minimize')}
              aria-label={bi('最小化', 'Minimize')}
              className="w-3 h-3 rounded-full bg-[#febc2e] hover:brightness-90 border border-black/15 transition"
            />
            <button
              type="button"
              onClick={() => getCurrentWindow().toggleMaximize().catch(() => {})}
              title={isMaximized ? bi('还原窗口', 'Restore') : bi('缩放最大化', 'Zoom')}
              aria-label={isMaximized ? bi('还原窗口', 'Restore') : bi('缩放最大化', 'Zoom')}
              className="w-3 h-3 rounded-full bg-[#28c840] hover:brightness-90 border border-black/15 transition"
            />
          </div>
        )}
        <div className="flex items-center gap-2 select-none">
          <img
            src="/logo.png"
            alt="LouisFlow"
            className="w-6 h-6 rounded-md object-contain shrink-0"
          />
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
      <div className="flex items-center gap-0.5 shrink-0">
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
          className="px-1.5 py-1 rounded-md text-xs text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1 whitespace-nowrap shrink-0 transition"
          title={bi('新建工程', 'New Project')}
        >
          <FilePlus2 className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden md:inline">{bi('新建', 'New')}</span>
        </button>
        <button
          onClick={onOpenProject}
          className="px-1.5 py-1 rounded-md text-xs text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1 whitespace-nowrap shrink-0 transition"
          title={bi('打开 .lflow 工程', 'Open .lflow Project')}
        >
          <FolderOpen className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden md:inline">{bi('打开', 'Open')}</span>
        </button>
        {onOpenRecent && (
          <button
            onClick={onOpenRecent}
            className="px-1.5 py-1 rounded-md text-xs text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1 whitespace-nowrap shrink-0 transition"
            title={bi('最近打开的工程', 'Recent Projects')}
          >
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden xl:inline">{bi('最近', 'Recent')}</span>
          </button>
        )}
        <button
          onClick={onSaveProject}
          className="px-1.5 py-1 rounded-md text-xs text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1 whitespace-nowrap shrink-0 transition"
          title={bi('保存工程 (Ctrl+S)', 'Save Project (Ctrl+S)')}
        >
          <Save className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden md:inline">{bi('保存', 'Save')}</span>
        </button>
        <button
          onClick={onPackageProject}
          className="px-1.5 py-1 rounded-md text-xs text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1 whitespace-nowrap shrink-0 transition"
          title={bi('离线打包工程与全部素材（防移动断链）', 'Consolidate & Package Project + Media')}
        >
          <FolderArchive className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden xl:inline">{bi('打包', 'Bundle')}</span>
        </button>
        <button
          onClick={onOpenTemplates}
          className="px-1.5 py-1 rounded-md text-xs text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1 whitespace-nowrap shrink-0 transition"
          title={bi('保存或复用系列视频工程模板（画幅/字幕/水印/转场）', 'Save or apply series project templates')}
        >
          <LayoutTemplate className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden xl:inline">{bi('模板', 'Templates')}</span>
        </button>

        <div className="h-3.5 w-px bg-[#28282d] mx-1" />

        <button
          onClick={undo}
          disabled={!canUndo}
          className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] disabled:opacity-25 disabled:pointer-events-none shrink-0 transition"
          title={bi('撤销 (Ctrl+Z)', 'Undo (Ctrl+Z)')}
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={redo}
          disabled={!canRedo}
          className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] disabled:opacity-25 disabled:pointer-events-none shrink-0 transition"
          title={bi('重做 (Ctrl+Y)', 'Redo (Ctrl+Y)')}
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 右侧：主题 / 语言 / 引擎状态 / 录制 / 导出 / 窗口控制 */}
      <div className="flex items-center gap-1 h-full shrink-0">
        {/* 显示主题一键切换下拉菜单 */}
        <div ref={themeMenuRef} data-no-drag className="relative shrink-0">
          <button
            type="button"
            onClick={() => setThemeMenuOpen((prev) => !prev)}
            className="px-2 py-1 rounded-md text-[11px] font-medium text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1 whitespace-nowrap shrink-0 transition"
            title={bi('切换界面显示主题', 'Switch Appearance Theme')}
            aria-haspopup="menu"
            aria-expanded={themeMenuOpen}
          >
            {renderThemeIcon(theme)}
            <span className="hidden sm:inline">
              {bi(currentThemeOption.shortZh, currentThemeOption.shortEn)}
            </span>
          </button>

          {themeMenuOpen && (
            <div
              role="menu"
              data-no-drag
              className="absolute right-0 top-full mt-1.5 w-72 rounded-xl bg-[#161618] border border-[#2e2e34] shadow-xl p-1.5 z-50"
            >
              <div className="px-2 py-1 text-[10px] font-medium text-zinc-500">
                {bi('界面显示主题', 'Appearance Theme')}
              </div>
              {themeOptions.map((opt) => {
                const active = opt.id === theme;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    onClick={() => {
                      setTheme(opt.id);
                      setThemeMenuOpen(false);
                    }}
                    className={`w-full px-2 py-1.5 rounded-lg flex items-center gap-2.5 text-left transition ${
                      active ? 'bg-[#222226]' : 'hover:bg-[#1f1f23]'
                    }`}
                  >
                    {/* 三色主题预览圆点 */}
                    <div className="flex items-center -space-x-1 shrink-0">
                      {opt.swatches.map((color, idx) => (
                        <span
                          key={idx}
                          className="w-3.5 h-3.5 rounded-full border border-black/20 shadow-xs"
                          style={{ backgroundColor: color }}
                        />
                      ))}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-[11px] font-medium text-zinc-100 leading-tight">
                        {bi(opt.nameZh, opt.nameEn)}
                      </div>
                      <div className="text-[10px] text-zinc-500 truncate mt-0.5">
                        {bi(opt.descZh, opt.descEn)}
                      </div>
                    </div>
                    {active && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <button
          onClick={onOpenAiAssistant}
          className="px-2 py-1 rounded-md text-[11px] font-medium text-indigo-300 hover:text-indigo-200 bg-indigo-500/10 hover:bg-indigo-500/20 border border-indigo-500/25 flex items-center gap-1 whitespace-nowrap shrink-0 transition"
          title={bi('打开 AI 剪辑助手（支持本地智能体与大模型 API，Ctrl+K）', 'Open AI Assistant (Local Agent & LLM API, Ctrl+K)')}
        >
          <Sparkles className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden sm:inline">{bi('AI 助手', 'AI Chat')}</span>
        </button>

        <button
          onClick={onOpenShortcuts}
          className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] shrink-0 transition"
          title={bi('剪辑快捷键一览 (?)', 'Keyboard Shortcuts (?)')}
        >
          <Keyboard className="w-3.5 h-3.5" />
        </button>

        <button
          onClick={toggleLocale}
          className="px-1.5 py-1 rounded-md text-[11px] font-medium text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1 whitespace-nowrap shrink-0 transition"
          title={bi('切换界面语言（中文 / English）', 'Switch Language (中文 / English)')}
        >
          <Languages className="w-3.5 h-3.5 shrink-0" />
          <span>{locale === 'zh' ? 'EN' : '中文'}</span>
        </button>

        <button
          onClick={onOpenSettings}
          className="px-1.5 py-1 rounded-md text-[11px] text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1 whitespace-nowrap shrink-0 transition"
          title={bi('管理 FFmpeg / PowerPoint 引擎依赖', 'Manage FFmpeg / PowerPoint Dependencies')}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              ffmpegReady ? 'bg-emerald-500' : 'bg-amber-400'
            }`}
          />
          <span className="hidden xl:inline">
            {ffmpegReady ? bi('引擎就绪', 'Ready') : bi('缺少 FFmpeg', 'No FFmpeg')}
          </span>
          <Settings className="w-3.5 h-3.5 shrink-0" />
        </button>

        <div className="h-3.5 w-px bg-[#28282d] mx-0.5 shrink-0" />

        <button
          onClick={onOpenRecord}
          className="px-2.5 py-1 rounded-lg text-xs font-medium text-rose-400 hover:text-rose-300 bg-rose-500/10 hover:bg-rose-500/18 border border-rose-500/30 flex items-center gap-1.5 whitespace-nowrap shrink-0 transition"
          title={bi('多路同步录制（录屏 / 摄像头人脸居中 / 麦克风）', 'Multi-track Studio Recording')}
        >
          <CircleDot className="w-3.5 h-3.5 text-rose-500 shrink-0" />
          <span>{bi('录制', 'Record')}</span>
        </button>

        <button
          onClick={onOpenExport}
          className="px-3 py-1 rounded-lg text-xs font-medium lf-cta-btn flex items-center gap-1.5 whitespace-nowrap shrink-0 transition"
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span>{bi('导出', 'Export')}</span>
        </button>

        {/* Windows / Linux 桌面环境下显示右侧窗口控制按钮（macOS 已在左上角显示交通灯按钮） */}
        {inTauri && !isMac && (
          <>
            <div className="h-4 w-px bg-[#28282d] ml-1.5" />
            <div className="flex items-center h-full">
              <button
                type="button"
                onClick={() => getCurrentWindow().minimize().catch(() => {})}
                title={bi('最小化', 'Minimize')}
                aria-label={bi('最小化', 'Minimize')}
                className="h-full w-11 flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-[#26262c] transition-colors"
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                  <line x1="0" y1="5" x2="10" y2="5" stroke="currentColor" strokeWidth="1" />
                </svg>
              </button>
              <button
                type="button"
                onClick={() => getCurrentWindow().toggleMaximize().catch(() => {})}
                title={
                  isMaximized
                    ? bi('向下还原', 'Restore Down')
                    : bi('最大化', 'Maximize')
                }
                aria-label={
                  isMaximized
                    ? bi('向下还原', 'Restore Down')
                    : bi('最大化', 'Maximize')
                }
                className="h-full w-11 flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-[#26262c] transition-colors"
              >
                {isMaximized ? (
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                    <path
                      d="M2.5 2.5V0.5H9.5V7.5H7.5"
                      stroke="currentColor"
                      strokeWidth="1"
                    />
                    <rect
                      x="0.5"
                      y="2.5"
                      width="7"
                      height="7"
                      stroke="currentColor"
                      strokeWidth="1"
                    />
                  </svg>
                ) : (
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                    <rect
                      x="0.5"
                      y="0.5"
                      width="9"
                      height="9"
                      stroke="currentColor"
                      strokeWidth="1"
                    />
                  </svg>
                )}
              </button>
              {/* 使用 close() 而非 destroy()，确保继续触发 App.tsx 中的未保存修改关闭确认拦截 */}
              <button
                type="button"
                onClick={() => getCurrentWindow().close().catch(() => {})}
                title={bi('关闭', 'Close')}
                aria-label={bi('关闭', 'Close')}
                className="h-full w-11 flex items-center justify-center text-zinc-400 hover:bg-[#e81123] hover:text-white transition-colors"
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                  <path
                    d="M0.5 0.5L9.5 9.5M9.5 0.5L0.5 9.5"
                    stroke="currentColor"
                    strokeWidth="1"
                  />
                </svg>
              </button>
            </div>
          </>
        )}
      </div>
    </header>
  );
}
