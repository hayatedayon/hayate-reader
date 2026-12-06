// 用意したビューを画面に出す。章の位置を決めて出す (showLocation)、用意できたビューを
// 見えるビューにする (showView)、章の中を描き直さずに動く (setPage)。
//
// どの章のどこを出すかを決めるのは useNavigation や useEpub の組み直しで、ここはそれを受けて
// 実際に画面を替える。ビューの登録は useChapterViews、章の取得は useChapterLoader にある。
//
// 古くなった showLocation の呼び出し (新しい移動が始まった) は、移動のたびに増やす番号
// (`locationSeqRef`) で見分ける。

import { useCallback, useRef } from "react";
import type { ChapterContent } from "../types/epub";
import { getFixedSpreadRange } from "../reader/rendition";
import { applyPageTransform, resolveStartPage } from "../reader/pagination";
import { resolvePosition, type StartPosition } from "../reader/chapterPosition";
import { pageOfTextOffset, visibleTextRange } from "../reader/textPosition";
import type { BookState, ChapterView, Locator, NavPosition, NavState } from "../reader/types";
import { toReaderError, type ReaderError } from "../i18n/errors";
import type { useChapterViews } from "./useChapterViews";

/**
 * 読んでいる途中で読み込めなかった章。画面のページはそのままにし、そう知らせて、
 * やり直すために行き先を覚えておく。
 */
export interface ChapterError {
  error: ReaderError;
  chapterIndex: number;
  page: StartPosition;
  locate?: Locator;
}

/**
 * 画面に出すために useEpub が持つもの。ほかのサブフックと同じく、ref を読む getter を持つ
 * 変わらないオブジェクト (`setPosition`・`setIframes` は、その ref を書く)。`views` ・
 * `ensureMeasurement` などの関数はどれも変わらないものなので、最初の描画のものを持ち続けてよい。
 */
export interface ChapterDisplayContext {
  book: BookState;
  /** 画面のビューの位置 (navRef) */
  position: NavPosition;
  setPosition: (position: NavPosition) => void;
  /** 見えているビューの iframe。枠の順 */
  iframes: HTMLIFrameElement[];
  setIframes: (iframes: HTMLIFrameElement[]) => void;
  isChapterPrePaginated: (index: number) => boolean;
  isSpreadActive: () => boolean;
  loadChapter: (path: string, index: number) => Promise<ChapterContent>;
  trackChapterChange: (index: number) => void;
  /** 本全体のページ数に、章のページ数を覚えさせる (usePageCounts) */
  recordPageCount: (chapterIndex: number, totalPages: number, layoutKey: string) => void;
  ensureMeasurement: (
    layoutKey: string,
    writingMode: BookState["writingMode"],
    paneWidth: number,
    containerHeight: number,
    side: "left" | "single"
  ) => void;
  /** 章のしおりの見出しを付け直す (useBookmarks) */
  relabelBookmarksIn: (chapterIndex: number, iframe: HTMLIFrameElement | undefined) => void;
  /** 章のマーカーを描く (useHighlights) */
  paintHighlights: (chapterIndex: number, iframes: HTMLIFrameElement[]) => void;
  views: Pick<
    ReturnType<typeof useChapterViews>,
    | "getReflowLayout"
    | "dropStale"
    | "readyView"
    | "viewAt"
    | "buildView"
    | "prerenderNeighbours"
    | "swapIn"
    | "setPending"
    | "clearPending"
  >;
  /**
   * 固定ページのビューを出したとき (行く先が戻る向きなら読み終わる角に置く)・そうでないビューを
   * 出したときの、ページの拡大 (usePageZoom)
   */
  pageZoom: { show: (row: HTMLElement, edge: "start" | "end") => void; clear: () => void };
  /** 縦スクロールの表示 (useScrollMode)。この本が縦スクロールなら `wanted` */
  scroll: {
    wanted: () => boolean;
    active: () => boolean;
    show: (index: number, force: boolean) => void;
    destroy: () => void;
  };
  setNavState: (update: NavState | ((prev: NavState) => NavState)) => void;
  setChapterError: (error: ChapterError | null) => void;
}

export function useChapterDisplay(ctxRef: React.RefObject<ChapterDisplayContext>) {
  /** 古くなった showLocation の呼び出し (新しい移動が始まった) を見分けるための番号 */
  const locationSeqRef = useRef<number>(0);
  /**
   * 番号 `seq` の移動で、開く章の中で探すもの (リンクの指す要素や検索の一致)。ページは章を
   * 組んだ後にしか分からないので、ビューを出すときに探す。
   */
  const startAnchorRef = useRef<{ seq: number; locate: Locator } | null>(null);
  /**
   * 移動先のビューが画面に適用されるまで保持する行き先 (章の読み込み中およびビューの
   * 描画待ちの間)。途中でリサイズや設定変更による再レイアウトが走っても、古いページや
   * 章の先頭へ戻らずにこの行き先と `locate` を保って組み直す。
   */
  const loadingTargetRef = useRef<{ index: number; start: StartPosition; locate?: Locator } | null>(null);

  /** 待っている移動と描画を無効にする (本を閉じるとき) */
  const invalidate = useCallback(() => {
    locationSeqRef.current += 1;
    loadingTargetRef.current = null;
    startAnchorRef.current = null;
  }, []);

  /** 読み込み中・描画待ちの行き先 (無ければ null) */
  const loadingTarget = useCallback(() => loadingTargetRef.current, []);

  /**
   * 用意できたビューを `start` で見えるビューにする。`start` はページ (-1 は最後の
   * ページ) か、章の本文の文字 (無ければ章のページの割合) で、レイアウトが分かった今、
   * ページに変える。
   */
  const showView = useCallback(
    (view: ChapterView, start: StartPosition, index: number) => {
      const ctx = ctxRef.current;
      const { views } = ctx;
      const { writingMode } = ctx.book;
      const anchor = startAnchorRef.current;
      startAnchorRef.current = null;
      loadingTargetRef.current = null;
      let startPage = view.kind === "reflow" ? resolvePosition(start, view.totalPages) : 0;
      if (view.kind === "reflow" && typeof start === "object" && start.textOffset !== undefined) {
        startPage = pageOfTextOffset(view.iframes[0], start.textOffset, writingMode) ?? startPage;
      }
      if (view.kind === "reflow" && anchor?.seq === locationSeqRef.current) {
        startPage = anchor.locate(view.iframes) ?? startPage;
      }
      const page = view.kind === "reflow" ? resolveStartPage(startPage, view.totalPages, view.paneCount) : 0;
      view.page = page;
      if (view.kind === "reflow") {
        view.iframes.forEach((iframe, paneIndex) => applyPageTransform(iframe, page + paneIndex, writingMode));
      }

      ctx.setIframes(view.iframes);
      views.clearPending();
      ctx.setChapterError(null);
      // 前のページへ戻ってきた (-1) ときは、そのページを読み終わる角に置く
      if (view.kind === "fixed") ctx.pageZoom.show(view.row, start === -1 ? "end" : "start");
      else ctx.pageZoom.clear();

      // 画面にどの文字があるか。しおりがこのページにあるかを判断するため。
      // ビューをある文字のために開いたときは、利用者はその文字にいる。組み直すとその文字を
      // 含むページを開き、そのページは少し前から始まる。代わりにそのページの最初の
      // 文字をとると、文字サイズを変えるたびに少しずつ前へ戻ってしまう。
      const textRange = view.kind === "reflow" ? visibleTextRange(view.iframes, ctx.book.writingMode) : null;
      const textAnchor =
        view.kind === "reflow" && typeof start === "object" && start.textOffset !== undefined
          ? start.textOffset
          : (textRange?.start ?? null);
      ctx.setPosition({
        chapterIndex: view.chapterIndex,
        page,
        totalPages: view.totalPages,
        settled: true,
        fixedPageIndex: view.kind === "fixed" ? index : undefined,
        spineItems: view.count,
        textRange,
        textAnchor,
      });
      ctx.setNavState({
        currentChapterIndex: view.chapterIndex,
        currentChapter: view.chapter,
        currentPageInChapter: page,
        totalPagesInChapter: view.totalPages,
        paneCount: view.kind === "reflow" ? view.paneCount : 1,
        spineItems: view.count,
        fixedPageIndex: view.kind === "fixed" ? index : null,
        fixedSpreadActive: view.kind === "fixed" && ctx.isSpreadActive(),
        textRange,
        textAnchor,
      });
      if (view.kind === "reflow") ctx.recordPageCount(view.chapterIndex, view.totalPages, view.layoutKey);
      ctx.trackChapterChange(view.chapterIndex);
      if (view.kind === "reflow") {
        ctx.relabelBookmarksIn(view.chapterIndex, view.iframes[0]);
        ctx.paintHighlights(view.chapterIndex, view.iframes);
      }
      views.prerenderNeighbours(view);

      views.swapIn(view);
    },
    [ctxRef]
  );

  /**
   * ビューを 1 つ、入れ物に描く。
   *
   * `fresh` でなければ、用意したビューを使い回す (設定が変わると文書が古くなるので
   * fresh にする)。求めるビューの用意ができるまでは、前のビューを見せたままにする。
   */
  const renderChapter = useCallback(
    (
      chapter: ChapterContent,
      chapterIndex: number,
      secondChapter: ChapterContent | undefined,
      startPage: StartPosition,
      fresh: boolean,
      index: number,
      seq: number
    ) => {
      const ctx = ctxRef.current;
      const { views } = ctx;
      const layout = views.getReflowLayout();
      const book = ctx.book;
      if (!layout || !book.bookInfo) {
        loadingTargetRef.current = null;
        return;
      }
      const { containerHeight, textPaneWidth, layoutKey, textPanes } = layout;

      // iframe はすべてビューのもの。古いものを手放す
      ctx.setIframes([]);
      views.dropStale(layout, fresh, true);

      ctx.ensureMeasurement(layoutKey, book.writingMode, textPaneWidth, containerHeight, textPanes === 2 ? "left" : "single");

      const fixed = ctx.isChapterPrePaginated(chapterIndex);
      const view =
        views.viewAt(chapterIndex) ??
        views.buildView([chapter, ...(secondChapter ? [secondChapter] : [])], { start: chapterIndex, count: secondChapter ? 2 : 1, fixed }, layout);
      if (view.ready) {
        showView(view, startPage, index);
        return;
      }

      // まだ用意ができていない。前のビューを画面に残し、ページ数が分からないので、
      // ページ単位の移動は待たせる (押しっぱなしの矢印キーが、仮の「1 ページ中 0 ページ目」
      // を最後のページとして扱わないように)
      ctx.setPosition({
        chapterIndex, page: 0, totalPages: 1, settled: false,
        fixedPageIndex: fixed ? index : undefined,
      });
      views.setPending(view, startPage, (start) => {
        if (seq === locationSeqRef.current) showView(view, start, index);
      });
    },
    [ctxRef, showView]
  );

  /**
   * 今のリフローの章の中を、描き直さずに移動する。その後、利用者は新しいページの最初の
   * 文字にいる。ある文字へ行くための移動なら、その `anchor` にいる。
   */
  const setPage = useCallback((page: number, anchor?: number) => {
    const ctx = ctxRef.current;
    const { writingMode } = ctx.book;
    ctx.iframes.forEach((iframe, paneIndex) => applyPageTransform(iframe, page + paneIndex, writingMode));
    const textRange = visibleTextRange(ctx.iframes, writingMode);
    const textAnchor = anchor ?? textRange?.start ?? null;
    ctx.setPosition({ ...ctx.position, page, textRange, textAnchor });
    ctx.setNavState((prev) => ({ ...prev, currentPageInChapter: page, textRange, textAnchor }));
  }, [ctxRef]);

  /**
   * スパインの項目 `index` を含むビューを `page` で出す (-1 は最後のページ。章の
   * 割合でもよい。../reader/chapterPosition.ts)。固定レイアウトの本の見開きでは、index を
   * 見開きの始まりにそろえ、向かいのページも読み込む。
   *
   * `locate` があれば、それが見つけたページ (リンクの行き先や検索の一致のある場所) を出し、
   * 何も見つからなければ `page` へ行く。
   */
  const showLocation = useCallback(
    async (index: number, page: StartPosition, force: boolean = false, locate?: Locator) => {
      const ctx = ctxRef.current;
      const { views } = ctx;
      const book = ctx.book;
      if (!book.bookInfo || !book.bookPath) return;
      if (index < 0 || index >= book.bookInfo.total_chapters) return;

      const seq = ++locationSeqRef.current;
      loadingTargetRef.current = null;
      startAnchorRef.current = locate ? { seq, locate } : null;
      const spine = book.bookInfo.spine;

      // 縦スクロールの表示は、ビューを差し替えずに、スクロールする枠の中の位置を動かす
      if (ctx.scroll.wanted()) {
        const layout = views.getReflowLayout();
        if (!layout) return;
        views.clearPending();
        if (!ctx.scroll.active()) {
          // 窓に収める・幅に合わせるのために用意したビューは、ここでは使わない
          views.dropStale(layout, true);
          ctx.setIframes([]);
          ctx.pageZoom.clear();
        }
        ctx.setChapterError(null);
        ctx.scroll.show(index, force);
        return;
      }
      ctx.scroll.destroy();

      let start = index;
      let count: 1 | 2 = 1;
      // 本を開いた直後はまだ入れ物が隠れている。枠を測れるようにしてから組み方を決める。
      if (ctx.isChapterPrePaginated(index) && views.getReflowLayout()?.spreadActive) {
        const range = getFixedSpreadRange(
          spine,
          index,
          book.pageDirection,
          ctx.isChapterPrePaginated,
          book.fixedSpreadShifted,
          book.pageDirection !== book.ownPageDirection
        );
        start = range.start;
        count = range.count;
      }

      // すでにこの章を出している: 章の中を移動するだけ (スライダー・目次)。
      // レイアウトがまだ決まっていなければ、仮の番号から相対で動かさず、下に進んで
      // 求めるページで描き直す。
      if (!force && start === ctx.position.chapterIndex && ctx.position.settled) {
        if (!ctx.isChapterPrePaginated(start)) {
          startAnchorRef.current = null;
          const { totalPages } = ctx.position;
          const textOffset = typeof page === "object" ? page.textOffset : undefined;
          const wanted =
            (locate ? locate(ctx.iframes) : undefined) ??
            (textOffset !== undefined
              ? pageOfTextOffset(ctx.iframes[0], textOffset, book.writingMode)
              : undefined) ??
            resolvePosition(page, totalPages);
          const step = ctx.iframes.length || 1;
          const target = resolveStartPage(wanted, totalPages, step);
          if (target !== ctx.position.page || textOffset !== undefined) setPage(target, textOffset);
          return;
        }
        // 同じ見開きの別のページに飛んだときも、そのページを次の組み直しや復帰の基準にする。
        if (views.readyView(start)) {
          if (ctx.position.fixedPageIndex !== index) {
            ctx.setPosition({ ...ctx.position, fixedPageIndex: index });
            ctx.setNavState((prev) => ({ ...prev, fixedPageIndex: index }));
          }
          return;
        }
      }

      // 用意してある隣のビューなら、読み込みもレイアウトも待たずにすぐ出せる
      if (!force) {
        const view = views.readyView(start);
        if (view) {
          showView(view, page, index);
          return;
        }
      }

      loadingTargetRef.current = { index, start: page, locate };
      try {
        const chapter = await ctx.loadChapter(book.bookPath, start);
        const secondChapter = count === 2 ? await ctx.loadChapter(book.bookPath, start + 1) : undefined;

        // 読み込んでいる間に新しい移動が始まった。そちらに譲る
        if (seq !== locationSeqRef.current) return;

        // navState (ページ番号・スライダー) は、ビューの本当の位置が分かってから
        // renderChapter が更新する。仮の位置では更新しない
        renderChapter(chapter, start, secondChapter, page, force, index, seq);
      } catch (err) {
        console.error("Failed to load chapter:", err);
        // 画面のページは元の場所のまま。何も起きなかった理由を知らせる
        if (seq === locationSeqRef.current && ctx.book.bookPath === book.bookPath) {
          loadingTargetRef.current = null;
          startAnchorRef.current = null;
          ctx.setChapterError({ error: toReaderError(err), chapterIndex: index, page, locate });
        }
      }
    },
    [ctxRef, renderChapter, setPage, showView]
  );

  return { showLocation, setPage, invalidate, loadingTarget };
}
