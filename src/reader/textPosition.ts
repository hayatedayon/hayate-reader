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

interface TextIndex {
  nodes: readonly Text[];
  /** `offsets[i]` は `nodes[i]` より前にある UTF-16 コード単位の累計 (`offsets[nodes.length]` が合計) */
  offsets: Uint32Array;
}

/**
 * 章の文書ごとに覚えた、読める文字のノードと累計位置。章の DOM は組んだ後に文字を変えない (マーカーは
 * CSS Custom Highlight API で描く。./selection.ts) ので、1 回たどれば足りる。ページを送る
 * たびに章の頭からたどり直すと、長い章ではそれだけで時間がかかる
 */
const textNodeCache = new WeakMap<Document, TextIndex>();

function readableTextIndex(doc: Document): TextIndex {
  const cached = textNodeCache.get(doc);
  // 文書を開き直した (同じ枠に別の章を読み込んだ) ら、前のノードは文書から外れている
  if (cached && (cached.nodes.length === 0 || cached.nodes[0].isConnected)) return cached;
  const nodes = collectReadableTextNodes(doc);
  const offsets = new Uint32Array(nodes.length + 1);
  let total = 0;
  for (let i = 0; i < nodes.length; i++) {
    offsets[i] = total;
    total += nodes[i].length;
  }
  offsets[nodes.length] = total;
  const index: TextIndex = { nodes, offsets };
  textNodeCache.set(doc, index);
  return index;
}

/** 章の本文として読む文字のノード。読む順。文書ごとに覚えるので、返したものは変えないこと */
export function readableTextNodes(doc: Document): readonly Text[] {
  return readableTextIndex(doc).nodes;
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

/** 累計 UTF-16 位置の配列から `offset` を持つ断片を二分探索で求める。終わりより後ろなら null。 */
function locateOffsetInIndex(offsets: Uint32Array, offset: number): { piece: number; offset: number } | null {
  if (!Number.isInteger(offset) || offset < 0) return null;
  const count = offsets.length - 1;
  if (count === 0 || offset >= offsets[count]) return null;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid + 1] <= offset) lo = mid + 1;
    else hi = mid;
  }
  return { piece: lo, offset: offset - offsets[lo] };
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

function charRect(range: Range, node: Text, index: number): DOMRect {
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
  const memo = new Map<number, Place>();
  const getPlace = (index: number): Place => {
    let place = memo.get(index);
    if (place === undefined) {
      place = placeAt(index);
      memo.set(index, place);
    }
    return place;
  };
  // `index` 以降で最初に場所の分かるもの
  const known = (index: number): { index: number; place: Place } => {
    for (let i = index; i < count; i++) {
      const place = getPlace(i);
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
  const memo = new Map<number, Place>();
  const getPlace = (index: number): Place => {
    let place = memo.get(index);
    if (place === undefined) {
      place = placeAt(index);
      memo.set(index, place);
    }
    return place;
  };
  const known = (index: number): { index: number; place: Place } => {
    for (let i = index; i >= 0; i--) {
      const place = getPlace(i);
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
      const { nodes, offsets } = readableTextIndex(doc);
      if (nodes.length === 0) continue;
      // 1 つの Range を使い回し、同じノードの計測結果も 2 回の二分探索で共有する
      const range = doc.createRange();
      const nodePlaceCache = new Map<number, Place>();
      const nodePlace = (index: number): Place => {
        let place = nodePlaceCache.get(index);
        if (place !== undefined) return place;
        range.selectNodeContents(nodes[index]);
        place = placeOfRects(glyphRects(range), vertical, size);
        nodePlaceCache.set(index, place);
        return place;
      };
      const first = firstNotBefore(nodes.length, nodePlace);
      const last = lastNotAfter(nodes.length, nodePlace);
      if (first > last) continue;
      const firstChar = firstOnScreenChar(range, nodes, first, last, vertical, size, width, height);
      const lastChar = lastOnScreenChar(range, nodes, first, last, vertical, size, width, height);
      if (!firstChar || !lastChar) continue;
      const firstAt = offsets[firstChar.node] + firstChar.index;
      const lastAt = offsets[lastChar.node] + lastChar.index;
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
  range: Range,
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
    const place = (i: number) => placeOfRects([charRect(range, node, i)], vertical, size);
    // ページより前にない最初の文字から、画面にある文字を探す (ふつうはその文字)
    for (let i = firstNotBefore(node.length, place); i < node.length; i++) {
      const rect = charRect(range, node, i);
      if (onScreen(rect, width, height)) return { node: n, index: i };
      if (placeOfRects([rect], vertical, size) === "after") break;
    }
  }
  return null;
}

/** ノードの `first` から `last` のうち、画面にある最後の文字 */
function lastOnScreenChar(
  range: Range,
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
    const place = (i: number) => placeOfRects([charRect(range, node, i)], vertical, size);
    for (let i = lastNotAfter(node.length, place); i >= 0; i--) {
      const rect = charRect(range, node, i);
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
    const { nodes, offsets } = readableTextIndex(doc);
    const at = locateOffsetInIndex(offsets, offset);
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
  const { nodes, offsets } = readableTextIndex(doc);
  if (nodes.length === 0) return 0;
  const point = doc.createRange();
  point.setStart(container, offset);
  point.collapse(true);
  // nodes は文書順に並んでいるので、点の後ろに現れる最初のノードを二分探索で見つける
  let lo = 0;
  let hi = nodes.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (point.comparePoint(nodes[mid], 0) < 0) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && nodes[lo - 1] === container) return offsets[lo - 1] + Math.min(offset, nodes[lo - 1].length);
  if (lo < nodes.length && nodes[lo] === container) return offsets[lo] + Math.min(offset, nodes[lo].length);
  return offsets[lo];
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
  const { nodes, offsets } = readableTextIndex(doc);
  const first = locateOffsetInIndex(offsets, start);
  const last = locateOffsetInIndex(offsets, end - 1);
  if (!first || !last) return null;
  const range = doc.createRange();
  range.setStart(nodes[first.piece], first.offset);
  range.setEnd(nodes[last.piece], last.offset + 1);
  return range;
}

/** `start` から `end` の直前までの読める文字。ルビの読みは除く。 */
export function readableTextBetween(doc: Document, start: number, end: number): string {
  const { nodes, offsets } = readableTextIndex(doc);
  const total = offsets[nodes.length];
  const from = Math.max(0, Math.trunc(start < 0 ? total + start : start));
  const to = Math.min(total, Math.trunc(end < 0 ? total + end : end));
  if (!(to > from)) return "";
  const first = locateOffsetInIndex(offsets, from);
  const last = locateOffsetInIndex(offsets, to - 1);
  if (!first || !last) return "";
  if (first.piece === last.piece) {
    return nodes[first.piece].data.slice(first.offset, last.offset + 1);
  }
  let out = nodes[first.piece].data.slice(first.offset);
  for (let i = first.piece + 1; i < last.piece; i++) {
    out += nodes[i].data;
  }
  out += nodes[last.piece].data.slice(0, last.offset + 1);
  return out;
}

