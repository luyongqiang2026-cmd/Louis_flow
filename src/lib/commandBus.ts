import { getSkillByTopic } from './aiSkills';
import {
  isMutatingAgentTool,
  parseActionBlocks,
  type AgentCommandPayload,
} from './aiActionParser';
import { backend, isTauriRuntime } from './tauri';
import { audioClipDuration, buildMainSpans, uid } from './time';
import {
  previewCutTimeRanges,
  useProjectStore,
  type CutRangeInput,
} from '../store/useProjectStore';
import type {
  AspectRatio,
  ReviewFrame,
  SpeechAnalysisReport,
  SubtitleItem,
} from '../types/project';

export type { AgentCommandPayload } from './aiActionParser';

/**
 * 统一时间轴命令总线（参考 DogSC AgentTimelineWork / AgentToolCatalog）
 * 内置 Ctrl+K AI 助手与外部本地 MCP Bridge（127.0.0.1:47321）共享同一套结构化命令执行器，
 * 所有修改都经由 useProjectStore，天然支持 Ctrl+Z 撤销。
 */
export interface AgentCommandResult {
  ok: boolean;
  message: string;
  data?: unknown;
}

/** 最近一次口播词级/气口分析缓存，用于 pauseIds / wordRanges / fromWord..toWord 毫秒精准映射 */
let lastSpeechAnalysis: SpeechAnalysisReport | null = null;

export function getLastSpeechAnalysis(): SpeechAnalysisReport | null {
  return lastSpeechAnalysis;
}

export function setLastSpeechAnalysis(report: SpeechAnalysisReport | null): void {
  lastSpeechAnalysis = report;
}

/** 将分析报告压缩为适合直接注入本地 CLI 上下文的紧凑证据 JSON */
export function buildCompactSpeechEvidence(report: SpeechAnalysisReport): string {
  const maxWords = 800;
  const words = report.words.slice(0, maxWords).map((w) => ({
    id: w.id,
    t: w.text,
    s: w.startMs,
    e: w.endMs,
  }));
  return JSON.stringify({
    analysisId: report.analysisId,
    whisperUsed: report.whisperUsed,
    whisperNote: report.whisperNote ?? undefined,
    totalWords: report.words.length,
    truncatedWords: report.words.length > maxWords,
    words,
    pauseGroups: report.pauseGroups,
    fillerCandidates: report.fillerCandidates.slice(0, 80),
    repeatCandidates: report.repeatCandidates.slice(0, 40),
  });
}

/** 清理字幕文本：去除句中逗号/顿号（以空格代之）与非省略号句末句号 */
function cleanSubtitleLine(raw: string): string {
  let s = raw.trim().replace(/\s+/g, ' ');
  if (!s) return '';
  s = s.replace(/[，、]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!s.endsWith('...') && !s.endsWith('……')) {
    s = s.replace(/[。．.]+$/g, '').trim();
  }
  return s;
}

/** 解析 ranges / pauseIds / wordRanges 为统一时间轴毫秒区间 */
function resolveCutArgsToRanges(args: Record<string, unknown>): CutRangeInput[] {
  const out: CutRangeInput[] = [];

  if (Array.isArray(args.ranges)) {
    for (const r of args.ranges) {
      if (r && typeof r === 'object') {
        const rec = r as Record<string, unknown>;
        const startMs = Number(rec.startMs);
        const endMs = Number(rec.endMs);
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
          out.push({ startMs, endMs });
        }
      }
    }
  }

  if (Array.isArray(args.pauseIds) && lastSpeechAnalysis) {
    const byId = new Map(lastSpeechAnalysis.pauseGroups.map((p) => [p.id, p]));
    for (const pid of args.pauseIds) {
      const hit = byId.get(String(pid));
      if (hit && hit.endMs > hit.startMs) {
        out.push({ startMs: hit.startMs, endMs: hit.endMs });
      }
    }
  }

  if (Array.isArray(args.wordRanges) && lastSpeechAnalysis) {
    const byWord = new Map(lastSpeechAnalysis.words.map((w) => [w.id, w]));
    for (const wr of args.wordRanges) {
      if (wr && typeof wr === 'object') {
        const rec = wr as Record<string, unknown>;
        const fromId = Number(rec.from ?? rec.fromWord);
        const toId = Number(rec.to ?? rec.toWord);
        const wStart = byWord.get(fromId);
        const wEnd = byWord.get(toId);
        if (wStart && wEnd && wEnd.endMs > wStart.startMs) {
          out.push({ startMs: wStart.startMs, endMs: wEnd.endMs });
        }
      }
    }
  }

  return out;
}

/** 定位工程中待分析的主语音/主视频片段及时间轴偏移 */
function resolvePrimarySpeechTarget(): {
  mediaPath: string;
  trimInMs: number;
  trimOutMs?: number;
  timelineOffsetMs: number;
  label: string;
} | null {
  const s = useProjectStore.getState();
  const p = s.project;
  const assetMap = new Map(p.assets.map((a) => [a.id, a]));

  // 1. 优先配音轨（取当前选中或最长的一段）
  const voiceClips = p.timeline.voiceTrack;
  const selectedVoiceId = s.selection.kind === 'voice' ? s.selection.id : null;
  if (voiceClips.length > 0) {
    const chosen =
      (selectedVoiceId ? voiceClips.find((c) => c.id === selectedVoiceId) : undefined) ??
      [...voiceClips].sort((a, b) => audioClipDuration(b) - audioClipDuration(a))[0];
    const asset = chosen ? assetMap.get(chosen.assetId) : undefined;
    if (chosen && asset?.path) {
      return {
        mediaPath: asset.path,
        trimInMs: chosen.trimInMs,
        trimOutMs: chosen.trimOutMs > chosen.trimInMs ? chosen.trimOutMs : undefined,
        timelineOffsetMs: chosen.startMs,
        label: chosen.label || asset.name,
      };
    }
  }

  // 2. 否则查找主轨中的视频片段（录屏/口播视频）
  const spans = buildMainSpans(p.cover, p.timeline.mainTrack);
  const selectedMainId = s.selection.kind === 'main' ? s.selection.id : null;
  const videoSpan =
    (selectedMainId
      ? spans.find(
          (sp) =>
            sp.clip &&
            sp.clip.id === selectedMainId &&
            (sp.clip.clipType === 'video' || sp.clip.clipType === 'animatedSlide')
        )
      : undefined) ??
    spans.find(
      (sp) =>
        sp.clip && (sp.clip.clipType === 'video' || sp.clip.clipType === 'animatedSlide')
    );

  if (videoSpan?.clip) {
    const clip = videoSpan.clip;
    const asset = assetMap.get(clip.assetId);
    if (asset?.path) {
      return {
        mediaPath: asset.path,
        trimInMs: clip.trimInMs,
        trimOutMs: clip.trimOutMs > clip.trimInMs ? clip.trimOutMs : undefined,
        timelineOffsetMs: videoSpan.startMs,
        label: clip.label || asset.name,
      };
    }
  }

  return null;
}

/** 同步命令执行器（用于纯本地 store 同步操作） */
export function executeAgentCommand(cmd: AgentCommandPayload): AgentCommandResult {
  const s = useProjectStore.getState();
  const args = cmd.args ?? {};

  switch (cmd.tool) {
    case 'get_skill': {
      const topic = String(args.topic ?? args.name ?? 'speech-cut');
      const skill = getSkillByTopic(topic);
      if (!skill) {
        return {
          ok: false,
          message: `Unknown skill topic "${topic}". Available: speech-cut, bilingual-subtitles`,
        };
      }
      return {
        ok: true,
        message: `Loaded skill: ${skill.nameZh} (${skill.id})`,
        data: {
          id: skill.id,
          nameZh: skill.nameZh,
          nameEn: skill.nameEn,
          content: skill.content,
        },
      };
    }
    case 'get_subtitles': {
      const all = s.project.timeline.subtitleTrack;
      const fromIndex = Math.max(0, Math.floor(Number(args.fromIndex ?? 0) || 0));
      const limit = Math.max(1, Math.min(200, Math.floor(Number(args.limit ?? 120) || 120)));
      const slice = all.slice(fromIndex, fromIndex + limit).map((sub, i) => ({
        index: fromIndex + i,
        id: sub.id,
        startMs: sub.startMs,
        endMs: sub.endMs,
        text: sub.text,
        secondaryText: sub.secondaryText ?? '',
      }));
      return {
        ok: true,
        message: `Returned ${slice.length}/${all.length} subtitle(s)`,
        data: { total: all.length, fromIndex, items: slice },
      };
    }
    case 'preview_cuts': {
      const ranges = resolveCutArgsToRanges(args);
      if (ranges.length === 0) {
        return {
          ok: false,
          message:
            'No valid cut ranges resolved. Pass ranges [{startMs,endMs}], pauseIds, or wordRanges after analyze_speech_edits.',
        };
      }
      const preview = previewCutTimeRanges(s.project, ranges);
      return {
        ok: true,
        message: `Preview: ${preview.cutCount} cut(s), removing ${(preview.totalRemovedMs / 1000).toFixed(2)}s (remaining ${(preview.remainingDurationMs / 1000).toFixed(1)}s)`,
        data: preview,
      };
    }
    case 'cut_time_ranges': {
      const ranges = resolveCutArgsToRanges(args);
      if (ranges.length === 0) {
        return {
          ok: false,
          message:
            'No valid cut ranges resolved. Pass ranges [{startMs,endMs}], pauseIds, or wordRanges.',
        };
      }
      const res = s.cutTimeRanges(ranges);
      if (res.cutCount > 0) {
        // 切除后时间轴坐标发生变化，清空旧词表缓存，防止后续字幕误用旧时间戳
        lastSpeechAnalysis = null;
      }
      return {
        ok: res.cutCount > 0,
        message:
          res.cutCount > 0
            ? `Cut ${res.cutCount} range(s), removed ${(res.removedMs / 1000).toFixed(2)}s (Ctrl+Z to undo)`
            : 'No effective cut applied (ranges too short or out of bounds)',
        data: res,
      };
    }
    case 'set_subtitles_from_words': {
      const rawItems = Array.isArray(args.items) ? args.items : [];
      if (rawItems.length === 0) {
        return { ok: false, message: 'items array cannot be empty' };
      }
      const byWord = lastSpeechAnalysis
        ? new Map(lastSpeechAnalysis.words.map((w) => [w.id, w]))
        : null;
      const baseStyle = s.project.timeline.subtitleTrack[0];
      const fontSize = baseStyle?.fontSize ?? 42;
      const color = baseStyle?.color ?? '#ffffff';
      const backgroundOpacity = baseStyle?.backgroundOpacity ?? 0.55;

      const built: SubtitleItem[] = [];
      for (const raw of rawItems) {
        if (!raw || typeof raw !== 'object') continue;
        const rec = raw as Record<string, unknown>;
        let startMs = Number(rec.startMs);
        let endMs = Number(rec.endMs);
        let derivedText = '';

        const fromWord = rec.fromWord !== undefined ? Number(rec.fromWord) : NaN;
        const toWord = rec.toWord !== undefined ? Number(rec.toWord) : fromWord;
        if (byWord && Number.isFinite(fromWord) && Number.isFinite(toWord)) {
          const wStart = byWord.get(fromWord);
          const wEnd = byWord.get(toWord);
          if (wStart && wEnd) {
            startMs = wStart.startMs;
            endMs = Math.max(wStart.endMs, wEnd.endMs);
            const parts: string[] = [];
            for (let wi = fromWord; wi <= toWord; wi += 1) {
              const w = byWord.get(wi);
              if (w) parts.push(w.text);
            }
            derivedText = parts.join('');
          }
        }

        const text = cleanSubtitleLine(
          typeof rec.text === 'string' && rec.text.trim() ? rec.text : derivedText
        );
        if (!text || !Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;

        const secRaw =
          typeof rec.secondaryText === 'string' ? rec.secondaryText.trim() : '';
        const secondaryText = secRaw ? cleanSubtitleLine(secRaw) : undefined;

        // 可读性最小时长保障：1-2字>=600ms，3-4字>=800ms，5-6字>=1000ms
        const charLen = text.replace(/\s+/g, '').length;
        const minDur = charLen <= 2 ? 600 : charLen <= 4 ? 800 : charLen <= 6 ? 1000 : 1200;
        const safeStart = Math.max(0, Math.round(startMs));
        const safeEnd = Math.max(safeStart + minDur, Math.round(endMs));

        built.push({
          id: uid('sub'),
          startMs: safeStart,
          endMs: safeEnd,
          text,
          secondaryText,
          fontSize,
          color,
          backgroundOpacity,
        });
      }

      if (built.length === 0) {
        return {
          ok: false,
          message:
            'No valid subtitle items constructed (check fromWord/toWord against analyze_speech_edits or pass startMs/endMs).',
        };
      }

      built.sort((a, b) => a.startMs - b.startMs);
      // 防止重叠并自动桥接 <= 200ms 极短空隙，画面不闪烁
      for (let i = 0; i < built.length - 1; i += 1) {
        const curr = built[i];
        const next = built[i + 1];
        if (curr.endMs > next.startMs) {
          curr.endMs = Math.max(curr.startMs + 250, next.startMs);
        } else if (next.startMs - curr.endMs <= 200) {
          curr.endMs = next.startMs;
        }
      }

      s.replaceSubtitles(built);
      const bilingualCount = built.filter((b) => b.secondaryText).length;
      return {
        ok: true,
        message: `Generated ${built.length} subtitle(s)${bilingualCount > 0 ? ` (${bilingualCount} bilingual)` : ''}`,
        data: { count: built.length, bilingualCount },
      };
    }
    case 'update_subtitles_text': {
      const updates = Array.isArray(args.updates) ? args.updates : [];
      if (updates.length === 0) {
        return { ok: false, message: 'updates array cannot be empty' };
      }
      const byId = new Map<string, { text?: string; secondaryText?: string }>();
      const byIndex = new Map<number, { text?: string; secondaryText?: string }>();
      for (const u of updates) {
        if (!u || typeof u !== 'object') continue;
        const rec = u as Record<string, unknown>;
        const patch: { text?: string; secondaryText?: string } = {};
        if (typeof rec.text === 'string') patch.text = cleanSubtitleLine(rec.text);
        if (typeof rec.secondaryText === 'string') {
          patch.secondaryText = cleanSubtitleLine(rec.secondaryText);
        }
        if (typeof rec.id === 'string' && rec.id.trim()) {
          byId.set(rec.id.trim(), patch);
        } else if (typeof rec.index === 'number' && Number.isFinite(rec.index)) {
          byIndex.set(Math.floor(rec.index), patch);
        }
      }

      let updated = 0;
      const next = s.project.timeline.subtitleTrack.map((sub, idx) => {
        const patch = byId.get(sub.id) ?? byIndex.get(idx);
        if (!patch) return sub;
        updated += 1;
        return {
          ...sub,
          text: patch.text !== undefined && patch.text ? patch.text : sub.text,
          secondaryText:
            patch.secondaryText !== undefined ? patch.secondaryText : sub.secondaryText,
        };
      });

      if (updated === 0) {
        return { ok: false, message: 'No matching subtitle ids/indices found' };
      }
      s.replaceSubtitles(next);
      return {
        ok: true,
        message: `Updated ${updated} subtitle item(s)`,
        data: { updated },
      };
    }
    case 'add_marker': {
      const timeMs = typeof args.timeMs === 'number' ? args.timeMs : s.playheadMs;
      const label = typeof args.label === 'string' ? args.label : undefined;
      s.setPlayheadMs(Math.max(0, timeMs));
      s.addMarkerAtPlayhead(label);
      return {
        ok: true,
        message: `Added marker${label ? ` "${label}"` : ''} at ${(timeMs / 1000).toFixed(1)}s`,
      };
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
      const outMs =
        typeof args.outMs === 'number' ? Math.max(inMs + 200, args.outMs) : inMs + 5000;
      s.setExportRangeIn(inMs);
      s.setExportRangeOut(outMs);
      return {
        ok: true,
        message: `Export range set: ${(inMs / 1000).toFixed(1)}s–${(outMs / 1000).toFixed(1)}s`,
      };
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
        message: ok
          ? 'Trimmed clip start to playhead'
          : 'Select a clip covering the playhead first',
      };
    }
    case 'trim_end': {
      const ok = s.trimSelectedEndToPlayhead();
      return {
        ok,
        message: ok
          ? 'Trimmed clip end to playhead'
          : 'Select a clip covering the playhead first',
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
        message:
          count > 0 ? `Generated ${count} auto-zoom keyframe(s)` : 'No valid click events found',
        data: { count },
      };
    }
    case 'add_subtitle': {
      const text = String(args.text ?? '').trim();
      if (!text) return { ok: false, message: 'Subtitle text cannot be empty' };
      const secondaryText =
        typeof args.secondaryText === 'string' && args.secondaryText.trim()
          ? args.secondaryText.trim()
          : undefined;
      const dur = typeof args.durationMs === 'number' ? Math.max(500, args.durationMs) : 3000;
      const startMs = Math.round(s.playheadMs);
      const next = [
        ...s.project.timeline.subtitleTrack,
        {
          id: uid('sub'),
          startMs,
          endMs: startMs + dur,
          text,
          secondaryText,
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
          hasCachedSpeechAnalysis: Boolean(lastSpeechAnalysis),
        },
      };
    }
    default:
      return { ok: false, message: `Unknown tool: ${cmd.tool}` };
  }
}

/**
 * 异步命令执行器（支持 FFmpeg/Whisper 本地口播分析、按需抽帧，以及全部同步时间轴命令）
 * 供内置 AI 助手 Function Calling 循环与本地 MCP Bridge 统一调用。
 */
export async function executeAgentCommandAsync(
  cmd: AgentCommandPayload
): Promise<AgentCommandResult> {
  const args = cmd.args ?? {};

  if (cmd.tool === 'analyze_speech_edits') {
    if (!isTauriRuntime()) {
      return {
        ok: false,
        message:
          'analyze_speech_edits requires the desktop app runtime (FFmpeg & Whisper).',
      };
    }
    const target = resolvePrimarySpeechTarget();
    if (!target) {
      return {
        ok: false,
        message:
          'No voice or video clip found on the timeline. Import audio or video first.',
      };
    }
    try {
      const report = await backend.analyzeTimelineSpeech({
        mediaPath: target.mediaPath,
        trimInMs: target.trimInMs,
        trimOutMs: target.trimOutMs ?? null,
        timelineOffsetMs: target.timelineOffsetMs,
        language: typeof args.language === 'string' ? args.language : 'auto',
        silenceThresholdDb:
          typeof args.silenceThresholdDb === 'number' ? args.silenceThresholdDb : -34,
        minSilenceMs: typeof args.minSilenceMs === 'number' ? args.minSilenceMs : 450,
        runWhisper: typeof args.runWhisper === 'boolean' ? args.runWhisper : true,
      });
      lastSpeechAnalysis = report;
      const maxWords = 1200;
      return {
        ok: true,
        message: `Analyzed "${target.label}": ${report.words.length} words, ${report.pauseGroups.length} pauses, ${report.fillerCandidates.length} fillers, ${report.repeatCandidates.length} repeats`,
        data: {
          analysisId: report.analysisId,
          targetLabel: target.label,
          whisperUsed: report.whisperUsed,
          whisperNote: report.whisperNote,
          totalWords: report.words.length,
          truncatedWords: report.words.length > maxWords,
          words: report.words.slice(0, maxWords),
          pauseGroups: report.pauseGroups,
          fillerCandidates: report.fillerCandidates.slice(0, 100),
          repeatCandidates: report.repeatCandidates.slice(0, 50),
        },
      };
    } catch (err) {
      return {
        ok: false,
        message: `Speech analysis failed: ${String(err)}`,
      };
    }
  }

  if (cmd.tool === 'review_frames') {
    if (!isTauriRuntime()) {
      return {
        ok: false,
        message: 'review_frames requires the desktop app runtime (FFmpeg).',
      };
    }
    const rawTimes = Array.isArray(args.timesMs) ? args.timesMs : [];
    const reqTimes = rawTimes
      .map((t) => Math.max(0, Math.round(Number(t))))
      .filter((t) => Number.isFinite(t))
      .slice(0, 9);
    if (reqTimes.length === 0) {
      return { ok: false, message: 'timesMs array must contain at least one timestamp' };
    }

    const s = useProjectStore.getState();
    const p = s.project;
    const assetMap = new Map(p.assets.map((a) => [a.id, a]));
    const spans = buildMainSpans(p.cover, p.timeline.mainTrack);
    const width = typeof args.width === 'number' ? args.width : 480;

    // 按时间点匹配对应的视频片段（支持多段主视频，或回退到第一个视频素材）
    const byMedia = new Map<string, Array<{ timelineMs: number; sourceMs: number }>>();
    const firstVideoSpan = spans.find(
      (sp) =>
        sp.clip && (sp.clip.clipType === 'video' || sp.clip.clipType === 'animatedSlide')
    );

    for (const tMs of reqTimes) {
      const hit =
        spans.find(
          (sp) =>
            sp.clip &&
            (sp.clip.clipType === 'video' || sp.clip.clipType === 'animatedSlide') &&
            tMs >= sp.startMs &&
            tMs <= sp.endMs
        ) ?? firstVideoSpan;
      if (!hit?.clip) continue;
      const clip = hit.clip;
      const asset = assetMap.get(clip.assetId);
      if (!asset?.path) continue;
      const speed = Math.max(0.25, Math.min(4, clip.speed ?? 1));
      const localMs = Math.max(0, Math.min(clip.durationMs, tMs - hit.startMs));
      const sourceMs = Math.round(clip.trimInMs + localMs * speed);
      const list = byMedia.get(asset.path) ?? [];
      list.push({ timelineMs: tMs, sourceMs });
      byMedia.set(asset.path, list);
    }

    if (byMedia.size === 0) {
      return {
        ok: false,
        message: 'No video clip found on the main track to extract frames from.',
      };
    }

    try {
      const frames: ReviewFrame[] = [];
      for (const [mediaPath, items] of byMedia.entries()) {
        const extracted = await backend.extractReviewFrames({
          mediaPath,
          timesMs: items.map((x) => x.sourceMs),
          width,
        });
        extracted.forEach((f, idx) => {
          frames.push({
            timeMs: items[idx]?.timelineMs ?? f.timeMs,
            dataUrl: f.dataUrl,
          });
        });
      }
      frames.sort((a, b) => a.timeMs - b.timeMs);
      return {
        ok: frames.length > 0,
        message: `Extracted ${frames.length} review frame(s)`,
        data: { frames },
      };
    } catch (err) {
      return {
        ok: false,
        message: `Frame extraction failed: ${String(err)}`,
      };
    }
  }

  return executeAgentCommand(cmd);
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
  if (/(9:16|竖屏|vertical)/.test(lower)) {
    return { tool: 'set_aspect_ratio', args: { aspectRatio: '9:16' } };
  }
  if (/(16:9|横屏|landscape)/.test(lower)) {
    return { tool: 'set_aspect_ratio', args: { aspectRatio: '16:9' } };
  }
  if (/(4:3)/.test(lower)) return { tool: 'set_aspect_ratio', args: { aspectRatio: '4:3' } };
  if (/(3:4)/.test(lower)) return { tool: 'set_aspect_ratio', args: { aspectRatio: '3:4' } };

  // 范围导出或范围标记：如 "导出区间 5 到 20 秒" / "range 5 to 20s"
  const rangeMatch = text.match(
    /(?:导出区间|区间|range|mark\s+range)\s*(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*(?:到|至|-|~|to)\s*(\d+(?:\.\d+)?)/i
  );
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
  const markMatch = text.match(
    /(?:打标记|打点|标记|mark)(?:\s*(\d+(?:\.\d+)?)\s*(?:s|秒)?)?(?:\s+(.+))?/i
  );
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
    hasCachedSpeechAnalysis: Boolean(lastSpeechAnalysis),
  });
}

/** OpenAI 兼容 Function Calling 工具清单（与 executeAgentCommandAsync 保持 1:1 映射） */
export const OPENAI_AGENT_TOOLS: Array<Record<string, unknown>> = [
  {
    type: 'function',
    function: {
      name: 'get_skill',
      description:
        'Load LouisFlow built-in editing skill guidelines ("speech-cut" for rough-cut editing, "bilingual-subtitles" for word-indexed bilingual subtitling).',
      parameters: {
        type: 'object',
        properties: {
          topic: {
            type: 'string',
            enum: ['speech-cut', 'bilingual-subtitles'],
          },
        },
        required: ['topic'],
      },
    },
  },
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
      name: 'get_subtitles',
      description:
        'Read current timeline subtitles with id, startMs, endMs, text, and secondaryText.',
      parameters: {
        type: 'object',
        properties: {
          fromIndex: { type: 'number', description: 'Starting index (default 0)' },
          limit: { type: 'number', description: 'Max items to return (default 120)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'analyze_speech_edits',
      description:
        'Run local FFmpeg acoustic silence detection + Whisper word-level transcription on the primary voice/video clip. Returns numbered words (id, text, startMs, endMs), pauseGroups (p1..), fillerCandidates, and repeatCandidates.',
      parameters: {
        type: 'object',
        properties: {
          silenceThresholdDb: { type: 'number', description: 'Silence threshold in dB (default -34)' },
          minSilenceMs: { type: 'number', description: 'Min pause duration in ms (default 450)' },
          language: { type: 'string', description: 'Language hint e.g. "auto", "zh", "en"' },
          runWhisper: { type: 'boolean', description: 'Whether to run local whisper-cli (default true)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'review_frames',
      description:
        'Extract up to 9 compact JPEG frames at specified timeline timesMs so you can visually verify whether a long pause contains an active on-screen demo before cutting it.',
      parameters: {
        type: 'object',
        properties: {
          timesMs: {
            type: 'array',
            items: { type: 'number' },
            description: 'Up to 9 timeline timestamps in milliseconds',
          },
          width: { type: 'number', description: 'Frame width in pixels (default 480)' },
        },
        required: ['timesMs'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'preview_cuts',
      description:
        'Read-only dry run of cutting ranges, pauseIds, or wordRanges before modifying the timeline. Checks total removed time and flags ultra-short remnants.',
      parameters: {
        type: 'object',
        properties: {
          ranges: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                startMs: { type: 'number' },
                endMs: { type: 'number' },
              },
              required: ['startMs', 'endMs'],
            },
          },
          pauseIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Pause group IDs from analyze_speech_edits, e.g. ["p1", "p3"]',
          },
          wordRanges: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                from: { type: 'number' },
                to: { type: 'number' },
              },
              required: ['from', 'to'],
            },
            description: 'Word ID spans to remove, e.g. [{"from": 12, "to": 18}]',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cut_time_ranges',
      description:
        'Atomically ripple-cut time ranges, pauseIds, or wordRanges across main video/slides, voice, subtitle, overlay, annotation, and marker tracks in one undoable step.',
      parameters: {
        type: 'object',
        properties: {
          ranges: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                startMs: { type: 'number' },
                endMs: { type: 'number' },
              },
              required: ['startMs', 'endMs'],
            },
          },
          pauseIds: { type: 'array', items: { type: 'string' } },
          wordRanges: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                from: { type: 'number' },
                to: { type: 'number' },
              },
              required: ['from', 'to'],
            },
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_subtitles_from_words',
      description:
        'Replace the subtitle track from word ID spans (fromWord..toWord from analyze_speech_edits) or explicit timestamps, with polished primary text and optional bilingual secondaryText.',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                fromWord: { type: 'number' },
                toWord: { type: 'number' },
                startMs: { type: 'number' },
                endMs: { type: 'number' },
                text: { type: 'string', description: 'Primary subtitle line' },
                secondaryText: { type: 'string', description: 'Optional translated second line (e.g. English)' },
              },
            },
          },
        },
        required: ['items'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_subtitles_text',
      description:
        'Surgically update primary text and/or add bilingual secondaryText on existing subtitles by id without changing any timestamps.',
      parameters: {
        type: 'object',
        properties: {
          updates: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                text: { type: 'string' },
                secondaryText: { type: 'string' },
              },
              required: ['id'],
            },
          },
        },
        required: ['updates'],
      },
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
      description:
        'Generate smooth AutoZoom keyframes on the selected recorded clip from click events.',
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
          secondaryText: { type: 'string', description: 'Optional bilingual second line' },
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
 * 异步解析本地智能体回复中的 ```louisflow-actions``` 结构化动作块并立即顺序执行，
 * 支持全部同步与异步时间轴命令（含 cut_time_ranges / set_subtitles_from_words / update_subtitles_text）。
 */
export async function extractAndRunActionBlocksAsync(replyText: string): Promise<{
  cleanText: string;
  actions: ExecutedActionRecord[];
  /** 解析失败的代码块警告信息（供界面显式提示，不再静默吞错） */
  warnings: string[];
  /** 解析失败的原始片段（截断后），供「让 AI 修复重试」直接引用 */
  failedBlocks: string[];
}> {
  const { cleanText, payloads, warnings, failedBlocks } = parseActionBlocks(replyText);
  const actions: ExecutedActionRecord[] = [];
  for (const payload of payloads) {
    const res = await executeAgentCommandAsync(payload);
    actions.push({ tool: payload.tool, ok: res.ok, message: res.message });
  }
  return { cleanText, actions, warnings, failedBlocks };
}

/** 兼容同步调用（仅执行同步命令） */
export function extractAndRunActionBlocks(replyText: string): {
  cleanText: string;
  actions: ExecutedActionRecord[];
  warnings: string[];
  failedBlocks: string[];
} {
  const { cleanText, payloads, warnings, failedBlocks } = parseActionBlocks(replyText);
  const actions: ExecutedActionRecord[] = [];
  for (const payload of payloads) {
    const res = executeAgentCommand(payload);
    actions.push({ tool: payload.tool, ok: res.ok, message: res.message });
  }
  return { cleanText, actions, warnings, failedBlocks };
}

/**
 * 为待确认的变更工具生成面向用户的中文/英文预览摘要。
 * 对 cut_time_ranges 直接调用干跑预览计算真实删减段数、秒数与受影响字幕数。
 */
export function previewAgentCommandSummary(
  payload: AgentCommandPayload,
  lang: 'zh' | 'en' = 'zh'
): string {
  const args = payload.args ?? {};
  const zh = lang === 'zh';
  switch (payload.tool) {
    case 'cut_time_ranges': {
      const ranges = resolveCutArgsToRanges(args);
      if (ranges.length === 0) {
        return zh ? '切除区间无效（不会生效）' : 'No valid cut ranges (no effect)';
      }
      const pv = previewCutTimeRanges(useProjectStore.getState().project, ranges);
      return zh
        ? `切除 ${pv.cutCount} 段，共删减 ${(pv.totalRemovedMs / 1000).toFixed(1)} 秒（剩余 ${(pv.remainingDurationMs / 1000).toFixed(1)} 秒）${pv.affectedSubtitles > 0 ? `，影响 ${pv.affectedSubtitles} 条字幕` : ''}`
        : `Cut ${pv.cutCount} range(s), remove ${(pv.totalRemovedMs / 1000).toFixed(1)}s (${(pv.remainingDurationMs / 1000).toFixed(1)}s left)`;
    }
    case 'set_subtitles_from_words': {
      const n = Array.isArray(args.items) ? args.items.length : 0;
      return zh
        ? `替换全部现有字幕为新生成的字幕轨（传入 ${n} 条分段）`
        : `Replace all current subtitles with new track (${n} segment(s) passed)`;
    }
    case 'update_subtitles_text': {
      const n = Array.isArray(args.updates) ? args.updates.length : 0;
      return zh ? `修改 ${n} 条字幕的文本 / 双语翻译` : `Update text/translation of ${n} subtitle(s)`;
    }
    case 'add_subtitle':
      return zh
        ? `新增一条字幕「${String(args.text ?? '').slice(0, 24)}」`
        : `Add subtitle "${String(args.text ?? '').slice(0, 24)}"`;
    case 'clear_markers':
      return zh ? '清空全部时间轴标记点' : 'Clear all timeline markers';
    case 'add_marker':
    case 'add_range_marker':
      return zh ? '添加时间轴标记点' : 'Add timeline marker';
    case 'set_export_range':
      return zh ? '设置试导出（区间导出）入点/出点' : 'Set export range In/Out points';
    case 'clear_export_range':
      return zh ? '清除试导出区间限制' : 'Clear export range In/Out';
    case 'split_at_playhead':
      return zh ? '在播放头位置分割选中片段' : 'Split selected clip at playhead';
    case 'trim_start':
      return zh ? '将选中片段开头修剪至播放头' : 'Trim selected clip start to playhead';
    case 'trim_end':
      return zh ? '将选中片段结尾修剪至播放头' : 'Trim selected clip end to playhead';
    case 'set_aspect_ratio':
      return zh ? `切换画幅比例为 ${String(args.ratio ?? args.preset ?? '')}` : `Change aspect ratio to ${String(args.ratio ?? args.preset ?? '')}`;
    case 'auto_zoom':
      return zh ? '自动生成局部放大聚焦关键帧' : 'Auto-generate focus zoom keyframes';
    default:
      return isMutatingAgentTool(payload.tool)
        ? zh
          ? `执行变更命令：${payload.tool}`
          : `Run mutating command: ${payload.tool}`
        : zh
          ? `执行只读命令：${payload.tool}`
          : `Run read-only command: ${payload.tool}`;
  }
}
