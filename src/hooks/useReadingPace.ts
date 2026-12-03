// 利用者が読む速さを覚え、残りの量を言う。
//
// 先へめくったページはどれも見本になる。離れたばかりのページにあった文字と、
// 画面にあった時間 (計算と、何を見本と数えるかは ../reader/readingPace.ts にある)。移動
// (目次、スライダー、検索) は読むことではなく、戻るのもそうではないので、何かを教えるのは
// 次のページへの一歩だけ。
//
// 速さは本ではなく利用者のものなので、表示の設定と同じく、本やセッションをまたいで
// 設定のファイル (../settingsFile.ts) に持つ。

import { useEffect, useRef, useState } from "react";
import { savedSection, saveSection } from "../settingsFile";
import type { TextRange } from "../reader/textPosition";
import {
  INITIAL_PACE,
  PAGES_TO_LEARN,
  isReadPage,
  learnFromPage,
  minutesLeft,
  pagesLeftInBook,
  pagesLeftInChapter,
  parsePace,
  type ReadingPace,
} from "../reader/readingPace";

/** 設定のファイルの、読む速さを持つ欄 */
const SECTION = "pace";

/** 利用者がいる場所。useEpub が伝えるとおりに。 */
export interface PacePosition {
  bookPath: string | null;
  chapterIndex: number;
  pageInChapter: number;
  totalPagesInChapter: number;
  /** 同時に画面に出すページ (リフローの見開きなら 2) */
  paneCount: number;
  /** 同時に画面に出すスパインの項目 (固定レイアウトの見開きなら 2) */
  spineItems: number;
  /** 本全体でのページ番号 (../reader/progress.ts を参照) */
  currentPage: number;
  totalPages: number;
  textRange: TextRange | null;
}

export interface PaceEstimate {
  /** 画面のページより後ろにある章のページの数 */
  chapterPagesLeft: number;
  /** 章の終わりと本の終わりまでの分数 */
  chapterMinutesLeft: number;
  bookMinutesLeft: number;
  /** 利用者自身の速さが分かるだけページを読むまでは false */
  learnt: boolean;
}

function loadPace(): ReadingPace {
  try {
    return parsePace(savedSection(SECTION));
  } catch {
    return INITIAL_PACE;
  }
}

/**
 * `onPageRead` は、先へめくったページが「読んだ」と言えるとき (速さを覚えるのと同じ判断) に、
 * そのページの字数を受け取る。読んだ字数の記録 (./useReadingLog.ts) が使う。
 */
export function useReadingPace(position: PacePosition, onPageRead?: (chars: number) => void): PaceEstimate {
  const [pace, setPace] = useState<ReadingPace>(loadPace);
  // 呼び先が変わっても、ページを数え直さない (どのページが読まれたかは、位置だけで決まる)
  const onPageReadRef = useRef(onPageRead);
  useEffect(() => {
    onPageReadRef.current = onPageRead;
  }, [onPageRead]);
  /** 画面のページ、そこにある文字の数、画面に出た時刻 */
  const shownRef = useRef<{
    bookPath: string | null;
    chapterIndex: number;
    page: number;
    step: number;
    spineItems: number;
    chars: number;
    since: number;
  } | null>(null);

  const { bookPath, chapterIndex, pageInChapter, paneCount, spineItems, textRange } = position;
  const chars = textRange ? textRange.end - textRange.start + 1 : 0;

  useEffect(() => {
    const now = Date.now();
    const shown = shownRef.current;
    if (shown && shown.bookPath === bookPath && bookPath) {
      const nextPage = chapterIndex === shown.chapterIndex && pageInChapter === shown.page + shown.step;
      const nextChapter = chapterIndex === shown.chapterIndex + shown.spineItems && pageInChapter === 0;
      if (nextPage || nextChapter) {
        setPace((prev) => learnFromPage(prev, shown.chars, now - shown.since));
        if (isReadPage(shown.chars, now - shown.since)) onPageReadRef.current?.(shown.chars);
      }
    }
    shownRef.current = {
      bookPath,
      chapterIndex,
      page: pageInChapter,
      step: Math.max(1, paneCount),
      spineItems: Math.max(1, spineItems),
      chars,
      since: now,
    };
  }, [bookPath, chapterIndex, pageInChapter, paneCount, spineItems, chars]);

  useEffect(() => {
    // 覚えられなくても、また覚え直すだけ
    saveSection(SECTION, pace);
  }, [pace]);

  const perPage = chars > 0 ? chars / Math.max(1, paneCount) : null;
  const chapterPagesLeft = pagesLeftInChapter(pageInChapter, paneCount, position.totalPagesInChapter);
  return {
    chapterPagesLeft,
    chapterMinutesLeft: minutesLeft(chapterPagesLeft, pace, perPage),
    bookMinutesLeft: minutesLeft(pagesLeftInBook(position.currentPage, Math.max(paneCount, spineItems), position.totalPages), pace, perPage),
    learnt: pace.samples >= PAGES_TO_LEARN,
  };
}
