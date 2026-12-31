/**
 * AI 动作块纯解析器与变更操作分类（从 commandBus.ts 独立拆分）
 * 负责解析 ```louisflow-actions 代码块并区分「只读工具」与「会修改工程的工具」，
 * 不直接执行命令，便于在应用修改前做用户确认预览与独立单元测试。
 *
 * @author luyongqiang
 */

export interface AgentCommandPayload {
  tool: string;
  args?: Record<string, unknown>;
}

/** 会直接修改时间轴内容/工程状态的 AI 工具集合（其余如 seek/get_subtitles/preview_cuts 为只读或仅移动指针） */
export const MUTATING_AGENT_TOOLS: ReadonlySet<string> = new Set([
  'cut_time_ranges',
  'set_subtitles_from_words',
  'update_subtitles_text',
  'add_marker',
  'add_range_marker',
  'clear_markers',
  'set_export_range',
  'clear_export_range',
  'split_at_playhead',
  'trim_start',
  'trim_end',
  'set_aspect_ratio',
  'auto_zoom',
  'add_subtitle',
]);

export function isMutatingAgentTool(tool: string): boolean {
  return MUTATING_AGENT_TOOLS.has(tool);
}

export interface ParsedActionBlocks {
  cleanText: string;
  payloads: AgentCommandPayload[];
  /** 解析异常说明（不静默吞错） */
  warnings: string[];
  /** 异常代码块原文片段（截断后，供一键修复重试） */
  failedBlocks: string[];
}

/**
 * 解析 AI 回复中的全部 ```louisflow-actions ...``` 代码块（纯函数，无副作用）
 */
export function parseActionBlocks(replyText: string): ParsedActionBlocks {
  const payloads: AgentCommandPayload[] = [];
  const warnings: string[] = [];
  const failedBlocks: string[] = [];
  let blockIdx = 0;
  const regex = /```louisflow-actions\s*([\s\S]*?)```/gi;

  const cleanText = (replyText || '')
    .replace(regex, (_match, rawJson: string) => {
      blockIdx += 1;
      const trimmed = rawJson.trim();
      try {
        const parsed = JSON.parse(trimmed);
        const items: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
        let validCount = 0;
        for (const item of items) {
          if (
            item &&
            typeof item === 'object' &&
            'tool' in item &&
            typeof (item as { tool: unknown }).tool === 'string'
          ) {
            const rec = item as AgentCommandPayload;
            payloads.push({
              tool: rec.tool,
              args: rec.args && typeof rec.args === 'object' ? rec.args : {},
            });
            validCount += 1;
          }
        }
        if (items.length > 0 && validCount === 0) {
          const snippet = trimmed.slice(0, 1200);
          failedBlocks.push(snippet);
          warnings.push(`动作块 #${blockIdx} 中没有包含合法 tool 字段的指令`);
        }
      } catch (err) {
        const snippet = trimmed.slice(0, 1200);
        failedBlocks.push(snippet);
        warnings.push(
          `动作块 #${blockIdx} JSON 解析失败（${
            err instanceof Error ? err.message : String(err)
          }）：${snippet.slice(0, 120)}${snippet.length > 120 ? '…' : ''}`
        );
      }
      return '';
    })
    .trim();

  return { cleanText, payloads, warnings, failedBlocks };
}
