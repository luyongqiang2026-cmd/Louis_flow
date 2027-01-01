/**
 * 轻量预览画布帧捕获注册器（供时间轴「定格帧」功能无耦合抓取当前 Canvas 画面）
 */

let captureFn: (() => string | null) | null = null;

export function registerPreviewCapture(fn: (() => string | null) | null): void {
  captureFn = fn;
}

export function capturePreviewFrameDataUrl(): string | null {
  try {
    return captureFn ? captureFn() : null;
  } catch {
    return null;
  }
}
