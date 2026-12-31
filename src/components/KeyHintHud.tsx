import { Keyboard } from 'lucide-react';

import type { KeyHintRecord } from '../types/project';

interface KeyHintHudProps {
  hints?: KeyHintRecord[];
  /** 当前播放指针相对本片段起点的毫秒数 */
  localTimeMs: number;
}

/**
 * 快捷键提示悬浮 HUD（参考 DogSC 预览层按键提示）
 * 当当前播放时刻落入某个组合快捷键展示窗口（默认 1.4 秒）时，在预览画面底部浮现按键徽章。
 */
export function KeyHintHud({ hints, localTimeMs }: KeyHintHudProps) {
  if (!hints || hints.length === 0) return null;

  // 找到最近一次触发且仍在展示窗口内的快捷键提示（默认 1400ms，支持时间轴拖拽裁剪）
  const active = [...hints]
    .reverse()
    .find((h) => localTimeMs >= h.timeMs && localTimeMs - h.timeMs <= (h.durationMs ?? 1400));

  if (!active) return null;

  const keys = active.label.split('+').filter(Boolean);

  return (
    <div className="pointer-events-none absolute bottom-10 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-black/75 backdrop-blur-md border border-white/20 shadow-2xl">
      <Keyboard className="w-3.5 h-3.5 text-zinc-300 mr-0.5" />
      {keys.map((k, idx) => (
        <span key={`${k}-${idx}`} className="flex items-center gap-1">
          <kbd className="px-2 py-0.5 rounded-md bg-white/15 border border-white/25 text-[12px] font-semibold text-white tracking-wide shadow-sm">
            {k}
          </kbd>
          {idx < keys.length - 1 && <span className="text-[11px] text-zinc-400">+</span>}
        </span>
      ))}
    </div>
  );
}
