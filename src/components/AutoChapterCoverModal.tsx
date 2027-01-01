import { useMemo, useState } from 'react';
import { BookOpen, Check, Copy, Loader2, Sparkles, X } from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { backend } from '../lib/tauri';
import { computeTotalDurationMs, formatTimecode, uid } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import type { GeneratedChapter } from '../types/project';

/**
 * 自动章节标记弹窗
 * 根据字幕文本的话题变化与说话停顿在本地切分章节并生成标题，
 * 可一键写入时间轴范围标记并复制 B站 / YouTube 章节时间戳。
 */

interface AutoChapterCoverModalProps {
  open: boolean;
  onClose: () => void;
}

export function AutoChapterCoverModal({ open, onClose }: AutoChapterCoverModalProps) {
  const { bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const replaceMarkers = useProjectStore((s) => s.replaceMarkers);
  const updateMeta = useProjectStore((s) => s.updateMeta);
  const setPlayheadMs = useProjectStore((s) => s.setPlayheadMs);
  const showToast = useProjectStore((s) => s.showToast);

  const [targetCount, setTargetCount] = useState<number>(0); // 0 = 自动
  const [minChapterSec, setMinChapterSec] = useState<number>(30);
  const [busy, setBusy] = useState(false);
  const [chapters, setChapters] = useState<GeneratedChapter[]>([]);

  const totalMs = useMemo(
    () =>
      computeTotalDurationMs(
        project.cover,
        project.timeline.mainTrack,
        project.timeline.voiceTrack,
        project.timeline.bgmTrack
      ),
    [project]
  );

  if (!open) return null;

  const subtitles = project.timeline.subtitleTrack;

  const timestampsText = (list: GeneratedChapter[]) => {
    const withHours = totalMs >= 3_600_000;
    return list
      .map((c) => {
        const sec = Math.floor(c.startMs / 1000);
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = String(sec % 60).padStart(2, '0');
        const ts = withHours
          ? `${h}:${String(m).padStart(2, '0')}:${s}`
          : `${String(Math.floor(sec / 60)).padStart(2, '0')}:${s}`;
        return `${ts} ${c.title}`;
      })
      .join('\n');
  };

  const handleGenerateChapters = async () => {
    if (subtitles.length === 0) {
      showToast(
        'info',
        bi('请先生成或导入字幕，章节将根据字幕内容切分', 'Generate or import subtitles first')
      );
      return;
    }
    setBusy(true);
    try {
      const res = await backend.generateChapters({
        units: subtitles.map((s) => ({ startMs: s.startMs, endMs: s.endMs, text: s.text })),
        totalDurationMs: Math.round(totalMs),
        targetChapters: targetCount > 0 ? targetCount : null,
        minChapterMs: Math.max(5, minChapterSec) * 1000,
      });
      setChapters(res.chapters);
      showToast('success', bi(`已生成 ${res.chapters.length} 个章节`, `Generated ${res.chapters.length} chapters`));
    } catch (err) {
      showToast('error', `${bi('生成章节失败：', 'Failed to generate chapters: ')}${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleApplyChapters = () => {
    const keep = (project.timeline.markers ?? []).filter((m) => !m.id.startsWith('chap_'));
    replaceMarkers([
      ...keep,
      ...chapters.map((c) => ({
        id: uid('chap'),
        timeMs: Math.round(c.startMs),
        endMs: Math.round(c.endMs),
        label: c.title,
      })),
    ]);
    updateMeta({ showChapterBar: true });
    showToast(
      'success',
      bi(`已将 ${chapters.length} 个章节写入时间轴标记`, `Added ${chapters.length} chapter markers`)
    );
  };

  const handleCopy = () => {
    navigator.clipboard?.writeText(timestampsText(chapters));
    showToast('success', bi('已复制 B站 / YouTube 章节时间戳', 'Chapter timestamps copied'));
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl max-h-[86vh] bg-[#161618] border border-[#2e2e34] rounded-xl shadow-2xl overflow-hidden flex flex-col">
        <div className="px-5 py-3.5 border-b border-[#252529] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-white">
              {bi('AI 自动章节标记', 'AI Auto Chapters')}
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label={bi('关闭', 'Close')}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          <p className="text-[11px] text-zinc-400 leading-relaxed">
            {bi(
              `根据 ${subtitles.length} 条字幕的话题变化与停顿，在本地自动切分章节并生成标题（不联网）。`,
              `Splits chapters locally from ${subtitles.length} subtitles using topic shifts and pauses (offline).`
            )}
          </p>
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-[11px] text-zinc-400">{bi('章节数', 'Chapter count')}</span>
              <select
                value={targetCount}
                onChange={(e) => setTargetCount(Number(e.target.value))}
                className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1.5 text-xs outline-none"
              >
                <option value={0}>{bi('自动', 'Auto')}</option>
                {[2, 3, 4, 5, 6, 8, 10, 12].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-zinc-400">
                {bi('最短章节 (秒)', 'Min length (s)')}
              </span>
              <input
                type="number"
                min={5}
                max={300}
                value={minChapterSec}
                onChange={(e) => setMinChapterSec(Number(e.target.value) || 30)}
                className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1.5 text-xs outline-none"
              />
            </label>
          </div>
          <button
            onClick={handleGenerateChapters}
            disabled={busy}
            className="w-full py-2 rounded-md bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-xs text-white flex items-center justify-center gap-1.5"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {chapters.length > 0 ? bi('重新生成章节', 'Regenerate') : bi('生成章节', 'Generate Chapters')}
          </button>

          {chapters.length > 0 && (
            <div className="space-y-2">
              <div className="border border-[#26262c] rounded-lg divide-y divide-[#222228]">
                {chapters.map((c, i) => (
                  <div key={`${c.startMs}-${i}`} className="flex items-center gap-2 px-3 py-2 text-xs">
                    <button
                      onClick={() => setPlayheadMs(c.startMs)}
                      className="text-indigo-300 tabular-nums shrink-0 hover:underline"
                    >
                      {formatTimecode(c.startMs)}
                    </button>
                    <input
                      value={c.title}
                      onChange={(e) => {
                        const v = e.target.value;
                        setChapters((prev) => prev.map((x, idx) => (idx === i ? { ...x, title: v } : x)));
                      }}
                      className="flex-1 bg-transparent border-b border-transparent focus:border-indigo-400 outline-none text-zinc-100"
                    />
                  </div>
                ))}
              </div>
              <div className="flex gap-2">
                <button
                  onClick={handleApplyChapters}
                  className="flex-1 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-[11px] text-white flex items-center justify-center gap-1.5"
                >
                  <Check className="w-3.5 h-3.5" />
                  {bi('写入时间轴标记', 'Add as Markers')}
                </button>
                <button
                  onClick={handleCopy}
                  className="flex-1 py-1.5 rounded-md bg-[#1c1c22] hover:bg-[#26262f] border border-[#2f2f38] text-[11px] text-zinc-200 flex items-center justify-center gap-1.5"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {bi('复制章节时间戳', 'Copy Timestamps')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
