// 縦スクロール (コミックのページを縦に続けて並べる表示) の幾何。ページの高さ・上端の位置・
// いまのページ・画像を持っておくページの範囲を、DOM 無しで決める。
//
// ページの大きさは、読み込んだページの文書 (`<meta name="viewport">`) から分かる。まだ分かって
// いないページは、分かっているページの縦横比の中央値で見積もり、分かったら入れ替える。
// 入れ替えで上のページの高さが変わっても、読んでいる場所がずれないよう、基準の線の下に
// ある点を保つ (`anchorAt`・`scrollTopForAnchor`)。

export interface PageSize {
  width: number;
  height: number;
}

/** 見えているページの先に、画像を読み込んでおくページの数 (進む向きと、その逆) */
export const MOUNT_AHEAD = 3;
export const MOUNT_BEHIND = 1;
/** 画像を持ち続けるページの数。読み込む範囲より広く取り、境で出し入れを繰り返さない */
export const KEEP_AHEAD = 5;
export const KEEP_BEHIND = 3;

/** 1 回のページ送り (Space・矢印) が動かす、窓の高さに対する割合。残りは重ねて、行き先を見失わない */
export const SCROLL_STEP_RATIO = 0.9;

/** 拡大 (幅の倍率) の範囲。1 が窓の幅 */
export const MIN_SCROLL_ZOOM = 1;
export const MAX_SCROLL_ZOOM = 4;

/** 分かっているページの縦横比 (高さ ÷ 幅) の中央値。ひとつも分かっていなければ `fallback` の比 */
export const estimateRatio = (sizes: ReadonlyArray<PageSize | undefined>, fallback: PageSize): number => {
  const ratios = sizes
    .filter((size): size is PageSize => size !== undefined && size.width > 0 && size.height > 0)
    .map((size) => size.height / size.width)
    .sort((a, b) => a - b);
  if (ratios.length === 0) return fallback.width > 0 && fallback.height > 0 ? fallback.height / fallback.width : 1.5;
  const middle = Math.floor(ratios.length / 2);
  return ratios.length % 2 === 1 ? ratios[middle] : (ratios[middle - 1] + ratios[middle]) / 2;
};

/** 幅を `width` にしたときの各ページの高さ。分からないページは `ratio` で見積もる */
export const pageHeights = (
  sizes: ReadonlyArray<PageSize | undefined>,
  width: number,
  ratio: number
): Float64Array => {
  const heights = new Float64Array(sizes.length);
  sizes.forEach((size, index) => {
    heights[index] = size && size.width > 0 && size.height > 0 ? (width * size.height) / size.width : width * ratio;
  });
  return heights;
};

/** 各ページの上端の位置。長さは「ページ数 + 1」で、最後は全体の高さ */
export const pageTops = (heights: Float64Array): Float64Array => {
  const tops = new Float64Array(heights.length + 1);
  for (let index = 0; index < heights.length; index++) tops[index + 1] = tops[index] + heights[index];
  return tops;
};

/** 位置 `y` (上から測る) を含むページ。範囲の外は両端のページ */
export const pageAtOffset = (tops: Float64Array, y: number): number => {
  const count = tops.length - 1;
  if (count <= 0) return 0;
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (tops[middle] <= y) low = middle;
    else high = middle - 1;
  }
  return low;
};

/** 窓に少しでも掛かっているページの範囲 */
export const visibleRange = (tops: Float64Array, scrollTop: number, viewportHeight: number): { first: number; last: number } => {
  const first = pageAtOffset(tops, scrollTop);
  // 窓の下の端のちょうど上のページ (下の端に接するだけのページは含めない)
  const last = Math.max(first, pageAtOffset(tops, scrollTop + viewportHeight - 0.5));
  return { first, last };
};

/**
 * いま読んでいるページ。窓の真ん中の線がかかるページ。ただし、先頭までスクロールしていれば最初の
 * ページ、いちばん下までスクロールしていれば最後のページ (短いページが続いても、本の最後に
 * 着いたことが分かる)。
 */
export const currentPage = (tops: Float64Array, scrollTop: number, viewportHeight: number): number => {
  const count = tops.length - 1;
  if (count <= 0) return 0;
  if (scrollTop <= 0.5) return 0;
  if (scrollTop + viewportHeight >= tops[count] - 0.5) return count - 1;
  return pageAtOffset(tops, scrollTop + viewportHeight / 2);
};

/**
 * 画像を読み込んでおくページと、持ち続けるページ。`first`..`last` は見えているページ、
 * `direction` は読み進めている向き (その向きに多く読み込む)。`wanted` は近いものから。
 */
export const mountWindow = (
  first: number,
  last: number,
  total: number,
  direction: 1 | -1
): { wanted: number[]; keepFrom: number; keepTo: number } => {
  const ahead = direction > 0 ? MOUNT_AHEAD : MOUNT_BEHIND;
  const behind = direction > 0 ? MOUNT_BEHIND : MOUNT_AHEAD;
  const keepAhead = direction > 0 ? KEEP_AHEAD : KEEP_BEHIND;
  const keepBehind = direction > 0 ? KEEP_BEHIND : KEEP_AHEAD;
  const from = Math.max(0, first - behind);
  const to = Math.min(total - 1, last + ahead);
  const wanted: number[] = [];
  for (let index = first; index <= last; index++) wanted.push(index);
  for (let distance = 1; wanted.length < to - from + 1; distance++) {
    const forward = last + distance;
    const backward = first - distance;
    // 進む向きを先に
    const order = direction > 0 ? [forward, backward] : [backward, forward];
    for (const index of order) if (index >= from && index <= to) wanted.push(index);
    if (distance > total) break;
  }
  return { wanted, keepFrom: Math.max(0, first - keepBehind), keepTo: Math.min(total - 1, last + keepAhead) };
};

/** 基準の線の下にある点: そのページと、ページの上端からの距離 */
export interface Anchor {
  page: number;
  offset: number;
}

/** 窓の上から `fraction` (0〜1) の高さの線の下にある点 */
export const anchorAt = (tops: Float64Array, scrollTop: number, viewportHeight: number, fraction: number): Anchor => {
  const line = scrollTop + viewportHeight * fraction;
  const page = pageAtOffset(tops, line);
  return { page, offset: line - tops[page] };
};

/** ページの高さが変わった後で、`anchor` の点を同じ線に置くスクロール位置 */
export const scrollTopForAnchor = (
  tops: Float64Array,
  anchor: Anchor,
  viewportHeight: number,
  fraction: number
): number => {
  const page = Math.min(Math.max(anchor.page, 0), Math.max(0, tops.length - 2));
  const total = tops[tops.length - 1];
  const wanted = tops[page] + anchor.offset - viewportHeight * fraction;
  return Math.max(0, Math.min(wanted, Math.max(0, total - viewportHeight)));
};

/** 拡大の倍率を範囲に収める */
export const clampScrollZoom = (zoom: number): number => Math.min(MAX_SCROLL_ZOOM, Math.max(MIN_SCROLL_ZOOM, zoom));

/** 1 回のページ送りで動くスクロール位置の差 */
export const scrollStep = (viewportHeight: number, direction: 1 | -1): number =>
  direction * viewportHeight * SCROLL_STEP_RATIO;
