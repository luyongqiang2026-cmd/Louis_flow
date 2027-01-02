import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  EyeOff,
  Focus,
  Grid3X3,
  Highlighter,
  Monitor,
  Pause,
  Play,
  RectangleHorizontal,
  RectangleVertical,
  SkipBack,
  SkipForward,
  Smartphone,
  Square,
  Type,
} from 'lucide-react';

import {
  computeCanvasFrameRect,
  hasCanvasFraming,
  resolveCanvasStyle,
} from '../lib/canvasPresets';
import { useI18n } from '../lib/i18n';
import { sampleActiveClickRipples, sampleSmoothedPointer } from '../lib/pointerSmooth';
import { registerPreviewCapture } from '../lib/previewCapture';
import { toMediaUrl } from '../lib/tauri';
import { buildMainSpans, formatTimecode } from '../lib/time';
import { useProjectStore } from '../store/useProjectStore';
import type { AspectRatio } from '../types/project';
import { CanvasOverlayHandles } from './CanvasOverlayHandles';
import { KeyHintHud } from './KeyHintHud';

/**
 * 中央实时预览画布与播控条
 * 基于 HTML5 Canvas 根据 playheadMs 实时合成画面（支持封面片头、静态 PPT + Ken Burns 运镜、
 * 原生动画 PPT 视频片段 + 末帧无缝定格、局部聚焦放大关键帧、隐私打码与标注、Logo 水印/画中画覆盖轨与双语字幕叠加）。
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
  const { bi } = useI18n();
  const [safeGuide, setSafeGuide] = useState<'off' | 'grid' | 'bilibili' | 'douyin' | 'youtube'>('off');
  const [canvasZoom, setCanvasZoom] = useState<'fit' | 1 | 2>('fit');
  const [canvasPan, setCanvasPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const panDragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const project = useProjectStore((s) => s.project);
  const actualPlayheadMs = useProjectStore((s) => s.playheadMs);
  const hoverPreviewMs = useProjectStore((s) => s.hoverPreviewMs);
  const compareOriginal = useProjectStore((s) => s.compareOriginal);
  const isPlaying = useProjectStore((s) => s.isPlaying);
  const isHoverScrubbing = !isPlaying && hoverPreviewMs !== null;
  const playheadMs = isHoverScrubbing ? hoverPreviewMs : actualPlayheadMs;
  const setPlayheadMs = useProjectStore((s) => s.setPlayheadMs);
  const setIsPlaying = useProjectStore((s) => s.setIsPlaying);
  const setAspectRatioPreset = useProjectStore((s) => s.setAspectRatioPreset);
  const addAnnotationClip = useProjectStore((s) => s.addAnnotationClip);
  const getTotalDurationMs = useProjectStore((s) => s.getTotalDurationMs);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // 环境模糊填充复用的小型离屏画布（低分辨率采样后模糊放大，开销极小且柔化自然）
  const ambientBgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    registerPreviewCapture(() => {
      const el = canvasRef.current;
      if (!el || el.width === 0 || el.height === 0) return null;
      try {
        return el.toDataURL('image/png');
      } catch {
        return null;
      }
    });
    return () => registerPreviewCapture(null);
  }, []);
  const lastFrameCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const framedStageCanvasRef = useRef<HTMLCanvasElement | null>(null);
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

    // 原片与目标画幅比例不一致时，用视频自身模糊延展色填充两侧留白（与导出端环境模糊填充口径一致，消除死黑竖条）
    if (Math.abs(imgRatio - canvasRatio) > 0.02) {
      if (!ambientBgCanvasRef.current) {
        const c = document.createElement('canvas');
        c.width = 96;
        c.height = 54;
        ambientBgCanvasRef.current = c;
      }
      const amb = ambientBgCanvasRef.current;
      const actx = amb.getContext('2d');
      if (actx) {
        const aw = amb.width;
        const ah = amb.height;
        // 按 cover 裁切源中心区域绘制到 96x54 小画布，保证模糊色块分布与原片两侧颜色相符
        let sx = 0;
        let sy = 0;
        let sw = vid.videoWidth;
        let sh = vid.videoHeight;
        if (imgRatio > canvasRatio) {
          sh = vid.videoWidth / canvasRatio;
          sy = (vid.videoHeight - sh) / 2;
        } else {
          sw = vid.videoHeight * canvasRatio;
          sx = (vid.videoWidth - sw) / 2;
        }
        actx.drawImage(vid, sx, sy, sw, sh, 0, 0, aw, ah);
        ctx.save();
        ctx.filter = `blur(${Math.max(10, Math.round(cw / 85))}px)`;
        ctx.drawImage(amb, -cw * 0.06, -ch * 0.06, cw * 1.12, ch * 1.12);
        ctx.restore();
      }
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
      validPaths.add(asset.path);
      if (asset.kind === 'video') {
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
    // 同步清理已删除素材的图片缓存，避免切换/删除后仍占用内存或复用过旧图片
    imgCacheRef.current.forEach((img, path) => {
      if (!validPaths.has(path)) {
        img.onload = null;
        img.src = '';
        imgCacheRef.current.delete(path);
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

      // 计算某一段切出转场的有效时长（与导出一致：不超过前后段时长的一半）
      const transitionTailMs = (i: number): number => {
        const sp = spans[i];
        const nx = spans[i + 1];
        if (!nx) return 0;
        const cfg = sp.kind === 'cover' ? project.cover.transition : sp.clip?.transitionOut;
        if (!cfg || cfg.type === 'none' || cfg.durationMs <= 0) return 0;
        const dur = Math.min(cfg.durationMs, sp.durationMs / 2, nx.durationMs / 2);
        return dur >= 80 ? dur : 0;
      };

      // 定位当前指针所在的主轨片段：切点后转场时长内仍以当前段作为转场起始画面
      let idx = spans.findIndex(
        (s, i) => playheadMs >= s.startMs && playheadMs < s.endMs + transitionTailMs(i)
      );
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

      // 驱动当前主视频播放 / 定格 / 切页精准校准（支持片段倍速）
      let videoReadyToDraw = false;
      if (currentVid && currentVid.readyState >= 1) {
        const trimOffsetMs = current.kind === 'main' ? (current.clip?.trimInMs ?? 0) : 0;
        const clipSpeed =
          current.kind === 'main' ? Math.max(0.25, Math.min(4, current.clip?.speed ?? 1)) : 1;
        if (Math.abs(currentVid.playbackRate - clipSpeed) > 0.01) {
          currentVid.playbackRate = clipSpeed;
        }
        const relSec = Math.max(
          0,
          (trimOffsetMs + (playheadMs - current.startMs) * clipSpeed) / 1000
        );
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
        // 与导出一致：转场在切点（current.endMs）之后开始，持续 clampedDur（切点前不再提前播放）
        const transStart = current.endMs;
        if (clampedDur >= 80 && playheadMs >= transStart && playheadMs < transStart + clampedDur) {
          inTransition = true;
          // 进度按 clampedDur 归一；last edge 允许播放到结尾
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
        } else if (motionType === 'panUp') {
          mScale = 1.12;
          mOffsetY = ch * 0.06 * (1 - 2 * spanProgress);
        } else if (motionType === 'panDown') {
          mScale = 1.12;
          mOffsetY = -ch * 0.06 * (1 - 2 * spanProgress);
        }
      }

      // 计算局部聚焦放大关键帧（Focus Zoom Keyframes）实时变换（Smoothstep S曲线缓动）
      let focusScale = 1;
      let focusX = 0.5;
      let focusY = 0.5;
      if (current.kind === 'main' && current.clip?.zoomKeyframes?.length) {
        const localMs = playheadMs - current.startMs;
        for (const kf of current.clip.zoomKeyframes) {
          if (localMs >= kf.startMs && localMs <= kf.endMs && kf.zoom > 1.01) {
            const trMs = Math.max(
              50,
              Math.min(
                Math.max(kf.transitionMs ?? 320, 80),
                (kf.endMs - kf.startMs) / 2.2
              )
            );
            const rise = Math.min(Math.max((localMs - kf.startMs) / trMs, 0), 1);
            const fall = Math.min(Math.max((kf.endMs - localMs) / trMs, 0), 1);
            const smoothStep = (v: number) => v * v * (3 - 2 * v);
            const smooth = smoothStep(rise) * smoothStep(fall);
            const zoom = Math.max(1.1, Math.min(3.0, kf.zoom));
            focusScale = 1 + (zoom - 1) * smooth;
            focusX = Math.max(0.1, Math.min(0.9, kf.centerX));
            focusY = Math.max(0.1, Math.min(0.9, kf.centerY));
            break;
          }
        }
      }

      // 双缓冲防黑屏：只有主画面真实就绪才清屏绘制，否则稳定保留上一帧
      const hasReadyMain = Boolean(videoReadyToDraw || currentImg);
      if (hasReadyMain) {
        ctx.fillStyle = '#0b0d11';
        ctx.fillRect(0, 0, cw, ch);

        let outSlideX = 0;
        let outSlideY = 0;
        if (inTransition && transCfg) {
          if (transCfg.type === 'slideLeft' || transCfg.type === 'smoothLeft') {
            outSlideX = -cw * transProgress;
          } else if (transCfg.type === 'slideRight') {
            outSlideX = cw * transProgress;
          } else if (transCfg.type === 'slideUp') {
            outSlideY = -ch * transProgress;
          } else if (transCfg.type === 'slideDown') {
            outSlideY = ch * transProgress;
          }
        }
        const applyFocusTransform = () => {
          if (focusScale > 1.001) {
            const tx = Math.max(cw - cw * focusScale, Math.min(0, cw / 2 - focusX * cw * focusScale));
            const ty = Math.max(ch - ch * focusScale, Math.min(0, ch / 2 - focusY * ch * focusScale));
            ctx.translate(tx, ty);
            ctx.scale(focusScale, focusScale);
          }
        };
        if (videoReadyToDraw && currentVid) {
          ctx.save();
          if (inTransition && transCfg?.type === 'fade') {
            ctx.globalAlpha = Math.max(0, 1 - transProgress * 2);
          }
          if (outSlideX !== 0 || outSlideY !== 0) ctx.translate(outSlideX, outSlideY);
          applyFocusTransform();
          drawVideoFit(ctx, currentVid, cw, ch);
          ctx.restore();
        } else if (currentImg) {
          ctx.save();
          if (inTransition && transCfg?.type === 'fade') {
            ctx.globalAlpha = Math.max(0, 1 - transProgress * 2);
          }
          applyFocusTransform();
          drawCoverFit(ctx, currentImg, cw, ch, mScale, mOffsetX + outSlideX, mOffsetY + outSlideY);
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
            ctx.save();
            if (ox !== 0 || oy !== 0) ctx.translate(ox, oy);
            if (scale !== 1) {
              ctx.translate(cw / 2, ch / 2);
              ctx.scale(scale, scale);
              ctx.translate(-cw / 2, -ch / 2);
            }
            drawVideoFit(ctx, nextVid, cw, ch);
            ctx.restore();
          } else if (nextImg) {
            drawCoverFit(ctx, nextImg, cw, ch, scale, ox, oy);
          }
        };
        if (nextImg || (nextVid && nextVid.readyState >= 2)) {
          ctx.save();
          switch (transCfg.type) {
            case 'dissolve':
            case 'pixelize':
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
            case 'slideRight':
              drawNext(1, -cw * (1 - transProgress), 0);
              break;
            case 'slideUp':
              drawNext(1, 0, ch * (1 - transProgress));
              break;
            case 'slideDown':
              drawNext(1, 0, -ch * (1 - transProgress));
              break;
            case 'smoothLeft':
              ctx.globalAlpha = Math.min(1, 0.25 + transProgress * 0.75);
              drawNext(1, cw * (1 - transProgress), 0);
              break;
            case 'circleOpen': {
              const maxR = Math.hypot(cw, ch) * 0.55;
              ctx.beginPath();
              ctx.arc(cw / 2, ch / 2, maxR * transProgress, 0, Math.PI * 2);
              ctx.clip();
              drawNext();
              break;
            }
            case 'zoomIn':
              ctx.globalAlpha = transProgress;
              drawNext(0.85 + 0.15 * transProgress);
              break;
            case 'whipPan': {
              const easeP = 1 - Math.pow(1 - transProgress, 3);
              ctx.globalAlpha = Math.min(1, 0.3 + transProgress * 0.7);
              drawNext(1.04, -cw * (1 - easeP), 0);
              break;
            }
            case 'flashWhite': {
              if (transProgress >= 0.5) drawNext();
              const flashAlpha = 1 - Math.abs(transProgress * 2 - 1);
              ctx.fillStyle = `rgba(255,255,255,${Math.pow(flashAlpha, 1.3).toFixed(3)})`;
              ctx.fillRect(0, 0, cw, ch);
              break;
            }
            case 'glitch': {
              ctx.globalAlpha = transProgress;
              drawNext();
              const shift = Math.sin(transProgress * Math.PI * 12) * 14 * (1 - Math.abs(transProgress - 0.5) * 2);
              ctx.save();
              ctx.globalAlpha = 0.28;
              ctx.globalCompositeOperation = 'screen';
              ctx.fillStyle = '#06b6d4';
              ctx.fillRect(shift, ch * 0.25, cw, ch * 0.12);
              ctx.fillStyle = '#ec4899';
              ctx.fillRect(-shift, ch * 0.62, cw, ch * 0.1);
              ctx.restore();
              break;
            }
            default:
              break;
          }
          ctx.restore();
        }
      }

      // 在主画面坐标系内绘制平滑光标与点击波纹（与局部放大 focusZoom 对齐，然后再统一包进圆角样机框）
      const canvasStyle = resolveCanvasStyle(project.meta.canvasStyle);
      const activeVisuals = !compareOriginal;

      // 镜头过渡/缩放轻量运动模糊实时预览
      if (activeVisuals && canvasStyle.motionBlur && (inTransition || focusScale > 1.02)) {
        const blurStage = framedStageCanvasRef.current;
        if (blurStage && blurStage.width === cw && blurStage.height === ch) {
          ctx.save();
          ctx.globalAlpha = inTransition ? 0.24 : 0.14;
          const dx = inTransition ? Math.max(-8, Math.min(8, (transProgress - 0.5) * -14)) : 0;
          ctx.drawImage(blurStage, dx, 0, cw, ch);
          ctx.restore();
        }
      }

      const pointerEvents = current.kind === 'main' ? (current.clip?.pointerEvents ?? []) : [];
      if (
        activeVisuals &&
        pointerEvents.length > 0 &&
        (canvasStyle.clickRipple || canvasStyle.cursorStyle !== 'hidden')
      ) {
        const clipSpeed = current.kind === 'main' ? Math.max(0.25, Math.min(4, current.clip?.speed ?? 1)) : 1;
        const clipTrimIn = current.kind === 'main' ? (current.clip?.trimInMs ?? 0) : 0;
        const rawTimeMs = clipTrimIn + Math.max(0, playheadMs - current.startMs) * clipSpeed;
        const mapPoint = (nx: number, ny: number): [number, number] => {
          const sx = nx * cw;
          const sy = ny * ch;
          if (focusScale > 1.001) {
            const tx = Math.max(cw - cw * focusScale, Math.min(0, cw / 2 - focusX * cw * focusScale));
            const ty = Math.max(ch - ch * focusScale, Math.min(0, ch / 2 - focusY * ch * focusScale));
            return [tx + sx * focusScale, ty + sy * focusScale];
          }
          return [sx, sy];
        };

        if (canvasStyle.clickRipple) {
          const ripples = sampleActiveClickRipples(pointerEvents, rawTimeMs);
          for (const rp of ripples) {
            const [rx, ry] = mapPoint(rp.x, rp.y);
            const ease = 1 - Math.pow(1 - rp.progress, 3);
            const radius = (10 + 46 * ease) * (cw / 1920);
            const alpha = Math.max(0, 1 - rp.progress);
            const rgb = rp.kind === 'rightClick' ? '245, 158, 11' : '56, 189, 248';
            ctx.save();
            ctx.beginPath();
            ctx.arc(rx, ry, radius, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(${rgb}, ${alpha * 0.9})`;
            ctx.lineWidth = Math.max(2, 4 * (cw / 1920));
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(rx, ry, radius * 0.45, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(${rgb}, ${alpha * 0.22})`;
            ctx.fill();
            ctx.restore();
          }
        }

        if (canvasStyle.cursorStyle !== 'hidden') {
          const ptr = sampleSmoothedPointer(pointerEvents, rawTimeMs, {
            smoothing: canvasStyle.cursorSmoothing ?? 0.32,
          });
          if (ptr) {
            const effectiveStyle =
              canvasStyle.cursorStyle === 'auto'
                ? ptr.cursorShape ?? 'default'
                : canvasStyle.cursorStyle;
            const [px, py] = mapPoint(ptr.x, ptr.y);
            const sizeMul = Math.max(0.7, Math.min(2.2, canvasStyle.cursorSize ?? 1.0));
            const s = (cw / 1920) * sizeMul * (ptr.pressed ? 0.88 : 1);
            // 可选光标动态拖尾（采样过去 4 个时间点形成平滑残影）
            if (canvasStyle.cursorTrail) {
              const trailOffsets = [110, 75, 45, 22];
              trailOffsets.forEach((dt, idx) => {
                const tp = sampleSmoothedPointer(pointerEvents, Math.max(0, rawTimeMs - dt), {
                  smoothing: canvasStyle.cursorSmoothing ?? 0.32,
                });
                if (!tp) return;
                const [tx, ty] = mapPoint(tp.x, tp.y);
                const dist = Math.hypot(px - tx, py - ty);
                if (dist < 2) return;
                const frac = (idx + 1) / trailOffsets.length;
                ctx.save();
                ctx.globalAlpha = frac * 0.28;
                ctx.fillStyle = effectiveStyle === 'highlight' ? '#facc15' : '#38bdf8';
                ctx.beginPath();
                ctx.arc(tx, ty, Math.max(2, (5 + frac * 6) * (cw / 1920) * sizeMul), 0, Math.PI * 2);
                ctx.fill();
                ctx.restore();
              });
            }
            ctx.save();
            if (effectiveStyle === 'highlight') {
              ctx.beginPath();
              ctx.arc(px, py, 22 * (cw / 1920) * sizeMul, 0, Math.PI * 2);
              ctx.fillStyle = ptr.pressed
                ? 'rgba(56, 189, 248, 0.34)'
                : 'rgba(250, 204, 21, 0.28)';
              ctx.fill();
              ctx.strokeStyle = ptr.pressed
                ? 'rgba(56, 189, 248, 0.7)'
                : 'rgba(250, 204, 21, 0.65)';
              ctx.lineWidth = Math.max(1.5, 2 * (cw / 1920));
              ctx.stroke();
            }
            ctx.translate(px, py);
            ctx.scale(s, s);
            ctx.shadowColor = 'rgba(0,0,0,0.45)';
            ctx.shadowBlur = 6;
            if (effectiveStyle === 'touch') {
              ctx.beginPath();
              ctx.arc(0, 0, 14, 0, Math.PI * 2);
              ctx.fillStyle = ptr.pressed
                ? 'rgba(56, 189, 248, 0.52)'
                : 'rgba(255, 255, 255, 0.36)';
              ctx.fill();
              ctx.lineWidth = 2.8;
              ctx.strokeStyle = '#ffffff';
              ctx.stroke();
            } else if (effectiveStyle === 'crosshair') {
              ctx.strokeStyle = '#09090b';
              ctx.lineWidth = 5;
              ctx.beginPath();
              ctx.moveTo(-14, 0);
              ctx.lineTo(14, 0);
              ctx.moveTo(0, -14);
              ctx.lineTo(0, 14);
              ctx.stroke();
              ctx.strokeStyle = '#ffffff';
              ctx.lineWidth = 2.2;
              ctx.beginPath();
              ctx.moveTo(-13, 0);
              ctx.lineTo(13, 0);
              ctx.moveTo(0, -13);
              ctx.lineTo(0, 13);
              ctx.stroke();
            } else if (effectiveStyle === 'ibeam') {
              ctx.strokeStyle = '#09090b';
              ctx.lineWidth = 5;
              ctx.beginPath();
              ctx.moveTo(-6, -15);
              ctx.lineTo(6, -15);
              ctx.moveTo(0, -15);
              ctx.lineTo(0, 15);
              ctx.moveTo(-6, 15);
              ctx.lineTo(6, 15);
              ctx.stroke();
              ctx.strokeStyle = '#ffffff';
              ctx.lineWidth = 2.2;
              ctx.beginPath();
              ctx.moveTo(-6, -15);
              ctx.lineTo(6, -15);
              ctx.moveTo(0, -15);
              ctx.lineTo(0, 15);
              ctx.moveTo(-6, 15);
              ctx.lineTo(6, 15);
              ctx.stroke();
            } else if (effectiveStyle === 'pointer') {
              ctx.beginPath();
              ctx.moveTo(0, 0);
              ctx.roundRect(-4, 0, 8, 20, 4);
              ctx.roundRect(-10, 12, 24, 18, 8);
              ctx.fillStyle = '#ffffff';
              ctx.fill();
              ctx.lineWidth = 2.2;
              ctx.strokeStyle = '#09090b';
              ctx.stroke();
            } else {
              // default / highlight 矢量箭头（黑边白芯，任何底色均高对比度可见）
              ctx.beginPath();
              ctx.moveTo(0, 0);
              ctx.lineTo(0, 30);
              ctx.lineTo(8, 23);
              ctx.lineTo(14, 34);
              ctx.lineTo(19, 31);
              ctx.lineTo(13, 20);
              ctx.lineTo(23, 20);
              ctx.closePath();
              ctx.fillStyle = '#ffffff';
              ctx.fill();
              ctx.lineWidth = 2.2;
              ctx.strokeStyle = '#09090b';
              ctx.stroke();
            }
            ctx.restore();
          }
        }
      }

      // 镜头暗角实时预览（与 FFmpeg vignette 对齐）
      if (activeVisuals && (canvasStyle.vignette ?? 0) > 0.01) {
        const vig = Math.max(0, Math.min(1, canvasStyle.vignette ?? 0));
        ctx.save();
        const grad = ctx.createRadialGradient(
          cw / 2,
          ch / 2,
          Math.min(cw, ch) * 0.25,
          cw / 2,
          ch / 2,
          Math.hypot(cw, ch) * 0.56
        );
        grad.addColorStop(0, 'rgba(0,0,0,0)');
        grad.addColorStop(1, `rgba(0,0,0,${(vig * 0.72).toFixed(3)})`);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, cw, ch);
        ctx.restore();
      }

      // 应用画布包装（渐变/纯色背景 + 柔和阴影 + 可选 macOS / 浏览器样机外框 + 圆角裁剪）
      if (activeVisuals && hasCanvasFraming(canvasStyle)) {
        let stage = framedStageCanvasRef.current;
        if (!stage || stage.width !== cw || stage.height !== ch) {
          stage = document.createElement('canvas');
          stage.width = cw;
          stage.height = ch;
          framedStageCanvasRef.current = stage;
        }
        const sctx = stage.getContext('2d');
        if (sctx) {
          sctx.clearRect(0, 0, cw, ch);
          sctx.drawImage(canvas, 0, 0);

          // 1. 背景层（启用 2.5D/3D 倾斜时由外层容器平直承托，画布保持透明以仅倾斜样机窗口）
          const clip3d = current.kind === 'main' ? current.clip?.screen3d : undefined;
          const effTx = clip3d ? clip3d.tiltX : canvasStyle.tiltX ?? 0;
          const effTy = clip3d ? clip3d.tiltY : canvasStyle.tiltY ?? 0;
          const effTz = clip3d ? clip3d.tiltZ : canvasStyle.tiltZ ?? 0;
          const effPreset = clip3d ? clip3d.preset : canvasStyle.screen3dPreset;
          const tiltActive =
            Math.abs(effTx) > 0.2 ||
            Math.abs(effTy) > 0.2 ||
            Math.abs(effTz) > 0.2 ||
            effPreset === 'breath';
          if (tiltActive) {
            ctx.clearRect(0, 0, cw, ch);
          } else {
            if (canvasStyle.backgroundType === 'solid') {
              ctx.fillStyle = canvasStyle.backgroundStart || '#0f172a';
              ctx.fillRect(0, 0, cw, ch);
            } else if (canvasStyle.backgroundType === 'gradient' || canvasStyle.backgroundType === 'wallpaper') {
              const rad = ((canvasStyle.backgroundAngle ?? 135) * Math.PI) / 180;
              const dx = Math.cos(rad) * (cw / 2);
              const dy = Math.sin(rad) * (ch / 2);
              const grad = ctx.createLinearGradient(cw / 2 - dx, ch / 2 - dy, cw / 2 + dx, ch / 2 + dy);
              grad.addColorStop(0, canvasStyle.backgroundStart || '#0f172a');
              grad.addColorStop(1, canvasStyle.backgroundEnd || '#1e1b4b');
              ctx.fillStyle = grad;
              ctx.fillRect(0, 0, cw, ch);
              if (canvasStyle.backgroundType === 'wallpaper') {
                const blobs: Array<[number, number, number, string]> = [
                  [0.2, 0.25, 0.58, 'rgba(56, 189, 248, 0.42)'],
                  [0.82, 0.72, 0.62, 'rgba(192, 132, 252, 0.38)'],
                  [0.52, 0.12, 0.48, 'rgba(251, 146, 60, 0.22)'],
                ];
                for (const [bx, by, br, col] of blobs) {
                  const r = Math.max(cw, ch) * br;
                  const rg = ctx.createRadialGradient(cw * bx, ch * by, 0, cw * bx, ch * by, r);
                  rg.addColorStop(0, col);
                  rg.addColorStop(1, 'rgba(0,0,0,0)');
                  ctx.fillStyle = rg;
                  ctx.fillRect(0, 0, cw, ch);
                }
                if (canvasStyle.wallpaperPath) {
                  let wpImg = imgCacheRef.current.get(canvasStyle.wallpaperPath);
                  if (!wpImg) {
                    wpImg = new Image();
                    wpImg.onload = () => renderLatestRef.current();
                    wpImg.src = toMediaUrl(canvasStyle.wallpaperPath);
                    imgCacheRef.current.set(canvasStyle.wallpaperPath, wpImg);
                  }
                  if (wpImg.complete && wpImg.naturalWidth > 0) {
                    ctx.save();
                    ctx.filter = `blur(${Math.max(8, Math.round(28 * (cw / 1920)))}px)`;
                    const scale = Math.max(cw / wpImg.naturalWidth, ch / wpImg.naturalHeight) * 1.08;
                    const dw = wpImg.naturalWidth * scale;
                    const dh = wpImg.naturalHeight * scale;
                    ctx.drawImage(wpImg, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
                    ctx.restore();
                  }
                }
              }
            } else {
              ctx.fillStyle = '#0b0d11';
              ctx.fillRect(0, 0, cw, ch);
            }
          }

          const rect = computeCanvasFrameRect(cw, ch, canvasStyle);

          // 2. 柔和外阴影
          if (canvasStyle.shadow && (canvasStyle.padding > 0.002 || canvasStyle.frameStyle !== 'none')) {
            ctx.save();
            ctx.shadowColor = `rgba(0, 0, 0, ${canvasStyle.shadowOpacity})`;
            ctx.shadowBlur = Math.max(12, Math.round(48 * (cw / 1920)));
            ctx.shadowOffsetY = Math.max(6, Math.round(18 * (ch / 1080)));
            ctx.fillStyle = '#111318';
            ctx.beginPath();
            ctx.roundRect(rect.outerX, rect.outerY, rect.outerW, rect.outerH, rect.radius);
            ctx.fill();
            ctx.restore();
          }

          // 3. 整体圆角容器裁剪
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(rect.outerX, rect.outerY, rect.outerW, rect.outerH, rect.radius);
          ctx.clip();

          // 4. 样机顶部窗口栏（macOS / 浏览器）
          if (rect.chromeH > 0) {
            ctx.fillStyle = canvasStyle.frameStyle === 'browser' ? '#1f2128' : '#1b1d24';
            ctx.fillRect(rect.outerX, rect.outerY, rect.outerW, rect.chromeH);
            ctx.fillStyle = 'rgba(255,255,255,0.08)';
            ctx.fillRect(rect.outerX, rect.outerY + rect.chromeH - 1, rect.outerW, 1);

            const dotY = rect.outerY + rect.chromeH / 2;
            const dotR = Math.max(4, Math.round(rect.chromeH * 0.145));
            const dotGap = dotR * 3.1;
            const startX = rect.outerX + dotR * 2.8;
            ['#ff5f57', '#febc2e', '#28c840'].forEach((col, i) => {
              ctx.beginPath();
              ctx.arc(startX + i * dotGap, dotY, dotR, 0, Math.PI * 2);
              ctx.fillStyle = col;
              ctx.fill();
            });

            const titleText = (canvasStyle.frameTitle || project.meta.name || '').trim();
            if (canvasStyle.frameStyle === 'browser') {
              const barW = Math.min(rect.outerW * 0.48, Math.max(160, rect.outerW * 0.4));
              const barH = Math.round(rect.chromeH * 0.54);
              const barX = rect.outerX + (rect.outerW - barW) / 2;
              const barY = rect.outerY + (rect.chromeH - barH) / 2;
              ctx.fillStyle = 'rgba(255,255,255,0.08)';
              ctx.beginPath();
              ctx.roundRect(barX, barY, barW, barH, barH / 2);
              ctx.fill();
              if (titleText) {
                ctx.fillStyle = 'rgba(228,228,231,0.72)';
                ctx.font = `500 ${Math.max(10, Math.round(barH * 0.46))}px sans-serif`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(titleText, rect.outerX + rect.outerW / 2, dotY, barW - 24);
              }
            } else if (titleText) {
              ctx.fillStyle = 'rgba(228,228,231,0.72)';
              ctx.font = `500 ${Math.max(10, Math.round(rect.chromeH * 0.32))}px sans-serif`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(titleText, rect.outerX + rect.outerW / 2, dotY, rect.outerW * 0.5);
            }
          }

          // 5. 绘制主画面内容区
          ctx.drawImage(stage, rect.innerX, rect.innerY, rect.innerW, rect.innerH);
          ctx.restore();

          // 6. 极细内高光描边，提升暗底层次感
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(rect.outerX, rect.outerY, rect.outerW, rect.outerH, rect.radius);
          ctx.strokeStyle = 'rgba(255,255,255,0.12)';
          ctx.lineWidth = Math.max(1, cw / 1280);
          ctx.stroke();
          ctx.restore();
        }
      }

      // 实时叠加覆盖轨（Logo 水印 / 图片叠加 / 外部视频画中画 / 圆形讲师头像）
      for (const oc of project.timeline.overlayTrack) {
        const effStartMs = Math.max(
          0,
          oc.startMs + Math.max(-500, Math.min(500, oc.syncOffsetMs ?? 0))
        );
        if (playheadMs < effStartMs || playheadMs > effStartMs + oc.durationMs) continue;
        const ovAsset = assetMap.get(oc.assetId);
        if (!ovAsset) continue;

        const anim = oc.animation ?? 'none';
        let animAlpha = 1;
        let animScale = 1;
        let animDx = 0;
        let animDy = 0;
        if (anim !== 'none') {
          const rampMs = Math.min(260, Math.max(60, oc.durationMs / 2.2));
          const tIn = Math.min(1, Math.max(0, (playheadMs - effStartMs) / rampMs));
          const tOut = Math.min(1, Math.max(0, (effStartMs + oc.durationMs - playheadMs) / rampMs));
          const p = Math.min(tIn, tOut);
          const ease = p * p * (3 - 2 * p);
          animAlpha = ease;
          if (anim === 'pop') animScale = 0.72 + 0.28 * ease;
          else if (anim === 'slideUp') animDy = ch * 0.05 * (1 - ease);
          else if (anim === 'slideLeft') animDx = cw * 0.05 * (1 - ease);
        }
        const targetW = cw * Math.max(0.05, Math.min(1, oc.scale)) * animScale;
        const cx = cw * Math.max(0, Math.min(1, oc.x)) + animDx;
        const cy = ch * Math.max(0, Math.min(1, oc.y)) + animDy;
        const shape = oc.shape ?? 'rect';
        const radiusRatio = Math.max(0, Math.min(0.5, oc.borderRadius ?? 0.12));
        const borderW = Math.max(0, Math.min(24, oc.borderWidth ?? 0));
        const borderColor = oc.borderColor || '#ffffff';

        const drawShapedOverlay = (
          source: CanvasImageSource,
          srcW: number,
          srcH: number
        ) => {
          const safeSrcW = Math.max(1, srcW);
          const safeSrcH = Math.max(1, srcH);
          const isCircle = shape === 'circle';
          const drawW = targetW;
          const drawH = isCircle ? targetW : targetW * (safeSrcH / safeSrcW);
          const left = cx - drawW / 2;
          const top = cy - drawH / 2;
          const cornerR = Math.min(drawW, drawH) * radiusRatio;

          ctx.save();
          if (isCircle) {
            ctx.beginPath();
            ctx.arc(cx, cy, drawW / 2, 0, Math.PI * 2);
            ctx.clip();
            const srcSide = Math.min(safeSrcW, safeSrcH);
            const sx = (safeSrcW - srcSide) / 2;
            const sy = (safeSrcH - srcSide) / 2;
            ctx.drawImage(source, sx, sy, srcSide, srcSide, left, top, drawW, drawH);
          } else if (shape === 'rounded' && cornerR > 0.5) {
            ctx.beginPath();
            ctx.roundRect(left, top, drawW, drawH, cornerR);
            ctx.clip();
            ctx.drawImage(source, left, top, drawW, drawH);
          } else {
            ctx.drawImage(source, left, top, drawW, drawH);
          }
          ctx.restore();

          if (borderW > 0) {
            // 将描边宽度按画布宽度折算到 1920 基准，确保预览与导出视觉一致
            const scaledBw = Math.max(1, borderW * (cw / 1920));
            ctx.save();
            ctx.lineWidth = scaledBw;
            ctx.strokeStyle = borderColor;
            ctx.beginPath();
            if (isCircle) {
              ctx.arc(cx, cy, Math.max(1, drawW / 2 - scaledBw / 2), 0, Math.PI * 2);
            } else if (shape === 'rounded' && cornerR > 0.5) {
              ctx.roundRect(
                left + scaledBw / 2,
                top + scaledBw / 2,
                Math.max(1, drawW - scaledBw),
                Math.max(1, drawH - scaledBw),
                Math.max(0, cornerR - scaledBw / 2)
              );
            } else {
              ctx.rect(
                left + scaledBw / 2,
                top + scaledBw / 2,
                Math.max(1, drawW - scaledBw),
                Math.max(1, drawH - scaledBw)
              );
            }
            ctx.stroke();
            ctx.restore();
          }
        };

        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, oc.opacity * animAlpha));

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
              drawShapedOverlay(ovVid, ovVid.videoWidth, ovVid.videoHeight);
            }
          }
        } else {
          const ovImg = ensureImage(ovAsset.id);
          if (ovImg) {
            drawShapedOverlay(ovImg, ovImg.naturalWidth, ovImg.naturalHeight);
          }
        }

        ctx.restore();
      }

      // 实时渲染隐私打码与画面标注（blur / box / arrow / text / spotlight / highlight）
      for (const ann of project.timeline.annotationTrack ?? []) {
        if (playheadMs < ann.startMs || playheadMs > ann.startMs + ann.durationMs) continue;
        const annAnim = ann.animation ?? 'none';
        let annAlpha = 1;
        let annScale = 1;
        let annDy = 0;
        if (annAnim !== 'none') {
          const rampMs = Math.min(260, Math.max(60, ann.durationMs / 2.2));
          const tIn = Math.min(1, Math.max(0, (playheadMs - ann.startMs) / rampMs));
          const tOut = Math.min(1, Math.max(0, (ann.startMs + ann.durationMs - playheadMs) / rampMs));
          const p = Math.min(tIn, tOut);
          const ease = p * p * (3 - 2 * p);
          annAlpha = ease;
          if (annAnim === 'pop') annScale = 0.78 + 0.22 * ease;
          else if (annAnim === 'slideUp') annDy = ch * 0.04 * (1 - ease);
        }
        const aw = Math.max(0.02, Math.min(1, ann.width)) * cw * annScale;
        const ah = Math.max(0.02, Math.min(1, ann.height)) * ch * annScale;
        // 与导出统一为中心锚点（导出 bx = x*w - bw/2, by = y*h - bh/2），并限制在画布内
        const annCenterX = Math.max(0, Math.min(1, ann.x)) * cw;
        const annCenterY = Math.max(0, Math.min(1, ann.y)) * ch + annDy;
        const ax = Math.max(0, Math.min(cw - aw, annCenterX - aw / 2));
        const ay = Math.max(0, Math.min(ch - ah, annCenterY - ah / 2));
        const color = ann.color || '#ef4444';
        const strokeW = Math.max(2, (ann.strokeWidth || 4) * (cw / 1920));

        if (ann.kind === 'blur') {
          ctx.save();
          ctx.globalAlpha = annAlpha;
          ctx.beginPath();
          ctx.roundRect(ax, ay, aw, ah, 6);
          ctx.clip();
          // 与导出 boxblur 半径基准统一：min(blurStrength, bw/4, bh/4) 按导出像素计算后换算到画布像素
          const scaleToProject = cw / Math.max(1, project.meta.width);
          const bwExport = aw / scaleToProject;
          const bhExport = ah / scaleToProject;
          const radiusExport = Math.max(
            2,
            Math.min(
              Math.max(4, Math.min(40, ann.blurStrength || 22)),
              bwExport / 4,
              bhExport / 4
            )
          );
          const blurPx = Math.max(1, radiusExport * scaleToProject);
          ctx.filter = `blur(${blurPx}px)`;
          ctx.drawImage(canvas, 0, 0);
          ctx.filter = 'none';
          ctx.fillStyle = 'rgba(24, 24, 27, 0.18)';
          ctx.fillRect(ax, ay, aw, ah);
          ctx.restore();
          ctx.save();
          ctx.globalAlpha = annAlpha;
          ctx.strokeStyle = 'rgba(255,255,255,0.25)';
          ctx.setLineDash([4, 4]);
          ctx.lineWidth = 1;
          ctx.strokeRect(ax, ay, aw, ah);
          ctx.restore();
        } else if (ann.kind === 'box') {
          ctx.save();
          ctx.globalAlpha = annAlpha;
          ctx.strokeStyle = color;
          ctx.lineWidth = strokeW;
          ctx.strokeRect(ax, ay, aw, ah);
          ctx.restore();
        } else if (ann.kind === 'spotlight') {
          ctx.save();
          ctx.globalAlpha = annAlpha;
          ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
          if (ay > 0) ctx.fillRect(0, 0, cw, ay);
          if (ay + ah < ch) ctx.fillRect(0, ay + ah, cw, ch - (ay + ah));
          if (ax > 0) ctx.fillRect(0, ay, ax, ah);
          if (ax + aw < cw) ctx.fillRect(ax + aw, ay, cw - (ax + aw), ah);
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(2, strokeW * 0.75);
          ctx.strokeRect(ax, ay, aw, ah);
          ctx.restore();
        } else if (ann.kind === 'highlight') {
          ctx.save();
          ctx.globalAlpha = annAlpha * 0.38;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.roundRect(ax, ay, aw, ah, 4);
          ctx.fill();
          ctx.restore();
        } else {
          // 文字/箭头标注与导出一致以 (x, y) 为中心锚点绘制胶囊；箭头支持入场 350ms 描绘揭示动画
          const label =
            ann.kind === 'arrow'
              ? `➜ ${ann.text || ''}`.trim()
              : ann.text || '标注';
          const fontSize = Math.max(13, Math.round(34 * (cw / Math.max(1, project.meta.width))));
          const drawOnP =
            ann.kind === 'arrow'
              ? Math.max(0, Math.min(1, (playheadMs - ann.startMs) / 350))
              : 1;
          const easeDraw = 1 - Math.pow(1 - drawOnP, 3);
          ctx.save();
          ctx.globalAlpha = annAlpha;
          ctx.font = `600 ${fontSize}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
          const textW = ctx.measureText(label).width;
          const padX = 12;
          const padY = 6;
          const pillW = textW + padX * 2;
          const pillH = fontSize + padY * 2;
          const pillLeft = Math.max(0, Math.min(cw - pillW, annCenterX - pillW / 2));
          const pillTop = Math.max(0, Math.min(ch - pillH, annCenterY - pillH / 2));
          if (ann.kind === 'arrow' && easeDraw < 0.999) {
            ctx.beginPath();
            ctx.rect(pillLeft - 4, pillTop - 4, (pillW + 8) * easeDraw, pillH + 8);
            ctx.clip();
            ctx.translate(-(1 - easeDraw) * 18, 0);
          }
          ctx.fillStyle = 'rgba(9, 9, 11, 0.78)';
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(1.5, strokeW * 0.6);
          ctx.beginPath();
          ctx.roundRect(pillLeft, pillTop, pillW, pillH, 8);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, pillLeft + padX, pillTop + pillH / 2);
          ctx.restore();
        }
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

      // 实时叠加当前播放时刻命中的字幕（与导出的 ASS 样式对齐，支持双语副字幕）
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
        const wrapLines = (raw: string) => {
          const out: string[] = [];
          let buf = '';
          for (const ch of raw) {
            if (ch === '\n') {
              out.push(buf);
              buf = '';
              continue;
            }
            const test = buf + ch;
            if (ctx.measureText(test).width > maxLineW && buf.length > 0) {
              out.push(buf);
              buf = ch;
            } else {
              buf = test;
            }
          }
          if (buf) out.push(buf);
          return out;
        };

        const primaryLines = wrapLines(activeSub.text);
        const secondaryText = activeSub.secondaryText?.trim() || '';
        const secFontSize = Math.max(12, Math.round(fontSize * 0.78));
        let secondaryLines: string[] = [];
        if (secondaryText) {
          ctx.font = `500 ${secFontSize}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
          secondaryLines = wrapLines(secondaryText);
        }

        const lineH = fontSize * 1.32;
        const secLineH = secFontSize * 1.28;
        const totalH = primaryLines.length * lineH + secondaryLines.length * secLineH;
        const bottomMargin = ch > cw ? ch * 0.14 : ch * 0.065;
        let curY = ch - bottomMargin - totalH + lineH / 2;

        const preset = activeSub.stylePreset ?? 'classic';
        const hlColor = activeSub.highlightColor || '#facc15';
        const subProgress = Math.max(
          0,
          Math.min(1, (playheadMs - activeSub.startMs) / Math.max(1, activeSub.endMs - activeSub.startMs))
        );
        const totalChars = Math.max(
          1,
          primaryLines.reduce((sum, l) => sum + l.length, 0)
        );
        let charCursor = 0;

        ctx.font = `700 ${fontSize}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
        primaryLines.forEach((line) => {
          const lw = ctx.measureText(line).width;
          if (preset === 'pill') {
            ctx.fillStyle = `rgba(0, 0, 0, ${Math.max(0.55, activeSub.backgroundOpacity).toFixed(2)})`;
            ctx.beginPath();
            ctx.roundRect(cw / 2 - lw / 2 - 18, curY - lineH / 2, lw + 36, lineH, lineH / 2);
            ctx.fill();
            ctx.fillStyle = activeSub.color || '#ffffff';
            ctx.fillText(line, cw / 2, curY);
          } else if (preset === 'neon') {
            ctx.save();
            ctx.shadowColor = hlColor;
            ctx.shadowBlur = Math.max(8, fontSize * 0.4);
            ctx.lineWidth = Math.max(2, fontSize * 0.08);
            ctx.strokeStyle = hlColor;
            ctx.strokeText(line, cw / 2, curY);
            ctx.fillStyle = activeSub.color || '#ffffff';
            ctx.fillText(line, cw / 2, curY);
            ctx.restore();
          } else if (preset === 'outline') {
            ctx.save();
            ctx.lineWidth = Math.max(3, fontSize * 0.14);
            ctx.strokeStyle = 'rgba(0,0,0,0.9)';
            ctx.lineJoin = 'round';
            ctx.strokeText(line, cw / 2, curY);
            ctx.fillStyle = activeSub.color || '#ffffff';
            ctx.fillText(line, cw / 2, curY);
            ctx.restore();
          } else if (preset === 'karaoke') {
            if (activeSub.backgroundOpacity > 0.01) {
              ctx.fillStyle = `rgba(0, 0, 0, ${activeSub.backgroundOpacity.toFixed(2)})`;
              ctx.beginPath();
              ctx.roundRect(cw / 2 - lw / 2 - 14, curY - lineH / 2 + 1, lw + 28, lineH - 2, 8);
              ctx.fill();
            }
            const activeChars = Math.round(totalChars * subProgress);
            const startX = cw / 2 - lw / 2;
            const prevAlign = ctx.textAlign;
            ctx.textAlign = 'left';
            let x = startX;
            for (const ch of line) {
              const chW = ctx.measureText(ch).width;
              const lit = charCursor < activeChars;
              ctx.lineWidth = Math.max(2, fontSize * 0.09);
              ctx.strokeStyle = 'rgba(0,0,0,0.85)';
              ctx.lineJoin = 'round';
              ctx.strokeText(ch, x, curY);
              ctx.fillStyle = lit ? hlColor : activeSub.color || '#ffffff';
              ctx.fillText(ch, x, curY);
              x += chW;
              charCursor += 1;
            }
            ctx.textAlign = prevAlign;
          } else {
            if (activeSub.backgroundOpacity > 0.01) {
              ctx.fillStyle = `rgba(0, 0, 0, ${activeSub.backgroundOpacity.toFixed(2)})`;
              ctx.beginPath();
              ctx.roundRect(cw / 2 - lw / 2 - 12, curY - lineH / 2 + 1, lw + 24, lineH - 2, 5);
              ctx.fill();
            }
            ctx.fillStyle = activeSub.color || '#ffffff';
            ctx.fillText(line, cw / 2, curY);
          }
          curY += lineH;
        });

        if (secondaryLines.length > 0) {
          curY = curY - lineH / 2 + secLineH / 2;
          ctx.font = `500 ${secFontSize}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
          secondaryLines.forEach((line) => {
            const lw = ctx.measureText(line).width;
            if (activeSub.backgroundOpacity > 0.01) {
              ctx.fillStyle = `rgba(0, 0, 0, ${activeSub.backgroundOpacity.toFixed(2)})`;
              ctx.beginPath();
              ctx.roundRect(cw / 2 - lw / 2 - 10, curY - secLineH / 2 + 1, lw + 20, secLineH - 2, 5);
              ctx.fill();
            }
            ctx.fillStyle = '#e4e4e7';
            ctx.fillText(line, cw / 2, curY);
            curY += secLineH;
          });
        }
        ctx.restore();
      }

      // 顶部章节进度条（知识/课程视频进度可视化）
      if (project.meta.showChapterBar && totalDurationMs > 0) {
        const barH = Math.max(4, Math.round(ch * 0.008));
        ctx.save();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
        ctx.fillRect(0, 0, cw, barH);
        const pct = Math.max(0, Math.min(1, playheadMs / totalDurationMs));
        ctx.fillStyle = '#6366f1';
        ctx.fillRect(0, 0, cw * pct, barH);
        ctx.fillStyle = 'rgba(9, 9, 11, 0.75)';
        for (let i = 1; i < spans.length; i++) {
          const sx = (spans[i].startMs / totalDurationMs) * cw;
          ctx.fillRect(Math.round(sx) - 1, 0, 2, barH);
        }
        ctx.restore();
      }
    };

    renderLatestRef.current = render;
    render();
  }, [
    spans,
    playheadMs,
    isPlaying,
    totalDurationMs,
    project.cover.transition,
    project.meta.width,
    project.meta.height,
    project.meta.name,
    project.meta.showChapterBar,
    project.meta.canvasStyle,
    compareOriginal,
    project.timeline.overlayTrack,
    project.timeline.annotationTrack,
    project.timeline.subtitleTrack,
    assetMap,
  ]);

  // 组件卸载时释放缓存的 video 解码实例与图片缓存
  useEffect(() => {
    return () => {
      videoCacheRef.current.forEach((v) => {
        v.pause();
        v.removeAttribute('src');
        v.load();
      });
      videoCacheRef.current.clear();
      imgCacheRef.current.forEach((img) => {
        img.onload = null;
        img.src = '';
      });
      imgCacheRef.current.clear();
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

  const ratioPresets: { key: AspectRatio; label: string; tip: string; icon: typeof Monitor }[] = [
    { key: '16:9', label: '16:9', tip: bi('16:9 横屏 (1920×1080)', '16:9 Landscape (1920×1080)'), icon: Monitor },
    { key: '4:3', label: '4:3', tip: bi('4:3 传统宽屏 / 课件 (1440×1080)', '4:3 Classic / Slides (1440×1080)'), icon: RectangleHorizontal },
    { key: '3:4', label: '3:4', tip: bi('3:4 小红书 / 竖版图文 (1080×1440)', '3:4 Vertical Post (1080×1440)'), icon: RectangleVertical },
    { key: '9:16', label: '9:16', tip: bi('9:16 竖屏短视频 (1080×1920)', '9:16 Vertical Short (1080×1920)'), icon: Smartphone },
  ];

  const togglePlay = () => {
    if (totalDurationMs <= 0) return;
    if (!isPlaying && playheadMs >= totalDurationMs - 50) {
      setPlayheadMs(0);
    }
    setIsPlaying(!isPlaying);
  };

  return (
    <section className="flex-1 min-w-0 bg-[var(--bg-stage)] flex flex-col">
      {/* 舞台顶部信息条：画幅规格与快捷标注条 */}
      <div className="h-10 shrink-0 px-3.5 bg-[#131315] border-b border-[#252529] flex items-center justify-between gap-2 whitespace-nowrap">
        <div className="flex items-center gap-2 text-[11px] text-zinc-400 shrink-0">
          <span className="px-2 py-0.5 rounded-md bg-[#222226] border border-[#2f2f35] text-zinc-200 font-medium tabular-nums">
            {project.meta.aspectRatio === 'custom' ? bi('自定义', 'Custom') : project.meta.aspectRatio}
          </span>
          <span className="tabular-nums text-zinc-500">
            {metaW} × {metaH} · {project.meta.fps} fps
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* 隐私打码与画面标注紧凑胶囊条 */}
          <div className="flex items-center gap-0.5 bg-[#0e0e10] p-1 rounded-full border border-[#252529] shadow-xs">
            {(
              [
                { kind: 'spotlight', zh: '聚光灯', en: 'Spot', icon: Focus },
                { kind: 'highlight', zh: '荧光笔', en: 'Mark', icon: Highlighter },
                { kind: 'blur', zh: '打码', en: 'Blur', icon: EyeOff },
                { kind: 'box', zh: '红框', en: 'Box', icon: Square },
                { kind: 'arrow', zh: '箭头', en: 'Arrow', icon: ArrowUpRight },
                { kind: 'text', zh: '标签', en: 'Text', icon: Type },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.kind}
                  onClick={() => addAnnotationClip(item.kind)}
                  className="px-2 py-0.5 rounded-full text-[11px] text-zinc-300 hover:text-zinc-100 hover:bg-[#222226] flex items-center gap-1 transition whitespace-nowrap shrink-0"
                  title={bi(`在当前指针位置添加${item.zh}`, `Add ${item.en} at playhead`)}
                >
                  <Icon className="w-3 h-3 text-zinc-400 shrink-0" />
                  <span>{bi(item.zh, item.en)}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 画布舞台区：随主题自适应微光衬底色，清晰承托画面与空工程引导 */}
      <div className="flex-1 min-h-0 flex items-center justify-center p-5 overflow-hidden lf-stage-backdrop">
        {(() => {
          const cs = project.meta.canvasStyle;
          const activeSpan = spans.find(
            (sp) => playheadMs >= sp.startMs && playheadMs < sp.endMs
          );
          const clip3d = activeSpan?.kind === 'main' ? activeSpan.clip?.screen3d : undefined;
          const isBreath = (clip3d ? clip3d.preset : cs?.screen3dPreset) === 'breath';
          const rawTx = Math.max(-12, Math.min(12, clip3d ? clip3d.tiltX : cs?.tiltX ?? 0));
          const rawTy = Math.max(-12, Math.min(12, clip3d ? clip3d.tiltY : cs?.tiltY ?? 0));
          const rawTz = Math.max(-15, Math.min(15, clip3d ? clip3d.tiltZ : cs?.tiltZ ?? 0));
          const depth = Math.max(
            600,
            Math.min(2000, clip3d ? clip3d.perspectiveDepth : cs?.perspectiveDepth ?? 1200)
          );
          const phase = playheadMs / 1000;
          const tx = isBreath ? rawTx + Math.sin(phase * 1.35) * 1.8 : rawTx;
          const ty = isBreath ? rawTy + Math.cos(phase * 1.35) * 1.4 : rawTy;
          const tz = isBreath ? rawTz + Math.sin(phase * 1.35) * 0.5 : rawTz;
          const tiltActive =
            !compareOriginal &&
            (Math.abs(rawTx) > 0.2 || Math.abs(rawTy) > 0.2 || Math.abs(rawTz) > 0.2 || isBreath);
          const easingCss = clip3d?.bezier
            ? `cubic-bezier(${clip3d.bezier[0]}, ${clip3d.bezier[1]}, ${clip3d.bezier[2]}, ${clip3d.bezier[3]})`
            : clip3d?.easing === 'spring'
            ? 'cubic-bezier(0.34, 1.56, 0.64, 1)'
            : clip3d?.easing === 'linear'
            ? 'linear'
            : 'cubic-bezier(0.22, 1, 0.36, 1)';
          const dofStrength = !compareOriginal ? Math.max(0, Math.min(1, cs?.depthOfField ?? 0)) : 0;
          const tiltWithFraming = tiltActive && !!cs && hasCanvasFraming(cs);
          const flatBackdropStyle = tiltWithFraming
            ? cs.backgroundType === 'solid'
              ? cs.backgroundStart || '#0f172a'
              : cs.backgroundType === 'gradient'
              ? `linear-gradient(${(cs.backgroundAngle ?? 135) + 90}deg, ${cs.backgroundStart || '#0f172a'}, ${cs.backgroundEnd || '#1e1b4b'})`
              : cs.backgroundType === 'wallpaper'
              ? `radial-gradient(circle at 20% 25%, rgba(56,189,248,0.42), transparent 58%), radial-gradient(circle at 82% 72%, rgba(192,132,252,0.38), transparent 62%), radial-gradient(circle at 52% 12%, rgba(251,146,60,0.22), transparent 48%), linear-gradient(${(cs.backgroundAngle ?? 135) + 90}deg, ${cs.backgroundStart || '#0f172a'}, ${cs.backgroundEnd || '#1e1b4b'})`
              : '#0b0d11'
            : undefined;
          const zoomScale = canvasZoom === 'fit' ? 1 : canvasZoom === 1 ? 1.25 : 2;
          return (
            <div
              className={`relative rounded-lg overflow-hidden flex items-center justify-center ${
                canvasZoom !== 'fit' ? 'cursor-grab active:cursor-grabbing' : ''
              } ${
                spans.length === 0
                  ? 'bg-[#161618] border border-[#2e2e34] shadow-sm'
                  : 'bg-black shadow-xl shadow-black/25 ring-1 ring-black/15'
              }`}
              onPointerDown={(e) => {
                if (canvasZoom === 'fit') return;
                (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
                panDragRef.current = {
                  sx: e.clientX,
                  sy: e.clientY,
                  ox: canvasPan.x,
                  oy: canvasPan.y,
                };
              }}
              onPointerMove={(e) => {
                if (!panDragRef.current || canvasZoom === 'fit') return;
                const d = panDragRef.current;
                setCanvasPan({
                  x: d.ox + (e.clientX - d.sx),
                  y: d.oy + (e.clientY - d.sy),
                });
              }}
              onPointerUp={() => {
                panDragRef.current = null;
              }}
              style={{
                aspectRatio: `${metaW} / ${metaH}`,
                height: isTallCanvas ? '100%' : undefined,
                width: isTallCanvas ? undefined : '100%',
                maxHeight: '100%',
                maxWidth: '100%',
                background: flatBackdropStyle,
              }}
            >
              <div
                className="relative w-full h-full flex items-center justify-center"
                style={
                  canvasZoom !== 'fit'
                    ? {
                        transform: `translate(${canvasPan.x}px, ${canvasPan.y}px) scale(${zoomScale})`,
                        transformOrigin: 'center center',
                      }
                    : undefined
                }
              >
              {tiltWithFraming && cs.backgroundType === 'wallpaper' && cs.wallpaperPath && (
                <img
                  src={toMediaUrl(cs.wallpaperPath)}
                  alt=""
                  className="pointer-events-none absolute inset-0 w-full h-full object-cover scale-110 blur-xl"
                />
              )}
              <canvas
                ref={canvasRef}
                width={previewW}
                height={previewH}
                className="relative z-10 w-full h-full block"
                style={
                  tiltActive
                    ? {
                        transform: `perspective(${depth}px) rotateY(${tx.toFixed(2)}deg) rotateX(${(-ty).toFixed(2)}deg) rotateZ(${tz.toFixed(2)}deg) scale(0.93)`,
                        transition: `transform 260ms ${easingCss}`,
                      }
                    : { transition: `transform 220ms ${easingCss}` }
                }
              />

              {/* 模拟景深（边缘柔和虚化，中心保持锐利） */}
              {dofStrength > 0.02 && spans.length > 0 && (
                <div
                  className="pointer-events-none absolute inset-0 z-20"
                  style={{
                    backdropFilter: `blur(${(1.5 + dofStrength * 8).toFixed(1)}px)`,
                    WebkitBackdropFilter: `blur(${(1.5 + dofStrength * 8).toFixed(1)}px)`,
                    maskImage:
                      'radial-gradient(ellipse 62% 62% at 50% 50%, transparent 48%, rgba(0,0,0,0.92) 100%)',
                    WebkitMaskImage:
                      'radial-gradient(ellipse 62% 62% at 50% 50%, transparent 48%, rgba(0,0,0,0.92) 100%)',
                  }}
                />
              )}

              {/* 构图九宫格 / 平台安全框参考线 */}
              {safeGuide !== 'off' && (
                <div className="pointer-events-none absolute inset-0 z-30">
                  {safeGuide === 'grid' && (
                    <div className="w-full h-full grid grid-cols-3 grid-rows-3">
                      {Array.from({ length: 9 }).map((_, idx) => (
                        <div key={idx} className="border border-white/25" />
                      ))}
                    </div>
                  )}
                  {safeGuide === 'bilibili' && (
                    <>
                      <div className="absolute inset-x-0 top-0 h-[8%] bg-rose-500/18 border-b border-dashed border-rose-300/70 flex items-center justify-center text-[10px] text-rose-100">
                        {bi('顶栏/弹幕区', 'Top / Danmaku')}
                      </div>
                      <div className="absolute inset-x-0 bottom-0 h-[12%] bg-rose-500/18 border-t border-dashed border-rose-300/70 flex items-center justify-center text-[10px] text-rose-100">
                        {bi('B站进度条遮挡区', 'Bilibili Control Bar')}
                      </div>
                    </>
                  )}
                  {safeGuide === 'douyin' && (
                    <>
                      <div className="absolute inset-x-0 top-0 h-[11%] bg-amber-500/18 border-b border-dashed border-amber-300/70" />
                      <div className="absolute right-0 top-[28%] bottom-[16%] w-[18%] bg-amber-500/20 border-l border-dashed border-amber-300/70 flex items-center justify-center text-[9px] text-amber-100">
                        {bi('右侧图标', 'Icons')}
                      </div>
                      <div className="absolute inset-x-0 bottom-0 h-[18%] bg-amber-500/20 border-t border-dashed border-amber-300/70 flex items-center justify-center text-[10px] text-amber-100">
                        {bi('抖音标题与底栏安全区', 'Douyin Caption Area')}
                      </div>
                    </>
                  )}
                  {safeGuide === 'youtube' && (
                    <>
                      <div className="absolute inset-[5%] border border-dashed border-sky-300/70 rounded" />
                      <div className="absolute inset-x-0 bottom-0 h-[10%] bg-sky-500/15 border-t border-dashed border-sky-300/70 flex items-center justify-center text-[10px] text-sky-100">
                        {bi('YouTube 进度条与字幕安全区', 'YouTube Controls / CC')}
                      </div>
                    </>
                  )}
                </div>
              )}

          {compareOriginal && (
            <div className="pointer-events-none absolute top-2 left-2 px-2 py-0.5 rounded bg-amber-500/90 text-[#09090b] text-[10px] font-semibold shadow z-30">
              {bi('原画对比中', 'Original')}
            </div>
          )}

          {/* WYSIWYG 画布直接拖拽与缩放交互层 */}
          {spans.length > 0 && <CanvasOverlayHandles />}

          {/* 隐私安全的组合快捷键提示 HUD（仅在片段记录了 keyHints 时显示） */}
          {(() => {
            const active = spans.find(
              (sp) => playheadMs >= sp.startMs && playheadMs < sp.endMs
            );
            if (!active || active.kind !== 'main' || !active.clip?.keyHints?.length) return null;
            return (
              <KeyHintHud
                hints={active.clip.keyHints}
                localTimeMs={playheadMs - active.startMs + (active.clip.trimInMs ?? 0)}
              />
            );
          })()}

          {/* 空工程引导层（精简克制，画幅比例统一由底部播控条与右侧面板控制） */}
          {spans.length === 0 && (
            <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-[#161618]">
              <div className="w-11 h-11 rounded-xl bg-[#1f1f23] border border-[#2e2e34] flex items-center justify-center mb-3">
                <Monitor className="w-5 h-5 text-zinc-300 stroke-[1.5]" />
              </div>
              <h2 className="text-[14px] font-semibold text-zinc-100 tracking-tight">
                {bi('导入素材或开始录制以创建画面', 'Import media or start recording')}
              </h2>
              <p className="text-[12px] text-zinc-400 mt-1.5 max-w-[320px] leading-relaxed">
                {bi(
                  '从左侧导入 PPT、图片、视频、HTML 动效或配音，或点击右上角「录制」采集屏幕与人像',
                  'Import slides, video, HTML cards & audio on the left, or click Record above.'
                )}
              </p>
            </div>
          )}
              </div>
            </div>
          );
        })()}
      </div>

      {/* 底部播控条 */}
      <div className="h-10 shrink-0 bg-[#131315] border-t border-[#252529] px-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums min-w-[125px]">
          <span className="text-zinc-100">{formatTimecode(playheadMs)}</span>
          <span className="text-zinc-600">/</span>
          <span className="text-zinc-500">{formatTimecode(totalDurationMs)}</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setPlayheadMs(0)}
            className="p-1.5 rounded text-zinc-400 hover:text-white hover:bg-[#222226] transition"
            title={bi('回到开头 (Home)', 'Go to Start (Home)')}
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={togglePlay}
            className="w-7 h-7 rounded-full lf-cta-btn flex items-center justify-center transition active:scale-95"
            title={bi('播放 / 暂停 (空格键)', 'Play / Pause (Space)')}
          >
            {isPlaying ? (
              <Pause className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
            )}
          </button>
          <button
            onClick={() => setPlayheadMs(totalDurationMs)}
            className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-[#222226] transition"
            title={bi('跳到结尾', 'Go to End')}
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => {
              const order: Array<typeof safeGuide> = ['off', 'grid', 'bilibili', 'douyin', 'youtube'];
              setSafeGuide(order[(order.indexOf(safeGuide) + 1) % order.length]);
            }}
            className={`ml-1 px-2 py-1 rounded-md text-[10px] flex items-center gap-1 border transition whitespace-nowrap shrink-0 ${
              safeGuide !== 'off'
                ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                : 'border-transparent text-zinc-400 hover:text-zinc-100 hover:bg-[#222226]'
            }`}
            title={bi('切换九宫格与 B站/抖音/YouTube 安全框参考线', 'Toggle grid & platform safe zone guides')}
          >
            <Grid3X3 className="w-3 h-3 shrink-0" />
            <span className="hidden md:inline">
              {safeGuide === 'off'
                ? bi('参考线', 'Guides')
                : safeGuide === 'grid'
                ? bi('九宫格', 'Grid')
                : safeGuide === 'bilibili'
                ? 'B站'
                : safeGuide === 'douyin'
                ? bi('抖音', 'Douyin')
                : 'YT'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              const next: 'fit' | 1 | 2 = canvasZoom === 'fit' ? 1 : canvasZoom === 1 ? 2 : 'fit';
              setCanvasZoom(next);
              if (next === 'fit') setCanvasPan({ x: 0, y: 0 });
            }}
            className={`px-2 py-1 rounded-md text-[10px] border transition tabular-nums whitespace-nowrap shrink-0 ${
              canvasZoom !== 'fit'
                ? 'bg-indigo-500/20 border-indigo-400/50 text-indigo-200'
                : 'border-transparent text-zinc-400 hover:text-zinc-100 hover:bg-[#222226]'
            }`}
            title={bi('切换画布缩放（适配 / 100% / 200%，放大后可拖拽平移）', 'Toggle canvas zoom (Fit / 100% / 200%)')}
          >
            {canvasZoom === 'fit' ? bi('适配', 'Fit') : `${canvasZoom * 100}%`}
          </button>
        </div>

        <div className="flex items-center gap-0.5 bg-[#0e0e10] p-0.5 rounded-lg border border-[#252529] shrink-0">
          {ratioPresets.map((p) => {
            const Icon = p.icon;
            const active = project.meta.aspectRatio === p.key;
            return (
              <button
                key={p.key}
                onClick={() => setAspectRatioPreset(p.key)}
                className={`px-2 py-0.5 rounded-md text-[10px] flex items-center gap-1 transition whitespace-nowrap ${
                  active
                    ? 'bg-[#26262b] text-zinc-100 font-medium'
                    : 'text-zinc-500 hover:text-zinc-200'
                }`}
                title={p.tip}
              >
                <Icon className="w-3 h-3 shrink-0" />
                <span>{p.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
