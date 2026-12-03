// 組んだページの上で、検索の一致を見つける。
//
// Rust 側は本の本文を探し、「5 章の 3 つ目の一致」と答える (src-tauri/src/search.rs)。
// ここではそれを画面の言葉に戻す。章の本文を同じやり方で読み (ルビの
// 読み・スクリプト・スタイルを除く)、同じやり方で合わせる (1 文字ずつ大文字・小文字をそろえ、
// 重ならない) ので、3 つ目の一致まで数えると同じ言葉に着く。ページはその言葉があるページ。

import { readableTextNodes } from "./textPosition";

/** Rust 側が受け付ける問い合わせの最大の長さ (search.rs の MAX_QUERY_CHARS) */
const MAX_QUERY_CHARS = 200;

/** Rust 側が送る検索の結果 */
export interface SearchHit {
  chapterIndex: number;
  /** 章の中の何番目の一致か (0 から) */
  occurrence: number;
  before: string;
  matched: string;
  after: string;
}

export interface SearchResults {
  hits: SearchHit[];
  /** 送ったより多くの一致が見つかった */
  truncated: boolean;
}

/** Rust 側が検索の間に送るもの (search.rs の SearchEvent) */
export type SearchEvent = { kind: "hits"; hits: SearchHit[] } | { kind: "done"; truncated: boolean };

/** 比べるために文字をそろえる。1 文字のままなら小文字にする。 */
export function fold(ch: string): string {
  const lower = ch.toLowerCase();
  return Array.from(lower).length === 1 ? lower : ch;
}

/**
 * 問い合わせの空白の連なりを表す印 (search.rs の `SPACE`)。本文では、空白の連なり (1 文字以上)
 * のどれにも当たる。
 */
const SPACE = " ";

/**
 * 本文の空白として数える文字 (search.rs の `is_space`)。段落の間の改行と、青空文庫の段落の頭の
 * 全角の空白を含む。`\s` は使わない (Rust 側と、数える文字を一致させるため)。
 */
function isSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\u3000";
}

/**
 * 比べる形の問い合わせ (search.rs の `prepare_query`)。前後の空白を除き、長さを押さえ、そろえる。
 * 途中の空白の連なりは `SPACE` 1 つにする。選んだ文字を検索の言葉にするとき、段落をまたぐ選択の
 * 改行は空白 1 つにされる (検索の欄は 1 行) が、本文のその場所は改行や、改行と全角の空白 (青空文庫の字下げ) や、何も無いことが
 * あるので、空白は本文の空白の連なりに当てる。
 */
function prepareQuery(query: string): string[] {
  const wanted: string[] = [];
  for (const ch of Array.from(query.trim()).slice(0, MAX_QUERY_CHARS)) {
    if (isSpace(ch)) {
      if (wanted[wanted.length - 1] !== SPACE) wanted.push(SPACE);
    } else {
      wanted.push(fold(ch));
    }
  }
  return wanted;
}

/** 一致の始まりと終わり。どの文字の断片の、どの UTF-16 の位置か。 */
export interface TextSpan {
  startPiece: number;
  startOffset: number;
  endPiece: number;
  endOffset: number;
}

/**
 * 断片で届く文字 (文書の文字のノードを順に) の中の、`query` の `occurrence` 番目
 * (0 から) の一致。そこまで無ければ null。<em> で分かれた言葉のように、一致は
 * 断片をまたぐことがある。
 */
export function findInPieces(pieces: string[], query: string, occurrence: number): TextSpan | null {
  const wanted = prepareQuery(query);
  if (wanted.length === 0) return null;

  // そろえたすべての文字と、その出どころ。空白は印のまま (本文の空白の連なりに当てる)
  const chars: { ch: string; space: boolean; piece: number; offset: number; width: number }[] = [];
  pieces.forEach((piece, index) => {
    let offset = 0;
    for (const ch of piece) {
      chars.push({ ch: fold(ch), space: isSpace(ch), piece: index, offset, width: ch.length });
      offset += ch.length;
    }
  });

  /** `at` から始まる一致の終わり (その次の文字の位置)。当たらなければ -1 */
  const matchEnd = (at: number): number => {
    let k = at;
    for (const ch of wanted) {
      if (k >= chars.length) return -1;
      if (ch === SPACE) {
        // 続く文字は空白ではない (問い合わせの空白は 1 つにまとめてある) ので、連なりは全部使う
        if (!chars[k].space) return -1;
        while (k < chars.length && chars[k].space) k += 1;
      } else {
        if (chars[k].ch !== ch) return -1;
        k += 1;
      }
    }
    return k;
  };

  let found = 0;
  let at = 0;
  while (at < chars.length) {
    const end = matchEnd(at);
    if (end < 0) {
      at += 1;
      continue;
    }
    if (found === occurrence) {
      const first = chars[at];
      const last = chars[end - 1];
      return {
        startPiece: first.piece,
        startOffset: first.offset,
        endPiece: last.piece,
        endOffset: last.offset + last.width,
      };
    }
    found += 1;
    at = end;
  }
  return null;
}

/** 組んだ章の中の、`query` の `occurrence` 番目の一致を Range で。 */
export function findInDocument(doc: Document, query: string, occurrence: number): Range | null {
  const nodes = readableTextNodes(doc);
  const span =
    findInPieces(
      nodes.map((node) => node.data),
      query,
      occurrence
    ) ??
    // ブラウザがマークアップを直す本では、2 つの側の答えが食い違うことがある。それでも
    // 最初の一致の方が、章の先頭よりよい
    (occurrence > 0 ? findInPieces(nodes.map((node) => node.data), query, 0) : null);
  if (!span) return null;
  const range = doc.createRange();
  range.setStart(nodes[span.startPiece], span.startOffset);
  range.setEnd(nodes[span.endPiece], span.endOffset);
  return range;
}
