import { useEffect, useState } from 'react';
import { BookmarkPlus, Check, Layers, Loader2, Trash2, X } from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { backend, isTauriRuntime } from '../lib/tauri';
import { useProjectStore } from '../store/useProjectStore';
import type { ProjectTemplateSummary } from '../types/project';

/**
 * 系列视频工程模板管理弹窗
 * 支持将当前工程的画幅、封面片头、Logo 水印、BGM 与字幕默认样式保存为模板，
 * 做系列课程或系列短视频时新建一期可一键套用。
 *
 * @author luyongqiang
 * @date 2026-12-27
 */

interface TemplateModalProps {
  open: boolean;
  onClose: () => void;
}

export function TemplateModal({ open, onClose }: TemplateModalProps) {
  const { bi } = useI18n();
  const project = useProjectStore((s) => s.project);
  const applyProjectTemplate = useProjectStore((s) => s.applyProjectTemplate);
  const showToast = useProjectStore((s) => s.showToast);

  const [templates, setTemplates] = useState<ProjectTemplateSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tplName, setTplName] = useState('');

  const refresh = async () => {
    if (!isTauriRuntime()) return;
    setLoading(true);
    try {
      const list = await backend.listProjectTemplates();
      setTemplates(list);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setTplName(`${project.meta.name || 'Series'} 模板`);
    refresh();
  }, [open]);

  if (!open) return null;

  const handleSave = async () => {
    if (!tplName.trim()) return;
    setSaving(true);
    try {
      await backend.saveProjectTemplate(tplName.trim(), project);
      showToast('success', bi(`已保存工程模板「${tplName.trim()}」`, `Saved template "${tplName.trim()}"`));
      await refresh();
    } catch (err) {
      showToast('error', `${bi('保存模板失败：', 'Failed to save template: ')}${String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleApply = async (id: string, name: string) => {
    try {
      const tpl = await backend.loadProjectTemplate(id);
      applyProjectTemplate(tpl);
      showToast('success', bi(`已套用模板「${name}」`, `Applied template "${name}"`));
      onClose();
    } catch (err) {
      showToast('error', `${bi('套用模板失败：', 'Failed to apply template: ')}${String(err)}`);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await backend.deleteProjectTemplate(id);
      setTemplates((prev) => prev.filter((t) => t.id !== id));
      showToast('info', bi('已删除工程模板', 'Template deleted'));
    } catch (err) {
      showToast('error', String(err));
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="w-full max-w-xl bg-[#18181b] border border-[#2c2c32] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[82vh]">
        <div className="px-5 py-3.5 border-b border-[#26262c] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-zinc-200" />
            <h2 className="text-sm font-semibold text-zinc-100">
              {bi('系列视频工程模板库', 'Project Templates')}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-[#27272c]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          <div className="bg-[#121215] border border-[#26262c] rounded-lg p-3.5 space-y-2.5">
            <div className="text-xs font-medium text-zinc-200">
              {bi('将当前工程样式存为新模板', 'Save Current Project Style as Template')}
            </div>
            <div className="text-[11px] text-zinc-400">
              {bi(
                '将保留当前画幅、顶部章节进度条开关、封面片头、Logo 水印/画中画、BGM 与字幕默认样式，不包含正片 PPT 页面。',
                'Saves aspect ratio, chapter bar, cover intro, overlays, BGM, and subtitle defaults without main slides.'
              )}
            </div>
            <div className="flex items-center gap-2">
              <input
                value={tplName}
                onChange={(e) => setTplName(e.target.value)}
                placeholder={bi('输入模板名称（如：Vibe Coding 系列横屏模板）', 'Template name...')}
                className="flex-1 bg-[#1b1b1f] border border-[#2f2f36] rounded px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
              />
              <button
                onClick={handleSave}
                disabled={saving || !tplName.trim()}
                className="px-3 py-1.5 rounded bg-zinc-100 hover:bg-white text-[#09090b] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40"
              >
                {saving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <BookmarkPlus className="w-3.5 h-3.5" />
                )}
                <span>{bi('存为模板', 'Save')}</span>
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-zinc-300">
              {bi(`已保存模板 (${templates.length})`, `Saved Templates (${templates.length})`)}
            </div>
            {loading ? (
              <div className="py-8 flex justify-center">
                <Loader2 className="w-4 h-4 animate-spin text-zinc-400" />
              </div>
            ) : templates.length === 0 ? (
              <div className="py-8 text-center text-xs text-zinc-500 border border-dashed border-[#2a2a30] rounded-lg">
                {bi('暂无已保存模板，可在上方保存当前工程样式', 'No templates saved yet')}
              </div>
            ) : (
              templates.map((t) => (
                <div
                  key={t.id}
                  className="bg-[#121215] border border-[#25252b] rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-zinc-100 truncate">{t.name}</div>
                    <div className="text-[10px] text-zinc-400 mt-0.5 flex flex-wrap gap-2">
                      <span>
                        {t.aspectRatio} ({t.width}×{t.height} · {t.fps}fps)
                      </span>
                      {t.hasCover && <span>• {bi('含封面片头', 'Cover')}</span>}
                      {t.overlayCount > 0 && (
                        <span>• {bi(`${t.overlayCount} 覆盖轨`, `${t.overlayCount} overlay(s)`)}</span>
                      )}
                      {t.bgmCount > 0 && (
                        <span>• {bi(`${t.bgmCount} BGM`, `${t.bgmCount} BGM`)}</span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => handleApply(t.id, t.name)}
                      className="px-2.5 py-1 rounded bg-zinc-100 hover:bg-white text-[#09090b] text-[11px] font-semibold flex items-center gap-1"
                    >
                      <Check className="w-3 h-3" />
                      <span>{bi('套用', 'Apply')}</span>
                    </button>
                    <button
                      onClick={() => handleDelete(t.id)}
                      className="p-1.5 rounded text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10"
                      title={bi('删除模板', 'Delete template')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
