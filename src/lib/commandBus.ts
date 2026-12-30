import { useProjectStore } from '../store/useProjectStore';
import type { AspectRatio } from '../types/project';

/**
 * 统一时间轴命令总线（参考 DogSC AgentTimelineWork / AgentToolCatalog）
 * 内置 Ctrl+K AI 助手与外部本地 MCP Bridge（127.0.0.1:47321）共享同一套结构化命令执行器，
 * 所有修改都经由 useProjectStore，天然支持 Ctrl+Z 撤销。
 */
export interface AgentCommandPayload {
  tool: string;
  args?: Record<string, unknown>;
}

export interface AgentCommandResult {
  ok: boolean;
  message: string;
  data?: unknown;
}

export function executeAgentCommand(cmd: AgentCommandPayload): AgentCommandResult {
  const s = useProjectStore.getState();
  const args = cmd.args ?? {};

  switch (cmd.tool) {
    case 'add_marker': {
      const timeMs = typeof args.timeMs === 'number' ? args.timeMs : s.playheadMs;
      const label = typeof args.label === 'string' ? args.label : undefined;
      s.setPlayheadMs(Math.max(0, timeMs));
      s.addMarkerAtPlayhead(label);
      return { ok: true, message: `Added marker${label ? ` "${label}"` : ''} at ${(timeMs / 1000).toFixed(1)}s` };
    }
    case 'add_range_marker': {
      const startMs = typeof args.startMs === 'number' ? args.startMs : s.playheadMs;
      const endMs = typeof args.endMs === 'number' ? args.endMs : startMs + 2000;
      const label = typeof args.label === 'string' ? args.label : undefined;
      s.setExportRangeIn(Math.max(0, startMs));
      s.setExportRangeOut(Math.max(startMs + 200, endMs));
      s.addRangeMarker(label);
      return {
        ok: true,
        message: `Added range marker ${(startMs / 1000).toFixed(1)}s–${(endMs / 1000).toFixed(1)}s`,
      };
    }
    case 'clear_markers': {
      s.clearMarkers();
      return { ok: true, message: 'Cleared all timeline markers' };
    }
    case 'set_export_range': {
      const inMs = typeof args.inMs === 'number' ? Math.max(0, args.inMs) : 0;
      const outMs = typeof args.outMs === 'number' ? Math.max(inMs + 200, args.outMs) : inMs + 5000;
      s.setExportRangeIn(inMs);
      s.setExportRangeOut(outMs);
      return { ok: true, message: `Export range set: ${(inMs / 1000).toFixed(1)}s–${(outMs / 1000).toFixed(1)}s` };
    }
    case 'clear_export_range': {
      s.clearExportRange();
      return { ok: true, message: 'Cleared export In/Out range' };
    }
    case 'split_at_playhead': {
      s.splitSelectedAtPlayhead();
      return { ok: true, message: `Split selected clip at ${(s.playheadMs / 1000).toFixed(1)}s` };
    }
    case 'trim_start': {
      const ok = s.trimSelectedStartToPlayhead();
      return {
        ok,
        message: ok ? 'Trimmed clip start to playhead' : 'Select a clip covering the playhead first',
      };
    }
    case 'trim_end': {
      const ok = s.trimSelectedEndToPlayhead();
      return {
        ok,
        message: ok ? 'Trimmed clip end to playhead' : 'Select a clip covering the playhead first',
      };
    }
    case 'seek': {
      const timeMs = typeof args.timeMs === 'number' ? Math.max(0, args.timeMs) : 0;
      s.setPlayheadMs(Math.min(s.getTotalDurationMs() || timeMs, timeMs));
      return { ok: true, message: `Seeked to ${(timeMs / 1000).toFixed(1)}s` };
    }
    case 'set_aspect_ratio': {
      const raw = String(args.aspectRatio ?? '16:9') as AspectRatio;
      const dims: Record<string, [number, number]> = {
        '16:9': [1920, 1080],
        '9:16': [1080, 1920],
        '4:3': [1440, 1080],
        '3:4': [1080, 1440],
      };
      const [w, h] = dims[raw] ?? [1920, 1080];
      s.updateMeta({ aspectRatio: raw, width: w, height: h });
      return { ok: true, message: `Canvas ratio set to ${raw} (${w}x${h})` };
    }
    case 'auto_zoom': {
      const targetId =
        s.selection.kind === 'main'
          ? s.selection.id
          : s.project.timeline.mainTrack.find((c) => c.pointerEvents?.length)?.id;
      if (!targetId) {
        return { ok: false, message: 'No clip with recorded pointer events found' };
      }
      const count = s.applyAutoZoomToMainClip(targetId, 1.6);
      return {
        ok: count > 0,
        message: count > 0 ? `Generated ${count} auto-zoom keyframe(s)` : 'No valid click events found',
        data: { count },
      };
    }
    case 'add_subtitle': {
      const text = String(args.text ?? '').trim();
      if (!text) return { ok: false, message: 'Subtitle text cannot be empty' };
      const dur = typeof args.durationMs === 'number' ? Math.max(500, args.durationMs) : 3000;
      const startMs = Math.round(s.playheadMs);
      const next = [
        ...s.project.timeline.subtitleTrack,
        {
          id: `sub_${Date.now().toString(36)}`,
          startMs,
          endMs: startMs + dur,
          text,
          fontSize: 38,
          color: '#ffffff',
          backgroundOpacity: 0.55,
        },
      ].sort((a, b) => a.startMs - b.startMs);
      s.replaceSubtitles(next);
      return { ok: true, message: `Added subtitle "${text}"` };
    }
    case 'undo': {
      s.undo();
      return { ok: true, message: 'Undid last edit' };
    }
    case 'redo': {
      s.redo();
      return { ok: true, message: 'Redid last edit' };
    }
    case 'get_project_summary': {
      const p = s.project;
      return {
        ok: true,
        message: `${p.meta.name}: ${p.timeline.mainTrack.length} main, ${p.timeline.voiceTrack.length} voice, ${p.timeline.subtitleTrack.length} subs`,
        data: {
          name: p.meta.name,
          aspectRatio: p.meta.aspectRatio,
          durationMs: s.getTotalDurationMs(),
          mainCount: p.timeline.mainTrack.length,
          voiceCount: p.timeline.voiceTrack.length,
          subtitleCount: p.timeline.subtitleTrack.length,
          markerCount: (p.timeline.markers ?? []).length,
        },
      };
    }
    default:
      return { ok: false, message: `Unknown tool: ${cmd.tool}` };
  }
}

/**
 * 离线自然语言指令解析器（无需联网或 API Key，直接解析常见中英文剪辑指令）
 */
export function parseNaturalLanguageCommand(input: string): AgentCommandPayload | null {
  const text = input.trim();
  if (!text) return null;
  const lower = text.toLowerCase();

  if (/(撤销|undo)/.test(lower)) return { tool: 'undo' };
  if (/(重做|redo)/.test(lower)) return { tool: 'redo' };
  if (/(清除.*标记|清空.*标记|clear\s+markers?)/.test(lower)) return { tool: 'clear_markers' };
  if (/(清除.*区间|clear\s+range)/.test(lower)) return { tool: 'clear_export_range' };
  if (/(智能聚焦|自动放大|自动运镜|auto\s*zoom)/.test(lower)) return { tool: 'auto_zoom' };
  if (/(修剪开头|剪掉开头|trim\s*start)/.test(lower)) return { tool: 'trim_start' };
  if (/(修剪结尾|剪掉结尾|trim\s*end)/.test(lower)) return { tool: 'trim_end' };
  if (/(切开|分割|split)/.test(lower)) return { tool: 'split_at_playhead' };
  if (/(9:16|竖屏|vertical)/.test(lower)) return { tool: 'set_aspect_ratio', args: { aspectRatio: '9:16' } };
  if (/(16:9|横屏|landscape)/.test(lower)) return { tool: 'set_aspect_ratio', args: { aspectRatio: '16:9' } };
  if (/(4:3)/.test(lower)) return { tool: 'set_aspect_ratio', args: { aspectRatio: '4:3' } };
  if (/(3:4)/.test(lower)) return { tool: 'set_aspect_ratio', args: { aspectRatio: '3:4' } };

  // 范围导出或范围标记：如 "导出区间 5 到 20 秒" / "range 5 to 20s"
  const rangeMatch = text.match(/(?:导出区间|区间|range|mark\s+range)\s*(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*(?:到|至|-|~|to)\s*(\d+(?:\.\d+)?)/i);
  if (rangeMatch) {
    const startMs = Math.round(Number(rangeMatch[1]) * 1000);
    const endMs = Math.round(Number(rangeMatch[2]) * 1000);
    if (/(导出|export)/i.test(text)) {
      return { tool: 'set_export_range', args: { inMs: startMs, outMs: endMs } };
    }
    return { tool: 'add_range_marker', args: { startMs, endMs } };
  }

  // 跳转时间：如 "跳到 12 秒" / "seek 12s"
  const seekMatch = text.match(/(?:跳到|跳转|定位|seek)\s*(\d+(?:\.\d+)?)/i);
  if (seekMatch) {
    return { tool: 'seek', args: { timeMs: Math.round(Number(seekMatch[1]) * 1000) } };
  }

  // 打标记：如 "在 10 秒打标记 重点" / "mark 重点"
  const markMatch = text.match(/(?:打标记|打点|标记|mark)(?:\s*(\d+(?:\.\d+)?)\s*(?:s|秒)?)?(?:\s+(.+))?/i);
  if (markMatch) {
    const timeMs = markMatch[1] ? Math.round(Number(markMatch[1]) * 1000) : undefined;
    const label = markMatch[2]?.trim() || undefined;
    return { tool: 'add_marker', args: { timeMs, label } };
  }

  // 加字幕：如 "加字幕 欢迎来到本期教程" / "subtitle Hello"
  const subMatch = text.match(/(?:加字幕|添加字幕|字幕|subtitle)\s+(.+)/i);
  if (subMatch) {
    return { tool: 'add_subtitle', args: { text: subMatch[1].trim() } };
  }

  return null;
}

/** 构建当前工程状态摘要，注入本地智能体与大模型 API 上下文 */
export function buildProjectContextSummary(): string {
  const s = useProjectStore.getState();
  const p = s.project;
  const totalMs = s.getTotalDurationMs();
  return JSON.stringify({
    name: p.meta.name,
    aspectRatio: p.meta.aspectRatio,
    resolution: `${p.meta.width}x${p.meta.height}`,
    fps: p.meta.fps,
    playheadMs: Math.round(s.playheadMs),
    totalDurationMs: Math.round(totalMs),
    mainClips: p.timeline.mainTrack.length,
    voiceClips: p.timeline.voiceTrack.length,
    subtitles: p.timeline.subtitleTrack.length,
    markers: (p.timeline.markers ?? []).length,
    exportRangeInMs: s.exportRangeInMs,
    exportRangeOutMs: s.exportRangeOutMs,
    selection: s.selection,
  });
}

/** OpenAI 兼容 Function Calling 工具清单（与 executeAgentCommand 保持 1:1 映射） */
export const OPENAI_AGENT_TOOLS: Array<Record<string, unknown>> = [
  {
    type: 'function',
    function: {
      name: 'get_project_summary',
      description: 'Get structured summary of the current LouisFlow project timeline.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'seek',
      description: 'Move the timeline playhead to a specific timestamp in milliseconds.',
      parameters: {
        type: 'object',
        properties: { timeMs: { type: 'number', description: 'Timestamp in milliseconds' } },
        required: ['timeMs'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'split_at_playhead',
      description: 'Split the currently selected clip at the playhead.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'trim_start',
      description: 'Trim the selected clip start up to the current playhead (Q).',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'trim_end',
      description: 'Trim the selected clip end down to the current playhead (W).',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_aspect_ratio',
      description: 'Switch canvas aspect ratio (16:9, 9:16, 4:3, or 3:4).',
      parameters: {
        type: 'object',
        properties: {
          aspectRatio: { type: 'string', enum: ['16:9', '9:16', '4:3', '3:4'] },
        },
        required: ['aspectRatio'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'auto_zoom',
      description: 'Generate smooth AutoZoom keyframes on the selected recorded clip from click events.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_subtitle',
      description: 'Add a subtitle caption starting at the current playhead.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Subtitle caption text' },
          durationMs: { type: 'number', description: 'Duration in milliseconds (default 3000)' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_marker',
      description: 'Add a point marker on the timeline ruler.',
      parameters: {
        type: 'object',
        properties: {
          timeMs: { type: 'number', description: 'Optional time in milliseconds' },
          label: { type: 'string', description: 'Optional marker label' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_range_marker',
      description: 'Add a range marker covering startMs to endMs.',
      parameters: {
        type: 'object',
        properties: {
          startMs: { type: 'number' },
          endMs: { type: 'number' },
          label: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'clear_markers',
      description: 'Remove all markers from the timeline.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_export_range',
      description: 'Set export In and Out range in milliseconds.',
      parameters: {
        type: 'object',
        properties: {
          inMs: { type: 'number' },
          outMs: { type: 'number' },
        },
        required: ['inMs', 'outMs'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'clear_export_range',
      description: 'Clear export In/Out range.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'undo',
      description: 'Undo the last timeline edit.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'redo',
      description: 'Redo the last undone timeline edit.',
      parameters: { type: 'object', properties: {} },
    },
  },
];

export interface ExecutedActionRecord {
  tool: string;
  ok: boolean;
  message: string;
}

/**
 * 解析本地智能体回复中的 ```louisflow-actions``` 结构化动作块并立即执行，
 * 返回清理后的展示文本与执行记录列表。
 */
export function extractAndRunActionBlocks(replyText: string): {
  cleanText: string;
  actions: ExecutedActionRecord[];
} {
  const actions: ExecutedActionRecord[] = [];
  const regex = /```louisflow-actions\s*([\s\S]*?)```/gi;
  const cleanText = replyText
    .replace(regex, (_match, rawJson: string) => {
      try {
        const parsed = JSON.parse(rawJson.trim());
        const items: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of items) {
          if (item && typeof item === 'object' && 'tool' in item && typeof (item as { tool: unknown }).tool === 'string') {
            const payload = item as AgentCommandPayload;
            const res = executeAgentCommand(payload);
            actions.push({ tool: payload.tool, ok: res.ok, message: res.message });
          }
        }
      } catch {
        // 忽略格式不完整的动作块
      }
      return '';
    })
    .trim();
  return { cleanText, actions };
}

