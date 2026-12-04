// ページの計算と、ページを画面に出す transform。
//
// リフローの章は iframe の中で CSS の段組みとして組み、1 段が 1 ページになる
// (./chapterHtml.ts を参照)。何もスクロールしない。包む要素をビューポート単位で
// 平行移動するので、ページの境目はいつも段の境目に来る。そのためここの位置はどれも
// ピクセルのずれではなく段の数で、包む要素の id が取り決めの一部になっている。

import { firstGlyphRect, glyphRects } from "./rects";
import type { WritingMode } from "./types";
import type { PageWidth } from "../hooks/useTheme";

/** リフローのページの縦横比 (幅 / 高さ)。本のページのおよそ 2:3 */
const REFLOW_PAGE_ASPECT = 0.7;

/**
 * 本の形のページの幅の下限 (CSS ピクセル)。ウィンドウが低いと、高さに合わせた本の形では
 * ページが細くなりすぎる (400x300 で 174px。余白を引くと縦書きは 3 行、横書きは 6 字ほど)。
 * そのときは、ウィンドウの幅まで、この幅に広げる。800x600 の本の形 (383px) には届かない
 * ので、ふつうの大きさのウィンドウは変わらない。
 */
export const MIN_BOOK_PANE_WIDTH = 360;

/**
 * 入れ物の大きさと枠の数から決まる、リフローの本文の枠の幅。ページは本の形か、利用者が
 * 選べばウィンドウの幅で、`maxWidth` まで (./chapterHtml.ts の maxPaneWidth を参照。
 * 横書きの行が長くなりすぎて読みにくくならないようにする)。本の形のページは、ウィンドウが
 * 低くて細くなりすぎるときだけ、`MIN_BOOK_PANE_WIDTH` まで (ウィンドウの幅を超えずに)
 * 広げる。
 */
export const getReflowPaneWidth = (
  containerWidth: number,
  containerHeight: number,
  paneCount: number,
  pageWidth: PageWidth = "book",
  maxWidth: number = Infinity
): number =>
  pageWidth === "book"
    ? Math.min(containerWidth / paneCount, Math.max(containerHeight * REFLOW_PAGE_ASPECT, MIN_BOOK_PANE_WIDTH))
    : Math.min(containerWidth / paneCount, maxWidth);

/**
 * 章の終わりの箱を、後ろから数えて調べる個数の上限。余白だけがはみ出したかどうかは、章の
 * 終わりの数個の箱で決まるので、長い章でも全体はたどらない。
 */
const TAIL_BOXES = 32;

/** 後ろへたどる節の数の上限。空の要素や空白の続く章でも、ここで打ち切る */
const TAIL_NODES = 256;

/** HTML の空白 (ASCII)。`&nbsp;` は空白に数えない: 本が置いた空のページの文字になる */
const BLANK_TEXT = /^[ \t\n\r\f]*$/;

/**
 * 章の中身 (文字・画像・大きさを持つ箱) が実際に届いているページ数。章の終わりから
 * 数個の箱を後ろへたどり、いちばん先まで届いているものの端で決める。箱が 1 つも見つからなければ
 * (測れなければ) null。
 *
 * 見るのは箱 (border box) だけで、`margin` は含まない。最後の段落がページの下端にちょうど
 * 収まると、その段落の後ろの `margin-bottom` が次の段へはみ出し、段の数 (scrollWidth) が 1 つ
 * 余る。余白は見えないので、その段は空白だけのページになる。箱で数えれば、本が意図して
 * 置いた空白のページ (高さのある空の `div`・`&nbsp;` だけの段落など。箱を持つ) は残り、余白だけが
 * はみ出してできた段だけが外れる。
 */
const pagesWithContent = (wrapper: HTMLElement, vertical: boolean, pageSize: number): number | null => {
  const doc = wrapper.ownerDocument;
  const origin = wrapper.getBoundingClientRect();
  const start = vertical ? origin.top : origin.left;
  const walker = doc.createTreeWalker(wrapper, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  // 文書順でいちばん後ろの節から、前へ向かう
  let node: Node | null = wrapper;
  for (let last = walker.lastChild(); last; last = walker.lastChild()) node = last;
  walker.currentNode = node;

  let end: number | null = null;
  let seen = 0;
  let visited = 0;
  for (; node && node !== wrapper && seen < TAIL_BOXES && visited < TAIL_NODES; node = walker.previousNode()) {
    visited++;
    let rects: ArrayLike<DOMRect>;
    if (node.nodeType === Node.TEXT_NODE) {
      if (BLANK_TEXT.test(node.nodeValue ?? "")) continue;
      const range = doc.createRange();
      range.selectNodeContents(node);
      // Range の箱は rects.ts を通す (jsdom には getClientRects が無い)
      if (typeof range.getClientRects !== "function") continue;
      rects = glyphRects(range);
    } else {
      rects = (node as Element).getClientRects();
    }
    for (const rect of Array.from(rects)) {
      if (rect.width <= 0 || rect.height <= 0) continue;
      seen++;
      const far = (vertical ? rect.bottom : rect.right) - start;
      end = end === null ? far : Math.max(end, far);
    }
  }
  if (end === null) return null;
  // 端が段の境にぴったり来ても、次のページには数えない
  return Math.max(1, Math.ceil((end - 0.5) / pageSize));
};

/**
 * リフローの章のページ数。段がどれだけあふれたかから求める。
 *
 * 横書き: あふれた段は右へ伸びる (scrollWidth)。
 * 縦書き (vertical-rl): 段は行の方向で分かれるので、あふれた段は下へ積み重なる
 * (scrollHeight)。
 *
 * そこから、中身が何も届いていない最後の段 (最後の段落の余白だけがはみ出してできた段) を
 * 除く (`pagesWithContent`)。画面に出すビューも、ページを数える測定用の文書も、ここを通る。
 */
export const calculateTotalPages = (iframe: HTMLIFrameElement, writingMode: WritingMode): number => {
  try {
    const wrapper = iframe.contentDocument?.getElementById("epub-content-wrapper");
    if (!wrapper) return 1;

    const vertical = writingMode === "vertical";
    const size = vertical ? iframe.clientHeight : iframe.clientWidth;
    const columns = Math.max(1, Math.ceil((vertical ? wrapper.scrollHeight : wrapper.scrollWidth) / size));
    if (columns === 1) return 1;
    const filled = pagesWithContent(wrapper, vertical, size);
    return filled === null ? columns : Math.min(columns, filled);
  } catch {
    return 1;
  }
};

/** リフローの章をずらし、渡したページ (段) を見えるようにする */
export const applyPageTransform = (iframe: HTMLIFrameElement, pageIndex: number, writingMode: WritingMode) => {
  const wrapper = iframe.contentDocument?.getElementById("epub-content-wrapper");
  if (!wrapper) return;

  if (writingMode === "vertical") {
    // 縦書き: ページはビューポートの高さずつ離れて下へ積み重なる
    wrapper.style.transform = `translateY(-${pageIndex * iframe.clientHeight}px)`;
  } else {
    // 横書き: ページはビューポートの幅ずつ離れて右へ並ぶ
    wrapper.style.transform = `translateX(-${pageIndex * iframe.clientWidth}px)`;
  }
};

/** 求められたページ (-1 は最後のページ) を範囲に収め、見開きの刻みにそろえる */
export const resolveStartPage = (startPage: number, totalPages: number, step: number): number => {
  const last = Math.max(0, totalPages - 1);
  const page = startPage < 0 ? last : Math.min(startPage, last);
  return Math.floor(page / step) * step;
};

/**
 * 組んだリフローの章で、要素があるページ (0 から)。リンクのフラグメントが指す id で探す。
 * その要素が無ければ (または固定レイアウトのページのように段が無ければ) undefined。
 *
 * 包む要素の transform は要素も包む要素も同じように動かすので、両者の間の距離が、
 * 画面にどのページがあっても、章の中での要素の場所になる。
 */
export const pageOfAnchor = (
  iframe: HTMLIFrameElement | undefined,
  fragment: string,
  writingMode: WritingMode
): number | undefined => {
  try {
    const doc = iframe?.contentDocument;
    const wrapper = doc?.getElementById("epub-content-wrapper");
    if (!iframe || !doc || !wrapper) return undefined;

    let id = fragment;
    try {
      id = decodeURIComponent(fragment);
    } catch {
      // 結局パーセントエンコードされていなかった
    }
    const element = doc.getElementById(id);
    if (!element || !wrapper.contains(element)) return undefined;

    return pageOfRect(iframe, wrapper, element.getBoundingClientRect(), writingMode);
  } catch {
    return undefined;
  }
};

/**
 * 組んだリフローの章で、ひと続きの文字 (検索の一致など) が始まるページ (0 から)。
 * 分からなければ undefined。
 */
export const pageOfRange = (
  iframe: HTMLIFrameElement | undefined,
  range: Range,
  writingMode: WritingMode
): number | undefined => {
  try {
    const wrapper = iframe?.contentDocument?.getElementById("epub-content-wrapper");
    if (!iframe || !wrapper) return undefined;
    // 最初の行の字形の箱。2 行に分かれた一致は最初の行から始まる
    return pageOfRect(iframe, wrapper, firstGlyphRect(range), writingMode);
  } catch {
    return undefined;
  }
};

/** 章の中の箱があるページ。包む要素から測る。 */
function pageOfRect(
  iframe: HTMLIFrameElement,
  wrapper: HTMLElement,
  at: DOMRect,
  writingMode: WritingMode
): number {
  const origin = wrapper.getBoundingClientRect();
  if (writingMode === "vertical") {
    return Math.max(0, Math.floor((at.top - origin.top) / iframe.clientHeight));
  }
  return Math.max(0, Math.floor((at.left - origin.left) / iframe.clientWidth));
}
