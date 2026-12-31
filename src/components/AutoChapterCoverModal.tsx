import { useMemo, useState, type ReactNode } from 'react';
import { BookOpen, Check, Copy, Image as ImageIcon, Loader2, Sparkles, X } from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { backend } from '../lib/tauri';
import { buildMainSpans, computeTotalDurationMs, formatTimecode, uid } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import type { CoverCandidate, CoverSource, GeneratedChapter } from '../types/project';

/**
 * 自动章节 + 智能封面弹窗
 * - 自动章节：根据字幕文本的话题变化与说话停顿切分章节、生成标题，可写入时间轴范围标记并复制 B站/YouTube 时间戳；
 * - 智能封面：在主轨视频中采样候选帧，按清晰度/对比度/曝光评分挑出最佳封面，一键设为工程封面。
 */

interface AutoChapterCoverModalProps {
  open: boolean;
  onClose: () => void;
}

type Tab = 'chapters' | 'cover';

export function AutoChapterCoverModal({ open, onClose }: AutoChapterCoverModalProps) {
  const { bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const assets = project.assets;
  const replaceMarkers = useProjectStore((s) => s.replaceMarkers);
  const setCoverAsset = useProjectStore((s) => s.setCoverAsset);
  const updateMeta = useProjectStore((s) => s.updateMeta);
  const setPlayheadMs = useProjectStore((s) => s.setPlayheadMs);
  const showToast = useProjectStore((s) => s.showToast);

  const [tab, setTab] = useState<Tab>('chapters');
  const [targetCount, setTargetCount] = useState<number>(0); // 0 = 自动
  const [minChapterSec, setMinChapterSec] = useState<number>(30);
  const [busy, setBusy] = useState(false);
  const [chapters, setChapters] = useState<GeneratedChapter[]>([]);
  const [covers, setCovers] = useState<CoverCandidate[]>([]);
  const [selectedCover, setSelectedCover] = useState<number>(0);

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

  const coverSources = useMemo<CoverSource[]>(() => {
    const byId = new Map(assets.map((a) => [a.id, a]));
    return buildMainSpans(project.cover, project.timeline.mainTrack)
      .filter((sp) => sp.kind === 'main' && sp.clip?.clipType === 'video')
      .map((sp) => {
        const asset = byId.get(sp.assetId);
        const clip = sp.clip!;
        const trimOut = clip.trimOutMs > clip.trimInMs ? clip.trimOutMs : clip.trimInMs + sp.durationMs;
        return asset
          ? {
              mediaPath: asset.path,
              trimInMs: clip.trimInMs,
              trimOutMs: trimOut,
              timelineOffsetMs: sp.startMs,
            }
          : null;
      })
      .filter((x): x is CoverSource => x !== null);
  }, [assets, project.cover, project.timeline.mainTrack]);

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

  const handlePickCovers = async () => {
    if (coverSources.length === 0) {
      showToast('info', bi('主轨道上没有视频片段可用于挑选封面', 'No video clips on the main track'));
      return;
    }
    setBusy(true);
    try {
      const list = await backend.pickCoverFrames({ sources: coverSources, candidateCount: 30, topK: 6 });
      setCovers(list);
      setSelectedCover(0);
    } catch (err) {
      showToast('error', `${bi('挑选封面失败：', 'Failed to pick covers: ')}${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleApplyCover = async () => {
    const pick = covers[selectedCover];
    if (!pick) return;
    setBusy(true);
    try {
      const saved = await backend.saveCoverFrame(pick.mediaPath, pick.sourceTimeMs);
      const [asset] = await backend.importImages([saved.path]);
      if (!asset) throw new Error('import failed');
      setCoverAsset({ ...asset, name: bi('智能封面', 'Smart Cover') });
      showToast('success', bi('已设为工程封面', 'Cover applied'));
      onClose();
    } catch (err) {
      showToast('error', `${bi('设置封面失败：', 'Failed to set cover: ')}${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const tabBtn = (id: Tab, icon: ReactNode, label: string) => (
    <button
      onClick={() => setTab(id)}
      className={`flex-1 py-2 text-xs flex items-center justify-center gap-1.5 border-b-2 transition ${
        tab === id ? 'border-indigo-400 text-white' : 'border-transparent text-zinc-400 hover:text-zinc-200'
      }`}
    >
      {icon}
      {label}
    </button>
  );

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl max-h-[86vh] bg-[#161618] border border-[#2e2e34] rounded-xl shadow-2xl overflow-hidden flex flex-col">
        <div className="px-5 py-3.5 border-b border-[#252529] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-white">
              {bi('自动章节与智能封面', 'Auto Chapters & Smart Cover')}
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

        <div className="flex border-b border-[#252529]">
          {tabBtn('chapters', <BookOpen className="w-3.5 h-3.5" />, bi('自动章节', 'Chapters'))}
          {tabBtn('cover', <ImageIcon className="w-3.5 h-3.5" />, bi('智能封面', 'Cover'))}
        </div>

        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {tab === 'chapters' ? (
            <>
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
                  <span className="text-[11px] text-zinc-400">{bi('最短章节（秒）', 'Min length (s)')}</span>
                  <input
                    type="number"
                    min={5}
                    max={600}
                    value={minChapterSec}
                    onChange={(e) => setMinChapterSec(Number(e.target.value) || 30)}
                    className="w-full bg-[#111113] border border-[#2e2e34] rounded px-2 py-1.5 text-xs tabular-nums outline-none"
                  />
                </label>
              </div>
              <button
                onClick={handleGenerateChapters}
                disabled={busy}
                className="w-full py-2 rounded-md bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-xs text-white flex items-center justify-center gap-1.5"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                {bi('生成章节', 'Generate Chapters')}
              </button>

              {chapters.length > 0 && (
                <div className="space-y-2">
                  {chapters.map((c, i) => (
                    <div
                      key={i}
                      className="flex items-start gap-2 bg-[#111113] border border-[#26262c] rounded-md p-2"
                    >
                      <button
                        onClick={() => setPlayheadMs(c.startMs)}
                        className="text-[11px] tabular-nums text-indigo-300 hover:text-indigo-200 pt-1 w-16 shrink-0 text-left"
                        title={bi('跳转到该章节', 'Jump to chapter')}
                      >
                        {formatTimecode(c.startMs)}
                      </button>
                      <div className="flex-1 space-y-1">
                        <input
                          value={c.title}
                          onChange={(e) =>
                            setChapters((prev) =>
                              prev.map((x, j) => (j === i ? { ...x, title: e.target.value } : x))
                            )
                          }
                          className="w-full bg-transparent border border-transparent hover:border-[#2e2e34] focus:border-indigo-400 rounded px-1.5 py-0.5 text-xs text-zinc-100 outline-none"
                        />
                        {c.keywords.length > 0 && (
                          <div className="flex gap-1 flex-wrap px-1.5">
                            {c.keywords.map((k) => (
                              <span key={k} className="text-[10px] text-zinc-500 bg-white/5 rounded px-1">
                                {k}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                  <div className="flex gap-2 pt-1">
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
            </>
          ) : (
            <>
              <p className="text-[11px] text-zinc-400 leading-relaxed">
                {bi(
                  `从主轨道 ${coverSources.length} 个视频片段中采样，按清晰度、对比度和曝光自动挑出最佳封面帧，并去除黑场与相似画面。`,
                  `Samples ${coverSources.length} main-track video clips and ranks frames by sharpness, contrast and exposure.`
                )}
              </p>
              <button
                onClick={handlePickCovers}
                disabled={busy}
                className="w-full py-2 rounded-md bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-xs text-white flex items-center justify-center gap-1.5"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                {covers.length > 0 ? bi('重新挑选', 'Pick Again') : bi('挑选封面', 'Pick Covers')}
              </button>

              {covers.length > 0 && (
                <>
                  <div className="grid grid-cols-3 gap-2">
                    {covers.map((c, i) => (
                      <button
                        key={`${c.mediaPath}-${c.sourceTimeMs}`}
                        onClick={() => setSelectedCover(i)}
                        className={`relative rounded-md overflow-hidden border-2 transition ${
                          i === selectedCover ? 'border-indigo-400' : 'border-transparent hover:border-[#3a3a44]'
                        }`}
                      >
                        <img src={c.dataUrl} alt={formatTimecode(c.timelineMs)} className="w-full block" />
                        <span className="absolute bottom-1 left-1 text-[10px] bg-black/70 text-zinc-100 rounded px-1 tabular-nums">
                          {formatTimecode(c.timelineMs)}
                        </span>
                        <span className="absolute top-1 right-1 text-[10px] bg-black/70 text-emerald-300 rounded px-1">
                          {Math.round(c.score * 100)}
                        </span>
                      </button>
                    ))}
                  </div>
                  <button
                    onClick={handleApplyCover}
                    disabled={busy}
                    className="w-full py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-[11px] text-white flex items-center justify-center gap-1.5"
                  >
                    <Check className="w-3.5 h-3.5" />
                    {bi('设为工程封面', 'Set as Project Cover')}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
