import { useEffect, useState } from 'react';
import { Keyboard, RotateCcw, X } from 'lucide-react';

import { useI18n } from '../lib/i18n';
import {
  SHORTCUT_DEFS,
  collectShortcutConflicts,
  findShortcutConflict,
  formatKeyEventCombo,
  formatShortcutLabel,
  loadCustomShortcuts,
  saveCustomShortcuts,
  type ShortcutActionId,
  type ShortcutMap,
} from '../lib/shortcuts';

/**
 * 剪辑快捷键速查与自定义改键弹窗（按 ? 键快速呼出）
 * 点击任意快捷键键位即可重新录制并持久化至 localStorage。
 */

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  const { bi } = useI18n();
  const [overrides, setOverrides] = useState<ShortcutMap>(() => loadCustomShortcuts());
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent);

  useEffect(() => {
    if (!open || !recordingId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingId(null);
        setConflictError(null);
        return;
      }
      const combo = formatKeyEventCombo(e);
      if (!combo) return;
      // 改键前先做冲突与内置保留键检查，避免保存后按键被其他分支遮蔽导致静默失效
      const conflict = findShortcutConflict(combo, recordingId, overrides);
      if (conflict) {
        const desc = bi(conflict.zh, conflict.en);
        setConflictError(
          conflict.kind === 'reserved'
            ? bi(
                `「${combo}」是内置快捷键（${desc}），不可绑定。请换一组键，或按 Esc 取消。`,
                `"${combo}" is reserved for a built-in shortcut (${desc}). Choose another combo or press Esc.`
              )
            : bi(
                `「${combo}」已被「${desc}」占用，请换一组键，或按 Esc 取消。`,
                `"${combo}" is already assigned to "${desc}". Choose another combo or press Esc.`
              )
        );
        return;
      }
      const next: ShortcutMap = { ...overrides, [recordingId]: combo };
      setOverrides(next);
      saveCustomShortcuts(next);
      setRecordingId(null);
      setConflictError(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, recordingId, overrides, bi]);

  if (!open) return null;

  const groups: Array<{ id: 'playback' | 'edit' | 'project'; title: string }> = [
    { id: 'playback', title: bi('播放与导航', 'Playback & Navigation') },
    { id: 'edit', title: bi('高效剪辑与标记', 'Editing & Markers') },
    { id: 'project', title: bi('AI 助手与工程', 'AI & Project') },
  ];

  const hasOverrides = Object.keys(overrides).length > 0;
  const existingConflicts = collectShortcutConflicts(overrides);

  return (
    <div
      onClick={() => {
        setRecordingId(null);
        setConflictError(null);
        onClose();
      }}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg bg-[#18181b] border border-[#2c2c32] rounded-xl shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-3.5 border-b border-[#26262c] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-zinc-200" />
            <h2 className="text-sm font-semibold text-zinc-100">
              {bi('快捷键速查与自定义改键', 'Keyboard Shortcuts')}
            </h2>
          </div>
          <div className="flex items-center gap-1.5">
            {hasOverrides && (
              <button
                onClick={() => {
                  setOverrides({});
                  saveCustomShortcuts({});
                  setRecordingId(null);
                  setConflictError(null);
                }}
                className="px-2 py-1 rounded text-[10px] text-zinc-300 hover:text-white hover:bg-[#27272c] flex items-center gap-1"
                title={bi('恢复全部默认快捷键', 'Reset all shortcuts to default')}
              >
                <RotateCcw className="w-3 h-3" />
                {bi('恢复默认', 'Reset')}
              </button>
            )}
            <button
              onClick={() => {
                setRecordingId(null);
                setConflictError(null);
                onClose();
              }}
              className="p-1 rounded text-zinc-400 hover:text-white hover:bg-[#27272c]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          <p className="text-[11px] text-zinc-400">
            {bi(
              '点击右侧键位并按下新组合键即可改键（Esc 取消录制）。J/K/L、Delete 等内置快捷键已保留不可占用。',
              'Click a key badge to remap (Esc cancels). Built-in shortcuts like J/K/L and Delete are protected.'
            )}
          </p>

          {conflictError && (
            <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-200">
              {conflictError}
            </div>
          )}

          {existingConflicts.length > 0 && (
            <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200">
              {bi(
                '检测到现有快捷键存在冲突或占用了内置键位，点击右上角「恢复默认」可一键修复。',
                'Existing shortcut overrides conflict with other actions or reserved keys. Use Reset above to fix.'
              )}
            </div>
          )}

          {groups.map((g) => (
            <div key={g.id} className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
                {g.title}
              </div>
              <div className="bg-[#121215] border border-[#25252b] rounded-lg divide-y divide-[#202026]">
                {SHORTCUT_DEFS.filter((d) => d.group === g.id).map((def) => {
                  const isRec = recordingId === def.id;
                  const val = overrides[def.id] ?? def.defaultKey;
                  const isCustom = Boolean(overrides[def.id]);
                  return (
                    <div
                      key={def.id}
                      className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                    >
                      <span className="text-zinc-300">{bi(def.zh, def.en)}</span>
                      <button
                        onClick={() => {
                          setRecordingId(isRec ? null : def.id);
                          setConflictError(null);
                        }}
                        className={`px-2 py-0.5 rounded border font-mono text-[11px] transition ${
                          isRec
                            ? 'bg-indigo-500/30 border-indigo-400 text-indigo-100 animate-pulse'
                            : isCustom
                              ? 'bg-emerald-500/15 border-emerald-400/50 text-emerald-200 hover:bg-emerald-500/25'
                              : 'bg-[#23232a] border-[#34343e] text-zinc-100 hover:border-indigo-400/60'
                        }`}
                      >
                        {isRec ? bi('请按键…', 'Press key…') : formatShortcutLabel(val, isMac)}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          <div className="text-[10px] text-zinc-500 pt-1">
            {bi(
              '注：Ctrl+滚轮缩放、Alt+拖拽关闭磁吸、Delete 删除与 ? 唤起本窗口为系统保留快捷键。',
              'Note: Ctrl+Wheel zoom, Alt+Drag bypass snap, Delete, and ? remain system defaults.'
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
