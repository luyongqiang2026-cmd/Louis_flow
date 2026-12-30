import { useEffect, useState } from 'react';
import { Bot, CornerDownLeft, PlugZap, Sparkles, X } from 'lucide-react';

import { executeAgentCommand, parseNaturalLanguageCommand } from '../lib/commandBus';
import { useI18n } from '../lib/i18n';
import { backend, isTauriRuntime } from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';
import type { AgentBridgeStatus } from '../types/project';

interface AiCommandModalProps {
  open: boolean;
  onClose: () => void;
}

const SUGGESTIONS_ZH = [
  '在播放头切开',
  '修剪开头',
  '智能聚焦',
  '区间 5 到 15 秒',
  '竖屏 9:16',
  '标记 重点',
];

const SUGGESTIONS_EN = [
  'split',
  'trim start',
  'auto zoom',
  'range 5 to 15s',
  '9:16',
  'mark key point',
];

/**
 * 内置 Ctrl+K AI 快捷指令面板（参考 DogSC ⌘K 助手与本地 MCP 桥接）
 * 支持离线自然语言指令直达时间轴，并可一键启停本地 MCP Bridge（127.0.0.1:47321）供外部 Agent 调用。
 */
export function AiCommandModal({ open, onClose }: AiCommandModalProps) {
  const { locale, bi } = useI18n();
  const showToast = useProjectStore((s) => s.showToast);

  const [input, setInput] = useState('');
  const [logs, setLogs] = useState<Array<{ ok: boolean; text: string }>>([]);
  const [bridge, setBridge] = useState<AgentBridgeStatus | null>(null);
  const [toggling, setToggling] = useState(false);

  useEffect(() => {
    if (!open || !isTauriRuntime()) return;
    backend.getAgentBridgeStatus().then(setBridge).catch(() => {});
  }, [open]);

  if (!open) return null;

  const runText = (raw: string) => {
    const parsed = parseNaturalLanguageCommand(raw);
    if (!parsed) {
      setLogs((prev) => [
        { ok: false, text: bi(`暂未识别指令：「${raw}」`, `Unrecognized command: "${raw}"`) },
        ...prev.slice(0, 5),
      ]);
      return;
    }
    const res = executeAgentCommand(parsed);
    setLogs((prev) => [{ ok: res.ok, text: res.message }, ...prev.slice(0, 5)]);
    showToast(res.ok ? 'success' : 'info', res.message);
    setInput('');
  };

  const handleToggleBridge = async () => {
    if (!isTauriRuntime() || toggling) return;
    setToggling(true);
    try {
      const next = await backend.toggleAgentBridge(!(bridge?.running ?? false));
      setBridge(next);
      showToast(
        next.running ? 'success' : 'info',
        next.running
          ? bi(`本地 MCP 桥接已启动：${next.endpoint}`, `MCP bridge started: ${next.endpoint}`)
          : bi('本地 MCP 桥接已关闭', 'MCP bridge stopped')
      );
    } catch (err) {
      showToast('error', bi(`切换桥接服务失败：${String(err)}`, `Bridge toggle failed: ${String(err)}`));
    } finally {
      setToggling(false);
    }
  };

  const chips = locale === 'zh' ? SUGGESTIONS_ZH : SUGGESTIONS_EN;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-start justify-center pt-[14vh] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-xl bg-[#18181c] border border-[#30303a] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-[#272730] flex items-center gap-2.5">
          <Sparkles className="w-4 h-4 text-indigo-400 shrink-0" />
          <input
            autoFocus
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                runText(input);
              } else if (e.key === 'Escape') {
                onClose();
              }
            }}
            placeholder={bi(
              '输入剪辑指令，如「智能聚焦」「区间 5 到 15 秒」「加字幕 你好」…',
              'Type a command, e.g. "auto zoom", "range 5 to 15s", "subtitle Hello"...'
            )}
            className="flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 outline-none"
          />
          <button
            onClick={() => runText(input)}
            className="px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-[11px] text-white flex items-center gap-1"
          >
            <CornerDownLeft className="w-3 h-3" />
          </button>
          <button onClick={onClose} className="p-1 text-zinc-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 py-2.5 flex flex-wrap gap-1.5 border-b border-[#22222a]">
          {chips.map((chip) => (
            <button
              key={chip}
              onClick={() => runText(chip)}
              className="px-2 py-0.5 rounded-full bg-[#22222a] hover:bg-[#2d2d38] border border-[#32323e] text-[11px] text-zinc-300 transition"
            >
              {chip}
            </button>
          ))}
        </div>

        {logs.length > 0 && (
          <div className="px-4 py-2 space-y-1 max-h-36 overflow-y-auto border-b border-[#22222a]">
            {logs.map((entry, idx) => (
              <div
                key={idx}
                className={`text-[11px] flex items-center gap-1.5 ${
                  entry.ok ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                <Bot className="w-3 h-3 shrink-0" />
                <span>{entry.text}</span>
              </div>
            ))}
          </div>
        )}

        <div className="px-4 py-2.5 flex items-center justify-between gap-2 text-[11px] bg-[#131316]">
          <div className="flex items-center gap-1.5 text-zinc-400">
            <PlugZap
              className={`w-3.5 h-3.5 ${bridge?.running ? 'text-emerald-400' : 'text-zinc-500'}`}
            />
            <span>
              {bridge?.running
                ? bi(`MCP 桥接运行中：${bridge.endpoint}`, `MCP Bridge: ${bridge.endpoint}`)
                : bi('本地 MCP 桥接（127.0.0.1:47321）已停止', 'Local MCP Bridge stopped')}
            </span>
          </div>
          {isTauriRuntime() && (
            <button
              onClick={handleToggleBridge}
              disabled={toggling}
              className={`px-2.5 py-1 rounded text-[11px] border transition ${
                bridge?.running
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/25'
                  : 'bg-[#22222a] border-[#34343e] text-zinc-200 hover:bg-[#2d2d38]'
              }`}
            >
              {bridge?.running ? bi('停止桥接', 'Stop Bridge') : bi('启动 MCP 桥接', 'Start MCP Bridge')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
