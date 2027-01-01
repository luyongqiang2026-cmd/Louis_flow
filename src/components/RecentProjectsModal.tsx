import { useMemo, useState } from 'react';
import { Check, Clock, FolderOpen, Search, Tag, Trash2, X } from 'lucide-react';

import { useI18n } from '../lib/i18n';
import {
  loadRecentProjects,
  recordRecentProject,
  saveRecentProjects,
  type RecentProjectEntry,
} from '../lib/recentProjects';
import { backend } from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';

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
  const [editingTagPath, setEditingTagPath] = useState<string | null>(null);
  const [tagDraft, setTagDraft] = useState('');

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
    saveRecentProjects(next);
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

  const handleSaveTag = (path: string) => {
    persist(
      entries.map((item) =>
        item.path === path ? { ...item, folder: tagDraft.trim() || undefined } : item
      )
    );
    setEditingTagPath(null);
    setTagDraft('');
  };

  const handleRemove = (path: string) => {
    persist(entries.filter((e) => e.path !== path));
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div
        className="w-full max-w-xl max-h-[82vh] rounded-xl shadow-2xl overflow-hidden flex flex-col border"
        style={{
          background: 'var(--bg-panel)',
          borderColor: 'var(--border-medium)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          className="px-4 py-3 border-b flex items-center justify-between"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-sky-500" />
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-strong)' }}>
              {bi('最近工程', 'Recent Projects')}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:opacity-80"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          className="px-4 py-2.5 border-b space-y-2"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-bar)' }}
        >
          <div
            className="flex items-center gap-2 border rounded-md px-2.5 py-1.5"
            style={{ background: 'var(--bg-well)', borderColor: 'var(--border-medium)' }}
          >
            <Search className="w-3.5 h-3.5" style={{ color: 'var(--text-faint)' }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={bi('搜索工程名称、路径或分组…', 'Search name, path, or tag…')}
              className="w-full bg-transparent text-xs outline-none"
              style={{ color: 'var(--text-primary)' }}
            />
          </div>
          {folders.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              <button
                onClick={() => setFolderFilter('ALL')}
                className={`px-2 py-0.5 rounded text-[10px] border transition ${
                  folderFilter === 'ALL'
                    ? 'bg-sky-500/20 border-sky-400/60 text-sky-500 font-medium'
                    : 'opacity-75 hover:opacity-100'
                }`}
                style={
                  folderFilter === 'ALL'
                    ? undefined
                    : {
                        background: 'var(--bg-elevated)',
                        borderColor: 'var(--border-medium)',
                        color: 'var(--text-secondary)',
                      }
                }
              >
                {bi('全部', 'All')}
              </button>
              {folders.map((f) => (
                <button
                  key={f}
                  onClick={() => setFolderFilter(f)}
                  className={`px-2 py-0.5 rounded text-[10px] border transition ${
                    folderFilter === f
                      ? 'bg-sky-500/20 border-sky-400/60 text-sky-500 font-medium'
                      : 'opacity-75 hover:opacity-100'
                  }`}
                  style={
                    folderFilter === f
                      ? undefined
                      : {
                          background: 'var(--bg-elevated)',
                          borderColor: 'var(--border-medium)',
                          color: 'var(--text-secondary)',
                        }
                  }
                >
                  {f}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: 'var(--text-faint)' }}>
              {bi(
                '暂无匹配的最近工程记录（保存或打开 .lflow 工程后自动出现在此处）',
                'No recent projects yet (saved or opened .lflow files appear here).'
              )}
            </div>
          ) : (
            filtered.map((entry) => (
              <div
                key={entry.path}
                className="group flex flex-col gap-1.5 px-3 py-2 rounded-lg border transition"
                style={{
                  background: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center gap-2.5">
                  <FolderOpen className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
                  <button
                    onClick={() => handleOpen(entry)}
                    disabled={openingPath === entry.path}
                    className="flex-1 min-w-0 text-left disabled:opacity-60"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className="text-xs font-medium truncate"
                        style={{ color: 'var(--text-strong)' }}
                      >
                        {entry.name}
                      </span>
                      {entry.folder && (
                        <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-500 text-[9px] shrink-0">
                          {entry.folder}
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] truncate" style={{ color: 'var(--text-faint)' }}>
                      {entry.path}
                    </div>
                  </button>
                  <span
                    className="text-[9px] shrink-0 hidden sm:inline"
                    style={{ color: 'var(--text-faint)' }}
                  >
                    {new Date(entry.openedAt).toLocaleDateString()}
                  </span>
                  <button
                    onClick={() => {
                      setEditingTagPath(editingTagPath === entry.path ? null : entry.path);
                      setTagDraft(entry.folder ?? '');
                    }}
                    title={bi('设置分组标签', 'Set folder tag')}
                    className="p-1 rounded hover:text-sky-500 opacity-70 group-hover:opacity-100 transition"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <Tag className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => handleRemove(entry.path)}
                    title={bi('从列表移除', 'Remove from list')}
                    className="p-1 rounded hover:text-rose-500 opacity-70 group-hover:opacity-100 transition"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                {editingTagPath === entry.path && (
                  <div className="flex items-center gap-1.5 pl-6">
                    <input
                      type="text"
                      value={tagDraft}
                      onChange={(e) => setTagDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleSaveTag(entry.path);
                        if (e.key === 'Escape') setEditingTagPath(null);
                      }}
                      placeholder={bi('分组标签（留空清除）', 'Folder tag (empty to clear)')}
                      autoFocus
                      className="flex-1 px-2 py-1 rounded border text-[11px] outline-none"
                      style={{
                        background: 'var(--bg-well)',
                        borderColor: 'var(--border-medium)',
                        color: 'var(--text-primary)',
                      }}
                    />
                    <button
                      onClick={() => handleSaveTag(entry.path)}
                      className="px-2 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white text-[10px] flex items-center gap-1"
                    >
                      <Check className="w-3 h-3" />
                      <span>{bi('保存', 'Save')}</span>
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
