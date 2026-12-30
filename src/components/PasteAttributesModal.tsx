import { useEffect, useState } from 'react';
import { ClipboardPaste, X } from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { useProjectStore } from '../store/useProjectStore';

interface PasteAttributesModalProps {
  open: boolean;
  onClose: () => void;
}

const ATTR_LABELS: Record<
  'main' | 'overlay' | 'audio',
  Array<{ key: string; zh: string; en: string }>
> = {
  main: [
    { key: 'transitionOut', zh: '退出转场与音效', en: 'Out Transition & SFX' },
    { key: 'motion', zh: '运镜预设', en: 'Motion Preset' },
    { key: 'speed', zh: '播放倍速', en: 'Playback Speed' },
  ],
  overlay: [
    { key: 'x', zh: '水平位置 (X)', en: 'Position X' },
    { key: 'y', zh: '垂直位置 (Y)', en: 'Position Y' },
    { key: 'scale', zh: '缩放比例', en: 'Scale' },
    { key: 'opacity', zh: '不透明度', en: 'Opacity' },
    { key: 'shape', zh: '画面形状（矩形/圆角/圆形）', en: 'Frame Shape' },
    { key: 'borderRadius', zh: '圆角半径', en: 'Corner Radius' },
    { key: 'borderWidth', zh: '边框宽度', en: 'Border Width' },
    { key: 'borderColor', zh: '边框颜色', en: 'Border Color' },
    { key: 'animation', zh: '入出场动画', en: 'Animation' },
  ],
  audio: [
    { key: 'volume', zh: '音量', en: 'Volume' },
    { key: 'muted', zh: '静音状态', en: 'Mute State' },
    { key: 'fadeInMs', zh: '淡入时长', en: 'Fade In' },
    { key: 'fadeOutMs', zh: '淡出时长', en: 'Fade Out' },
    { key: 'duckingEnabled', zh: '语音闪避', en: 'Voice Ducking' },
    { key: 'speed', zh: '播放倍速', en: 'Playback Speed' },
    { key: 'denoiseEnabled', zh: '人声降噪', en: 'Vocal Denoise' },
    { key: 'normalizeLufs', zh: '响度归一化 (LUFS)', en: 'Loudness (LUFS)' },
  ],
};

/**
 * 选择性粘贴属性弹窗（参考 DogSC ⇧⌘V 粘贴属性）
 * 支持将已复制片段的样式/音频参数批量统一到当前选中片段或整条轨道。
 */
export function PasteAttributesModal({ open, onClose }: PasteAttributesModalProps) {
  const { bi } = useI18n();
  const copied = useProjectStore((s) => s.copiedAttributes);
  const pasteAttributesToClips = useProjectStore((s) => s.pasteAttributesToClips);
  const showToast = useProjectStore((s) => s.showToast);

  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [applyToAll, setApplyToAll] = useState(false);

  useEffect(() => {
    if (open && copied) {
      setSelectedKeys(ATTR_LABELS[copied.kind].map((item) => item.key));
      setApplyToAll(false);
    }
  }, [open, copied]);

  if (!open || !copied) return null;

  const items = ATTR_LABELS[copied.kind];

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const handleConfirm = () => {
    const count = pasteAttributesToClips(selectedKeys, applyToAll);
    if (count > 0) {
      showToast(
        'success',
        bi(
          `已将 ${selectedKeys.length} 项属性粘贴到 ${count} 个片段（Ctrl+Z 可一次撤销）`,
          `Pasted ${selectedKeys.length} attribute(s) to ${count} clip(s) (Undoable)`
        )
      );
      onClose();
    } else {
      showToast(
        'info',
        bi('请先选中同类型片段或勾选「应用到整条轨道」', 'Select a matching clip or apply to all on track')
      );
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl bg-[#18181b] border border-[#2e2e36] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-[#27272e] flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-medium text-zinc-100">
            <ClipboardPaste className="w-4 h-4 text-indigo-400" />
            <span>{bi('粘贴属性', 'Paste Attributes')}</span>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <div className="text-[11px] text-zinc-400">
            {bi(
              `来源片段：「${copied.label}」（${copied.kind}）`,
              `Source: "${copied.label}" (${copied.kind})`
            )}
          </div>

          <div className="grid grid-cols-1 gap-1.5 max-h-60 overflow-y-auto pr-1">
            {items.map((item) => {
              const checked = selectedKeys.includes(item.key);
              return (
                <label
                  key={item.key}
                  className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[#121215] border border-[#25252b] hover:border-[#383844] cursor-pointer text-xs text-zinc-200"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleKey(item.key)}
                    className="accent-indigo-500"
                  />
                  <span>{bi(item.zh, item.en)}</span>
                </label>
              );
            })}
          </div>

          <label className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-indigo-500/10 border border-indigo-500/30 cursor-pointer text-xs text-indigo-200">
            <input
              type="checkbox"
              checked={applyToAll}
              onChange={(e) => setApplyToAll(e.target.checked)}
              className="accent-indigo-500"
            />
            <span>
              {bi(
                '批量应用到该轨道上的所有同类片段',
                'Apply to all clips on the same track'
              )}
            </span>
          </label>
        </div>

        <div className="px-4 py-3 border-t border-[#27272e] flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg text-xs text-zinc-300 hover:bg-white/10 transition"
          >
            {bi('取消', 'Cancel')}
          </button>
          <button
            onClick={handleConfirm}
            disabled={selectedKeys.length === 0}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white transition"
          >
            {bi('粘贴属性', 'Paste')}
          </button>
        </div>
      </div>
    </div>
  );
}
