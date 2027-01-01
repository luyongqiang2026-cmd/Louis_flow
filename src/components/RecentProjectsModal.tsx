import { useMemo, useState } from 'react';
import { Clock, FolderOpen, Search, Tag, Trash2, X } from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { backend } from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';

export interface RecentProjectEntry {
  path: string;
  name: string;
  folder?: string;
  openedAt: string;
}

const RECENT_PROJECTS_KEY = 'louisflow.recentProjects.v1';

export function loadRecentProjects(): RecentProjectEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_PROJECTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is RecentProjectEntry => Boolean(x && x.path && x.name));
  } catch {
    return [];
  }
}

export function recordRecentProject(path: string, name: string): void {
  if (!path) return;
  const existing = loadRecentProjects();
  const prev = existing.find((x) => x.path === path);
  const entry: RecentProjectEntry = {
    path,
    name: name || path.split(/[\\/]/).pop() || '未命名工程',
    folder: prev?.folder,
    openedAt: new Date().toISOString(),
  };
  const next = [entry, ...existing.filter((x) => x.path !== path)].slice(0, 30);
  try {
    localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(next));
  } catch {
    // 忽略 storage 限制
  }
}

interface RecentProjectsModalProps {
  open: boolean;
  onClose: () => void;
}

export function RecentProjectsModal({ open, onClose }: RecentProjectsModalProps) {
  const { bi } = useI18n();
  const loadProject = useProjectStore((s) => s.loadProject);
  const showToast = useProjectStore((s) => s.showToast);

  const [entries, setEntries] = useState<RecentProjectEntry[]>(() => loadRecentProjects());
  const [query, setQuery] = useState('');
  const [folderFilter, setFolderFilter] = useState<string>('ALL');
  const [openingPath, setOpeningPath] = useState<string | null>(null);

  const folders = useMemo(() => {
    const set = new Set<string>();
    entries.forEach((e) => {
      if (e.folder?.trim()) set.add(e.folder.trim());
    });
    return Array.from(set).sort();
  }, [entries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (folderFilter !== 'ALL' && (e.folder?.trim() || '') !== folderFilter) return false;
      if (!q) return true;
      return (
        e.name.toLowerCase().includes(q) ||
        e.path.toLowerCase().includes(q) ||
        (e.folder ?? '').toLowerCase().includes(q)
      );
    });
  }, [entries, query, folderFilter]);

  if (!open) return null;

  const persist = (next: RecentProjectEntry[]) => {
    setEntries(next);
    try {
      localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleOpen = async (entry: RecentProjectEntry) => {
    setOpeningPath(entry.path);
    try {
      const loaded = await backend.loadProject(entry.path);
      loadProject(loaded, entry.path);
      recordRecentProject(entry.path, loaded.meta.name);
      showToast('success', bi(`已打开工程「${loaded.meta.name}」`, `Opened "${loaded.meta.name}"`));
      onClose();
    } catch (err) {
      showToast('error', `${bi('打开工程失败：', 'Failed to open project: ')}${String(err)}`);
    } finally {
      setOpeningPath(null);
    }
  };

  const handleEditFolder = (entry: RecentProjectEntry) => {
    const nextFolder = window.prompt(
      bi('输入分组标签（留空取消分组）', 'Enter folder tag (leave empty to clear)'),
      entry.folder ?? ''
    );
    if (nextFolder === null) return;
    persist(
      entries.map((item) =>
        item.path === entry.path ? { ...item, folder: nextFolder.trim() || undefined } : item
      )
    );
  };

  const handleRemove = (path: string) => {
    persist(entries.filter((e) => e.path !== path));
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-xl max-h-[82vh] bg-[#161618] border border-[#2e2e34] rounded-xl shadow-2xl overflow-hidden flex flex-col">
        <div className="px-4 py-3 border-b border-[#252529] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-zinc-100">
              {bi('最近工程', 'Recent Projects')}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[#252529] text-zinc-400 hover:text-zinc-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 py-2.5 border-b border-[#252529] space-y-2 bg-[#131315]">
          <div className="flex items-center gap-2 bg-[#111113] border border-[#2e2e34] rounded-md px-2.5 py-1.5">
            <Search className="w-3.5 h-3.5 text-zinc-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={bi('搜索工程名称、路径或分组…', 'Search name, path, or tag…')}
              className="w-full bg-transparent text-xs text-zinc-100 outline-none placeholder:text-zinc-500"
            />
          </div>
          {folders.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              <button
                onClick={() => setFolderFilter('ALL')}
                className={`px-2 py-0.5 rounded text-[10px] border transition ${
                  folderFilter === 'ALL'
                    ? 'bg-sky-500/20 border-sky-400/60 text-sky-200'
                    : 'bg-[#1a1a1f] border-[#2e2e34] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {bi('全部', 'All')}
              </button>
              {folders.map((f) => (
                <button
                  key={f}
                  onClick={() => setFolderFilter(f)}
                  className={`px-2 py-0.5 rounded text-[10px] border transition ${
                    folderFilter === f
                      ? 'bg-sky-500/20 border-sky-400/60 text-sky-200'
                      : 'bg-[#1a1a1f] border-[#2e2e34] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-zinc-500">
              {bi('暂无匹配的最近工程记录（保存或打开 .lflow 工程后自动出现在此处）', 'No recent projects yet (saved or opened .lflow files appear here).')}
            </div>
          ) : (
            filtered.map((entry) => (
              <div
                key={entry.path}
                className="group flex items-center gap-2.5 px-3 py-2 rounded-lg bg-[#1b1b1f] hover:bg-[#222228] border border-[#2a2a31] transition"
              >
                <FolderOpen className="w-4 h-4 text-zinc-400 shrink-0" />
                <button
                  onClick={() => handleOpen(entry)}
                  disabled={openingPath === entry.path}
                  className="flex-1 min-w-0 text-left disabled:opacity-60"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-zinc-100 truncate">
                      {entry.name}
                    </span>
                    {entry.folder && (
                      <span className="px-1.5 py-0.2 rounded bg-sky-500/15 text-sky-300 text-[9px] shrink-0">
                        {entry.folder}
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-zinc-500 truncate">{entry.path}</div>
                </button>
                <span className="text-[9px] text-zinc-500 shrink-0 hidden sm:inline">
                  {new Date(entry.openedAt).toLocaleDateString()}
                </span>
                <button
                  onClick={() => handleEditFolder(entry)}
                  title={bi('设置分组标签', 'Set folder tag')}
                  className="p-1 rounded hover:bg-[#2f2f38] text-zinc-500 hover:text-sky-300 opacity-0 group-hover:opacity-100 transition"
                >
                  <Tag className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => handleRemove(entry.path)}
                  title={bi('从列表移除', 'Remove from list')}
                  className="p-1 rounded hover:bg-rose-500/20 text-zinc-500 hover:text-rose-300 opacity-0 group-hover:opacity-100 transition"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
