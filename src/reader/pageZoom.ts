// コミック・固定レイアウトのページの拡大と移動。画面に出しているページ (見開きなら 2 枚の
// 組) を 1 つの塊として、窓の中でどう拡大し、どこを見せるかを決める。
//
// 塊は、いちばん小さい倍率 (1。窓に収めた大きさか、幅に合わせた大きさ) で組まれて窓の中にある。
// ここの関数はその上に重ねるカメラ (`Camera`) を扱う。倍率は 1 を基準にした比で、位置は
// 「塊の中心が組まれた場所から何画素ずれているか」。拡大の中心は塊の中心に置くので、塊が
// 窓より小さい向きでは、ずれは 0 のまま (塊は動かない)。どの関数も DOM を知らない純関数で、
// 挿絵の拡大 (./imageZoom.ts) と同じ刻みと上限の考え方を使う。

import { ZOOM_STEP } from "./imageZoom";
import type { PageDirection } from "./types";

export { ZOOM_STEP };

export interface Size {
  width: number;
  height: number;
}

/** 窓 (ビューポート) の中の、組まれたままの塊の場所と大きさ */
export interface Block {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 倍率 (基準の大きさを 1 とした比) と、塊の中心が組まれた場所からずれた量 */
export interface Camera {
  scale: number;
  x: number;
  y: number;
}

/** カメラを置いた最初の姿。拡大していない・動いていない */
export const HOME: Camera = { scale: 1, x: 0, y: 0 };

/** 基準の大きさより小さくはしない */
export const MIN_PAGE_ZOOM = 1;
/** 基準の大きさの何倍まで拡大してよいか (挿絵の拡大の `MAX_ZOOM_FACTOR` と同じ) */
export const MAX_PAGE_ZOOM = 8;
/** 1 回の移動 (矢印キー・Space) が動かす、窓の大きさに対する割合。残りは重ねて、行き先を見失わない */
export const PAN_STEP_RATIO = 0.8;
/** 動いていないとみなす誤差 (画素) */
const EPSILON = 0.5;

/** 拡大の倍率をそろえる。 */
export const clampScale = (scale: number): number => Math.min(MAX_PAGE_ZOOM, Math.max(MIN_PAGE_ZOOM, scale));

/** 拡大している (基準より大きい) か */
export const isZoomed = (camera: Camera): boolean => camera.scale > MIN_PAGE_ZOOM + 0.001;

/**
 * 片方の軸で、塊の中心が動ける範囲 [min, max]。塊が窓より大きいときは、塊が窓を覆い続ける範囲。
 * 小さいときは、塊が窓に収まり続ける範囲 (中心が組まれた場所から動かない向きでは、この範囲の
 * 中の 0 に近い値だけを使う)。
 */
const axisRange = (start: number, size: number, viewport: number, scale: number): [number, number] => {
  const centre = start + size / 2;
  const drawn = size * scale;
  const a = viewport - drawn / 2 - centre;
  const b = drawn / 2 - centre;
  return a <= b ? [a, b] : [b, a];
};

/** 塊がこの軸で窓より大きいか */
const overflows = (size: number, viewport: number, scale: number): boolean => size * scale > viewport + EPSILON;

const clampAxis = (offset: number, start: number, size: number, viewport: number, scale: number): number => {
  const [min, max] = axisRange(start, size, viewport, scale);
  const wanted = overflows(size, viewport, scale) ? offset : 0;
  return Math.min(max, Math.max(min, wanted));
};

/** カメラを、倍率の範囲と、塊が窓を離れない範囲に収める。 */
export const clampCamera = (camera: Camera, block: Block, viewport: Size): Camera => {
  const scale = clampScale(camera.scale);
  return {
    scale,
    x: clampAxis(camera.x, block.left, block.width, viewport.width, scale),
    y: clampAxis(camera.y, block.top, block.height, viewport.height, scale),
  };
};

/** 向きごとに、塊が窓からはみ出していて動かせるか */
export const pannable = (camera: Camera, block: Block, viewport: Size): { x: boolean; y: boolean } => ({
  x: overflows(block.width, viewport.width, camera.scale),
  y: overflows(block.height, viewport.height, camera.scale),
});

/**
 * 塊が、どの向きでも動かせるか (どれかの向きではみ出している)。ドラッグでページを動かせる
 * かの判断に使う。
 */
export const canPan = (camera: Camera, block: Block, viewport: Size): boolean => {
  const { x, y } = pannable(camera, block, viewport);
  return x || y;
};

/**
 * `focus` (窓の左上から測った点) の下にある塊の点をそのままに、倍率を `scale` に変える。
 */
export const zoomAt = (
  camera: Camera,
  scale: number,
  focus: { x: number; y: number },
  block: Block,
  viewport: Size
): Camera => {
  const next = clampScale(scale);
  const ratio = next / camera.scale;
  const centreX = block.left + block.width / 2;
  const centreY = block.top + block.height / 2;
  return clampCamera(
    {
      scale: next,
      x: focus.x - centreX - ratio * (focus.x - centreX - camera.x),
      y: focus.y - centreY - ratio * (focus.y - centreY - camera.y),
    },
    block,
    viewport
  );
};

/** 塊の中心 (窓の中心) に向かって倍率を `factor` 倍にする。ボタンとキーの拡大。 */
export const zoomBy = (camera: Camera, factor: number, block: Block, viewport: Size): Camera =>
  zoomAt(
    camera,
    camera.scale * factor,
    { x: viewport.width / 2, y: viewport.height / 2 },
    block,
    viewport
  );

/** どちらの縁に合わせて置くか。読み始める縁と、読み終わる縁 */
export type Edge = "start" | "end";

/**
 * 倍率 `scale` で、ページを読み始める (または読み終わる) 角に合わせたカメラ。右から左に読む
 * 本は右上から、左から右に読む本は左上から始まる。窓に収まる向きは、動かさない。
 */
export const cameraAt = (
  scale: number,
  edge: Edge,
  block: Block,
  viewport: Size,
  pageDirection: PageDirection
): Camera => {
  const s = clampScale(scale);
  const rtl = pageDirection === "rtl";
  const horizontal = axisRange(block.left, block.width, viewport.width, s);
  const vertical = axisRange(block.top, block.height, viewport.height, s);
  // 内容を右へ寄せる (ずれが大きい) ほど、左の端が見える。右の端を見るのはずれが小さいとき
  const showRight = (edge === "start") === rtl;
  const x = overflows(block.width, viewport.width, s) ? (showRight ? horizontal[0] : horizontal[1]) : 0;
  const y = overflows(block.height, viewport.height, s) ? (edge === "start" ? vertical[1] : vertical[0]) : 0;
  return clampCamera({ scale: s, x, y }, block, viewport);
};

/** ドラッグなどで、カメラを (dx, dy) だけ動かす。 */
export const panBy = (camera: Camera, dx: number, dy: number, block: Block, viewport: Size): Camera =>
  clampCamera({ ...camera, x: camera.x + dx, y: camera.y + dy }, block, viewport);

/**
 * ページを読み進める移動。矢印キーは見える部分を動かす向き (`left`・`right`・`up`・`down`)、
 * Space・Page Down は読む順に進む (`forward`)、Shift+Space・Page Up は戻る (`backward`)。
 */
export type PanIntent = "left" | "right" | "up" | "down" | "forward" | "backward";

const sameCamera = (a: Camera, b: Camera): boolean =>
  Math.abs(a.x - b.x) < EPSILON && Math.abs(a.y - b.y) < EPSILON && a.scale === b.scale;

/**
 * 1 回の移動で見える部分を動かした後のカメラ。これ以上動かせないとき (端までスクロール
 * した後) は null で、呼ぶ側はページをめくる。
 *
 *   - 矢印キー: 押した向きの見える部分を窓の 0.8 倍ぶん動かす。その向きに動けなければ null
 *   - forward / backward: 読む順に、行 (右から左の本は右から左へ、左から右の本は左から右へ)
 *     を窓の 0.8 倍ずつ進み、行の端まで来たら次の行 (下) の最初へ移る。ページの最後の
 *     角まで来たら null
 */
export const stepCamera = (
  camera: Camera,
  intent: PanIntent,
  block: Block,
  viewport: Size,
  pageDirection: PageDirection
): Camera | null => {
  const stepX = viewport.width * PAN_STEP_RATIO;
  const stepY = viewport.height * PAN_STEP_RATIO;
  const rtl = pageDirection === "rtl";
  const move = (dx: number, dy: number): Camera | null => {
    const next = panBy(camera, dx, dy, block, viewport);
    return sameCamera(next, camera) ? null : next;
  };
  switch (intent) {
    // 見える部分を左へ動かすとは、塊を右へ寄せること
    case "left":
      return move(stepX, 0);
    case "right":
      return move(-stepX, 0);
    case "up":
      return move(0, stepY);
    case "down":
      return move(0, -stepY);
    case "forward": {
      const along = move(rtl ? stepX : -stepX, 0);
      if (along) return along;
      // 行の端。次の行の最初の端へ戻り、下へ
      const start = cameraAt(camera.scale, "start", block, viewport, pageDirection);
      const lineStart = { ...camera, x: start.x };
      const down = panBy(lineStart, 0, -stepY, block, viewport);
      return sameCamera(down, lineStart) ? null : down;
    }
    case "backward": {
      const along = move(rtl ? -stepX : stepX, 0);
      if (along) return along;
      const end = cameraAt(camera.scale, "end", block, viewport, pageDirection);
      const lineEnd = { ...camera, x: end.x };
      const up = panBy(lineEnd, 0, stepY, block, viewport);
      return sameCamera(up, lineEnd) ? null : up;
    }
  }
};

/** ホイールの量 (画素) から、倍率にかける比。400 画素で 2 倍 (挿絵の拡大と同じ) */
export const wheelFactor = (deltaY: number, deltaMode: number): number => {
  const pixels = deltaMode === 1 ? deltaY * 16 : deltaY;
  return Math.pow(2, -pixels / 400);
};

/** キーが拡大の操作なら、その名前 (+・=・-・0)。 */
export type ZoomAction = "in" | "out" | "reset";
export const zoomKey = (key: string): ZoomAction | null => {
  if (key === "+" || key === "=") return "in";
  if (key === "-" || key === "_") return "out";
  if (key === "0") return "reset";
  return null;
};

/** ページを移動するキー。拡大・はみ出しているページでは、まず見える部分を動かす。 */
export const panIntent = (key: string, shiftKey: boolean): PanIntent | null => {
  switch (key) {
    case "ArrowLeft":
    case "h":
      return "left";
    case "ArrowRight":
    case "l":
      return "right";
    case "ArrowUp":
    case "k":
      return "up";
    case "ArrowDown":
    case "j":
      return "down";
    case " ":
      return shiftKey ? "backward" : "forward";
    case "PageDown":
      return "forward";
    case "PageUp":
      return "backward";
    default:
      return null;
  }
};
