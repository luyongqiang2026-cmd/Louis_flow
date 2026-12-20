/**
 * 轻量级实时人脸居中跟拍引擎（100% 离线、零外部模型依赖）
 * 优先探测 WebView2 原生 FaceDetector API；若未启用，则自动降级为
 * 低分辨率 YCbCr 肤色聚类 + 上半区面部优先质心算法（单次耗时 < 0.5ms），
 * 配合死区过滤、三分法头部留白与帧率无关指数平滑（EMA），实现云台级防抖跟拍。
 *
 * @author luyongqiang
 * @date 2026-12-20
 */

export type CameraCropRatio = 'source' | '1:1' | '3:4' | '9:16' | '16:9';

export interface FaceRectNorm {
  /** 人脸中心归一化 X (0 ~ 1) */
  cx: number;
  /** 人脸中心归一化 Y (0 ~ 1) */
  cy: number;
  /** 人脸归一化宽度 */
  w: number;
  /** 人脸归一化高度 */
  h: number;
  /** 检测引擎来源 */
  engine: 'native' | 'skin-cluster';
}

export interface CropWindow {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  faceDetected: boolean;
  faceNorm: FaceRectNorm | null;
}

interface NativeFaceDetectorLike {
  detect(source: CanvasImageSource): Promise<
    Array<{
      boundingBox: { x: number; y: number; width: number; height: number };
    }>
  >;
}

/** 计算不同目标画幅对应的宽高比 */
export function getCropAspectValue(ratio: CameraCropRatio, srcW: number, srcH: number): number {
  switch (ratio) {
    case '1:1':
      return 1;
    case '3:4':
      return 3 / 4;
    case '9:16':
      return 9 / 16;
    case '16:9':
      return 16 / 9;
    case 'source':
    default:
      return srcW / Math.max(1, srcH);
  }
}

/**
 * 实时人脸跟拍器
 * 维护检测节流状态与平滑云台坐标，供录制弹窗的 requestAnimationFrame 循环逐帧调用。
 */
export class LightweightFaceTracker {
  private nativeDetector: NativeFaceDetectorLike | null = null;
  private nativeFailed = false;
  private detectBusy = false;
  private lastDetectMs = 0;
  private readonly detectIntervalMs = 160;

  // 离屏微缩画布（96x54），用于毫秒级 YCbCr 肤色聚类检测
  private probeCanvas: HTMLCanvasElement;
  private probeCtx: CanvasRenderingContext2D | null;

  // 当前检测与平滑状态（归一化 0~1）
  private latestFace: FaceRectNorm | null = null;
  private lastFaceSeenMs = 0;
  private targetX = 0.5;
  private targetY = 0.44;
  private smoothX = 0.5;
  private smoothY = 0.44;
  private lastFrameMs = 0;

  constructor() {
    this.probeCanvas = document.createElement('canvas');
    this.probeCanvas.width = 96;
    this.probeCanvas.height = 54;
    this.probeCtx = this.probeCanvas.getContext('2d', { willReadFrequently: true });

    // 尝试初始化 Chromium/WebView2 原生 FaceDetector（若可用）
    const win = window as unknown as {
      FaceDetector?: new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => NativeFaceDetectorLike;
    };
    if (typeof win.FaceDetector === 'function') {
      try {
        this.nativeDetector = new win.FaceDetector({ fastMode: true, maxDetectedFaces: 2 });
      } catch {
        this.nativeDetector = null;
      }
    }
  }

  /** 重置平滑中心（切换摄像头或重新开始录制时调用） */
  reset(): void {
    this.latestFace = null;
    this.lastFaceSeenMs = 0;
    this.targetX = 0.5;
    this.targetY = 0.44;
    this.smoothX = 0.5;
    this.smoothY = 0.44;
    this.lastFrameMs = 0;
  }

  /** 返回当前激活的检测引擎标签 */
  getEngineLabel(): string {
    return this.nativeDetector && !this.nativeFailed
      ? 'WebView2 原生人脸检测'
      : '离线轻量视觉跟拍';
  }

  /**
   * 推进一帧并返回当前应该从源视频裁切的像素窗口
   *
   * @param video 摄像头视频元素
   * @param ratio 目标裁切比例
   * @param enabled 是否开启自动人脸居中
   * @param zoom 额外缩放系数（1.0 ~ 1.35，开启横屏跟拍时建议 1.15 留出追踪余量）
   */
  computeCrop(
    video: HTMLVideoElement,
    ratio: CameraCropRatio,
    enabled: boolean,
    zoom = 1.12
  ): CropWindow {
    const srcW = Math.max(2, video.videoWidth || 1280);
    const srcH = Math.max(2, video.videoHeight || 720);
    const now = performance.now();
    const dt =
      this.lastFrameMs > 0 ? Math.min(0.1, Math.max(0.001, (now - this.lastFrameMs) / 1000)) : 1 / 30;
    this.lastFrameMs = now;

    // 1. 计算目标裁切窗口的宽高（像素）
    const targetAspect = getCropAspectValue(ratio, srcW, srcH);
    const srcAspect = srcW / srcH;

    let baseW: number;
    let baseH: number;
    if (srcAspect > targetAspect) {
      // 源画面更宽（如 16:9 切 1:1 / 3:4 / 9:16）：高满幅，左右留出充裕追踪空间
      baseH = srcH;
      baseW = baseH * targetAspect;
    } else {
      baseW = srcW;
      baseH = baseW / targetAspect;
    }

    // 仅当开启跟拍且源画面与目标比例接近时，适度微放大以留出左右追踪余量
    const effectiveZoom = enabled
      ? Math.abs(srcAspect - targetAspect) < 0.15
        ? Math.max(1.08, Math.min(1.35, zoom))
        : Math.max(1.0, Math.min(1.25, zoom))
      : 1.0;

    const sw = Math.max(32, Math.min(srcW, baseW / effectiveZoom));
    const sh = Math.max(32, Math.min(srcH, baseH / effectiveZoom));

    if (!enabled) {
      return {
        sx: (srcW - sw) / 2,
        sy: (srcH - sh) / 2,
        sw,
        sh,
        faceDetected: false,
        faceNorm: null,
      };
    }

    // 2. 节流触发人脸位置检测（每 ~160ms 一次）
    if (now - this.lastDetectMs >= this.detectIntervalMs && !this.detectBusy && video.readyState >= 2) {
      this.lastDetectMs = now;
      this.triggerDetection(video, srcW, srcH, now);
    }

    // 3. 死区过滤 + 丢失 1.5s 后缓慢回中
    const faceActive = this.latestFace !== null && now - this.lastFaceSeenMs < 1500;
    let speed = 4.5;

    if (faceActive && this.latestFace) {
      // 垂直方向按三分法留出头部空间（人脸中心落在裁切框上方约 42% 处）
      const desiredX = this.latestFace.cx;
      const desiredY = this.latestFace.cy + (0.08 * sh) / srcH;

      // 死区：偏差小于裁切宽度的 4% 时不抖动
      const deadzoneX = (sw / srcW) * 0.04;
      const deadzoneY = (sh / srcH) * 0.05;
      if (Math.abs(desiredX - this.targetX) > deadzoneX) {
        this.targetX = desiredX;
      }
      if (Math.abs(desiredY - this.targetY) > deadzoneY) {
        this.targetY = desiredY;
      }
    } else if (now - this.lastFaceSeenMs >= 1500) {
      // 超过 1.5s 未检测到人脸（如低头看稿/短暂离开），缓慢回正
      this.targetX = 0.5;
      this.targetY = 0.45;
      speed = 1.6;
    }

    // 4. 帧率无关指数平滑（EMA）
    const alpha = 1 - Math.exp(-dt * speed);
    this.smoothX += (this.targetX - this.smoothX) * alpha;
    this.smoothY += (this.targetY - this.smoothY) * alpha;

    // 5. 换算为像素坐标并严格钳制在源视频边界内（绝不出黑边）
    const maxSx = Math.max(0, srcW - sw);
    const maxSy = Math.max(0, srcH - sh);
    const sx = Math.max(0, Math.min(maxSx, this.smoothX * srcW - sw / 2));
    const sy = Math.max(0, Math.min(maxSy, this.smoothY * srcH - sh / 2));

    return {
      sx,
      sy,
      sw,
      sh,
      faceDetected: faceActive,
      faceNorm: faceActive ? this.latestFace : null,
    };
  }

  private triggerDetection(video: HTMLVideoElement, srcW: number, srcH: number, now: number): void {
    if (this.nativeDetector && !this.nativeFailed) {
      this.detectBusy = true;
      this.nativeDetector
        .detect(video)
        .then((faces) => {
          if (faces && faces.length > 0) {
            // 取面积最大的人脸（主讲人）
            let best = faces[0].boundingBox;
            for (let i = 1; i < faces.length; i++) {
              const b = faces[i].boundingBox;
              if (b.width * b.height > best.width * best.height) best = b;
            }
            this.latestFace = {
              cx: (best.x + best.width / 2) / srcW,
              cy: (best.y + best.height / 2) / srcH,
              w: best.width / srcW,
              h: best.height / srcH,
              engine: 'native',
            };
            this.lastFaceSeenMs = performance.now();
          }
        })
        .catch(() => {
          this.nativeFailed = true;
          this.detectBySkinCluster(video, now);
        })
        .finally(() => {
          this.detectBusy = false;
        });
      return;
    }

    this.detectBySkinCluster(video, now);
  }

  /**
   * 离线 YCbCr 肤色聚类面部质心定位
   * 在 96x54 微缩帧上扫描 16x9 网格，结合上半区面部位置先验锁定主讲人脸部区域。
   */
  private detectBySkinCluster(video: HTMLVideoElement, now: number): void {
    const ctx = this.probeCtx;
    if (!ctx) return;
    const pw = this.probeCanvas.width;
    const ph = this.probeCanvas.height;

    try {
      ctx.drawImage(video, 0, 0, pw, ph);
    } catch {
      return;
    }

    const img = ctx.getImageData(0, 0, pw, ph).data;
    const cols = 16;
    const rows = 9;
    const cellW = pw / cols;
    const cellH = ph / rows;
    const grid = new Float32Array(cols * rows);

    for (let y = 0; y < ph; y++) {
      const gy = Math.min(rows - 1, Math.floor(y / cellH));
      for (let x = 0; x < pw; x++) {
        const idx = (y * pw + x) * 4;
        const r = img[idx];
        const g = img[idx + 1];
        const b = img[idx + 2];

        // ITU-R BT.601 YCbCr 肤色色度判定
        const yVal = 0.299 * r + 0.587 * g + 0.114 * b;
        const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
        const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

        if (
          yVal > 52 &&
          yVal < 242 &&
          cb >= 77 &&
          cb <= 127 &&
          cr >= 133 &&
          cr <= 173 &&
          r > g &&
          r > b
        ) {
          const gx = Math.min(cols - 1, Math.floor(x / cellW));
          grid[gy * cols + gx] += 1;
        }
      }
    }

    const cellPixels = cellW * cellH;
    // 用 3x3 滑动窗口找到肤色最集中的面部区域，并对画幅中上部（人像头部常见区域）加轻微先验权重
    let bestScore = 0;
    let bestGx = -1;
    let bestGy = -1;

    for (let gy = 1; gy < rows - 1; gy++) {
      // 上半区优先权重（0.15 ~ 0.65 高度处权重最高，降低手部/桌面干扰）
      const normY = (gy + 0.5) / rows;
      const verticalPrior = normY <= 0.68 ? 1.15 - Math.abs(normY - 0.38) * 0.5 : 0.65;
      for (let gx = 1; gx < cols - 1; gx++) {
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            sum += grid[(gy + dy) * cols + (gx + dx)];
          }
        }
        const density = sum / (9 * cellPixels);
        const score = density * verticalPrior;
        if (score > bestScore) {
          bestScore = score;
          bestGx = gx;
          bestGy = gy;
        }
      }
    }

    // 肤色密度阈值：至少占 3x3 窗口约 16% 才认为检测到有效人脸
    if (bestScore < 0.16 || bestGx < 0 || bestGy < 0) {
      return;
    }

    // 在峰值 3x3 邻域内计算加权精确质心
    let wSum = 0;
    let xSum = 0;
    let ySum = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cxCell = bestGx + dx;
        const cyCell = bestGy + dy;
        const w = grid[cyCell * cols + cxCell];
        if (w > 0) {
          wSum += w;
          xSum += ((cxCell + 0.5) / cols) * w;
          ySum += ((cyCell + 0.5) / rows) * w;
        }
      }
    }

    if (wSum > 0) {
      this.latestFace = {
        cx: Math.max(0.08, Math.min(0.92, xSum / wSum)),
        cy: Math.max(0.1, Math.min(0.85, ySum / wSum)),
        w: 3 / cols,
        h: 3 / rows,
        engine: 'skin-cluster',
      };
      this.lastFaceSeenMs = now;
    }
  }
}
