// 章の中の場所を、本文の文字で表す。
//
// ページは数えたときのレイアウトでしか意味を持たず、章のページの割合でさえ、レイアウトが
// 変わるとずれる。ページは同じだけ埋まっているとは限らない (早めにページを終える節、1
// ページを占める画像)。そのため「ページの 40%」は、別の文字サイズでは別の文になる。文字は
// 動かない。そこで場所は、章の中でその前に読める文字がいくつあるかでも持ち、組んだページの
// 上でその文字を探してページに戻す。
//
// 数える文字は読む人に見える文字。ルビの読み・スクリプト・スタイルは除く (検索と同じ。
// ./search.ts)。そのため数は章の組み方によらない。位置は DOM が文字を測るのと同じ UTF-16 の
// 単位。

import { pageOfRange } from "./pagination";
import { glyphRect, glyphRects } from "./rects";
import type { WritingMode } from "./types";

/** 本文をページの一部として読まない要素 */
const HIDDEN = new Set(["rt", "rp", "script", "style", "title"]);

/**
 * 章の文書ごとに覚えた、読める文字のノード。章の DOM は組んだ後に文字を変えない (マーカーは
 * CSS Custom Highlight API で描く。./selection.ts) ので、1 回たどれば足りる。ページを送る
 * たびに章の頭からたどり直すと、長い章ではそれだけで時間がかかる
 */
const textNodeCache = new WeakMap<Document, readonly Text[]>();

/** 章の本文として読む文字のノード。読む順。文書ごとに覚えるので、返したものは変えないこと */
export function readableTextNodes(doc: Document): readonly Text[] {
  const cached = textNodeCache.get(doc);
  // 文書を開き直した (同じ枠に別の章を読み込んだ) ら、前のノードは文書から外れている
  if (cached && (cached.length === 0 || cached[0].isConnected)) return cached;
  const nodes = collectReadableTextNodes(doc);
  textNodeCache.set(doc, nodes);
  return nodes;
}

function collectReadableTextNodes(doc: Document): Text[] {
  const root = doc.getElementById("epub-content-wrapper") ?? doc.body;
  if (!root) return [];
  const nodes: Text[] = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    let hidden = false;
    for (let parent = node.parentElement; parent && parent !== root; parent = parent.parentElement) {
      if (HIDDEN.has(parent.localName)) {
        hidden = true;
        break;
      }
    }
    if (!hidden) nodes.push(node as Text);
  }
  return nodes;
}

/**
 * すべてをつなげた中の `offset` の文字を持つ文字の断片と、その中の位置。終わりより後ろなら
 * null。
 */
export function locateOffset(lengths: number[], offset: number): { piece: number; offset: number } | null {
  if (!Number.isInteger(offset) || offset < 0) return null;
  let before = 0;
  for (let piece = 0; piece < lengths.length; piece++) {
    if (offset < before + lengths[piece]) return { piece, offset: offset - before };
    before += lengths[piece];
  }
  return null;
}

/** 画面のページにある読める文字の、最初から最後まで。 */
export interface TextRange {
  start: number;
  end: number;
}

/** 箱が iframe のビューポートの中 (画面のページ) にあるか。 */
function onScreen(rect: DOMRect, width: number, height: number): boolean {
  if (rect.width === 0 && rect.height === 0) return false;
  return rect.right > 0 && rect.left < width && rect.bottom > 0 && rect.top < height;
}

function charRect(doc: Document, node: Text, index: number): DOMRect {
  const range = doc.createRange();
  range.setStart(node, index);
  range.setEnd(node, Math.min(index + 1, node.length));
  return glyphRect(range);
}

/**
 * 章の中の箱が、画面のページより前か、ページの上か、後か。箱が無い (2 つの段落の間の空白の
 * ように、何も組まれていない) ものは "none"。
 *
 * ページは縦書きでは下へ、横書きでは右へ並ぶ (./pagination.ts)。読む順に進むほどページの
 * 並ぶ向きの位置は増えるので、読む順に並べた文字やノードは「前」「上」「後」の順に分かれる。
 * それで、画面の最初と最後の文字を二分探索で探せる
 */
export type Place = "before" | "on" | "after" | "none";

function placeOfRects(rects: Iterable<DOMRect>, vertical: boolean, size: number): Place {
  let before = false;
  let after = false;
  let any = false;
  for (const rect of rects) {
    if (rect.width === 0 && rect.height === 0) continue;
    any = true;
    const start = vertical ? rect.top : rect.left;
    const end = vertical ? rect.bottom : rect.right;
    if (end <= 0) before = true;
    else if (start >= size) after = true;
    else return "on";
  }
  if (!any) return "none";
  // ページをまたいで前と後ろにだけ箱がある (その間のページが空) ことは無いが、あれば前とみなす
  return before ? "before" : after ? "after" : "none";
}

/**
 * 読む順に並んだ `count` 個のうち、ページより前にない最初のもの。`placeAt` が "none" を返す
 * ものは、その後ろで最初に場所の分かるものと同じ場所とみなす。すべて前にあれば `count`。
 * 二分探索なので、`placeAt` を呼ぶのは数十回で済む
 */
export function firstNotBefore(count: number, placeAt: (index: number) => Place): number {
  // `index` 以降で最初に場所の分かるもの
  const known = (index: number): { index: number; place: Place } => {
    for (let i = index; i < count; i++) {
      const place = placeAt(i);
      if (place !== "none") return { index: i, place };
    }
    return { index: count, place: "after" };
  };
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const found = known(mid);
    if (found.place === "before") lo = found.index + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * 読む順に並んだ `count` 個のうち、ページより後ろにない最後のもの。`placeAt` が "none" を返す
 * ものは、その前で最後に場所の分かるものと同じ場所とみなす。すべて後ろにあれば -1
 */
export function lastNotAfter(count: number, placeAt: (index: number) => Place): number {
  const known = (index: number): { index: number; place: Place } => {
    for (let i = index; i >= 0; i--) {
      const place = placeAt(i);
      if (place !== "none") return { index: i, place };
    }
    return { index: -1, place: "before" };
  };
  let lo = -1;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    const found = known(mid);
    if (found.place === "after") hi = found.index - 1;
    else lo = mid;
  }
  return lo;
}

/**
 * ビューの枠 (見開きなら続いたページを出す 2 つ) にわたる、画面の最初と最後の文字の位置。
 * 文字が無ければ (画像のページ、固定レイアウトの本) null。
 *
 * ページを送るたびに呼ぶ。文字を 1 つずつ測ると 1 ページで数百回になり (日本語の本で 30ms
 * を超えた)、ページ送りが遅れる。画面の最初と最後の文字だけを二分探索で探す
 */
export function visibleTextRange(iframes: HTMLIFrameElement[], writingMode: WritingMode): TextRange | null {
  const vertical = writingMode === "vertical";
  try {
    let start: number | undefined;
    let end: number | undefined;
    for (const iframe of iframes) {
      const doc = iframe.contentDocument;
      if (!doc) continue;
      const { clientWidth: width, clientHeight: height } = doc.documentElement;
      const size = vertical ? height : width;
      const nodes = readableTextNodes(doc);
      const nodePlace = (index: number): Place => {
        const range = doc.createRange();
        range.selectNodeContents(nodes[index]);
        return placeOfRects(glyphRects(range), vertical, size);
      };
      const first = firstNotBefore(nodes.length, nodePlace);
      const last = lastNotAfter(nodes.length, nodePlace);
      if (first > last) continue;
      // それぞれのノードより前にある文字の数
      const offsetOf = (index: number) => {
        let before = 0;
        for (let i = 0; i < index; i++) before += nodes[i].length;
        return before;
      };
      const firstChar = firstOnScreenChar(doc, nodes, first, last, vertical, size, width, height);
      const lastChar = lastOnScreenChar(doc, nodes, first, last, vertical, size, width, height);
      if (!firstChar || !lastChar) continue;
      const firstAt = offsetOf(firstChar.node) + firstChar.index;
      const lastAt = offsetOf(lastChar.node) + lastChar.index;
      if (start === undefined) start = firstAt;
      end = Math.max(end ?? 0, lastAt);
    }
    return start === undefined || end === undefined ? null : { start, end };
  } catch {
    // 壊したばかりの枠の文書
    return null;
  }
}

/** ノードの `first` から `last` のうち、画面にある最初の文字 */
function firstOnScreenChar(
  doc: Document,
  nodes: readonly Text[],
  first: number,
  last: number,
  vertical: boolean,
  size: number,
  width: number,
  height: number
): { node: number; index: number } | null {
  for (let n = first; n <= last; n++) {
    const node = nodes[n];
    const place = (i: number) => placeOfRects([charRect(doc, node, i)], vertical, size);
    // ページより前にない最初の文字から、画面にある文字を探す (ふつうはその文字)
    for (let i = firstNotBefore(node.length, place); i < node.length; i++) {
      const rect = charRect(doc, node, i);
      if (onScreen(rect, width, height)) return { node: n, index: i };
      if (placeOfRects([rect], vertical, size) === "after") break;
    }
  }
  return null;
}

/** ノードの `first` から `last` のうち、画面にある最後の文字 */
function lastOnScreenChar(
  doc: Document,
  nodes: readonly Text[],
  first: number,
  last: number,
  vertical: boolean,
  size: number,
  width: number,
  height: number
): { node: number; index: number } | null {
  for (let n = last; n >= first; n--) {
    const node = nodes[n];
    const place = (i: number) => placeOfRects([charRect(doc, node, i)], vertical, size);
    for (let i = lastNotAfter(node.length, place); i >= 0; i--) {
      const rect = charRect(doc, node, i);
      if (onScreen(rect, width, height)) return { node: n, index: i };
      if (placeOfRects([rect], vertical, size) === "before") break;
    }
  }
  return null;
}

/** 組んだ章で、`offset` の文字を持つページ (0 から)。 */
export function pageOfTextOffset(
  iframe: HTMLIFrameElement | undefined,
  offset: number,
  writingMode: WritingMode
): number | undefined {
  try {
    const doc = iframe?.contentDocument;
    if (!doc) return undefined;
    const nodes = readableTextNodes(doc);
    const at = locateOffset(
      nodes.map((node) => node.length),
      offset
    );
    if (!at) return undefined;
    const range = doc.createRange();
    range.setStart(nodes[at.piece], at.offset);
    range.setEnd(nodes[at.piece], Math.min(at.offset + 1, nodes[at.piece].length));
    return pageOfRange(iframe, range, writingMode);
  } catch {
    return undefined;
  }
}

/**
 * 章の DOM のある点 (選択の始まりか終わり) より前にある、読める文字の数。ルビの読みの中や
 * 要素の間の点は、次の読める文字として数える。
 */
export function textOffsetAt(doc: Document, container: Node, offset: number): number {
  const nodes = readableTextNodes(doc);
  const point = doc.createRange();
  point.setStart(container, offset);
  point.collapse(true);
  let before = 0;
  for (const node of nodes) {
    if (node === container) return before + Math.min(offset, node.length);
    // ノードはその点か、その後から始まる。点はその文字より前にある
    if (point.comparePoint(node, 0) >= 0) return before;
    before += node.length;
  }
  return before;
}

/** DOM の範囲が覆う読める文字。何も覆わなければ null。 */
export function textOffsetsOfRange(doc: Document, range: Range): { start: number; end: number } | null {
  const start = textOffsetAt(doc, range.startContainer, range.startOffset);
  const end = textOffsetAt(doc, range.endContainer, range.endOffset);
  return end > start ? { start, end } : null;
}

/**
 * 読める文字の `start` から `end` の直前までの DOM の範囲。章の本文がそこまで届かなければ
 * (その後変わった) null。
 */
export function rangeOfTextOffsets(doc: Document, start: number, end: number): Range | null {
  if (!(end > start)) return null;
  const nodes = readableTextNodes(doc);
  const lengths = nodes.map((node) => node.length);
  const first = locateOffset(lengths, start);
  const last = locateOffset(lengths, end - 1);
  if (!first || !last) return null;
  const range = doc.createRange();
  range.setStart(nodes[first.piece], first.offset);
  range.setEnd(nodes[last.piece], last.offset + 1);
  return range;
}

/** `start` から `end` の直前までの読める文字。ルビの読みは除く。 */
export function readableTextBetween(doc: Document, start: number, end: number): string {
  return readableTextNodes(doc)
    .map((node) => node.data)
    .join("")
    .slice(start, end);
}

