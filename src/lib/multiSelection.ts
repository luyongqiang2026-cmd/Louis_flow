/**
 * 跨轨道多选与矩形框选辅助工具
 * 支持主轨（视频/PPT）、覆盖轨、标注轨、人声轨、BGM 轨、字幕轨同时框选与批量删除。
 */

export type MultiTrackKind =
  | 'main'
  | 'overlay'
  | 'annotation'
  | 'voice'
  | 'bgm'
  | 'subtitle';

export interface MultiSelection {
  main: string[];
  overlay: string[];
  annotation: string[];
  voice: string[];
  bgm: string[];
  subtitle: string[];
}

export const EMPTY_MULTI_SELECTION: MultiSelection = {
  main: [],
  overlay: [],
  annotation: [],
  voice: [],
  bgm: [],
  subtitle: [],
};

export interface RectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ClipHitTarget {
  kind: MultiTrackKind;
  id: string;
  rect: RectBox;
}

/** 创建全新的空多选集合 */
export function createEmptyMultiSelection(): MultiSelection {
  return {
    main: [],
    overlay: [],
    annotation: [],
    voice: [],
    bgm: [],
    subtitle: [],
  };
}

/** 计算跨轨道多选总片段数 */
export function countMultiSelection(sel: MultiSelection | undefined | null): number {
  if (!sel) return 0;
  return (
    sel.main.length +
    sel.overlay.length +
    sel.annotation.length +
    sel.voice.length +
    sel.bgm.length +
    sel.subtitle.length
  );
}

/** 判断某个片段是否处于多选集合中 */
export function isInMultiSelection(
  sel: MultiSelection | undefined | null,
  kind: MultiTrackKind,
  id: string
): boolean {
  if (!sel) return false;
  return sel[kind].includes(id);
}

/** 矩形相交判定（任意重叠面积 > 0 即命中） */
export function rectsIntersect(a: RectBox, b: RectBox): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** 合并两个多选集合并去重 */
export function mergeMultiSelections(a: MultiSelection, b: MultiSelection): MultiSelection {
  const uniq = (x: string[], y: string[]) => Array.from(new Set([...x, ...y]));
  return {
    main: uniq(a.main, b.main),
    overlay: uniq(a.overlay, b.overlay),
    annotation: uniq(a.annotation, b.annotation),
    voice: uniq(a.voice, b.voice),
    bgm: uniq(a.bgm, b.bgm),
    subtitle: uniq(a.subtitle, b.subtitle),
  };
}

/** 根据框选矩形计算命中的全轨道片段集合（支持 additive 追加并集） */
export function computeMarqueeSelection(
  box: RectBox,
  targets: ClipHitTarget[],
  base?: MultiSelection | null
): MultiSelection {
  const hit = createEmptyMultiSelection();
  for (const t of targets) {
    if (rectsIntersect(box, t.rect) && !hit[t.kind].includes(t.id)) {
      hit[t.kind].push(t.id);
    }
  }
  return base ? mergeMultiSelections(base, hit) : hit;
}

/** 从客户端起止坐标构造规范化矩形 */
export function normalizeRect(x1: number, y1: number, x2: number, y2: number): RectBox {
  return {
    left: Math.min(x1, x2),
    top: Math.min(y1, y2),
    right: Math.max(x1, x2),
    bottom: Math.max(y1, y2),
  };
}
