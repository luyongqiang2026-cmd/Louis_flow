import { describe, expect, it } from 'vitest';

import {
  DEFAULT_RECORD_CANVAS_STYLE,
  computeCanvasFrameRect,
  getSpeakerCircleOverlaySpec,
  hasCanvasFraming,
} from './canvasPresets';

describe('画布包装与讲师圆形画中画默认参数', () => {
  it('录屏默认包装预设启用背景留白圆角、高亮光标与点击波纹', () => {
    expect(hasCanvasFraming(DEFAULT_RECORD_CANVAS_STYLE)).toBe(true);
    expect(DEFAULT_RECORD_CANVAS_STYLE.backgroundType).toBe('gradient');
    expect(DEFAULT_RECORD_CANVAS_STYLE.padding).toBeGreaterThan(0);
    expect(DEFAULT_RECORD_CANVAS_STYLE.cornerRadius).toBeGreaterThan(0);
    expect(DEFAULT_RECORD_CANVAS_STYLE.cursorStyle).toBe('highlight');
    expect(DEFAULT_RECORD_CANVAS_STYLE.cursorSize).toBeGreaterThan(1);
    expect(DEFAULT_RECORD_CANVAS_STYLE.clickRipple).toBe(true);
  });

  it('讲师圆形预设落在画布内框右下角内侧，不压住外框或越出画布', () => {
    for (const frameStyle of ['none', 'macos', 'browser'] as const) {
      const cs = { ...DEFAULT_RECORD_CANVAS_STYLE, frameStyle };
      const spec = getSpeakerCircleOverlaySpec(1920, 1080, cs);
      const rect = computeCanvasFrameRect(1920, 1080, cs);
      const radiusPx = (1920 * spec.scale) / 2;
      const left = spec.x * 1920 - radiusPx;
      const right = spec.x * 1920 + radiusPx;
      const top = spec.y * 1080 - radiusPx;
      const bottom = spec.y * 1080 + radiusPx;

      expect(spec.scale).toBeGreaterThan(0.1);
      expect(left).toBeGreaterThan(rect.innerX);
      expect(right).toBeLessThan(rect.innerX + rect.innerW);
      expect(top).toBeGreaterThan(rect.innerY);
      expect(bottom).toBeLessThan(rect.innerY + rect.innerH);
      expect(spec.borderWidth).toBeGreaterThanOrEqual(2);
    }
  });
});
