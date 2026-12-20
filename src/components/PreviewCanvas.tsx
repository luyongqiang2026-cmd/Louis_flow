import { useEffect, useMemo, useRef } from 'react';
import {
  Image as ImageIcon,
  Monitor,
  Pause,
  Play,
  RectangleHorizontal,
  RectangleVertical,
  SkipBack,
  SkipForward,
  Smartphone,
  Sparkles,
} from 'lucide-react';

import { backend, pickImageFiles, toMediaUrl } from '../lib/tauri';
import { buildMainSpans, formatTimecode } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import type { AspectRatio } from '../types/project';

/**
 * 中央实时预览画布与播控条
 * 基于 HTML5 Canvas 根据 playheadMs 实时合成画面（支持封面片头、静态 PPT + Ken Burns 运镜、
 * 原生动画 PPT 视频片段 + 末帧无缝定格、Logo 水印/画中画覆盖轨与 ASS 同款字幕叠加）。
 *
 * 防闪烁关键设计：
 * 1. 所有媒体事件回调（onload/onloadeddata/onseeked）一律通过 renderLatestRef 调用最新渲染函数，
 *    彻底杜绝过期闭包用旧 playheadMs 回闪画面。
 * 2. 提前预加载相邻视频片段的首帧（preload="auto" + currentTime=0 就绪），切页零黑屏等待。
 * 3. 切入新视频片段时先校正到目标起始秒数再 play()，避免先闪一帧上次播完停留的末帧。
 * 4. 离屏 lastFrameCanvas 双缓冲兜底，任何 seeking/buffering 瞬间都保留上一有效帧。
 *
 * @author luyongqiang
 * @date 2026-12-20
 */

export function PreviewCanvas() {
  const project = useProjectStore((s) => s.project);
  const playheadMs = useProjectStore((s) => s.playheadMs);
  const isPlaying = useProjectStore((s) => s.isPlaying);
  const setPlayheadMs = useProjectStore((s) => s.setPlayheadMs);
  const setIsPlaying = useProjectStore((s) => s.setIsPlaying);
  const setAspectRatioPreset = useProjectStore((s) => s.setAspectRatioPreset);
  const setCoverAsset = useProjectStore((s) => s.setCoverAsset);
  const setSelection = useProjectStore((s) => s.setSelection);
  const showToast = useProjectStore((s) => s.showToast);
  const getTotalDurationMs = useProjectStore((s) => s.getTotalDurationMs);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastFrameCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const videoCacheRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  /** 记录上一帧激活的主轨道片段 ID，用于精准识别“刚切页”时机 */
  const prevSpanIdRef = useRef<string | null>(null);
  /** 始终指向最新 render 闭包，杜绝媒体回调捕获过期 playheadMs 造成回闪 */
  const renderLatestRef = useRef<() => void>(() => {});

  const spans = useMemo(
    () => buildMainSpans(project.cover, project.timeline.mainTrack),
    [project.cover, project.timeline.mainTrack]
  );

  const assetMap = useMemo(
    () => new Map(project.assets.map((a) => [a.id, a])),
    [project.assets]
  );

  const totalDurationMs = getTotalDurationMs();

  // 按等比缩放在画布上居中绘制图片（letterbox）
  const drawCoverFit = (
    ctx: CanvasRenderingContext2D,
    img: HTMLImageElement,
    cw: number,
    ch: number,
    scale = 1,
    offsetX = 0,
    offsetY = 0
  ) => {
    const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
    const canvasRatio = cw / Math.max(1, ch);
    let drawW = cw;
    let drawH = ch;
    if (imgRatio > canvasRatio) {
      drawH = cw / imgRatio;
    } else {
      drawW = ch * imgRatio;
    }
    drawW *= scale;
    drawH *= scale;
    const x = (cw - drawW) / 2 + offsetX;
    const y = (ch - drawH) / 2 + offsetY;
    ctx.drawImage(img, x, y, drawW, drawH);
  };

  // 按等比居中绘制 HTMLVideoElement
  const drawVideoFit = (
    ctx: CanvasRenderingContext2D,
    vid: HTMLVideoElement,
    cw: number,
    ch: number
  ) => {
    if (vid.videoWidth <= 0 || vid.videoHeight <= 0) return;
    const imgRatio = vid.videoWidth / Math.max(1, vid.videoHeight);
    const canvasRatio = cw / Math.max(1, ch);
    let drawW = cw;
    let drawH = ch;
    if (imgRatio > canvasRatio) {
      drawH = cw / imgRatio;
    } else {
      drawW = ch * imgRatio;
    }
    ctx.drawImage(vid, (cw - drawW) / 2, (ch - drawH) / 2, drawW, drawH);
  };

  // 获取或预创建 HTMLVideoElement（回调一律走 renderLatestRef，绝不捕获过期状态）
  const ensureVideo = (assetId: string): HTMLVideoElement | null => {
    const asset = assetMap.get(assetId);
    if (!asset || asset.kind !== 'video') return null;
    const cached = videoCacheRef.current.get(asset.path);
    if (cached) return cached;

    const vid = document.createElement('video');
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = 'auto';
    vid.src = toMediaUrl(asset.path);
    const triggerLatest = () => renderLatestRef.current();
    vid.onloadeddata = triggerLatest;
    vid.oncanplay = triggerLatest;
    vid.onseeked = triggerLatest;
    vid.load();
    videoCacheRef.current.set(asset.path, vid);
    return vid;
  };

  // 获取或懒加载 HTMLImageElement（回调一律走 renderLatestRef）
  const ensureImage = (assetId: string): HTMLImageElement | null => {
    const asset = assetMap.get(assetId);
    if (!asset || asset.kind === 'video') return null;
    const cached = imgCacheRef.current.get(asset.path);
    if (cached) {
      return cached.complete && cached.naturalWidth > 0 ? cached : null;
    }
    const img = new Image();
    img.onload = () => renderLatestRef.current();
    img.src = toMediaUrl(asset.path);
    imgCacheRef.current.set(asset.path, img);
    return null;
  };

  // 预先为工程内的所有动画/视频素材创建解码器缓存（避免切页瞬间从零加载导致闪黑）
  useEffect(() => {
    const validPaths = new Set<string>();
    for (const asset of project.assets) {
      if (asset.kind === 'video') {
        validPaths.add(asset.path);
        ensureVideo(asset.id);
      }
    }
    // 清理已经从工程删除的旧视频实例
    videoCacheRef.current.forEach((v, path) => {
      if (!validPaths.has(path)) {
        v.pause();
        v.removeAttribute('src');
        v.load();
        videoCacheRef.current.delete(path);
      }
    });
  }, [project.assets]);

  // 始终更新最新渲染函数引用并触发本次绘制
  useEffect(() => {
    const render = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const cw = canvas.width;
      const ch = canvas.height;

      if (spans.length === 0) {
        prevSpanIdRef.current = null;
        ctx.fillStyle = '#0b0d11';
        ctx.fillRect(0, 0, cw, ch);
        return;
      }

      // 定位当前指针所在的主轨片段
      let idx = spans.findIndex((s) => playheadMs >= s.startMs && playheadMs < s.endMs);
      if (idx === -1) idx = spans.length - 1;
      const current = spans[idx];
      const justSwitched = prevSpanIdRef.current !== current.id;
      prevSpanIdRef.current = current.id;

      const currentAsset = assetMap.get(current.assetId);
      const currentImg =
        currentAsset?.kind !== 'video' ? ensureImage(current.assetId) : null;
      const currentVid =
        currentAsset?.kind === 'video' ? ensureVideo(current.assetId) : null;

      // 收集本帧活跃视频路径，自动暂停其他非活跃视频并提前预停在 0s 备战下一页
      const activeVideoPaths = new Set<string>();
      if (currentAsset?.kind === 'video') activeVideoPaths.add(currentAsset.path);
      const nextSpan = spans[idx + 1];
      const nextAsset = nextSpan ? assetMap.get(nextSpan.assetId) : undefined;
      for (const oc of project.timeline.overlayTrack) {
        if (playheadMs >= oc.startMs && playheadMs <= oc.startMs + oc.durationMs) {
          const oa = assetMap.get(oc.assetId);
          if (oa?.kind === 'video') activeVideoPaths.add(oa.path);
        }
      }
      videoCacheRef.current.forEach((v, path) => {
        if (!activeVideoPaths.has(path)) {
          if (!v.paused) v.pause();
          // 提前把下一页视频复位到开头，确保切入瞬间不会先闪一帧旧尾帧
          if (
            nextAsset?.kind === 'video' &&
            nextAsset.path === path &&
            v.readyState >= 1 &&
            !v.seeking &&
            v.currentTime > 0.08
          ) {
            try {
              v.currentTime = 0;
            } catch {
              // 忽略复位异常
            }
          }
        }
      });

      // 驱动当前主视频播放 / 定格 / 切页精准校准
      let videoReadyToDraw = false;
      if (currentVid && currentVid.readyState >= 1) {
        const trimOffsetMs = current.kind === 'main' ? (current.clip?.trimInMs ?? 0) : 0;
        const relSec = Math.max(0, (playheadMs - current.startMs + trimOffsetMs) / 1000);
        const vidDur =
          Number.isFinite(currentVid.duration) && currentVid.duration > 0
            ? currentVid.duration
            : 0;
        const maxSec = vidDur > 0 ? Math.max(0.05, vidDur - 0.04) : relSec;
        const targetSec = Math.min(relSec, maxSec);
        const inHoldTail = vidDur > 0 && relSec >= maxSec;
        const drift = Math.abs(currentVid.currentTime - targetSec);

        if (isPlaying && !inHoldTail) {
          // 刚切入本页且误差 >0.1s 时立即精准复位到开头，避免先闪一帧旧位置画面
          if ((justSwitched && drift > 0.1) || drift > 0.45) {
            if (!currentVid.seeking) {
              try {
                currentVid.currentTime = targetSec;
              } catch {
                // 忽略缓冲中 seek 异常
              }
            }
          }
          if (currentVid.paused && !currentVid.seeking) {
            currentVid.play().catch(() => {
              // 忽略 WebView 瞬时拒绝播放
            });
          }
        } else {
          if (!currentVid.paused) {
            currentVid.pause();
          }
          if (drift > 0.08 && !currentVid.seeking) {
            try {
              currentVid.currentTime = targetSec;
            } catch {
              // 忽略缓冲中 seek 异常
            }
          }
        }

        // 若刚切页且位置尚未复位好（drift 过大或仍在 seeking），暂留上一帧防闪烁
        videoReadyToDraw =
          currentVid.readyState >= 2 &&
          currentVid.videoWidth > 0 &&
          !currentVid.seeking &&
          !(justSwitched && drift > 0.25);
      }

      // 计算转场进度
      const transCfg =
        current.kind === 'cover'
          ? project.cover.transition
          : current.clip?.transitionOut;
      let inTransition = false;
      let transProgress = 0;

      if (nextSpan && transCfg && transCfg.type !== 'none' && transCfg.durationMs > 0) {
        const clampedDur = Math.min(
          transCfg.durationMs,
          current.durationMs / 2,
          nextSpan.durationMs / 2
        );
        const transStart = current.endMs - clampedDur;
        if (playheadMs >= transStart && clampedDur >= 80) {
          inTransition = true;
          transProgress = Math.max(0, Math.min(1, (playheadMs - transStart) / clampedDur));
        }
      }

      // 计算静态图片 Ken Burns 运镜变换
      const motionType = current.kind === 'main' ? (current.clip?.motion ?? 'none') : 'none';
      const spanProgress = Math.max(
        0,
        Math.min(1, (playheadMs - current.startMs) / Math.max(1, current.durationMs))
      );
      let mScale = 1;
      let mOffsetX = 0;
      let mOffsetY = 0;
      if (currentImg && motionType !== 'none') {
        if (motionType === 'zoomInSlow') {
          mScale = 1 + 0.12 * spanProgress;
        } else if (motionType === 'zoomOutSlow') {
          mScale = 1.12 - 0.12 * spanProgress;
        } else if (motionType === 'panLeft') {
          mScale = 1.12;
          mOffsetX = cw * 0.06 * (1 - 2 * spanProgress);
        } else if (motionType === 'panRight') {
          mScale = 1.12;
          mOffsetX = -cw * 0.06 * (1 - 2 * spanProgress);
        }
      }

      // 双缓冲防黑屏：只有主画面真实就绪才清屏绘制，否则稳定保留上一帧
      const hasReadyMain = Boolean(videoReadyToDraw || currentImg);
      if (hasReadyMain) {
        ctx.fillStyle = '#0b0d11';
        ctx.fillRect(0, 0, cw, ch);

        const outSlideX = inTransition && transCfg?.type === 'slideLeft' ? -cw * transProgress : 0;
        if (videoReadyToDraw && currentVid) {
          ctx.save();
          if (inTransition && transCfg?.type === 'fade') {
            ctx.globalAlpha = Math.max(0, 1 - transProgress * 2);
          }
          if (outSlideX !== 0) ctx.translate(outSlideX, 0);
          drawVideoFit(ctx, currentVid, cw, ch);
          ctx.restore();
        } else if (currentImg) {
          ctx.save();
          if (inTransition && transCfg?.type === 'fade') {
            ctx.globalAlpha = Math.max(0, 1 - transProgress * 2);
          }
          drawCoverFit(ctx, currentImg, cw, ch, mScale, mOffsetX + outSlideX, mOffsetY);
          ctx.restore();
        }

        // 将本帧主画面写入离屏备份（不包含右上角角标/字幕，避免残影）
        let backup = lastFrameCanvasRef.current;
        if (!backup || backup.width !== cw || backup.height !== ch) {
          backup = document.createElement('canvas');
          backup.width = cw;
          backup.height = ch;
          lastFrameCanvasRef.current = backup;
        }
        const bctx = backup.getContext('2d');
        if (bctx) {
          bctx.drawImage(canvas, 0, 0);
        }
      } else if (lastFrameCanvasRef.current) {
        ctx.drawImage(lastFrameCanvasRef.current, 0, 0, cw, ch);
      } else {
        ctx.fillStyle = '#0b0d11';
        ctx.fillRect(0, 0, cw, ch);
      }

      // 绘制转场进入的下一画面（同时兼容静态图与原生动画视频）
      if (inTransition && nextSpan && transCfg) {
        const nextImg = nextAsset?.kind !== 'video' ? ensureImage(nextSpan.assetId) : null;
        const nextVid = nextAsset?.kind === 'video' ? ensureVideo(nextSpan.assetId) : null;
        const drawNext = (scale = 1, ox = 0, oy = 0) => {
          if (nextVid && nextVid.readyState >= 2 && nextVid.videoWidth > 0) {
            drawVideoFit(ctx, nextVid, cw, ch);
          } else if (nextImg) {
            drawCoverFit(ctx, nextImg, cw, ch, scale, ox, oy);
          }
        };
        if (nextImg || (nextVid && nextVid.readyState >= 2)) {
          ctx.save();
          switch (transCfg.type) {
            case 'dissolve':
              ctx.globalAlpha = transProgress;
              drawNext();
              break;
            case 'fade':
              if (transProgress > 0.5) {
                ctx.globalAlpha = (transProgress - 0.5) * 2;
                drawNext();
              }
              break;
            case 'wipeLeft':
              ctx.beginPath();
              ctx.rect(cw * (1 - transProgress), 0, cw * transProgress, ch);
              ctx.clip();
              drawNext();
              break;
            case 'wipeRight':
              ctx.beginPath();
              ctx.rect(0, 0, cw * transProgress, ch);
              ctx.clip();
              drawNext();
              break;
            case 'slideLeft':
              drawNext(1, cw * (1 - transProgress), 0);
              break;
            case 'zoomIn':
              ctx.globalAlpha = transProgress;
              drawNext(0.85 + 0.15 * transProgress);
              break;
            default:
              break;
          }
          ctx.restore();
        }
      }

      // 实时叠加覆盖轨（Logo 水印 / 图片叠加 / 外部视频画中画）
      for (const oc of project.timeline.overlayTrack) {
        if (playheadMs < oc.startMs || playheadMs > oc.startMs + oc.durationMs) continue;
        const ovAsset = assetMap.get(oc.assetId);
        if (!ovAsset) continue;

        const targetW = cw * Math.max(0.05, Math.min(1, oc.scale));
        const cx = cw * Math.max(0, Math.min(1, oc.x));
        const cy = ch * Math.max(0, Math.min(1, oc.y));

        ctx.save();
        ctx.globalAlpha = Math.max(0.05, Math.min(1, oc.opacity));

        if (ovAsset.kind === 'video') {
          const ovVid = ensureVideo(ovAsset.id);
          if (ovVid && ovVid.readyState >= 1) {
            const relS = Math.max(0, (playheadMs - oc.startMs) / 1000);
            const vidDur =
              Number.isFinite(ovVid.duration) && ovVid.duration > 0 ? ovVid.duration : 0;
            const maxS = vidDur > 0 ? Math.max(0.05, vidDur - 0.04) : relS;
            const tSec = Math.min(relS, maxS);
            const inTail = vidDur > 0 && relS >= maxS;
            if (isPlaying && !inTail) {
              if (Math.abs(ovVid.currentTime - tSec) > 0.45 && !ovVid.seeking) {
                try {
                  ovVid.currentTime = tSec;
                } catch {
                  // 忽略缓冲阶段 Seek
                }
              }
              if (ovVid.paused && !ovVid.seeking) ovVid.play().catch(() => {});
            } else {
              if (!ovVid.paused) ovVid.pause();
              if (Math.abs(ovVid.currentTime - tSec) > 0.08 && !ovVid.seeking) {
                try {
                  ovVid.currentTime = tSec;
                } catch {
                  // 忽略缓冲阶段 Seek
                }
              }
            }
            if (ovVid.readyState >= 2 && ovVid.videoWidth > 0 && !ovVid.seeking) {
              const aspect = ovVid.videoHeight / Math.max(1, ovVid.videoWidth);
              const targetH = targetW * aspect;
              ctx.drawImage(ovVid, cx - targetW / 2, cy - targetH / 2, targetW, targetH);
            }
          }
        } else {
          const ovImg = ensureImage(ovAsset.id);
          if (ovImg) {
            const aspect = ovImg.naturalHeight / Math.max(1, ovImg.naturalWidth);
            const targetH = targetW * aspect;
            ctx.drawImage(ovImg, cx - targetW / 2, cy - targetH / 2, targetW, targetH);
          }
        }

        ctx.restore();
      }

      // 右上角微标指示当前画面标签
      ctx.save();
      const badge = current.label;
      ctx.font = '500 15px "Microsoft YaHei UI", sans-serif';
      const tw = ctx.measureText(badge).width + 20;
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.beginPath();
      ctx.roundRect(cw - tw - 16, 16, tw, 28, 6);
      ctx.fill();
      ctx.fillStyle = '#e4e4e7';
      ctx.textAlign = 'right';
      ctx.fillText(badge, cw - 26, 35);
      ctx.restore();

      // 实时叠加当前播放时刻命中的字幕（与导出的 ASS 样式对齐）
      const activeSub = project.timeline.subtitleTrack.find(
        (s) => playheadMs >= s.startMs && playheadMs <= s.endMs && s.text.trim().length > 0
      );
      if (activeSub) {
        const scaleFactor = cw / Math.max(1, project.meta.width);
        const fontSize = Math.max(14, Math.round(activeSub.fontSize * scaleFactor));
        ctx.save();
        ctx.font = `600 ${fontSize}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const maxLineW = cw * 0.86;
        const lines: string[] = [];
        let buf = '';
        for (const ch of activeSub.text) {
          if (ch === '\n') {
            lines.push(buf);
            buf = '';
            continue;
          }
          const test = buf + ch;
          if (ctx.measureText(test).width > maxLineW && buf.length > 0) {
            lines.push(buf);
            buf = ch;
          } else {
            buf = test;
          }
        }
        if (buf) lines.push(buf);

        const lineH = fontSize * 1.32;
        const totalH = lines.length * lineH;
        const bottomMargin = ch > cw ? ch * 0.14 : ch * 0.065;
        const startY = ch - bottomMargin - totalH + lineH / 2;

        lines.forEach((line, i) => {
          const y = startY + i * lineH;
          const lw = ctx.measureText(line).width;
          if (activeSub.backgroundOpacity > 0.01) {
            ctx.fillStyle = `rgba(0, 0, 0, ${activeSub.backgroundOpacity.toFixed(2)})`;
            ctx.beginPath();
            ctx.roundRect(cw / 2 - lw / 2 - 12, y - lineH / 2 + 1, lw + 24, lineH - 2, 5);
            ctx.fill();
          }
          ctx.fillStyle = activeSub.color || '#ffffff';
          ctx.fillText(line, cw / 2, y);
        });
        ctx.restore();
      }
    };

    renderLatestRef.current = render;
    render();
  }, [
    spans,
    playheadMs,
    isPlaying,
    project.cover.transition,
    project.meta.width,
    project.meta.height,
    project.timeline.overlayTrack,
    project.timeline.subtitleTrack,
    assetMap,
  ]);

  // 组件卸载时释放缓存的 video 解码实例
  useEffect(() => {
    return () => {
      videoCacheRef.current.forEach((v) => {
        v.pause();
        v.removeAttribute('src');
        v.load();
      });
      videoCacheRef.current.clear();
    };
  }, []);

  // 按工程真实宽高比动态计算预览 Canvas 内部分辨率（最长边 960px，兼容 16:9 / 4:3 / 3:4 / 9:16 / 自定义）
  const metaW = Math.max(320, project.meta.width || 1920);
  const metaH = Math.max(240, project.meta.height || 1080);
  const maxSide = 960;
  const scale = maxSide / Math.max(metaW, metaH);
  const previewW = Math.max(320, Math.round((metaW * scale) / 2) * 2);
  const previewH = Math.max(240, Math.round((metaH * scale) / 2) * 2);
  const isTallCanvas = metaH >= metaW;
  const coverAsset = project.cover.assetId ? assetMap.get(project.cover.assetId) : undefined;

  const handleQuickPickCover = async () => {
    try {
      const paths = await pickImageFiles(false);
      if (paths.length === 0) return;
      const [asset] = await backend.importImages(paths);
      if (asset) {
        setCoverAsset(asset);
        setSelection({ kind: 'cover' });
        setPlayheadMs(0);
        showToast('success', '首页封面图已设置，可在右侧调整片头时长与进入转场');
      }
    } catch (err) {
      showToast('error', `设置封面失败：${String(err)}`);
    }
  };

  const ratioPresets: { key: AspectRatio; label: string; tip: string; icon: typeof Monitor }[] = [
    { key: '16:9', label: '16:9', tip: '16:9 横屏 (1920×1080)', icon: Monitor },
    { key: '4:3', label: '4:3', tip: '4:3 传统宽屏 / 课件 (1440×1080)', icon: RectangleHorizontal },
    { key: '3:4', label: '3:4', tip: '3:4 小红书 / 竖版图文 (1080×1440)', icon: RectangleVertical },
    { key: '9:16', label: '9:16', tip: '9:16 竖屏短视频 (1080×1920)', icon: Smartphone },
  ];

  const togglePlay = () => {
    if (totalDurationMs <= 0) return;
    if (!isPlaying && playheadMs >= totalDurationMs - 50) {
      setPlayheadMs(0);
    }
    setIsPlaying(!isPlaying);
  };

  return (
    <section className="flex-1 min-w-0 bg-[#0b0d12] flex flex-col">
      {/* 舞台顶部信息条：画幅规格 + 首页封面快捷入口 */}
      <div className="h-9 shrink-0 px-3.5 bg-[#11141c] border-b border-[#222733] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[11px] text-zinc-400">
          <span className="px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/30 text-violet-200 font-medium tabular-nums">
            {project.meta.aspectRatio === 'custom' ? '自定义' : project.meta.aspectRatio}
          </span>
          <span className="tabular-nums text-zinc-400">
            {metaW} × {metaH} · {project.meta.fps}fps
          </span>
        </div>

        <div className="flex items-center gap-2">
          {coverAsset ? (
            <button
              onClick={() => {
                setSelection({ kind: 'cover' });
                setPlayheadMs(0);
              }}
              className="flex items-center gap-1.5 pl-1 pr-2 py-0.5 rounded-full bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/35 text-[11px] text-amber-200 transition"
              title="点击选中并预览首页封面图"
            >
              <img
                src={toMediaUrl(coverAsset.path)}
                alt="首页封面"
                className="w-5 h-5 rounded-full object-cover border border-amber-400/50"
              />
              <span>
                首页封面
                {project.cover.introDurationMs > 0
                  ? ` · ${(project.cover.introDurationMs / 1000).toFixed(1)}s`
                  : ' · 仅缩略图'}
              </span>
            </button>
          ) : (
            <button
              onClick={handleQuickPickCover}
              className="flex items-center gap-1 px-2 py-1 rounded-full bg-white/5 hover:bg-violet-500/20 border border-[#2a3140] hover:border-violet-500/40 text-[11px] text-zinc-300 hover:text-violet-100 transition"
              title="设置视频首页封面图与片头"
            >
              <ImageIcon className="w-3 h-3 text-amber-300" />
              <span>设置首页封面</span>
            </button>
          )}
        </div>
      </div>

      {/* 画布舞台区 */}
      <div className="flex-1 min-h-0 flex items-center justify-center p-4 overflow-hidden bg-[radial-gradient(circle_at_center,_#161a24_0%,_#0b0d12_75%)]">
        <div
          className="relative rounded-xl overflow-hidden shadow-2xl shadow-black/80 ring-1 ring-white/10 flex items-center justify-center bg-[#090b10]"
          style={{
            aspectRatio: `${metaW} / ${metaH}`,
            height: isTallCanvas ? '100%' : undefined,
            width: isTallCanvas ? undefined : '100%',
            maxHeight: '100%',
            maxWidth: '100%',
          }}
        >
          <canvas
            ref={canvasRef}
            width={previewW}
            height={previewH}
            className="w-full h-full block"
          />

          {/* 空工程首页引导浮层 */}
          {spans.length === 0 && (
            <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-gradient-to-b from-[#111521]/90 via-[#0d1018]/92 to-[#090b10]/95">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-500/25 to-violet-500/25 border border-violet-400/30 flex items-center justify-center mb-3 shadow-lg shadow-violet-950/50">
                <Sparkles className="w-6 h-6 text-violet-300" />
              </div>
              <h2 className="text-sm font-semibold text-zinc-100 tracking-tight">
                从首页封面或 PPT 页面开始创作
              </h2>
              <p className="text-[11px] text-zinc-400 mt-1.5 max-w-[300px] leading-relaxed">
                支持 16:9、4:3、3:4、9:16 画幅，左侧可一键导入静态/原生动画 PPT、配音与背景音乐
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button
                  onClick={handleQuickPickCover}
                  className="px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 text-amber-200 text-xs font-medium flex items-center gap-1.5 transition"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>导入首页封面图</span>
                </button>
              </div>
              <div className="mt-4 flex items-center gap-1.5">
                {ratioPresets.map((p) => (
                  <button
                    key={p.key}
                    onClick={() => setAspectRatioPreset(p.key)}
                    className={`px-2 py-0.5 rounded text-[10px] border transition ${
                      project.meta.aspectRatio === p.key
                        ? 'bg-violet-500/25 border-violet-400/50 text-violet-100'
                        : 'bg-white/5 border-white/10 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 底部播控条 */}
      <div className="h-11 shrink-0 bg-[#12151c] border-t border-[#222733] px-3.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs tabular-nums min-w-[120px]">
          <span className="text-zinc-100 font-medium">{formatTimecode(playheadMs)}</span>
          <span className="text-zinc-600">/</span>
          <span className="text-zinc-400">{formatTimecode(totalDurationMs)}</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setPlayheadMs(0)}
            className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/5 transition"
            title="回到开头 (Home)"
          >
            <SkipBack className="w-4 h-4" />
          </button>
          <button
            onClick={togglePlay}
            className="w-8 h-8 rounded-full bg-white text-[#0e1014] hover:bg-violet-100 flex items-center justify-center shadow-md shadow-black/40 transition active:scale-95"
            title="播放 / 暂停 (空格键)"
          >
            {isPlaying ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            )}
          </button>
          <button
            onClick={() => setPlayheadMs(totalDurationMs)}
            className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/5 transition"
            title="跳到结尾"
          >
            <SkipForward className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-1 bg-[#0d1016] p-0.5 rounded-lg border border-[#232836]">
          {ratioPresets.map((p) => {
            const Icon = p.icon;
            const active = project.meta.aspectRatio === p.key;
            return (
              <button
                key={p.key}
                onClick={() => setAspectRatioPreset(p.key)}
                className={`px-2 py-1 rounded-md text-[11px] flex items-center gap-1 transition ${
                  active
                    ? 'bg-violet-500/25 text-violet-100 border border-violet-500/45 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200 border border-transparent hover:bg-white/5'
                }`}
                title={p.tip}
              >
                <Icon className="w-3 h-3" />
                <span>{p.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
