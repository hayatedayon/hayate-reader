// 画面の点を、iframe の文書の中の点に直す。
//
// 固定レイアウトのページを拡大すると (./pageZoom.ts)、iframe は親の `transform` で大きく
// 描かれ、`getBoundingClientRect()` の大きさは iframe の自分の大きさ (`clientWidth`) の倍率倍に
// なる。文書の中の座標は iframe の自分の大きさで測るので、画面の点はその倍率で割って渡す。
// 拡大していなければ倍率は 1。

/** iframe を画面に描いた倍率 (画面の大きさ ÷ 文書の中の大きさ)。測れなければ 1 */
export const frameScale = (iframe: HTMLIFrameElement, box: DOMRect): { x: number; y: number } => ({
  x: iframe.clientWidth > 0 && box.width > 0 ? box.width / iframe.clientWidth : 1,
  y: iframe.clientHeight > 0 && box.height > 0 ? box.height / iframe.clientHeight : 1,
});

/** 画面の点 (clientX, clientY) の、iframe の文書の中の座標 */
export const pointInFrame = (
  iframe: HTMLIFrameElement,
  box: DOMRect,
  clientX: number,
  clientY: number
): { x: number; y: number } => {
  const scale = frameScale(iframe, box);
  return { x: (clientX - box.left) / scale.x, y: (clientY - box.top) / scale.y };
};
