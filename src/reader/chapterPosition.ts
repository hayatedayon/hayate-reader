// レイアウトが変わっても残る、章の中の場所。
//
// ページ番号は、数えたときのレイアウトでしか意味を持たない。文字を大きくするかウィンドウを
// 狭くすると、10 ページ目には違う言葉が入る。そこで位置は、そのページが
// 章のどのあたりから始まるか (章のページの割合) でも持ち、章を組み直したらページに戻す。
// 画面に来るのは古いページが始まったところで、読んでいた行の数行前後になる。
//
// これは近似で、ページはどれも同じだけ埋まっているとは限らず、節ごとに
// 新しいページから始まる章は大きくずれる。そのため代わりの手段でしかない。分かっていれば、
// ページの始まりの文字 (./textPosition.ts) で場所を見つけ直す。

/**
 * 章を開く場所。今のレイアウトのページ (-1 は最後) か、レイアウトより長く残る場所。
 * `textOffset` の文字 (./textPosition.ts を参照) で、文字が見つからなければ (文字の無い章、
 * 本文が変わった章) 章のページの割合で代わりにする。
 */
export type StartPosition = number | { fraction: number; textOffset?: number };

/** ページ `page` (0 から) が章のどのあたりから始まるか (0..1)。 */
export function chapterFraction(page: number, totalPages: number): number {
  if (!Number.isFinite(page) || !Number.isFinite(totalPages) || totalPages <= 1) return 0;
  return Math.min(1, Math.max(0, page / totalPages));
}

/** 章の `fraction` の割合の点を含むページ (0 から)。 */
export function pageAtFraction(fraction: number, totalPages: number): number {
  if (!Number.isFinite(fraction) || totalPages <= 1) return 0;
  // わずかな値を足し、ページ / 合計 → 割合 → ページが 1 つ手前に着かないようにする
  const page = Math.floor(fraction * totalPages + 1e-6);
  return Math.min(totalPages - 1, Math.max(0, page));
}

/** 章が `totalPages` ページになったときに、開く位置が指すページ。 */
export function resolvePosition(start: StartPosition, totalPages: number): number {
  return typeof start === "number" ? start : pageAtFraction(start.fraction, totalPages);
}

/**
 * ページと、新しいビルドからは割合とページの始まりの文字で記録したものの開く位置。
 * ある中でいちばん長持ちするもの。
 */
export function recordedPosition(record: {
  pageInChapter: number;
  chapterProgress?: number;
  chapterTextOffset?: number;
}): StartPosition {
  const { chapterProgress, chapterTextOffset } = record;
  const fraction = typeof chapterProgress === "number" && Number.isFinite(chapterProgress) ? chapterProgress : undefined;
  const textOffset =
    typeof chapterTextOffset === "number" && Number.isInteger(chapterTextOffset) && chapterTextOffset >= 0
      ? chapterTextOffset
      : undefined;
  if (textOffset !== undefined) return { fraction: fraction ?? 0, textOffset };
  return fraction !== undefined ? { fraction } : record.pageInChapter;
}
