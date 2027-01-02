/**
 * 空工程启动工作台 Hub
 * 在主轨道为空且用户未关闭时浮现，提供一键录制、导入 PPT、脚本成片、独立封面与最近工程入口。
 */
import React from 'react';
import {
  FileUp,
  Image as ImageIcon,
  Radio,
  Clock,
  Wand2,
  X,
  Sparkles,
} from 'lucide-react';
import pkg from '../../package.json';

interface WelcomeHubProps {
  onRecord: () => void;
  onImportPpt: () => void;
  onOpenAutoWizard: () => void;
  onOpenCoverStudio: () => void;
  onOpenRecent: () => void;
  onDismiss: () => void;
}

export const WelcomeHub: React.FC<WelcomeHubProps> = ({
  onRecord,
  onImportPpt,
  onOpenAutoWizard,
  onOpenCoverStudio,
  onOpenRecent,
  onDismiss,
}) => {
  const actions = [
    {
      id: 'record',
      title: '开始录屏演示',
      desc: '自动捕获鼠标轨迹、点击波纹与多光标形状',
      icon: Radio,
      accent: '#f43f5e',
      onClick: onRecord,
    },
    {
      id: 'ppt',
      title: '导入 PPT / 视频素材',
      desc: '一键拆解演示文稿并同步演讲者备注',
      icon: FileUp,
      accent: '#38bdf8',
      onClick: onImportPpt,
    },
    {
      id: 'wizard',
      title: '脚本一键成片',
      desc: 'Markdown 大纲自动生成分镜、动效卡与字幕',
      icon: Wand2,
      accent: '#818cf8',
      onClick: onOpenAutoWizard,
    },
    {
      id: 'cover',
      title: '独立封面工坊',
      desc: '输出 B站 16:9 / 4:3、抖音 9:16 独立封面 PNG',
      icon: ImageIcon,
      accent: '#f59e0b',
      onClick: onOpenCoverStudio,
    },
  ];

  return (
    <div
      className="absolute inset-4 z-20 flex items-center justify-center rounded-2xl border shadow-2xl backdrop-blur-md"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--bg-panel) 92%, transparent)',
        borderColor: 'var(--border-medium)',
      }}
    >
      <button
        type="button"
        onClick={onDismiss}
        title="收起启动台"
        className="absolute top-3.5 right-3.5 p-1.5 rounded-lg transition-colors"
        style={{ color: 'var(--text-muted)' }}
      >
        <X className="w-4 h-4" />
      </button>

      <div className="max-w-2xl w-full px-6 py-5 space-y-5">
        <div className="space-y-1.5 text-center">
          <div
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold"
            style={{
              backgroundColor: 'var(--accent-soft)',
              color: 'var(--accent)',
            }}
          >
            <Sparkles className="w-3.5 h-3.5" />
            LouisFlow v{pkg.version} Studio
          </div>
          <h2 className="text-lg font-semibold" style={{ color: 'var(--text-strong)' }}>
            从这里开始你的下一个视频
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            选一个入口快速起手，也可直接把视频/图片拖进左侧素材库
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {actions.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  item.onClick();
                }}
                className="group flex items-start gap-3 p-3.5 rounded-xl border text-left transition-all hover:-translate-y-0.5"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div
                  className="p-2 rounded-lg shrink-0"
                  style={{ backgroundColor: `${item.accent}20`, color: item.accent }}
                >
                  <Icon className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold" style={{ color: 'var(--text-strong)' }}>
                    {item.title}
                  </div>
                  <div className="text-[11px] mt-0.5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    {item.desc}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-center gap-3 pt-1">
          <button
            type="button"
            onClick={onOpenRecent}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors"
            style={{
              backgroundColor: 'var(--bg-well)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <Clock className="w-3.5 h-3.5" />
            打开最近工程
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className="px-3 py-1.5 rounded-lg text-xs transition-colors"
            style={{ color: 'var(--text-faint)' }}
          >
            直接进入空时间轴
          </button>
        </div>
      </div>
    </div>
  );
};
