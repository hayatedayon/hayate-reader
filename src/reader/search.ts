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
  const code = ch.charCodeAt(0);
  // ASCII と CJK の記号・かな・統合漢字は Array.from なしで即座に返す
  if (code < 0x80) {
    return code >= 0x41 && code <= 0x5a ? String.fromCharCode(code + 32) : ch;
  }
  if (code >= 0x3000 && code <= 0x9fff && ch.length === 1) {
    return ch;
  }
  const lower = ch.toLowerCase();
  // サロゲートペアは UTF-16 で 2 単位だが 1 文字 (コードポイント 1 つ)
  const isSingleChar =
    lower.length === 1 ||
    (lower.length === 2 &&
      lower.charCodeAt(0) >= 0xd800 &&
      lower.charCodeAt(0) <= 0xdbff &&
      lower.charCodeAt(1) >= 0xdc00 &&
      lower.charCodeAt(1) <= 0xdfff);
  return isSingleChar ? lower : ch;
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
 * 断片を 1 文字ずつ配列に写さずに走査して `occurrence` 番目の一致を探す。
 * `fallbackToFirst` が true なら、指定の回数まで見つからなかったときに同じ 1 回の走査で
 * 覚えておいた最初の一致を返す。
 */
function scanPieces(
  pieces: readonly string[],
  wanted: readonly string[],
  occurrence: number,
  fallbackToFirst: boolean
): TextSpan | null {
  if (wanted.length === 0) return null;

  const firstWanted = wanted[0];
  let firstMatch: TextSpan | null = null;
  let found = 0;
  let piece = 0;
  let offset = 0;

  while (piece < pieces.length) {
    const str = pieces[piece];
    if (offset >= str.length) {
      piece += 1;
      offset = 0;
      continue;
    }
    const cp = str.codePointAt(offset)!;
    const width = cp > 0xffff ? 2 : 1;
    const ch = width === 1 ? str[offset] : str.slice(offset, offset + 2);

    // 先頭文字が合わなければ 1 文字だけ進む (章のほとんどの場所はここで抜ける)
    if (firstWanted === SPACE ? !isSpace(ch) : fold(ch) !== firstWanted) {
      offset += width;
      continue;
    }

    let mp = piece;
    let mo = offset + width;
    let endPiece = piece;
    let endOffset = offset + width;
    let matched = true;

    // 先頭が空白の場合も連なりをすべて消費する
    if (firstWanted === SPACE) {
      while (mp < pieces.length) {
        const s = pieces[mp];
        if (mo >= s.length) {
          mp += 1;
          mo = 0;
          continue;
        }
        if (!isSpace(s[mo])) break;
        endPiece = mp;
        endOffset = mo + 1;
        mo += 1;
      }
    }

    for (let wi = 1; wi < wanted.length; wi++) {
      const w = wanted[wi];
      while (mp < pieces.length && mo >= pieces[mp].length) {
        mp += 1;
        mo = 0;
      }
      if (mp >= pieces.length) {
        matched = false;
        break;
      }
      if (w === SPACE) {
        // 続く文字は空白ではない (問い合わせの空白は 1 つにまとめてある) ので、連なりは全部使う
        let count = 0;
        while (mp < pieces.length) {
          const s = pieces[mp];
          if (mo >= s.length) {
            mp += 1;
            mo = 0;
            continue;
          }
          if (!isSpace(s[mo])) break;
          count += 1;
          endPiece = mp;
          endOffset = mo + 1;
          mo += 1;
        }
        if (count === 0) {
          matched = false;
          break;
        }
      } else {
        const s = pieces[mp];
        const mcp = s.codePointAt(mo)!;
        const mw = mcp > 0xffff ? 2 : 1;
        const mc = mw === 1 ? s[mo] : s.slice(mo, mo + 2);
        if (fold(mc) !== w) {
          matched = false;
          break;
        }
        endPiece = mp;
        endOffset = mo + mw;
        mo += mw;
      }
    }

    if (!matched) {
      offset += width;
      continue;
    }

    const span: TextSpan = { startPiece: piece, startOffset: offset, endPiece, endOffset };
    if (found === occurrence) return span;
    if (found === 0 && fallbackToFirst) firstMatch = span;
    found += 1;
    // 重ならない一致だけを数えるので、一致の直後から再開する
    piece = mp;
    offset = mo;
  }

  return fallbackToFirst ? firstMatch : null;
}

/**
 * 断片で届く文字 (文書の文字のノードを順に) の中の、`query` の `occurrence` 番目
 * (0 から) の一致。そこまで無ければ null。<em> で分かれた言葉のように、一致は
 * 断片をまたぐことがある。
 */
export function findInPieces(pieces: string[], query: string, occurrence: number): TextSpan | null {
  const wanted = prepareQuery(query);
  return scanPieces(pieces, wanted, occurrence, false);
}

/** 組んだ章の中の、`query` の `occurrence` 番目の一致を Range で。 */
export function findInDocument(doc: Document, query: string, occurrence: number): Range | null {
  const wanted = prepareQuery(query);
  if (wanted.length === 0) return null;
  const nodes = readableTextNodes(doc);
  // ブラウザがマークアップを直す本では、2 つの側の答えが食い違うことがある。それでも
  // 最初の一致の方が、章の先頭よりよい。1 回の走査で最初の一致も控えておく
  const span = scanPieces(
    nodes.map((node) => node.data),
    wanted,
    occurrence,
    occurrence > 0
  );
  if (!span) return null;
  const range = doc.createRange();
  range.setStart(nodes[span.startPiece], span.startOffset);
  range.setEnd(nodes[span.endPiece], span.endOffset);
  return range;
}
