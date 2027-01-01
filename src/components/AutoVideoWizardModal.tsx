import { useMemo, useState } from 'react';
import { Loader2, Sparkles, Wand2, X } from 'lucide-react';

import {
  parseOutlineToScenes,
  renderMotionCardToDataUrl,
  type MotionCardKind,
} from '../lib/htmlCardAnimator';
import { useI18n } from '../lib/i18n';
import { backend } from '../lib/tauri';
import { uid } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import type { Asset, MainClip, SubtitleItem } from '../types/project';

/**
 * 「脚本 / Markdown → 一键成片」向导
 * 将大纲自动拆解为多幕视觉卡片（代码 / 指标 / 步骤 / 金句），
 * 零 <foreignObject> 依赖渲染高清 Canvas PNG，并一键铺设主轨道 + 备注口播词 + 字幕轨 + 转场动画。
 */

interface AutoVideoWizardModalProps {
  open: boolean;
  onClose: () => void;
  onOpenTtsAfter?: () => void;
}

const DEFAULT_SCRIPT = `# 3 分钟掌握 LouisFlow 一键成片

## 为什么选择离线桌面工作台
- 本地 FFmpeg 与 Whisper 零上传更安全
- 预览与离线导出共用统一几何数学
- 完美支持 B站 / 抖音 / YouTube 多比例

## 导出提速效果
3.8×
复用重渲染缓存 · 支持 60fps 平滑导出

## 一键生成代码演示卡片
\`\`\`ts
export function renderFrame(ms: number) {
  return smoothCursor(ms * 1.2);
}
\`\`\`

## 总结
好工具的价值，是让你把全部精力放在内容表达上。`;

export function AutoVideoWizardModal({
  open,
  onClose,
  onOpenTtsAfter,
}: AutoVideoWizardModalProps) {
  const { bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const loadProject = useProjectStore((s) => s.loadProject);
  const showToast = useProjectStore((s) => s.showToast);

  const [script, setScript] = useState(DEFAULT_SCRIPT);
  const [withSubtitles, setWithSubtitles] = useState(true);
  const [karaokeSub, setKaraokeSub] = useState(true);
  const [bgmStyle, setBgmStyle] = useState<'none' | 'intro_tech' | 'intro_warm' | 'intro_cinematic' | 'intro_minimal'>('intro_tech');
  const [busy, setBusy] = useState(false);

  const scenes = useMemo(() => parseOutlineToScenes(script, 4200), [script]);

  if (!open) return null;

  const handleGenerate = async (openTts: boolean) => {
    if (scenes.length === 0) {
      showToast('info', bi('请先输入至少一段 Markdown 脚本文案', 'Enter at least one script section'));
      return;
    }
    setBusy(true);
    try {
      const w = project.meta.width || 1920;
      const h = project.meta.height || 1080;
      const assets: Asset[] = [];
      const mainTrack: MainClip[] = [];
      const subtitleTrack: SubtitleItem[] = [];
      let cursorMs = 0;

      for (const sc of scenes) {
        const dataUrl = renderMotionCardToDataUrl(
          w,
          h,
          {
            kind: sc.kind as MotionCardKind,
            title: sc.title,
            body: sc.body,
            accent: sc.accent,
          },
          1
        );
        const asset = await backend.importImageDataUrl(dataUrl, sc.title.slice(0, 24));
        assets.push({
          ...asset,
          slideNotes: sc.narration,
          slideText: sc.body,
          width: w,
          height: h,
        });
        mainTrack.push({
          id: uid('main'),
          assetId: asset.id,
          label: sc.title,
          clipType: 'slide',
          durationMs: sc.durationMs,
          trimInMs: 0,
          trimOutMs: sc.durationMs,
          transitionOut: { type: 'fade', durationMs: 360, sfx: 'whoosh' },
          motion: sc.kind === 'quote' ? 'zoomInSlow' : 'none',
          notes: sc.narration,
        });
        if (withSubtitles && sc.narration.trim()) {
          subtitleTrack.push({
            id: uid('sub'),
            startMs: cursorMs,
            endMs: cursorMs + sc.durationMs - 100,
            text: sc.narration.slice(0, 56),
            fontSize: 42,
            color: '#ffffff',
            backgroundOpacity: 0.62,
            stylePreset: karaokeSub ? 'karaoke' : 'classic',
            highlightColor: '#facc15',
          });
        }
        cursorMs += sc.durationMs;
      }

      const nextBgm = [...project.timeline.bgmTrack];
      if (bgmStyle !== 'none') {
        try {
          const bgmAsset = await backend.generateSfxAsset(bgmStyle);
          assets.push(bgmAsset);
          const bgmDur = bgmAsset.durationMs || 8000;
          nextBgm.push({
            id: uid('bgm'),
            assetId: bgmAsset.id,
            label: `BGM-${bgmStyle.replace('intro_', '')}`,
            startMs: 0,
            trimInMs: 0,
            trimOutMs: Math.min(cursorMs, bgmDur),
            volume: 0.35,
            muted: false,
            speed: 1,
            fadeInMs: 400,
            fadeOutMs: 800,
            loopEnabled: false,
            duckingEnabled: true,
            denoiseEnabled: false,
          });
        } catch {
          // 忽略 BGM 合成失败，确保主分镜仍可成功生成
        }
      }

      const nextProject = {
        ...project,
        assets: [...project.assets, ...assets],
        timeline: {
          ...project.timeline,
          mainTrack: [...project.timeline.mainTrack, ...mainTrack],
          subtitleTrack: [...project.timeline.subtitleTrack, ...subtitleTrack],
          bgmTrack: nextBgm,
        },
      };
      loadProject(nextProject, useProjectStore.getState().projectFilePath);
      showToast(
        'success',
        bi(
          `已一键生成 ${scenes.length} 幕分镜${withSubtitles ? '与字幕' : ''}${bgmStyle !== 'none' ? ' + 闪避 BGM' : ''}`,
          `Generated ${scenes.length} scenes${withSubtitles ? ' & subtitles' : ''}`
        )
      );
      onClose();
      if (openTts && onOpenTtsAfter) {
        onOpenTtsAfter();
      }
    } catch (err) {
      showToast('error', `${bi('一键成片生成失败：', 'Auto-video failed: ')}${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div
        className="w-full max-w-3xl max-h-[88vh] rounded-xl shadow-2xl overflow-hidden flex flex-col border"
        style={{
          background: 'var(--bg-panel)',
          borderColor: 'var(--border-medium)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <Wand2 className="w-4 h-4 text-indigo-400" />
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-strong)' }}>
              {bi('脚本 → 一键成片向导', 'Script to Video Wizard')}
            </h2>
          </div>
          <button onClick={onClose} className="p-1 rounded hover:opacity-80">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 overflow-y-auto">
          <div
            className="p-4 flex flex-col gap-2 border-b md:border-b-0 md:border-r"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
              {bi('粘贴 Markdown 大纲（自动识别代码块/KPI/步骤/金句）', 'Paste Markdown outline')}
            </span>
            <textarea
              value={script}
              onChange={(e) => setScript(e.target.value)}
              rows={15}
              className="flex-1 w-full rounded-lg border p-3 text-xs font-mono leading-relaxed outline-none"
              style={{
                background: 'var(--bg-well)',
                borderColor: 'var(--border-medium)',
                color: 'var(--text-primary)',
              }}
            />
            <div className="flex items-center gap-4 pt-1 text-[11px] flex-wrap">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={withSubtitles}
                  onChange={(e) => setWithSubtitles(e.target.checked)}
                  className="accent-indigo-500"
                />
                <span>{bi('自动生成字幕轨', 'Auto Subtitles')}</span>
              </label>
              {withSubtitles && (
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={karaokeSub}
                    onChange={(e) => setKaraokeSub(e.target.checked)}
                    className="accent-indigo-500"
                  />
                  <span>{bi('逐词卡拉 OK 高亮', 'Karaoke Highlight')}</span>
                </label>
              )}
            </div>
            <div className="flex items-center gap-1.5 pt-1 text-[10px] flex-wrap">
              <span style={{ color: 'var(--text-muted)' }}>{bi('自动配乐：', 'Auto BGM:')}</span>
              {(
                [
                  { id: 'none', label: bi('无', 'None') },
                  { id: 'intro_tech', label: bi('科技', 'Tech') },
                  { id: 'intro_warm', label: bi('温暖', 'Warm') },
                  { id: 'intro_cinematic', label: bi('史诗', 'Cinema') },
                  { id: 'intro_minimal', label: bi('极简', 'Minimal') },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setBgmStyle(opt.id)}
                  className="px-2 py-0.5 rounded border transition"
                  style={{
                    backgroundColor: bgmStyle === opt.id ? 'rgba(99, 102, 241, 0.2)' : 'var(--bg-well)',
                    borderColor: bgmStyle === opt.id ? 'rgba(99, 102, 241, 0.55)' : 'var(--border-subtle)',
                    color: bgmStyle === opt.id ? '#818cf8' : 'var(--text-secondary)',
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="p-4 space-y-2 overflow-y-auto" style={{ background: 'var(--bg-bar)' }}>
            <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
              {bi(`已识别 ${scenes.length} 幕分镜预览`, `${scenes.length} scenes detected`)}
            </div>
            {scenes.map((sc, i) => (
              <div
                key={sc.id}
                className="p-2.5 rounded-lg border space-y-1"
                style={{
                  background: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-strong)' }}>
                    {i + 1}. {sc.title}
                  </span>
                  <span
                    className="px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase shrink-0"
                    style={{ background: `${sc.accent}26`, color: sc.accent }}
                  >
                    {sc.kind} · {(sc.durationMs / 1000).toFixed(1)}s
                  </span>
                </div>
                <div className="text-[10px] line-clamp-2" style={{ color: 'var(--text-faint)' }}>
                  {sc.body}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-end gap-2"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-bar)' }}
        >
          <button
            type="button"
            disabled={busy}
            onClick={() => handleGenerate(false)}
            className="px-3.5 py-1.5 rounded-md border text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-medium)' }}
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{bi('仅生成分镜时间轴', 'Generate Timeline')}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleGenerate(true)}
            className="px-4 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            <span>{bi('生成并继续 AI 配音', 'Generate & Open TTS')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
