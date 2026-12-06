import type { ReaderError } from "../i18n/errors";
// リーダーの描画の進行役。画面に何を出しているか、次に出すために何を用意しているか、
// その間を移動がどう行き来するか。
//
// 動かす部品はほかのファイルにあり、このファイルは個々の仕組みではなく、順番を扱う。
//
//   ../reader/rendition.ts    本の指定 (レイアウト・見開き・ビューポート)
//   ../reader/chapterHtml.ts  章の HTML を組み立てる唯一の場所
//   ../reader/views.ts        iframe を作り、壊す
//   ../reader/pagination.ts   ページの計算と、ページを出す transform
//   ../reader/progress.ts     本全体でのページ番号
//   ../reader/writingMode.ts  本文とページの進む向き
//   ./useChapterViews.ts      用意したビューと、画面への差し替え
//   ./useChapterLoader.ts     章の取得と、その周りの先読み
//   ./usePageCounts.ts        本全体のページを数える
//   ./useReadingState.ts      どこまで読んだかを覚える
//   ./useAnnotations.ts       しおり・メモ・マーカーをディスクに持つ
//   ./useBookmarks.ts         戻ってくるために印を付けた場所
//   ./useHighlights.ts        マーカーを引いた箇所と、本文の選択
//   ./useJumpHistory.ts       移動を始めた場所へ戻る
//   ./useNavigation.ts        ページをめくり、利用者の求める場所へ行く
//   ./useChapterDisplay.ts    用意したビューを画面に出す (showLocation)
//   ./useRelayout.ts          設定やウィンドウの変化で描き直す
//   ./useBookSession.ts       本を開く・閉じる
//   ./usePageContent.ts       ページの画像と注を画面の点から取り出す
//
// ファイル全体を 2 つの考え方が貫いている。
//
//   描き直すのではなく、ビューを使う。章は隠した「ビュー」として用意し、表示を切り替えて
//   見せるので、ページ送りが読み込みやレイアウトを待つことはない。用意したビューの登録は
//   ./useChapterViews.ts にあり、どのビューをどのページで出すかはここで決める。
//
//   コールバックが読むものは、state ではなく ref に持つ。移動のコールバックは
//   変わらないものにしてあり、読み込みの処理やタイマーからも呼ばれるので、今の位置と設定を
//   ref から読む。React の state も一緒に更新するが、それは描画のためだけ。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { chapterIsImageOnly } from "../reader/content";
import type { ChapterContent } from "../types/epub";
import type { ThemeSettings } from "./useTheme";
import {
  DEFAULT_VIEWPORT,
  isPrePaginated,
  parseViewportMeta,
  shouldShowSpread,
} from "../reader/rendition";
import { pageInsets } from "../reader/chapterHtml";
import { computeBookPosition } from "../reader/progress";
import { computeProgress, isFinished } from "../reader/readingState";
import { chapterFraction, recordedPosition } from "../reader/chapterPosition";
import { findBookmark } from "../reader/bookmarks";
import { paneSide } from "../reader/views";
import {
  initialBookState,
  initialNavState,
  type BookState,
  type EpubState,
  type LoadingState,
  type NavPosition,
  type NavState,
  type ViewportSize,
} from "../reader/types";
import { useSyncSaveNotice } from "./useSyncSaveNotice";
import { useReadingState } from "./useReadingState";
import { useReadingLog } from "./useReadingLog";
import { useAnnotations } from "./useAnnotations";
import { useHighlights, type HighlightContext } from "./useHighlights";
import type { ReaderNotice } from "./useNotice";
import { useChapterLoader, type ChapterLoaderContext } from "./useChapterLoader";
import { usePageCounts, type PageCountsContext } from "./usePageCounts";
import { useBookmarks } from "./useBookmarks";
import { useNavigation, type NavigationContext } from "./useNavigation";
import { useJumpHistory, type JumpHistoryContext } from "./useJumpHistory";
import { useChapterViews, type ChapterViewsContext } from "./useChapterViews";
import { useChapterDisplay, type ChapterDisplayContext, type ChapterError } from "./useChapterDisplay";
import { useRelayout, type RelayoutContext } from "./useRelayout";
import { useBookSession, type BookSessionContext } from "./useBookSession";
import { usePageContent, type PageContentContext } from "./usePageContent";
import { usePageZoom, type PageZoomContext } from "./usePageZoom";
import { useScrollMode, type ScrollModeContext } from "./useScrollMode";

export type { WritingMode, PageDirection, BookState, NavState, LoadingState, EpubState } from "../reader/types";

export function useEpub(
  containerRef: React.RefObject<HTMLDivElement | null>,
  settings: ThemeSettings,
  /** 利用者に知らせる価値のあること。いっぱいになった一覧や、保存できなかった印 */
  onNotice: (notice: ReaderNotice) => void
) {
  // ---- 状態と、それを映す ref ----
  const [bookState, setBookState] = useState<BookState>(initialBookState);
  const [navState, setNavState] = useState<NavState>(initialNavState);
  const [loadingState, setLoadingState] = useState<LoadingState>({ isLoading: false, error: null });
  /**
   * 読んでいる途中で読み込めなかった章。画面のページはそのままにし、そう知らせて、
   * やり直すために行き先を覚えておく。
   */
  const [chapterError, setChapterError] = useState<ChapterError | null>(null);

  const onSaveFailed = useCallback((error: ReaderError) => onNotice({ kind: "error", error }), [onNotice]);

  useSyncSaveNotice(onSaveFailed);

  // 本ごとにどこまで読んだか。Hayate Library と共有するファイルに持つ
  const {
    openBook: openBookState,
    updatePosition,
    closeBook: closeBookState,
    settle: settleReadingState,
  } = useReadingState(onSaveFailed);
  // 読んでいた時間と、読み終えた回。別のファイルに持つ (./useReadingLog.ts)
  const {
    openBook: openReadingLog,
    closeBook: closeReadingLog,
    observe: observeReadingLog,
    pageRead,
    settle: settleReadingLog,
  } = useReadingLog(onSaveFailed);
  // 本に付けた印と書いたもの。専用のファイルに持つ
  const {
    open: openAnnotations,
    saveBookmarks,
    saveHighlights,
    close: closeAnnotations,
    settle: settleAnnotations,
    unsaved: annotationsUnsaved,
    retry: retryAnnotations,
  } = useAnnotations(onSaveFailed);

  const settingsRef = useRef<ThemeSettings>(settings);
  const bookRef = useRef<BookState>(initialBookState);
  const navRef = useRef<NavPosition>({ chapterIndex: 0, page: 0, totalPages: 1, settled: true });
  // 描いている間には ref を書き換えない。設定で組み直す処理はどれも useEffect から呼ぶので、
  // それより先に走る useLayoutEffect で写しておけば、新しい設定を読める
  useLayoutEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // ---- 画面のビュー ----
  /** 見えているビューの iframe。枠の順 */
  const iframeRef = useRef<HTMLIFrameElement[]>([]);

  const updateBookState = useCallback((state: BookState) => {
    bookRef.current = state;
    setBookState(state);
  }, []);

  // ---- 本についての問いに、ref から答える ----

  /** スパインの 1 項目のレイアウト。itemref の指定が先で、次にパッケージの既定 */
  const isChapterPrePaginated = useCallback((index: number): boolean => {
    const book = bookRef.current;
    return isPrePaginated(book.bookInfo?.spine[index], book.layout);
  }, []);

  /** 今、2 ページを並べて出しているか */
  const isSpreadActive = useCallback((): boolean => {
    const container = containerRef.current;
    if (!container) return false;
    // 幅に合わせた表示は、1 ページずつ窓の幅に出す
    if (bookRef.current.fixedView !== "fit") return false;
    return shouldShowSpread(bookRef.current.spread, settingsRef.current.spreadMode, container.clientWidth);
  }, [containerRef]);

  /** 固定レイアウトの章のビューポート。章自身の meta タグ、次にパッケージの指定 */
  const getChapterViewport = useCallback((chapter: ChapterContent): ViewportSize => {
    const fromContent = parseViewportMeta(chapter.content);
    if (fromContent) return fromContent;
    const { viewportWidth, viewportHeight } = bookRef.current;
    if (viewportWidth && viewportHeight) return { width: viewportWidth, height: viewportHeight };
    return DEFAULT_VIEWPORT;
  }, []);

  // ---- サブフックとビューの組み立てに渡す文脈 ----
  // どれも上の ref を読む getter を持つ変わらないオブジェクト。サブフックのコールバックは
  // 変わらないまま、今の値を読める。

  const loaderCtxRef = useRef<ChapterLoaderContext>({
    get bookPath() {
      return bookRef.current.bookPath;
    },
    get totalChapters() {
      return bookRef.current.bookInfo?.total_chapters ?? 0;
    },
    get currentChapter() {
      return navRef.current.chapterIndex;
    },
    get prerenderAhead() {
      return settingsRef.current.prerenderAhead;
    },
  });

  const { loadChapter, trackChapterChange, cacheChapter, direction, reset: resetLoader } =
    useChapterLoader(loaderCtxRef);

  const pageCountsCtxRef = useRef<PageCountsContext>({
    get bookPath() {
      return bookRef.current.bookPath;
    },
    get totalChapters() {
      return bookRef.current.bookInfo?.total_chapters ?? 0;
    },
    get currentChapter() {
      return navRef.current.chapterIndex;
    },
    get settings() {
      return settingsRef.current;
    },
    get forceWritingMode() {
      return bookRef.current.writingMode !== bookRef.current.ownWritingMode;
    },
    get language() {
      return bookRef.current.bookInfo?.metadata.language ?? "";
    },
    isChapterPrePaginated: (index) => isChapterPrePaginated(index),
    loadChapter: (path, index) => loadChapter(path, index),
  });

  const {
    pageCounts,
    countsRef: pageCountsRef,
    ensureMeasurement,
    record: recordPageCount,
    reset: resetPageCounts,
  } = usePageCounts(pageCountsCtxRef);

  const bookmarkCtxRef = useRef<HighlightContext>({
    get book() {
      return bookRef.current;
    },
    get position() {
      return navRef.current;
    },
    get iframes() {
      return iframeRef.current;
    },
    get pageCounts() {
      return pageCountsRef.current;
    },
    // 画面の最初の枠の余白。書き出しはここから読む
    get insets() {
      const { writingMode, pageDirection } = bookRef.current;
      const first = iframeRef.current[0];
      return pageInsets(
        settingsRef.current,
        paneSide(0, iframeRef.current.length, pageDirection),
        writingMode,
        first?.clientWidth
      );
    },
    get selectable() {
      return navRef.current.settled && !isChapterPrePaginated(navRef.current.chapterIndex);
    },
  });

  const {
    bookmarks,
    restore: restoreBookmarks,
    clear: clearBookmarks,
    relabelIn: relabelBookmarksIn,
    toggle: toggleBookmark,
    saveNote,
    remove: removeBookmark,
  } = useBookmarks(
    bookmarkCtxRef,
    saveBookmarks,
    useCallback(() => onNotice({ kind: "bookmarksFull" }), [onNotice])
  );

  const {
    highlights,
    restore: restoreHighlights,
    clear: clearHighlights,
    paint: paintHighlights,
    beginSelection,
    extendSelection,
    endSelection,
    dropSelection,
    copySelected,
    highlightSelection,
    highlightAtPoint,
    remove: removeHighlight,
    setNote: setHighlightNote,
    setColor: setHighlightColor,
  } = useHighlights(
    bookmarkCtxRef,
    saveHighlights,
    useCallback(() => onNotice({ kind: "highlightsFull" }), [onNotice])
  );

  const viewsCtxRef = useRef<ChapterViewsContext>({
    get book() {
      return bookRef.current;
    },
    get settings() {
      return settingsRef.current;
    },
    get container() {
      return containerRef.current;
    },
    get currentChapter() {
      return navRef.current.chapterIndex;
    },
    isChapterPrePaginated: (index) => isChapterPrePaginated(index),
    isSpreadActive: () => isSpreadActive(),
    chapterViewport: (chapter) => getChapterViewport(chapter),
    loadChapter: (path, index) => loadChapter(path, index),
    direction: () => direction(),
    pageCount: (index) => pageCountsRef.current[index],
  });

  const {
    getReflowLayout,
    buildView,
    dropStale,
    readyView,
    viewAt,
    prerenderNeighbours,
    swapIn,
    setPending,
    pendingStart,
    clearPending,
    reset: resetViews,
  } = useChapterViews(viewsCtxRef);

  // ---- 固定ページの拡大 ----

  const pageZoomCtxRef = useRef<PageZoomContext>({
    get pageDirection() {
      return bookRef.current.pageDirection;
    },
  });
  const pageZoom = usePageZoom(pageZoomCtxRef);

  // ---- 縦スクロールの表示 ----

  /**
   * 縦スクロールで読んでいるページが変わった。ページ 1 つ = スパインの項目 1 つなので、ほかの
   * 固定ページと同じ形 (位置・ページ番号・次の巻の案内など) で伝える。
   */
  const reportScrollPage = useCallback(
    (index: number) => {
      const current = navRef.current;
      if (current.settled && current.fixedPageIndex === index && current.chapterIndex === index) return;
      navRef.current = {
        chapterIndex: index,
        page: 0,
        totalPages: 1,
        settled: true,
        fixedPageIndex: index,
        spineItems: 1,
        textRange: null,
        textAnchor: null,
      };
      setNavState((prev) => ({
        ...prev,
        currentChapterIndex: index,
        currentPageInChapter: 0,
        totalPagesInChapter: 1,
        paneCount: 1,
        spineItems: 1,
        fixedPageIndex: index,
        fixedSpreadActive: false,
        textRange: null,
        textAnchor: null,
      }));
      trackChapterChange(index);
      const path = bookRef.current.bookPath;
      if (!path) return;
      void loadChapter(path, index)
        .then((chapter) => {
          if (navRef.current.chapterIndex === index) setNavState((prev) => ({ ...prev, currentChapter: chapter }));
        })
        .catch(() => undefined);
    },
    [loadChapter, trackChapterChange]
  );
  const scrollCtxRef = useRef<ScrollModeContext>({
    get book() {
      return bookRef.current;
    },
    get settings() {
      return settingsRef.current;
    },
    get container() {
      return containerRef.current;
    },
    loadChapter: (path, index) => loadChapter(path, index),
    chapterViewport: (chapter) => getChapterViewport(chapter),
    setIframes: (iframes) => {
      iframeRef.current = iframes;
    },
    reportPage: (index) => reportScrollPage(index),
  });
  const { scrollMode, scroll } = useScrollMode(scrollCtxRef);

  /**
   * 固定ページの拡大と移動の入口。縦スクロールの表示ならスクロールする枠、そうでなければ
   * 出しているビューを動かす。キー・ホイール・ドラッグ・倍率の表示 (App) はここだけを見る。
   */
  const pageControls = {
    pageZoom: scrollMode.active
      ? { scale: scrollMode.zoom, zoomed: scrollMode.zoom > 1.001, pannable: true }
      : pageZoom.pageZoom,
    zoom: (action: Parameters<typeof pageZoom.zoom>[0]) => (scroll.active() ? scroll.zoom(action) : pageZoom.zoom(action)),
    step: (intent: Parameters<typeof pageZoom.step>[0]) =>
      scroll.active() ? scroll.stepIntent(intent) : pageZoom.step(intent),
    wheel: (event: WheelEvent) => (scroll.active() ? scroll.wheel(event) : pageZoom.wheel(event)),
    beginPan: (x: number, y: number) => (scroll.active() ? scroll.beginPan(x, y) : pageZoom.beginPan(x, y)),
    movePan: (x: number, y: number) => (scroll.active() ? scroll.movePan(x, y) : pageZoom.movePan(x, y)),
    endPan: () => (scroll.active() ? scroll.endPan() : pageZoom.endPan()),
  };

  // ---- ビューを画面に出す ----

  const displayCtxRef = useRef<ChapterDisplayContext>({
    get book() {
      return bookRef.current;
    },
    get position() {
      return navRef.current;
    },
    setPosition: (position) => {
      navRef.current = position;
    },
    get iframes() {
      return iframeRef.current;
    },
    setIframes: (iframes) => {
      iframeRef.current = iframes;
    },
    isChapterPrePaginated: (index) => isChapterPrePaginated(index),
    isSpreadActive: () => isSpreadActive(),
    loadChapter: (path, index) => loadChapter(path, index),
    trackChapterChange: (index) => trackChapterChange(index),
    recordPageCount: (index, totalPages, layoutKey) => recordPageCount(index, totalPages, layoutKey),
    ensureMeasurement: (layoutKey, writingMode, paneWidth, containerHeight, side) =>
      ensureMeasurement(layoutKey, writingMode, paneWidth, containerHeight, side),
    relabelBookmarksIn: (index, iframe) => relabelBookmarksIn(index, iframe),
    paintHighlights: (index, iframes) => paintHighlights(index, iframes),
    views: { getReflowLayout, dropStale, readyView, viewAt, buildView, prerenderNeighbours, swapIn, setPending, clearPending },
    pageZoom: { show: (row, edge) => pageZoom.showFixedView(row, edge), clear: () => pageZoom.clear() },
    scroll: {
      wanted: () => scroll.wanted(),
      active: () => scroll.active(),
      show: (index, force) => scroll.show(index, force),
      destroy: () => scroll.destroy(),
    },
    setNavState: (update) => setNavState(update),
    setChapterError: (error) => setChapterError(error),
  });

  const { showLocation, setPage, invalidate: invalidateLocation, loadingTarget } = useChapterDisplay(displayCtxRef);

  // ---- 移動の後に戻る ----

  // 下の文脈は 1 回だけ作るので、最初の描画のものを持ち続けずに、ref を通して
  // showLocation に届く
  const showLocationRef = useRef(showLocation);
  useEffect(() => {
    showLocationRef.current = showLocation;
  }, [showLocation]);

  const historyCtxRef = useRef<JumpHistoryContext>({
    get hasBook() {
      return !!bookRef.current.bookInfo;
    },
    get position() {
      const { fixedPageIndex, chapterIndex, page, totalPages, textRange, textAnchor } = navRef.current;
      return { chapterIndex: fixedPageIndex ?? chapterIndex, page, totalPages, textRange, textAnchor };
    },
    goTo: (position) => {
      void showLocationRef.current(position.chapterIndex, recordedPosition(position));
    },
  });

  const { canGoBack, push: pushHistory, goBack, reset: resetHistory } = useJumpHistory(historyCtxRef);

  // ---- 本の中を動く ----

  const navigationCtxRef = useRef<NavigationContext>({
    get book() {
      return bookRef.current;
    },
    get position() {
      return navRef.current;
    },
    get pageCounts() {
      return pageCountsRef.current;
    },
    isChapterPrePaginated: (index) => isChapterPrePaginated(index),
    get panesOnScreen() {
      return iframeRef.current.length || 1;
    },
    showLocation: (index, page, force, locate) => showLocationRef.current(index, page, force, locate),
    setPage: (page) => setPage(page),
    pushHistory: (kind) => pushHistory(kind),
    scroll: { active: () => scroll.active(), step: (direction) => scroll.step(direction) },
  });

  const { goToNext, goToPrev, goToHref, goToSearchHit, goToChapter, goToPage, goToBookmark, goToHighlight } =
    useNavigation(navigationCtxRef);

  // ---- レイアウトが変わったら描き直す ----

  const relayoutCtxRef = useRef<RelayoutContext>({
    get book() {
      return bookRef.current;
    },
    setBook: (state) => updateBookState(state),
    get position() {
      return navRef.current;
    },
    isChapterPrePaginated: (index) => isChapterPrePaginated(index),
    showLocation: (index, page, force, locate) => showLocationRef.current(index, page, force, locate),
    isSpreadActive: () => isSpreadActive(),
    pendingStart: () => pendingStart(),
    loadingTarget: () => loadingTarget(),
    getReflowLayout: () => getReflowLayout(),
    isScrollActive: () => scroll.active(),
    viewAt: (start) => viewAt(start),
    prerenderNeighbours: (view) => prerenderNeighbours(view),
  });

  const { setWritingMode, setPageDirection, toggleFixedSpreadShift, setFixedView, toggleFixedView } =
    useRelayout(relayoutCtxRef, containerRef, settings, pageCounts);

  // ---- 本を開く・閉じる ----

  const sessionCtxRef = useRef<BookSessionContext>({
    get book() {
      return bookRef.current;
    },
    setBook: (state) => updateBookState(state),
    setPosition: (position) => {
      navRef.current = position;
    },
    get iframes() {
      return iframeRef.current;
    },
    setIframes: (iframes) => {
      iframeRef.current = iframes;
    },
    setNavState: (state) => setNavState(state),
    setLoadingState: (state) => setLoadingState(state),
    setChapterError: (error) => setChapterError(error),
    showLocation: (index, page, force, locate) => showLocation(index, page, force, locate),
    invalidateLocation: () => invalidateLocation(),
    reading: { openBook: openBookState, closeBook: closeBookState },
    readingLog: { openBook: openReadingLog, closeBook: closeReadingLog },
    annotations: { open: openAnnotations, close: closeAnnotations },
    restoreBookmarks: (saved, toc, spine) => restoreBookmarks(saved, toc, spine),
    restoreHighlights: (saved) => restoreHighlights(saved),
    clearBookmarks: () => clearBookmarks(),
    clearHighlights: () => clearHighlights(),
    resetHistory: () => resetHistory(),
    resetViews: () => resetViews(),
    resetPageZoom: () => pageZoom.reset(),
    resetScroll: () => scroll.destroy(),
    resetLoader: () => resetLoader(),
    cacheChapter: (index, chapter) => cacheChapter(index, chapter),
    resetPageCounts: (key) => resetPageCounts(key),
  });

  const { loadBook, cleanup, getSessionSeq } = useBookSession(sessionCtxRef);

  // ---- 画面が見るもの ----

  const combinedState: EpubState = { ...bookState, ...navState, ...loadingState };
  const totalChapters = bookState.bookInfo?.total_chapters ?? 0;
  const position = computeBookPosition(
    pageCounts,
    totalChapters,
    navState.currentChapterIndex,
    navState.currentPageInChapter
  );

  // 位置を記録するのは、位置が動いた結果であって、動かし方のどれかの結果ではない。
  // ページ送りもスライダーも目次も、すべてここに着く
  const { currentChapterIndex, currentPageInChapter, totalPagesInChapter, paneCount, spineItems } = navState;
  // 画面に並ぶページの数 (リフローの見開きは paneCount、固定レイアウトの見開きは spineItems)
  const pagesShown = Math.max(paneCount, spineItems);
  const fixedPageIndex = navState.fixedPageIndex;
  const textAnchor = navState.textAnchor ?? undefined;
  const { currentPage, totalPages, isPageCountComplete } = position;
  useEffect(() => {
    if (!bookState.bookPath) return;
    const finished = isFinished(currentPage, totalPages, isPageCountComplete, pagesShown);
    observeReadingLog(computeProgress(currentPage, totalPages), finished);
    updatePosition({
      chapterIndex: fixedPageIndex ?? currentChapterIndex,
      pageInChapter: currentPageInChapter,
      chapterProgress: chapterFraction(currentPageInChapter, totalPagesInChapter),
      chapterTextOffset: textAnchor,
      progress: computeProgress(currentPage + (fixedPageIndex === null ? 0 : fixedPageIndex - currentChapterIndex), totalPages),
      finished,
    });
  }, [
    bookState.bookPath,
    currentChapterIndex,
    fixedPageIndex,
    currentPageInChapter,
    totalPagesInChapter,
    textAnchor,
    currentPage,
    totalPages,
    isPageCountComplete,
    pagesShown,
    updatePosition,
    observeReadingLog,
  ]);

  /** 章の読み込みに失敗したときの行き先へ、もう一度向かう。 */
  const retryChapter = useCallback(() => {
    if (!chapterError) return;
    setChapterError(null);
    void showLocation(chapterError.chapterIndex, chapterError.page, true, chapterError.locate);
  }, [chapterError, showLocation]);

  const dismissChapterError = useCallback(() => setChapterError(null), []);

  const pageContentCtxRef = useRef<PageContentContext>({
    get book() {
      return bookRef.current;
    },
    get iframes() {
      return iframeRef.current;
    },
    get fixedPage() {
      return navRef.current.fixedPageIndex !== undefined;
    },
    loadChapter: (path, index) => loadChapter(path, index),
  });

  const { imageAt, noteAt, linkAt, hoverAt, pageIframes, readFootnote } = usePageContent(pageContentCtxRef);

  // 画面のページにある印 (あれば)
  const currentBookmark = findBookmark(
    bookmarks,
    { chapterIndex: navState.currentChapterIndex, pageInChapter: navState.currentPageInChapter },
    {
      totalPages: navState.totalPagesInChapter,
      paneCount: navState.paneCount,
      textRange: navState.textRange,
      fixedSpread: fixedPageIndex !== null
        ? { start: navState.currentChapterIndex, count: navState.spineItems }
        : undefined,
    }
  );

  // 本の最後のページが画面にある: 最後の章の最後のページ。前の章の
  // ページをもう数え終えたかどうかにかかわらず
  const isAtEnd =
    totalChapters > 0 &&
    navState.currentChapterIndex + navState.spineItems >= totalChapters &&
    navState.currentPageInChapter + navState.paneCount >= navState.totalPagesInChapter;

  // 画像だけの章 (挿絵のページ)。画像はページいっぱいに出るので、下の余白に何も重ねない
  const isImagePage = navState.currentChapter !== null && chapterIsImageOnly(navState.currentChapter);

  /**
   * ウィンドウを閉じる前に、貯めている記録（読書位置）を書き出し、書き込み中のもの（しおり・
   * メモ・マーカー）が終わるまで待つ。
   */
  const flushPending = useCallback(
    async () => void (await Promise.all([settleReadingState(), settleReadingLog(), settleAnnotations()])),
    [settleReadingState, settleReadingLog, settleAnnotations]
  );

  return {
    ...combinedState,
    annotationsUnsaved,
    retryAnnotations,
    book: bookState.bookInfo,
    isImagePage,
    bookmarks,
    currentBookmark,
    isCurrentPageBookmarked: currentBookmark !== undefined,
    toggleBookmark,
    saveNote,
    removeBookmark,
    isAtEnd,
    goToBookmark,
    highlights,
    goToHighlight,
    beginSelection,
    extendSelection,
    endSelection,
    dropSelection,
    copySelected,
    highlightSelection,
    highlightAtPoint,
    removeHighlight,
    setHighlightNote,
    setHighlightColor,
    canGoBack,
    goBack,
    totalChapters,
    currentPage: position.currentPage,
    totalPages: position.totalPages,
    isPageCountComplete: position.isPageCountComplete,
    loadBook,
    setWritingMode,
    setPageDirection,
    toggleFixedSpreadShift,
    setFixedView,
    toggleFixedView,
    goToNext,
    goToPrev,
    goToHref,
    goToSearchHit,
    goToChapter,
    goToPage,
    imageAt,
    pageZoom: pageControls,
    pageIframes,
    noteAt,
    linkAt,
    hoverAt,
    readFootnote,
    chapterError: chapterError?.error ?? null,
    retryChapter,
    dismissChapterError,
    flushPending,
    pageRead,
    cleanup,
    getSessionSeq,
  };
}

