import speechCutMd from '../../resources/skills/speech-cut.md?raw';
import bilingualSubtitlesMd from '../../resources/skills/bilingual-subtitles.md?raw';

/**
 * LouisFlow 内置本地 Skill 注册表
 *
 * 工作机制：
 * 1. 两份规范 Markdown 直接编译打包在应用内部（前端通过 Vite ?raw 嵌入，Rust 后端通过 include_str! 嵌入），零外部依赖、离线可用；
 * 2. 在内置 AI 聊天面板勾选 Skill 或点击「一键智能粗剪 / 一键中英双语字幕」时，会自动注入到系统提示词 / 本地智能体上下文；
 * 3. 外部 MCP Agent（Claude Code / Codex / Cursor / Antigravity）可通过 `get_skill` 工具按需读取，也可在面板点击「导出本地 Skill」落盘到应用数据目录的 `skills/` 文件夹。
 */

export type AiSkillId = 'speech-cut' | 'bilingual-subtitles';

export interface AiSkillDef {
  id: AiSkillId;
  nameZh: string;
  nameEn: string;
  summaryZh: string;
  summaryEn: string;
  content: string;
}

export const AI_SKILLS: Record<AiSkillId, AiSkillDef> = {
  'speech-cut': {
    id: 'speech-cut',
    nameZh: '口播智能粗剪',
    nameEn: 'Speech Rough-Cut',
    summaryZh: '去口误重录、填充词、长气口，删前抽帧核验与预览确认',
    summaryEn: 'Retake selection, filler removal, pause tightening, frame review & dry-run',
    content: speechCutMd,
  },
  'bilingual-subtitles': {
    id: 'bilingual-subtitles',
    nameZh: '中英双语字幕',
    nameEn: 'Bilingual Subtitles',
    summaryZh: '词级索引精准断句、错字修正与自然中英双语对照生成',
    summaryEn: 'Word-indexed timing, faithful typo fixes & natural bilingual lines',
    content: bilingualSubtitlesMd,
  },
};

export const AI_SKILL_LIST: AiSkillDef[] = [
  AI_SKILLS['speech-cut'],
  AI_SKILLS['bilingual-subtitles'],
];

export function getSkillByTopic(topic: string): AiSkillDef | null {
  const norm = topic.trim().toLowerCase();
  if (
    norm === 'speech-cut' ||
    norm === 'speech_cut' ||
    norm === 'cut' ||
    norm === 'rough-cut' ||
    norm.includes('粗剪') ||
    norm.includes('口播')
  ) {
    return AI_SKILLS['speech-cut'];
  }
  if (
    norm === 'bilingual-subtitles' ||
    norm === 'bilingual_subtitles' ||
    norm === 'subtitles' ||
    norm === 'subtitle' ||
    norm === 'bilingual' ||
    norm.includes('字幕') ||
    norm.includes('双语')
  ) {
    return AI_SKILLS['bilingual-subtitles'];
  }
  return null;
}

export function buildActiveSkillsPrompt(skillIds: AiSkillId[]): string {
  const unique = Array.from(new Set(skillIds)).filter((id) => id in AI_SKILLS);
  if (unique.length === 0) return '';
  return unique
    .map((id) => `### Skill: ${AI_SKILLS[id].nameZh} (${id})\n\n${AI_SKILLS[id].content.trim()}`)
    .join('\n\n---\n\n');
}
