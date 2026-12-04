// 本の中を動く。ページをめくることと、利用者が求めた場所 (目次の項目、検索の一致、
// スライダーのページ、しおりかマーカー) へ行くこと。
//
// どれも、どの章のどこを出すかを求め、出すのは useEpub の showLocation に (画面の章の中なら
// setPage に) 任せる。読んでいた場所から飛び離れる移動は先にそこを覚えておき、Backspace で
// 戻れるようにする (useJumpHistory)。

import { useCallback } from "react";
import type { Bookmark } from "../reader/annotations";
import { recordedPosition, type StartPosition } from "../reader/chapterPosition";
import type { Highlight } from "../reader/highlights";
import { spineIndexOfHref } from "../reader/hrefs";
import { pageOfAnchor, pageOfRange } from "../reader/pagination";
import { locateBookPage } from "../reader/progress";
import { findInDocument, type SearchHit } from "../reader/search";
import type { BookState, Locator, NavPosition } from "../reader/types";
import type { JumpKind } from "./useJumpHistory";

/**
 * 移動が useEpub に求めるもの。ほかのサブフックと同じく、useEpub の ref を読む getter を
 * 持つ変わらないオブジェクトなので、ここのコールバックも変わらない。
 */
export interface NavigationContext {
  book: BookState;
  position: NavPosition;
  /** ここまでの本全体のページ数。スライダーのページ番号のため */
  pageCounts: (number | undefined)[];
  isChapterPrePaginated: (index: number) => boolean;
  /**
   * 同時に画面に出すリフローの章のページの数。ページ送りはこれを越えて進む。見開きなら 2、
   * 見開きを 1 枚の続いたページにするときは 1
   */
  panesOnScreen: number;
  showLocation: (index: number, page: StartPosition, force?: boolean, locate?: Locator) => Promise<void>;
  setPage: (page: number) => void;
  pushHistory: (kind?: JumpKind) => void;
  /** 縦スクロールの表示 (useScrollMode)。出していれば、ページ送りは 1 画面ぶんのスクロールになる */
  scroll: { active: () => boolean; step: (direction: 1 | -1) => boolean };
}

export function useNavigation(ctxRef: React.RefObject<NavigationContext>) {
  const goToNext = useCallback(() => {
    const { book, position, isChapterPrePaginated, showLocation, setPage, scroll } = ctxRef.current;
    if (!book.bookInfo) return;
    if (scroll.active()) {
      scroll.step(1);
      return;
    }
    // 章をまだ組んでいる (章が変わった直後のキーの繰り返しなど)。ページ数が分からないので、
    // 仮の「1 ページ中 0 ページ目」を最後のページとして扱って先へ飛ばさずに、この一歩を
    // 無視する
    const { chapterIndex, page, totalPages, settled } = position;
    if (!settled) return;

    if (isChapterPrePaginated(chapterIndex)) {
      // 今の見開きのすべてのページを越える
      void showLocation(chapterIndex + (position.spineItems ?? 1), 0);
      return;
    }

    const step = ctxRef.current.panesOnScreen;
    if (page + step < totalPages) {
      setPage(page + step);
    } else {
      void showLocation(chapterIndex + 1, 0);
    }
  }, [ctxRef]);

  const goToPrev = useCallback(() => {
    const { book, position, isChapterPrePaginated, showLocation, setPage, scroll } = ctxRef.current;
    if (!book.bookInfo) return;
    if (scroll.active()) {
      scroll.step(-1);
      return;
    }
    const { chapterIndex, page, settled } = position;
    // goToNext を参照。進む前に今の章のレイアウトを待つ
    if (!settled) return;

    if (isChapterPrePaginated(chapterIndex)) {
      // showLocation は、前のページを含む見開きにそろえる
      if (chapterIndex > 0) void showLocation(chapterIndex - 1, -1);
      return;
    }

    const step = ctxRef.current.panesOnScreen;
    if (page > 0) {
      setPage(Math.max(0, page - step));
    } else if (chapterIndex > 0) {
      void showLocation(chapterIndex - 1, -1);
    }
  }, [ctxRef]);

  /** `start` で章へ飛ぶ。飛んだ元の場所を覚えておく。 */
  const jump = useCallback(
    (chapterIndex: number, start: StartPosition, locate?: Locator, kind?: JumpKind) => {
      const { pushHistory, showLocation } = ctxRef.current;
      pushHistory(kind);
      void showLocation(chapterIndex, start, false, locate);
    },
    [ctxRef]
  );

  /**
   * 目次のリンクをたどる (スパインの項目との合わせ方は ../reader/hrefs.ts を参照)。
   * フラグメントは章の中のどこで開くかを言う。1 つの章がいくつかの節を持つことがある
   * (青空文庫の章は改ページから改ページまで)。本文の中のリンクも同じ道を通る (基準にする
   * ファイルは、リンクのある章のファイルに直して渡す)。
   * 行き先の章がスパインに無ければ、何もせずに false を返す。
   */
  const goToHref = useCallback(
    (href: string): boolean => {
      const { book } = ctxRef.current;
      if (!book.bookInfo) return false;
      const fragment = href.split("#")[1];
      const chapterIndex = spineIndexOfHref(book.bookInfo.spine, href);
      const locate: Locator | undefined = fragment
        ? (iframes) => pageOfAnchor(iframes[0], fragment, ctxRef.current.book.writingMode)
        : undefined;
      if (chapterIndex === -1) return false;
      jump(chapterIndex, 0, locate);
      return true;
    },
    [ctxRef, jump]
  );

  /**
   * 検索の一致を開く。一致のあるページで章を開き、目で見つけられるよう一致した言葉を
   * 選んでおく。見開きではどちらのページに一致があってもよいので、すべての枠に選択を付ける。
   */
  const goToSearchHit = useCallback(
    (hit: SearchHit, query: string) => {
      const locate: Locator = (iframes) => {
        let page: number | undefined;
        iframes.forEach((iframe, paneIndex) => {
          const doc = iframe.contentDocument;
          const range = doc ? findInDocument(doc, query, hit.occurrence) : null;
          if (!range) return;
          const selection = iframe.contentWindow?.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          if (paneIndex === 0) page = pageOfRange(iframe, range, ctxRef.current.book.writingMode);
        });
        return page;
      };
      jump(hit.chapterIndex, 0, locate);
    },
    [ctxRef, jump]
  );

  const goToChapter = useCallback((index: number) => jump(index, 0), [jump]);

  /** 本全体でのページの番号 (0 から) へ飛ぶ。位置スライダーからなど。 */
  const goToPage = useCallback(
    (globalPage: number) => {
      const { book, pageCounts } = ctxRef.current;
      const target = locateBookPage(pageCounts, book.bookInfo?.total_chapters ?? 0, globalPage);
      if (target) jump(target.chapterIndex, target.page, undefined, "seek");
    },
    [ctxRef, jump]
  );

  const goToBookmark = useCallback(
    (bookmark: Bookmark) => jump(bookmark.chapterIndex, recordedPosition(bookmark)),
    [jump]
  );

  /** マーカーは最初の文字で開く。本文が変わっていればその近くで。 */
  const goToHighlight = useCallback(
    (highlight: Highlight) =>
      jump(highlight.chapterIndex, { fraction: highlight.chapterProgress ?? 0, textOffset: highlight.start }),
    [jump]
  );

  return { goToNext, goToPrev, goToHref, goToSearchHit, goToChapter, goToPage, goToBookmark, goToHighlight };
}
