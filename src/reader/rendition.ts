// EPUB 3.3 の rendition のプロパティ。パッケージと各スパインの項目が本の組み方について
// 言うことと、それが実際に出す画面にとって何を意味するか。
//
// ここの判断はすべて純粋で、宣言されたプロパティと入れ物の大きさを読んで問いに答える。
// 端末の向きのための `window.innerWidth`・`innerHeight` のほかは、DOM に触らない。

import type { RenditionLayout, RenditionSpread, SpineItem } from "../types/epub";
import type { PageDirection, PageSide, SpreadRange, ViewportSize } from "./types";

/** 章もパッケージもビューポートを宣言していないときだけ使う */
export const DEFAULT_VIEWPORT: ViewportSize = { width: 1024, height: 768 };

/** スパインの項目が宣言する見開きの側 (宣言していれば) */
export const getPageSpread = (properties: string[]): PageSide => {
  if (properties.includes("page-spread-left") || properties.includes("rendition:page-spread-left")) return "left";
  if (properties.includes("page-spread-right") || properties.includes("rendition:page-spread-right")) return "right";
  if (properties.includes("page-spread-center") || properties.includes("rendition:page-spread-center")) return "center";
  return null;
};

/** スパインの項目自身のレイアウトの指定 (あれば) */
export const getChapterLayout = (properties: string[]): RenditionLayout | null => {
  if (properties.includes("rendition:layout-pre-paginated")) return "PrePaginated";
  if (properties.includes("rendition:layout-reflowable")) return "Reflowable";
  return null;
};

/** 項目自身の指定があればそちらがパッケージの既定に勝つ。 */
export const isPrePaginated = (item: SpineItem | undefined, layout: RenditionLayout): boolean =>
  (item ? getChapterLayout(item.properties) ?? layout : layout) === "PrePaginated";

/** 本が側や中央を指定していれば、その本の組み方を優先する。 */
export const canShiftFixedSpread = (spine: SpineItem[], layout: RenditionLayout): boolean => {
  const isFixed = (item: SpineItem | undefined) => item !== undefined && isPrePaginated(item, layout);
  return !spine.some((item) => isFixed(item) && getPageSpread(item.properties) !== null) &&
    spine.some((item, i) => isFixed(item) && isFixed(spine[i + 1]));
};

/**
 * 表示 (窓に収める・幅に合わせる) を選べる本。すべての項目が固定レイアウトのときだけ (コミック・
 * 固定レイアウトの EPUB)。文章の章が混ざる本は、章ごとに表示が変わってしまうので選べない。
 */
export const canChooseFixedView = (spine: SpineItem[], layout: RenditionLayout): boolean =>
  spine.length > 0 && spine.every((item) => isPrePaginated(item, layout));

const isLandscapeOrientation = (): boolean => window.innerWidth > window.innerHeight;

/**
 * 2 ページを並べて出すべきか。本が求めること (`rendition:spread`)、利用者が選んだこと、
 * 入れ物の幅から決める。
 */
export const shouldShowSpread = (
  spread: RenditionSpread,
  userSpreadMode: "none" | "auto",
  containerWidth: number
): boolean => {
  // 利用者の指定: 見開きをはっきりオフにしていれば、それに従う
  if (userSpreadMode === "none") return false;

  // EPUB の rendition:spread の仕様
  switch (spread) {
    case "None":
      return false;
    case "Both":
      return containerWidth > 600; // 入れ物が十分広ければいつも見開き
    case "Landscape":
      return isLandscapeOrientation() && containerWidth > 900;
    case "Portrait":
      return !isLandscapeOrientation() && containerWidth > 600;
    case "Auto":
    default:
      // 自動: 十分な幅のある横向きのときだけ見開き
      return isLandscapeOrientation() && containerWidth > 900;
  }
};

// <meta name="viewport" content="width=W, height=H">。属性の順はどちらでもよい
const VIEWPORT_META_PATTERNS = [
  /<meta\s+[^>]*name\s*=\s*["']viewport["'][^>]*content\s*=\s*["']([^"']+)["']/i,
  /<meta\s+[^>]*content\s*=\s*["']([^"']+)["'][^>]*name\s*=\s*["']viewport["']/i,
];

/**
 * 固定レイアウトの文書は自分のページの大きさを宣言する。ページごとに違うことがある (表紙と
 * 本文のページなど) ので、各章の中身から読む。
 */
export const parseViewportMeta = (content: string): ViewportSize | null => {
  for (const pattern of VIEWPORT_META_PATTERNS) {
    const match = content.match(pattern);
    if (!match) continue;
    let width = 0;
    let height = 0;
    for (const part of match[1].split(/[,;]/)) {
      const [key, value] = part.split("=").map((s) => s.trim());
      if (key === "width") width = parseInt(value, 10);
      else if (key === "height") height = parseInt(value, 10);
    }
    if (width > 0 && height > 0) return { width, height };
  }
  return null;
};

/** ビューポートを、縦横比を保って箱に収める */
export const fitViewport = (viewport: ViewportSize, maxWidth: number, maxHeight: number) => {
  const scale = Math.min(maxWidth / viewport.width, maxHeight / viewport.height);
  return { width: viewport.width * scale, height: viewport.height * scale, scale };
};

const exactPhysicalPixelStep = (dpr: number): number | null => {
  if (!Number.isFinite(dpr) || dpr <= 0) return 1;
  for (let step = 1; step <= 8; step++) {
    if (Math.abs(step * dpr - Math.round(step * dpr)) < 1e-4) return step;
  }
  return null;
};

/**
 * `dpr` (`window.devicePixelRatio`) のもとで、CSS ピクセルとしても物理ピクセルとしても
 * 整数になる最小の CSS ピクセル刻み。100%・200%・300% は 1px、150%・250% は 2px、
 * 125%・175%・225% は 4px。見開きの境目やページの端が物理ピクセルの途中に落ちて、
 * 隣り合う 2 つの iframe の間に背景の線が出るのを防ぐ。
 */
export const physicalPixelStep = (dpr: number = 1): number => exactPhysicalPixelStep(dpr) ?? 1;

/**
 * 見開きの中央の継ぎ目 X 座標 (= 左セルの幅)。一般的な倍率 (100%・125%・150%・175%・
 * 200% 等) は CSS ピクセルでも物理ピクセルでも整数になる `physicalPixelStep(dpr)` の倍数に
 * 切り下げ、110% などの端数倍率では物理ピクセル座標へ丸めてから CSS 座標に戻す。
 */
export const spreadHalfWidth = (containerWidth: number, dpr: number = 1): number => {
  if (!Number.isFinite(dpr) || dpr <= 0) return Math.max(1, Math.floor(containerWidth / 2));
  const step = exactPhysicalPixelStep(dpr);
  if (step !== null) {
    const half = Math.max(1, Math.floor(containerWidth / 2));
    return half >= step ? Math.floor(half / step) * step : half;
  }
  const physHalf = Math.max(1, Math.floor((containerWidth / 2) * dpr));
  return physHalf / dpr;
};

/**
 * `target / source` を CSS の `transform: scale(...)` (内部で 32-bit float に丸められる) に
 * 渡したとき、`source * float32(scale) < target` で 1px 未満の隙間が開かない最小の倍率。
 */
export const ceilFloat32Scale = (target: number, source: number): number => {
  if (source <= 0 || !Number.isFinite(target) || !Number.isFinite(source)) return 1;
  const exact = target / source;
  const rounded = Math.fround(exact);
  if (!Number.isFinite(rounded) || rounded <= 0 || rounded * source >= target) return exact;
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setFloat32(0, rounded);
  view.setUint32(0, view.getUint32(0) + 1);
  return view.getFloat32(0);
};

/**
 * 固定レイアウトのページを、画面のピクセルにぴったり合う大きさで箱に収める (`fitViewport` の整数版)。
 *
 * 幅が小数のままだと、ページの iframe は 1 ピクセルに丸められるのに、中の body は小数の幅で
 * 縮小される。body の最後の 1 列が部分的にしか塗られず、後ろのテーマの背景が透ける
 * (端の暗い漫画の見開きの真ん中に、明るい縦線が出た)。そこで幅は切り捨てた整数にして、縮小率を
 * 「幅 ÷ ビューポートの幅」で決め直す。body の幅が整数になり、ページいっぱいを覆う。高さも整数で、
 * body が足りなくならないよう切り捨てる (最大 1px、はみ出した分は隠れる)。
 *
 * `dpr` が 1.25 や 1.5 のような非整数のときは、見開きで中央に寄せるページの幅を
 * `physicalPixelStep(dpr)` の倍数にそろえ、物理ピクセル境界でも継ぎ目が割れないようにする。
 *
 * `center` を渡すと、その中で中央に置いたときの余りが整数になるよう、大きさと `center` の
 * 偶奇をそろえる (余りが奇数だと、ページの端が 0.5px にかかって、同じ継ぎ目が出る)。
 * 余りが整数になるよう 1px 小さくなることがある。
 */
export const fitViewportToPixels = (
  viewport: ViewportSize,
  maxWidth: number,
  maxHeight: number,
  center?: { width?: number; height?: number },
  dpr: number = 1
) => {
  const fit = Math.min(maxWidth / viewport.width, maxHeight / viewport.height);
  const rawStart = Math.max(1, Math.floor(viewport.width * fit));
  const step = physicalPixelStep(dpr);
  const alignStep = center?.width === undefined && rawStart >= step ? step : 1;
  const start = Math.floor(rawStart / alignStep) * alignStep;
  const evenLeftover = (container: number | undefined, size: number) =>
    container === undefined || !Number.isFinite(container) || (Math.floor(container) - size) % 2 === 0;
  // 幅を alignStep ずつ小さくして、幅も高さも余りが整数になる大きさを探す (高さは幅から決まる)
  let width = start;
  const minCandidate = Math.max(alignStep, start - 8);
  for (let candidate = start; candidate >= minCandidate; candidate -= alignStep) {
    const candidateHeight = Math.max(1, Math.floor((viewport.height * candidate) / viewport.width));
    if (evenLeftover(center?.width, candidate) && evenLeftover(center?.height, candidateHeight)) {
      width = candidate;
      break;
    }
  }
  const scale = width / viewport.width;
  let height = Math.max(1, Math.floor(viewport.height * scale));
  if (!evenLeftover(center?.height, height) && height > 1) {
    height -= 1;
  }
  return { width, height, scale };
};

/**
 * `index` を含む見開きになるスパインの項目を決める。page-spread-left・
 * right のはっきりしたプロパティが勝つ (利用者がページ送りの向きを逆にしたときは左右も反転する)。
 * 無ければ最初の項目 (表紙) を 1 枚にし、残りを (1,2)・(3,4)… と組にする。ずらしたときは (0,1)・(2,3)… と組にする。
 */
export const getFixedSpreadRange = (
  spine: SpineItem[],
  index: number,
  pageDirection: PageDirection,
  isFixed: (i: number) => boolean,
  shifted = false,
  reversed = false
): SpreadRange => {
  const firstSide: PageSide = pageDirection === "rtl" ? "right" : "left";
  const secondSide: PageSide = pageDirection === "rtl" ? "left" : "right";
  const flipSide = (side: PageSide): PageSide =>
    !reversed ? side : side === "left" ? "right" : side === "right" ? "left" : side;
  // スパインの外の項目とリフローの項目は、組にならない
  const sideOf = (i: number): PageSide =>
    i >= 0 && i < spine.length && isFixed(i) ? flipSide(getPageSpread(spine[i].properties)) : "center";

  const single: SpreadRange = { start: index, count: 1 };
  const side = sideOf(index);

  if (side === "center") return single;
  if (side === firstSide) return sideOf(index + 1) === secondSide ? { start: index, count: 2 } : single;
  if (side === secondSide) return sideOf(index - 1) === firstSide ? { start: index - 1, count: 2 } : single;

  // はっきりしたプロパティが無い: 同じく持たない隣とだけ組にする
  if (index === 0 && !shifted) return single;
  if (index % 2 === (shifted ? 0 : 1)) {
    return sideOf(index + 1) === null ? { start: index, count: 2 } : single;
  }
  return sideOf(index - 1) === null ? { start: index - 1, count: 2 } : single;
};
