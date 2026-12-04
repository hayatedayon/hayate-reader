// 本の画像を拡大する。どのクリックで開くかと、開いた拡大表示の幾何。
//
// 拡大表示 (../components/ImageViewer.tsx) は画像をウィンドウの中央に出し、位置は、
// ウィンドウの中心から画像の中心までのずれで持つ。ここの関数はすべて純関数で、ポインタに
// 向かっての拡大と、画像を画面に留めることを、DOM 無しで試せる。

import { BOOK_RESOURCE_SCHEME } from "./chapterHtml";

export interface Size {
  width: number;
  height: number;
}

/** 倍率と、ビューポートの中心から画像の中心までのずれ。 */
export interface ZoomState {
  scale: number;
  x: number;
  y: number;
}

/** 最初に出すときに、画像がビューポートを占める割合。 */
const FIT_MARGIN = 0.95;
/** 画面に合わせた大きさや画像自身の画素を、どこまで超えて拡大してよいか。 */
const MAX_ZOOM_FACTOR = 8;
/** ボタンや +・- のキーの 1 回で変わる倍率。 */
export const ZOOM_STEP = 1.25;

/**
 * ページでこれ以下の大きさで描かれた画像は、拡大を勧めない。日本の本は、フォントに無い文字
 * (外字) を 1 文字ほどの小さな画像として行の中に置き、その周りの文字をクリックして
 * 拡大表示が開いてはいけない。
 */
const MIN_ZOOMABLE_PX = 64;

/** ページでこの大きさに描かれた画像が、拡大する価値があれば true。 */
export const isZoomableSize = (width: number, height: number): boolean =>
  Math.max(width, height) >= MIN_ZOOMABLE_PX;

/**
 * 開くのは、リーダー自身がページに入れた画像だけ。Rust 側は章の画像をアプリの book-resource
 * プロトコル (独自のスキーム。Windows では http://book-resource.localhost) に向け、残りを
 * data URI で埋め込み、./content.ts が大きな data URI を blob URL に出す。それ以外は本が
 * 外の場所を参照したもので、拡大表示が読み込んではならない。
 */
export const isViewableImageSource = (src: string): boolean =>
  /^data:image\//i.test(src) ||
  src.startsWith("blob:") ||
  src.startsWith(`${BOOK_RESOURCE_SCHEME}://localhost/`) ||
  src.startsWith(`http://${BOOK_RESOURCE_SCHEME}.localhost/`);

/** 画像全体がビューポートに収まる倍率。 */
export const fitScale = (image: Size, viewport: Size): number => {
  if (image.width <= 0 || image.height <= 0) return 1;
  return Math.min((viewport.width * FIT_MARGIN) / image.width, (viewport.height * FIT_MARGIN) / image.height);
};

/** ビューポートに合わせて中央に置いた画像。 */
export const fittedState = (image: Size, viewport: Size): ZoomState => ({
  scale: fitScale(image, viewport),
  x: 0,
  y: 0,
});

/** 倍率を保つ範囲。画面に合わせた大きさから、画像自身の画素をずっと超えるところまで。 */
export const scaleLimits = (image: Size, viewport: Size): { min: number; max: number } => {
  const fit = fitScale(image, viewport);
  return { min: fit, max: Math.max(fit, 1) * MAX_ZOOM_FACTOR };
};

/**
 * 画像を画面に留める。ビューポートより狭い向きでは中央に置き、広い向きでは、画像の端が
 * ビューポートの端に着くまでしか動かせない。
 */
export const clampPan = (state: ZoomState, image: Size, viewport: Size): ZoomState => {
  const clampAxis = (offset: number, drawn: number, room: number) => {
    const slack = (drawn - room) / 2;
    if (slack <= 0) return 0;
    return Math.min(slack, Math.max(-slack, offset));
  };
  return {
    scale: state.scale,
    x: clampAxis(state.x, image.width * state.scale, viewport.width),
    y: clampAxis(state.y, image.height * state.scale, viewport.height),
  };
};

/**
 * `focus` の下にある画像の点をその下に保ったまま、倍率を `scale` (上限の中に収める) に
 * 変える。`focus` は状態のずれと同じく、ビューポートの中心から測る。
 */
export const zoomTo = (
  state: ZoomState,
  scale: number,
  focus: { x: number; y: number },
  image: Size,
  viewport: Size
): ZoomState => {
  const { min, max } = scaleLimits(image, viewport);
  const next = Math.min(max, Math.max(min, scale));
  const ratio = next / state.scale;
  return clampPan(
    {
      scale: next,
      x: focus.x - (focus.x - state.x) * ratio,
      y: focus.y - (focus.y - state.y) * ratio,
    },
    image,
    viewport
  );
};

/**
 * ダブルクリックですること。拡大しているなら画面に合わせた大きさに戻し、そうでなければ
 * 画像自身の画素まで (すでに自身より大きく画面に合っている画像なら、合わせた大きさの 2
 * 倍まで) 拡大する。クリックした場所を中心にする。
 */
export const toggleZoom = (state: ZoomState, focus: { x: number; y: number }, image: Size, viewport: Size): ZoomState => {
  const fit = fitScale(image, viewport);
  if (state.scale > fit * 1.01) return fittedState(image, viewport);
  return zoomTo(state, fit < 1 ? 1 : fit * 2, focus, image, viewport);
};
