/**
 * 长视频高光切片识别弹窗
 * 基于 30–60s 滑动窗口综合字幕密度、标记点与鼠标点击活跃度推荐 3–5 个高光片段，
 * 支持一键跳转到播放头、添加时间轴范围标记或锁定 I/O 导出区间。
 */
import React, { useMemo, useState } from 'react';
import { Flame, Flag, Play, Scissors, X } from 'lucide-react';
import { useProjectStore } from '../store/useProjectStore';
import { detectHighlightReels } from '../lib/autoHighlights';

function fmtTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

interface AutoHighlightsModalProps {
  open: boolean;
  onClose: () => void;
}

export const AutoHighlightsModal: React.FC<AutoHighlightsModalProps> = ({ open, onClose }) => {
  const project = useProjectStore((s) => s.project);
  const getTotalDurationMs = useProjectStore((s) => s.getTotalDurationMs);
  const setPlayheadMs = useProjectStore((s) => s.setPlayheadMs);
  const addMarkerAtPlayhead = useProjectStore((s) => s.addMarkerAtPlayhead);
  const setExportRangeIn = useProjectStore((s) => s.setExportRangeIn);
  const setExportRangeOut = useProjectStore((s) => s.setExportRangeOut);
  const showToast = useProjectStore((s) => s.showToast);

  const [windowSec, setWindowSec] = useState(45);

  const totalDurationMs = getTotalDurationMs();

  const reels = useMemo(() => {
    if (!open) return [];
    const pointerEvents = project.timeline.mainTrack.flatMap((c, idx) => {
      const offset = project.timeline.mainTrack
        .slice(0, idx)
        .reduce((acc, prev) => acc + prev.durationMs, 0);
      return (c.pointerEvents || []).map((ev) => ({
        ...ev,
        timeMs: ev.timeMs + offset,
      }));
    });
    return detectHighlightReels({
      totalDurationMs,
      subtitles: project.timeline.subtitleTrack,
      markers: project.timeline.markers || [],
      pointerEvents,
      windowMs: windowSec * 1000,
      maxReels: 5,
    });
  }, [open, project.timeline, totalDurationMs, windowSec]);

  if (!open) return null;

  const markAll = () => {
    for (const r of reels) {
      setPlayheadMs(r.startMs);
      addMarkerAtPlayhead(`高光: ${r.title.slice(0, 12)}`);
    }
    showToast('success', `已在时间轴添加 ${reels.length} 个高光标记`);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div
        className="w-full max-w-2xl rounded-2xl border shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
        style={{
          backgroundColor: 'var(--bg-panel)',
          borderColor: 'var(--border-medium)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          className="flex items-center justify-between px-5 py-3.5 border-b"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-bar)' }}
        >
          <div className="flex items-center gap-2">
            <Flame className="w-4 h-4 text-rose-400" />
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-strong)' }}>
              长视频高光切片识别
            </h3>
          </div>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              <span>切片时长</span>
              {[30, 45, 60].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => setWindowSec(sec)}
                  className="px-2 py-0.5 rounded border"
                  style={{
                    backgroundColor: windowSec === sec ? 'rgba(244, 63, 94, 0.16)' : 'var(--bg-well)',
                    borderColor: windowSec === sec ? 'rgba(244, 63, 94, 0.5)' : 'var(--border-subtle)',
                    color: windowSec === sec ? '#fb7185' : 'var(--text-secondary)',
                  }}
                >
                  {sec}s
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-lg hover:bg-white/10"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {reels.length === 0 ? (
            <div className="py-12 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              当前时间轴内容不足，请先导入视频/字幕后再识别高光切片。
            </div>
          ) : (
            reels.map((r, idx) => (
              <div
                key={r.id}
                className="flex items-center justify-between gap-3 p-3.5 rounded-xl border"
                style={{
                  backgroundColor: 'var(--bg-well)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-400">
                      TOP {idx + 1}
                    </span>
                    <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-strong)' }}>
                      {r.title}
                    </span>
                    <span className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      {fmtTime(r.startMs)} - {fmtTime(r.endMs)}
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400">
                      热度 {Math.round(r.score * 100)}
                    </span>
                  </div>
                  <div className="text-[11px] flex flex-wrap gap-1.5" style={{ color: 'var(--text-faint)' }}>
                    {r.reasons.map((rs, i) => (
                      <span key={i}>• {rs}</span>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setPlayheadMs(r.startMs);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] border"
                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                  >
                    <Play className="w-3 h-3" />
                    跳转
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExportRangeIn(r.startMs);
                      setExportRangeOut(r.endMs);
                      setPlayheadMs(r.startMs);
                      showToast('success', `已锁定 I/O 导出区间：${fmtTime(r.startMs)} → ${fmtTime(r.endMs)}`);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-rose-500 hover:bg-rose-600 text-white"
                  >
                    <Scissors className="w-3 h-3" />
                    锁定导出区间
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <div
          className="flex items-center justify-between px-5 py-3 border-t"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-bar)' }}
        >
          <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            锁定 I/O 区间后点击「导出视频」即可仅导出该段高光短视频
          </span>
          <div className="flex items-center gap-2">
            {reels.length > 0 && (
              <button
                type="button"
                onClick={markAll}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              >
                <Flag className="w-3.5 h-3.5" />
                全部添加时间轴标记
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs border"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
