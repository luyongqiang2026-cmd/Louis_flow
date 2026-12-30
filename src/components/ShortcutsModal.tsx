import { Keyboard, X } from 'lucide-react';

import { useI18n } from '../lib/i18n';

/**
 * 剪辑快捷键速查弹窗（按 ? 键快速呼出）
 *
 * @author luyongqiang
 * @date 2026-12-27
 */

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  const { bi } = useI18n();
  if (!open) return null;

  const groups = [
    {
      title: bi('播放与时间轴导航', 'Playback & Navigation'),
      items: [
        { keys: 'Space / K', desc: bi('播放 / 暂停', 'Play / Pause') },
        { keys: 'J / L', desc: bi('快退 3 秒 / 快进 3 秒', 'Jump Back / Forward 3s') },
        { keys: '← / →', desc: bi('逐帧微调（±1 帧）', 'Step ±1 Frame') },
        { keys: 'Shift + ← / →', desc: bi('微调 ±1 秒', 'Jump ±1 Second') },
        { keys: 'Ctrl + 滚轮', desc: bi('以光标为中心缩放时间轴', 'Zoom Timeline at Cursor') },
      ],
    },
    {
      title: bi('高效剪辑、标记与区间试导出', 'Editing, Markers & Range Export'),
      items: [
        { keys: 'S / Ctrl + B', desc: bi('在指针处分割选中片段', 'Split Selected Clip at Playhead') },
        { keys: 'Q / W', desc: bi('修剪选中片段开头 / 结尾至播放头', 'Trim Clip Start / End to Playhead') },
        { keys: 'M / Shift + M', desc: bi('添加点标记 / 添加范围标记（可拖拽边缘、双击改名）', 'Add Point / Range Marker (drag edges, double-click rename)') },
        { keys: 'I / O', desc: bi('标记区间试导出入点 / 出点', 'Set Export Range In / Out') },
        { keys: 'Ctrl + Shift + C / V', desc: bi('复制片段属性 / 打开选择性粘贴属性弹窗', 'Copy / Paste Clip Attributes') },
        { keys: 'Alt + 拖拽', desc: bi('临时关闭时间轴磁吸对齐', 'Temporarily Bypass Snapping') },
        { keys: 'Delete', desc: bi('删除当前选中片段/标注/字幕', 'Delete Selected Item') },
      ],
    },
    {
      title: bi('AI 助手、素材与工程历史', 'AI Assistant, Media & History'),
      items: [
        { keys: 'Ctrl + K', desc: bi('呼出内置 AI 快捷指令面板与本地 MCP 桥接', 'Open AI Command Palette & MCP Bridge') },
        { keys: 'Ctrl + D', desc: bi('复制选中的主轨道片段', 'Duplicate Selected Main Clip') },
        { keys: 'Ctrl + V', desc: bi('粘贴剪贴板截图并直接插入主轨道', 'Paste Clipboard Screenshot to Main Track') },
        { keys: 'Ctrl + S', desc: bi('保存当前工程', 'Save Project') },
        { keys: 'Ctrl + Z / Y', desc: bi('撤销 / 重做', 'Undo / Redo') },
        { keys: '?', desc: bi('打开 / 关闭快捷键速查表', 'Toggle Shortcuts Cheat Sheet') },
      ],
    },
  ];

  return (
    <div
      onClick={onClose}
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
              {bi('剪辑快捷键速查表', 'Keyboard Shortcuts')}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-[#27272c]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          {groups.map((g) => (
            <div key={g.title} className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
                {g.title}
              </div>
              <div className="bg-[#121215] border border-[#25252b] rounded-lg divide-y divide-[#202026]">
                {g.items.map((it) => (
                  <div
                    key={it.keys}
                    className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                  >
                    <span className="text-zinc-300">{it.desc}</span>
                    <kbd className="px-2 py-0.5 rounded bg-[#23232a] border border-[#34343e] font-mono text-[11px] text-zinc-100">
                      {it.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
