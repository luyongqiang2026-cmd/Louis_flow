/**
 * 确定性字幕/备注语义扫描器 — 智能 B-Roll 卡片建议
 * 无需联网 LLM，基于关键词与数字结构识别最适合弹出可视化动效卡片的时间段。
 */

import type { SubtitleItem } from '../types/project';
import type { MotionCardKind } from './htmlCardAnimator';

export interface BrollSuggestion {
  id: string;
  startMs: number;
  endMs: number;
  kind: MotionCardKind;
  title: string;
  body: string;
  accent: string;
  reason: string;
  score: number;
}

const CODE_RE =
  /(代码|命令|终端|命令行|安装|运行|配置|脚本|api|cli|npm|pnpm|cargo|git|docker|python|curl|json|sql|http|export|import|const |function )/i;
const KPI_RE = /(\d+(?:\.\d+)?\s*(?:%|倍|x|ms|s|秒|分钟|小时|万|亿|k|m|gb|mb|fps))/i;
const STEPS_RE = /(首先|第一|第二|第三|第四|步骤|接下来|然后|最后|要点|总结|核心|三大|四个|五步)/i;
const QUOTE_RE = /(记住|关键在于|本质上|核心理念|换句话说|金句|建议|原则|千万别|一定要)/i;

function truncate(s: string, maxLen: number): string {
  const clean = s.trim().replace(/\s+/g, ' ');
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

/** 扫描字幕与演讲备注，产出不重叠的 B-Roll 动效卡片建议 */
export function suggestBrollFromSubtitles(
  subtitles: SubtitleItem[],
  maxSuggestions = 8
): BrollSuggestion[] {
  const candidates: BrollSuggestion[] = [];
  const ordered = [...subtitles].sort((a, b) => a.startMs - b.startMs);

  for (let i = 0; i < ordered.length; i++) {
    const sub = ordered[i];
    const text = (sub.text || '').trim();
    if (text.length < 4) continue;

    // 合并相邻 1 条短字幕用于提取更完整的步骤或上下文
    const next = ordered[i + 1];
    const combined =
      next && next.startMs - sub.endMs < 1200 ? `${text}\n${next.text.trim()}` : text;

    let kind: MotionCardKind | null = null;
    let score = 0;
    let reason = '';
    let accent = '#38bdf8';
    let title = '';
    let body = '';

    const kpiMatch = text.match(KPI_RE);
    if (CODE_RE.test(text)) {
      kind = 'code';
      score = 0.86;
      accent = '#34d399';
      reason = '检测到代码/命令关键词';
      title = 'Command / Snippet';
      body = truncate(text, 64);
    } else if (kpiMatch) {
      kind = 'kpi';
      score = 0.92;
      accent = '#f59e0b';
      reason = `检测到量化指标「${kpiMatch[1].trim()}」`;
      title = kpiMatch[1].trim();
      body = truncate(text, 56);
    } else if (STEPS_RE.test(text)) {
      kind = 'steps';
      score = 0.82;
      accent = '#818cf8';
      reason = '检测到流程/要点表述';
      title = '核心要点';
      body = combined
        .split('\n')
        .map((l) => truncate(l, 32))
        .join('\n');
    } else if (QUOTE_RE.test(text)) {
      kind = 'quote';
      score = 0.78;
      accent = '#f472b6';
      reason = '检测到强调/金句表达';
      title = 'Key Takeaway';
      body = truncate(text, 60);
    }

    if (!kind) continue;
    const endMs = Math.max(sub.endMs, sub.startMs + 3200);
    candidates.push({
      id: `broll-${sub.id}-${i}`,
      startMs: sub.startMs,
      endMs: Math.min(endMs, sub.startMs + 5500),
      kind,
      title,
      body,
      accent,
      reason,
      score,
    });
  }

  // 按分数排序后做去重叠贪心筛选（最小间隔 4s）
  candidates.sort((a, b) => b.score - a.score || a.startMs - b.startMs);
  const picked: BrollSuggestion[] = [];
  for (const c of candidates) {
    if (picked.length >= maxSuggestions) break;
    const overlaps = picked.some(
      (p) => Math.abs(c.startMs - p.startMs) < 4000 || (c.startMs < p.endMs && c.endMs > p.startMs)
    );
    if (!overlaps) picked.push(c);
  }
  return picked.sort((a, b) => a.startMs - b.startMs);
}
