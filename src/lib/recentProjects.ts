/**
 * 最近工程历史本地持久化（独立模块避免动态/静态混用破坏 Vite 分包）
 */

export interface RecentProjectEntry {
  path: string;
  name: string;
  folder?: string;
  openedAt: string;
}

export const RECENT_PROJECTS_KEY = 'louisflow.recentProjects.v1';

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

export function saveRecentProjects(entries: RecentProjectEntry[]): void {
  try {
    localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(entries));
  } catch {
    // 忽略 storage 限制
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
  saveRecentProjects(next);
}
