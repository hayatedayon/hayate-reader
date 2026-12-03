// Range の箱 (getClientRects / getBoundingClientRect) を読むときの決まり。Range の箱を使う
// 箇所は、すべてこのファイルの関数を通す。
//
// WebKitGTK は、横書きの日本語で、段 (ページ) の最初の文字に箱を 2 つ返すことがある。1 つ目は
// 前の段の最終行の末尾に置かれた幅 0 の箱で、2 つ目が本物の字形。そのまま 1 つ目や 2 つの
// 和を使うと、文字が 1 ページ手前にあるように見える (見開きでは偶数ページに切り下げるので 2
// ページ戻る)。そこで、幅も高さもある箱 (字形の箱) だけを使う。字形の箱が 1 つも無い範囲
// (空の要素、改行だけ、画像の位置、`display: none`) は、今までどおりの箱に戻す。

/** 幅も高さもある箱 (字形の箱)。 */
function isGlyphRect(rect: DOMRect): boolean {
  return rect.width > 0 && rect.height > 0;
}

/**
 * 範囲の箱の並び。字形の箱があればそれだけ、無ければ `getClientRects()` のまま (幅 0 の箱
 * だけの範囲は、その箱が場所の手がかり)。
 */
export function glyphRects(range: Range): DOMRect[] {
  const rects = Array.from(range.getClientRects());
  const glyphs = rects.filter(isGlyphRect);
  return glyphs.length > 0 ? glyphs : rects;
}

/** 範囲の最初の行の最初の字形の箱。箱が 1 つも無ければ `getBoundingClientRect()`。 */
export function firstGlyphRect(range: Range): DOMRect {
  return glyphRects(range)[0] ?? range.getBoundingClientRect();
}

/**
 * 範囲の字形の箱をすべて含む最小の矩形。字形の箱が無ければ `getBoundingClientRect()` (その
 * 箱は 2 つ以上の箱の和なので、字形があるときに使うと前の段の末尾の箱を含んでしまう)。
 */
export function glyphRect(range: Range): DOMRect {
  const glyphs = Array.from(range.getClientRects()).filter(isGlyphRect);
  if (glyphs.length === 0) return range.getBoundingClientRect();
  const left = Math.min(...glyphs.map((r) => r.left));
  const top = Math.min(...glyphs.map((r) => r.top));
  const right = Math.max(...glyphs.map((r) => r.right));
  const bottom = Math.max(...glyphs.map((r) => r.bottom));
  return new DOMRect(left, top, right - left, bottom - top);
}
