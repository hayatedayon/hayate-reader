// マーカー: 利用者が印を付けた本文の箇所。
//
// マーカーは章の読める本文の文字の連なり (./textPosition.ts を参照) なので、
// どの文字サイズ・ウィンドウ・見開きでも同じ言葉に着く。マーカーについて持つもの (言葉、
// それがある節、メモ) は、本のしおりと一緒に保存する (./annotations.ts)。ここで扱うのは
// 一覧そのもので、React・DOM・Rust 側には触らない。

import type { Highlight, HighlightColor } from "./annotations";
import { normalizeNote } from "./bookmarks";

export type { Highlight, HighlightColor };

/** src-tauri/src/annotations.rs の MAX_HIGHLIGHTS と揃える */
export const MAX_HIGHLIGHTS = 2000;
/** マーカーの言葉として持つ箇所の最大の長さ (文字数) */
export const MAX_HIGHLIGHT_TEXT = 2000;

/**
 * マーカーを足す。いっぱいか、箇所が空なら同じ一覧を返し、呼び出し側はそれで何も
 * 足さなかったと分かる。まったく同じ言葉にもう一度引くと、色だけが変わる。
 */
export function addHighlight(highlights: Highlight[], created: Highlight): Highlight[] {
  if (!(created.end > created.start)) return highlights;
  const same = highlights.find(
    (highlight) =>
      highlight.chapterIndex === created.chapterIndex &&
      highlight.start === created.start &&
      highlight.end === created.end
  );
  if (same) return setHighlightColor(highlights, same.id, created.color);
  if (highlights.length >= MAX_HIGHLIGHTS) return highlights;
  const text = Array.from(created.text.trim()).slice(0, MAX_HIGHLIGHT_TEXT).join("");
  return inReadingOrder([...highlights, { ...created, text }]);
}

export function removeHighlight(highlights: Highlight[], id: string): Highlight[] {
  return highlights.filter((highlight) => highlight.id !== id);
}

/** マーカー `id` のメモを置き換えた同じ一覧 (空のメモはメモを消す)。 */
export function setHighlightNote(highlights: Highlight[], id: string, text: string): Highlight[] {
  const note = normalizeNote(text);
  let changed = false;
  const next = highlights.map((highlight) => {
    if (highlight.id !== id || (highlight.note ?? "") === note) return highlight;
    changed = true;
    const rest = { ...highlight };
    delete rest.note;
    return note ? { ...rest, note } : rest;
  });
  return changed ? next : highlights;
}

export function setHighlightColor(highlights: Highlight[], id: string, color: HighlightColor): Highlight[] {
  let changed = false;
  const next = highlights.map((highlight) => {
    if (highlight.id !== id || highlight.color === color) return highlight;
    changed = true;
    return { ...highlight, color };
  });
  return changed ? next : highlights;
}

/** 読んでいくときに箇所に出会う順。 */
export function inReadingOrder(highlights: Highlight[]): Highlight[] {
  return [...highlights].sort(
    (a, b) => a.chapterIndex - b.chapterIndex || a.start - b.start || a.end - b.end
  );
}

/** 章 1 つのマーカー。 */
export function highlightsIn(highlights: Highlight[], chapterIndex: number): Highlight[] {
  return highlights.filter((highlight) => highlight.chapterIndex === chapterIndex);
}

/**
 * 章のある文字の上にあるマーカー (あれば)。2 つが重なっていれば、短い方を指す。もう片方の
 * 中にわざと引いたものなので。
 */
export function highlightAt(highlights: Highlight[], chapterIndex: number, offset: number): Highlight | undefined {
  return highlights
    .filter((highlight) => highlight.chapterIndex === chapterIndex && offset >= highlight.start && offset < highlight.end)
    .reduce<Highlight | undefined>(
      (best, highlight) => (!best || highlight.end - highlight.start < best.end - best.start ? highlight : best),
      undefined
    );
}

/** マーカーのメモ。無ければ空の文字列。 */
export function highlightNote(highlight: Highlight): string {
  return highlight.note?.trim() ? highlight.note : "";
}

/** マーカーの新しい id。`hl-` と英数字。Hayate Library が --bookmark で受け付ける形 */
export function newHighlightId(now: number = Date.now(), random: number = Math.random()): string {
  return `hl-${now.toString(36)}-${random.toString(36).slice(2, 8)}`;
}
