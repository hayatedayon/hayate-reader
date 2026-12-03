// 位置スライダーに出す、本全体でのページ番号。
//
// 本当のページ数を持つのは、画面の外で組み終えた章だけ (../hooks/usePageCounts.ts を参照)。
// 残りは見積もるので、測っている間は合計がずれ、すべての章を数え終えると落ち着く。
// それまではスライダーがそう示す。

/**
 * まだ測っていない章に仮に置くページ数。測った章の平均 (本全体の合計は測るにつれて落ち着く)
 */
export const estimatePagesPerChapter = (counts: (number | undefined)[]): number => {
  const measured = counts.filter((c): c is number => c !== undefined);
  if (measured.length === 0) return 1;
  return Math.max(1, Math.round(measured.reduce((a, b) => a + b, 0) / measured.length));
};

export interface BookPosition {
  /** 本全体の中のページ (0 から)。本の範囲に収める */
  currentPage: number;
  totalPages: number;
  /** まだ見積もっただけの章があれば false */
  isPageCountComplete: boolean;
}

/** 読書位置が本全体のどこにあるか。ページ数を測った章はその数を、残りは見積もりを使う。 */
export const computeBookPosition = (
  pageCounts: (number | undefined)[],
  totalChapters: number,
  chapterIndex: number,
  pageInChapter: number
): BookPosition => {
  const estimate = estimatePagesPerChapter(pageCounts);
  let totalPages = 0;
  let currentPage = pageInChapter;
  let measuredChapters = 0;

  for (let i = 0; i < totalChapters; i++) {
    const measured = pageCounts[i];
    if (measured !== undefined) measuredChapters += 1;
    const count = measured ?? estimate;
    if (i < chapterIndex) currentPage += count;
    totalPages += count;
  }

  return {
    currentPage: Math.min(currentPage, Math.max(0, totalPages - 1)),
    totalPages,
    isPageCountComplete: totalChapters > 0 && measuredChapters === totalChapters,
  };
};

/**
 * 本全体でのページの番号を、それを含む章と、その章の中のページに分ける。
 * computeBookPosition と同じ数と見積もりを使う。本に章が無ければ null。
 */
export const locateBookPage = (
  pageCounts: (number | undefined)[],
  totalChapters: number,
  globalPage: number
): { chapterIndex: number; page: number } | null => {
  if (totalChapters <= 0) return null;
  const estimate = estimatePagesPerChapter(pageCounts);
  let remaining = Math.max(0, Math.floor(globalPage));
  for (let i = 0; i < totalChapters; i++) {
    const count = pageCounts[i] ?? estimate;
    if (remaining < count) return { chapterIndex: i, page: remaining };
    remaining -= count;
  }
  // 終わりを越えた: 最後の章の最後のページ
  return { chapterIndex: totalChapters - 1, page: -1 };
};
