import assert from 'node:assert/strict';
import { test } from 'vitest';

import { isMutatingAgentTool, parseActionBlocks } from './aiActionParser';

test('解析多个动作块并剥离代码块文本', () => {
  const reply =
    '准备修改\n```louisflow-actions\n[{"tool":"cut_time_ranges","args":{"ranges":[{"startMs":100,"endMs":500}]}}]\n```\n中间说明\n' +
    '```louisflow-actions\n{"tool":"add_marker","args":{}}\n```';
  const r = parseActionBlocks(reply);
  assert.equal(r.payloads.length, 2);
  assert.equal(r.payloads[0].tool, 'cut_time_ranges');
  assert.equal(r.payloads[1].tool, 'add_marker');
  assert.equal(r.warnings.length, 0);
  assert.ok(!r.cleanText.includes('louisflow-actions'));
  assert.ok(r.cleanText.includes('准备修改'));
  assert.ok(r.cleanText.includes('中间说明'));
});

test('JSON 语法错误的代码块进入 warnings/failedBlocks，不影响同回复中其他合法块', () => {
  const reply =
    '```louisflow-actions\n[{"tool":"cut_time_ranges", broken\n```\n' +
    '```louisflow-actions\n[{"tool":"add_subtitle","args":{"text":"ok"}}]\n```';
  const r = parseActionBlocks(reply);
  assert.equal(r.payloads.length, 1);
  assert.equal(r.payloads[0].tool, 'add_subtitle');
  assert.equal(r.warnings.length, 1);
  assert.equal(r.failedBlocks.length, 1);
});

test('合法 JSON 但元素缺少 tool 字段时给出警告', () => {
  const r = parseActionBlocks('```louisflow-actions\n[{"foo":1}]\n```');
  assert.equal(r.payloads.length, 0);
  assert.equal(r.warnings.length, 1);
});

test('只读与变更工具分类准确', () => {
  for (const t of ['cut_time_ranges', 'set_subtitles_from_words', 'update_subtitles_text', 'split_at_playhead']) {
    assert.equal(isMutatingAgentTool(t), true, t);
  }
  for (const t of ['get_subtitles', 'preview_cuts', 'get_skill', 'analyze_speech_edits', 'review_frames', 'seek']) {
    assert.equal(isMutatingAgentTool(t), false, t);
  }
});
