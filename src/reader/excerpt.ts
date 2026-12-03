// The first words of the page a bookmark was made on.
//
// A section name is not always enough to tell two marks apart. Old novels
// number their sections and nothing more - every part of 『こころ』 counts
// 一, 二, 三 from the start - so a list of marks reads 五, 二, 七 and says
// nothing about what is on those pages. The words that were on the page do,
// and they are what a reader remembers a place by.
//
// Nothing scrolls inside a chapter (see ./pagination.ts): the page on screen
// is the part of the chapter that the wrapper's transform has brought into
// the iframe's viewport. So reading the page means asking the document what
// sits at a point on screen, rather than counting characters from the start.
//
// The text belongs to the book and is not to be trusted (see ./content.ts):
// it is read as text, never as markup, and it is bounded here as well as in
// the file it ends up in (src-tauri/src/reading_state.rs).

import type { WritingMode } from "./types";
import { pageInsets, type PageInsets } from "./chapterHtml";

/** 既定の余白での 1 ページの余白 */
const DEFAULT_MARGINS = { margin: 32, gutter: 64, fontSize: 18, lineHeight: 1.8 };
const DEFAULT_INSETS = {
  vertical: pageInsets(DEFAULT_MARGINS, "single", "vertical"),
  horizontal: pageInsets(DEFAULT_MARGINS, "single", "horizontal"),
};

/** 残す文字の数。しおりの一覧の 2 行ほど */
export const MAX_EXCERPT_LENGTH = 60;

/**
 * ルビの読みなどは専用の要素に入っている。その文字もとると、注記の付いた言葉が 2 重になる。
 */
const SKIPPED = new Set(["rt", "rp", "script", "style", "noscript"]);

export interface Point {
  x: number;
  y: number;
}

/**
 * ページの始まりを探す場所。本文を読む順に。
 *
 * 縦書きは右端の列の上から、横書きは最初の行の左から始まる。`insets` は章を組んだときの余白
 * (./chapterHtml.ts の pageInsets を参照) で、点はそのすぐ内側に置く。点をいくつも出すのは、
 * 最初の点が 2 つの字の間や余白に落ちたり、本文がもっと下から始まるページ (見出しの
 * 下から始まる章など) だったりすることがあるため。最後の点はページの真ん中で、
 * それもまだこのページ。
 */
export function excerptPoints(
  writingMode: WritingMode,
  width: number,
  height: number,
  insets: PageInsets = DEFAULT_INSETS[writingMode]
): Point[] {
  if (writingMode === "vertical") {
    const x = width - insets.right - 4;
    const y = insets.top + 4;
    return [
      { x, y },
      { x, y: Math.round(height / 3) },
      { x: x - 26, y },
      { x: Math.round(width / 2), y: Math.round(height / 2) },
    ];
  }
  const x = insets.left + 4;
  const y = insets.top + 4;
  return [
    { x, y },
    { x: Math.round(width / 3), y },
    { x, y: y + 36 },
    { x: Math.round(width / 2), y: Math.round(height / 2) },
  ];
}

/**
 * 集めたものから作る、ひと続きの 1 行。本がレイアウトに使う空白 (日本語の段落の頭の全角の
 * 空白、段落の間の改行) は、2 行の高さの一覧では何も言わない。
 */
export function tidyExcerpt(text: string, max: number = MAX_EXCERPT_LENGTH): string {
  const tidied = text.replace(/\s+/g, " ").trim();
  return tidied.length > max ? `${tidied.slice(0, max)}…` : tidied;
}

/** ある点でキャレットが来る場所。エンジンがそれをどう書くかにかかわらず。 */
interface CaretApi {
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
}

function caretAt(doc: Document, point: Point): { node: Node; offset: number } | null {
  const api = doc as Document & CaretApi;
  const range = api.caretRangeFromPoint?.(point.x, point.y);
  if (range) return { node: range.startContainer, offset: range.startOffset };
  const position = api.caretPositionFromPoint?.(point.x, point.y);
  if (position) return { node: position.offsetNode, offset: position.offset };
  return null;
}

/** この文字が本文の一部で、それへの注記ではないか。 */
function isProse(node: Node, root: Element): boolean {
  for (let element = node.parentElement; element; element = element.parentElement) {
    if (SKIPPED.has(element.localName)) return false;
    if (element === root) break;
  }
  return true;
}

/** この点から、章か抜き書きの終わりまでの文字。 */
function readFrom(doc: Document, root: Element, start: { node: Node; offset: number }): string {
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (isProse(node, root) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  walker.currentNode = start.node;

  let text = "";
  if (start.node.nodeType === start.node.TEXT_NODE && isProse(start.node, root)) {
    const data = (start.node as Text).data;
    text = data.slice(Math.min(start.offset, data.length));
  }
  let node = walker.nextNode();
  while (node && tidyExcerpt(text).length < MAX_EXCERPT_LENGTH) {
    text += (node as Text).data;
    node = walker.nextNode();
  }
  return tidyExcerpt(text);
}

/**
 * 渡した枠が出しているページの書き出し。無ければ空の文字列。固定レイアウトの本のページは
 * 画像で、点について尋ねる方法をどちらも持たないエンジンの本も、渡すものが無い。
 */
export function pageExcerpt(
  iframe: HTMLIFrameElement | undefined,
  writingMode: WritingMode,
  insets?: PageInsets
): string {
  try {
    const doc = iframe?.contentDocument;
    const root = doc?.getElementById("epub-content-wrapper");
    if (!doc || !root) return "";

    const { clientWidth, clientHeight } = doc.documentElement;
    for (const point of excerptPoints(writingMode, clientWidth, clientHeight, insets)) {
      const start = caretAt(doc, point);
      if (!start || !root.contains(start.node)) continue;
      const text = readFrom(doc, root, start);
      if (text) return text;
    }
    return "";
  } catch {
    // 壊したばかりの枠の文書など
    return "";
  }
}
