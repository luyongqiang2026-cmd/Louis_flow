/**
 * 智能 B-Roll 动效卡片建议弹窗
 * 扫描当前工程字幕与语义关键词，自动推荐 code / kpi / steps / quote 卡片，
 * 一键渲染高清 PNG 并插入覆盖轨道对应时间段。
 */
import React, { useMemo, useState } from 'react';
import { Check, Loader2, Sparkles, X } from 'lucide-react';
import { useProjectStore } from '../store/useProjectStore';
import { suggestBrollFromSubtitles, type BrollSuggestion } from '../lib/autoBroll';
import { renderMotionCardToDataUrl } from '../lib/htmlCardAnimator';
import { backend, isTauriRuntime } from '../lib/tauri';

function fmtTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

interface AutoBrollModalProps {
  open: boolean;
  onClose: () => void;
}

const KIND_LABEL: Record<string, string> = {
  code: '代码/命令',
  kpi: '数据指标',
  steps: '核心要点',
  quote: '金句强调',
};

export const AutoBrollModal: React.FC<AutoBrollModalProps> = ({ open, onClose }) => {
  const subtitles = useProjectStore((s) => s.project.timeline.subtitleTrack);
  const addOverlayAssetWithOptions = useProjectStore((s) => s.addOverlayAssetWithOptions);
  const showToast = useProjectStore((s) => s.showToast);

  const suggestions = useMemo(
    () => (open ? suggestBrollFromSubtitles(subtitles, 10) : []),
    [open, subtitles]
  );

  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [applying, setApplying] = useState(false);

  if (!open) return null;

  const isSelected = (id: string) => selectedIds[id] !== false;
  const toggleId = (id: string) =>
    setSelectedIds((prev) => ({ ...prev, [id]: !isSelected(id) }));

  const picked = suggestions.filter((s) => isSelected(s.id));

  const applySelected = async (items: BrollSuggestion[]) => {
    if (items.length === 0) {
      showToast('info', '请至少勾选一条建议卡片');
      return;
    }
    setApplying(true);
    try {
      let inserted = 0;
      for (const item of items) {
        const dataUrl = renderMotionCardToDataUrl(
          1280,
          720,
          {
            kind: item.kind,
            title: item.title,
            body: item.body,
            accent: item.accent,
            transparentBg: true,
          },
          1
        );
        const rawAsset = isTauriRuntime()
          ? await backend.importImageDataUrl(dataUrl, `B-Roll-${item.title.slice(0, 12)}`)
          : {
              id: `broll-asset-${Date.now()}-${inserted}`,
              name: `B-Roll-${item.title.slice(0, 12)}.png`,
              path: dataUrl,
              kind: 'image' as const,
              width: 1280,
              height: 720,
            };
        const asset = {
          ...rawAsset,
          htmlMeta: {
            templateId: item.kind,
            title: item.title,
            body: item.body,
            accent: item.accent,
            transparentBg: true,
          },
        };
        addOverlayAssetWithOptions(asset, {
          label: item.title.slice(0, 18),
          startMs: item.startMs,
          durationMs: Math.max(1500, item.endMs - item.startMs),
          x: 0.72,
          y: 0.28,
          scale: 0.42,
          opacity: 0.96,
          animation: 'pop',
        });
        inserted += 1;
      }
      showToast('success', `已插入 ${inserted} 张智能 B-Roll 卡片到覆盖轨`);
      onClose();
    } catch (e) {
      showToast('error', `插入 B-Roll 失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setApplying(false);
    }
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
            <Sparkles className="w-4 h-4 text-amber-400" />
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-strong)' }}>
              智能 B-Roll 卡片推荐
            </h3>
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400">
              {suggestions.length} 条
            </span>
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

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {suggestions.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                暂未从当前字幕中扫描到适合弹出的代码、数据、步骤或金句片段。
              </p>
              <p className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
                提示：先生成字幕或使用「脚本成片」导入带结构化关键词的文稿后重试。
              </p>
            </div>
          ) : (
            suggestions.map((item) => {
              const checked = isSelected(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => toggleId(item.id)}
                  className="w-full text-left flex items-start gap-3 p-3 rounded-xl border transition-colors"
                  style={{
                    backgroundColor: checked ? 'rgba(99, 102, 241, 0.08)' : 'var(--bg-well)',
                    borderColor: checked ? 'rgba(99, 102, 241, 0.45)' : 'var(--border-subtle)',
                  }}
                >
                  <div
                    className="mt-0.5 w-4 h-4 rounded flex items-center justify-center border shrink-0"
                    style={{
                      backgroundColor: checked ? '#6366f1' : 'transparent',
                      borderColor: checked ? '#6366f1' : 'var(--border-strong)',
                    }}
                  >
                    {checked && <Check className="w-3 h-3 text-white" />}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
                        style={{ backgroundColor: `${item.accent}22`, color: item.accent }}
                      >
                        {KIND_LABEL[item.kind] || item.kind}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                        {fmtTime(item.startMs)} → {fmtTime(item.endMs)}
                      </span>
                      <span className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
                        {item.reason}
                      </span>
                    </div>
                    <div className="text-xs font-semibold truncate" style={{ color: 'var(--text-strong)' }}>
                      {item.title}
                    </div>
                    <div className="text-[11px] line-clamp-2 whitespace-pre-line" style={{ color: 'var(--text-secondary)' }}>
                      {item.body}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div
          className="flex items-center justify-between px-5 py-3 border-t"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-bar)' }}
        >
          <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            已选 {picked.length} / {suggestions.length} 张 · 将叠加在覆盖轨右上角并可随时重新编辑
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs border"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              取消
            </button>
            <button
              type="button"
              disabled={applying || picked.length === 0}
              onClick={() => void applySelected(picked)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-indigo-500 hover:bg-indigo-600 text-white disabled:opacity-50"
            >
              {applying && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              一键插入到覆盖轨
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
