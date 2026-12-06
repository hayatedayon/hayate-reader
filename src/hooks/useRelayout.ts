// 描き直す。ページの組み方や描き方を変える設定・ウィンドウの大きさの変化・縦書きと
// 横書きの切り替えで、今の位置を新しく描き、先に用意するビューを合わせる。
//
// 描き直しで位置を失わないよう、利用者がどこにいるかを、組み直しを越えて残る形
// (`currentStart`) で表す。出すのは useChapterDisplay の showLocation に任せる。ほかの
// サブフックと同じく、useEpub の ref を読む getter の文脈オブジェクトを受け取る。

import { useCallback, useEffect } from "react";
import { chapterFraction, type StartPosition } from "../reader/chapterPosition";
import { reflowLayoutKey } from "../reader/chapterHtml";
import type { BookState, ChapterView, Locator, NavPosition, ReflowLayout } from "../reader/types";
import { chooseWritingMode } from "../reader/writingMode";
import { choiceKey } from "../reader/writingModeChoices";
import type { FixedView, PageDirection, WritingMode } from "../reader/types";
import { resolveThemeColors, type ThemeSettings } from "./useTheme";
import { rememberFixedSpreadShift, rememberFixedView, rememberReversePageDirection, rememberWritingMode } from "../bookSettings";

/**
 * 描き直しが useEpub に求めるもの。getter は ref を読み、`setBook` は本の状態 (ref と
 * state) を替える。関数はどれも変わらないものなので、最初の描画のものを持ち続けてよい。
 */
export interface RelayoutContext {
  book: BookState;
  setBook: (state: BookState) => void;
  position: NavPosition;
  isChapterPrePaginated: (index: number) => boolean;
  isSpreadActive: () => boolean;
  showLocation: (index: number, page: StartPosition, force?: boolean, locate?: Locator) => Promise<void>;
  /** 組んでいる途中のビューが向かっている場所 (無ければ undefined) */
  pendingStart: () => StartPosition | undefined;
  /** 章の読み込み中・描画待ちの行き先 (無ければ null) */
  loadingTarget: () => { index: number; start: StartPosition; locate?: Locator } | null;
  getReflowLayout: () => ReflowLayout | null;
  isScrollActive: () => boolean;
  viewAt: (start: number) => ChapterView | undefined;
  prerenderNeighbours: (view: ChapterView) => void;
}

export function useRelayout(
  ctxRef: React.RefObject<RelayoutContext>,
  containerRef: React.RefObject<HTMLDivElement | null>,
  settings: ThemeSettings,
  /** 本全体のページ数。数え終えた章が増えるたびに変わる */
  pageCounts: (number | undefined)[]
) {
  /**
   * 利用者がどこにいるか。これから起きる組み直しを越えて残る形で表す。古いレイアウトの
   * ページ番号では、違う言葉に着いてしまう。画面の最初の文字を使い、
   * 新しいレイアウトではその文字を含むページを開く。まだ組んでいる途中の章は、
   * 求められた場所へ向かったまま。
   */
  const currentStart = useCallback((): StartPosition => {
    const ctx = ctxRef.current;
    const pending = ctx.pendingStart();
    if (!ctx.position.settled && pending !== undefined) return pending;
    const { chapterIndex, page, totalPages, textAnchor } = ctx.position;
    if (ctx.isChapterPrePaginated(chapterIndex)) return 0;
    const fraction = chapterFraction(page, totalPages);
    return textAnchor != null ? { fraction, textOffset: textAnchor } : { fraction };
  }, [ctxRef]);

  /** 再レイアウトの基準にする行き先。章の読み込み中・描画待ちなら、古いページではなくその行き先を保つ */
  const relayoutTarget = useCallback(() => {
    const ctx = ctxRef.current;
    const loading = ctx.loadingTarget();
    if (loading) return loading;
    return {
      index: ctx.position.fixedPageIndex ?? ctx.position.chapterIndex,
      start: currentStart(),
      locate: undefined,
    };
  }, [ctxRef, currentStart]);

  const setPageDirection = useCallback((direction: PageDirection) => {
    const ctx = ctxRef.current;
    const { book, position } = ctx;
    if (!book.bookInfo || !book.bookPath || !book.canChangePageDirection || book.pageDirection === direction) return;
    rememberReversePageDirection(choiceKey(book.bookInfo.fingerprint ?? "", book.bookPath), direction !== book.ownPageDirection);
    ctx.setBook({ ...book, pageDirection: direction });
    void ctx.showLocation(position.fixedPageIndex ?? position.chapterIndex, 0, true);
  }, [ctxRef]);

  // ページの組み方や描き方を変える設定 (テーマ・フォント・見開き) は、用意したすべての
  // 文書を古くするので、今の位置を新しく描く。
  const { spreadMode, prerenderAhead } = settings;
  const layoutSettings = reflowLayoutKey(settings);
  const { background, text, link } = resolveThemeColors(settings);
  useEffect(() => {
    const ctx = ctxRef.current;
    if (ctx.book.bookInfo) {
      const target = relayoutTarget();
      void ctx.showLocation(target.index, target.start, true, target.locate);
    }
  }, [background, text, link, layoutSettings, spreadMode, ctxRef, relayoutTarget]);

  /**
   * 本を、本が求める向きかその逆の向きの、縦書きか横書きで組み、本ごとにその選択を覚える。
   * 画面のページは、文字サイズを変えたときと同じく、利用者のいる文字で組み直す。
   * 固定ページの本には向きを変える本文が無い。
   */
  const setWritingMode = useCallback(
    (mode: WritingMode) => {
      const ctx = ctxRef.current;
      const book = ctx.book;
      if (!book.bookInfo || !book.bookPath || book.layout === "PrePaginated" || book.writingMode === mode) return;
      const own = { writingMode: book.ownWritingMode, pageDirection: book.ownPageDirection };
      rememberWritingMode(
        choiceKey(book.bookInfo.fingerprint ?? "", book.bookPath),
        mode === own.writingMode ? null : mode
      );
      const target = relayoutTarget();
      ctx.setBook({ ...book, ...chooseWritingMode(own, mode) });
      void ctx.showLocation(target.index, target.start, true, target.locate);
    },
    [ctxRef, relayoutTarget]
  );

  // 組み直しても、見開きの先頭ではなく、開いていたページを基準にする。
  const toggleFixedSpreadShift = useCallback(() => {
    const ctx = ctxRef.current;
    const { book, position } = ctx;
    if (!book.bookInfo || !book.bookPath || !book.canShiftFixedSpread ||
        position.fixedPageIndex === undefined || !ctx.isSpreadActive()) return;
    const shifted = !book.fixedSpreadShifted;
    rememberFixedSpreadShift(choiceKey(book.bookInfo.fingerprint ?? "", book.bookPath), shifted);
    ctx.setBook({ ...book, fixedSpreadShifted: shifted });
    void ctx.showLocation(position.fixedPageIndex, 0, true);
  }, [ctxRef]);

  /**
   * コミック・固定レイアウトの表示 (窓に収める・幅に合わせる) を替えて、本ごとに覚える。開いていた
   * ページのまま、新しい大きさで組み直す。表示を選べない本 (文章の章がある本) では何もしない。
   */
  const setFixedView = useCallback(
    (view: FixedView) => {
      const ctx = ctxRef.current;
      const { book, position } = ctx;
      if (!book.bookInfo || !book.bookPath || !book.canChooseFixedView || book.fixedView === view) return;
      rememberFixedView(choiceKey(book.bookInfo.fingerprint ?? "", book.bookPath), view);
      ctx.setBook({ ...book, fixedView: view });
      void ctx.showLocation(position.fixedPageIndex ?? position.chapterIndex, 0, true);
    },
    [ctxRef]
  );

  /** `w` のキー。窓に収める・幅に合わせる・縦に続けるを順に替える */
  const toggleFixedView = useCallback(() => {
    const { book } = ctxRef.current;
    setFixedView(book.fixedView === "fit" ? "width" : book.fixedView === "width" ? "scroll" : "fit");
  }, [ctxRef, setFixedView]);

  // 先に用意するページが増えた (減った): 今のビューの周りを合わせる
  useEffect(() => {
    const ctx = ctxRef.current;
    const view = ctx.viewAt(ctx.position.chapterIndex);
    if (view?.ready) ctx.prerenderNeighbours(view);
  }, [prerenderAhead, ctxRef]);

  // 裏で数えた章が、それだけで先に用意したいページ送りの分をまかなえるほど長いと
  // 分かることがある (../reader/prerender.ts)。その先に用意したビューを手放す。ほかの
  // ビューが出るのを待っている間はしない。そのビューは画面のビューの近くになく、一緒に
  // 落とされてしまうため。
  useEffect(() => {
    const ctx = ctxRef.current;
    if (ctx.pendingStart() !== undefined) return;
    const view = ctx.viewAt(ctx.position.chapterIndex);
    if (view?.ready) ctx.prerenderNeighbours(view);
  }, [pageCounts, ctxRef]);

  // ウィンドウを動かさずにツールバーを重ねたときも、読書領域の大きさに合わせて描き直す。
  useEffect(() => {
    const viewer = containerRef.current?.parentElement;
    if (!viewer) return;
    let width = viewer.clientWidth;
    let height = viewer.clientHeight;
    let dpr = window.devicePixelRatio || 1;
    let resizeTimeout: ReturnType<typeof setTimeout> | null = null;

    const observer = new ResizeObserver(() => {
      const nextDpr = window.devicePixelRatio || 1;
      if (width === viewer.clientWidth && height === viewer.clientHeight && dpr === nextDpr) return;
      width = viewer.clientWidth;
      height = viewer.clientHeight;
      dpr = nextDpr;
      if (resizeTimeout) clearTimeout(resizeTimeout);
      const scheduledBook = ctxRef.current.book.bookPath;
      resizeTimeout = setTimeout(() => {
        const ctx = ctxRef.current;
        // 本を開く前や別の本で起きたリサイズの遅延タイマーは、新しく開いた本に当てない
        if (!ctx.book.bookInfo || ctx.book.bookPath !== scheduledBook) return;
        const loading = ctx.loadingTarget();
        if (!loading && !ctx.isScrollActive()) {
          const current = ctx.viewAt(ctx.position.chapterIndex);
          const layout = ctx.getReflowLayout();
          // すでに今の寸法で組まれているビューを壊して作り直さない
          if (current && layout && current.viewKey === layout.viewKey) return;
        }
        const target = relayoutTarget();
        void ctx.showLocation(target.index, target.start, true, target.locate);
      }, 200);
    });

    observer.observe(viewer);
    return () => {
      observer.disconnect();
      if (resizeTimeout) clearTimeout(resizeTimeout);
    };
  }, [containerRef, ctxRef, relayoutTarget]);

  return { setWritingMode, setPageDirection, toggleFixedSpreadShift, setFixedView, toggleFixedView };
}
