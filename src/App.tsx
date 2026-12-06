// リーダーのウィンドウ。ツールバー、パネル、表示を、hooks/useEpub.ts の仕組みにつなぐ。
//
// 以前ここに effect として並んでいた仕組みは、それぞれ自分のフックに移したので、
// このファイルは画面の説明のままでいられる。
//   hooks/useFullscreen.ts        ウィンドウの全画面の状態
//   hooks/useOpenedBook.ts        外から本が届く 3 つの道
//   hooks/useRecentBooks.ts       最初の画面の本
//   hooks/useReaderInput.ts       キーボードとホイールでページをめくる
//   hooks/useSliderVisibility.ts  位置スライダーを画面に出すとき
//   hooks/useReadingPace.ts       残りの量。ページと時間で
//   hooks/useNextVolume.ts        最後のページでの次の巻
//   hooks/useNotice.ts            ページの上の短い知らせ
//   hooks/useOpenLink.ts          本文のリンクをたどる (リンクを押したときと、マーカーのメニューの項目から)
//   hooks/useEscape.ts            Esc でパネルを閉じるか、フルスクリーンを解除する
//   hooks/useChromeIdle.ts        読んでいる間はツールバーのボタンを隠す

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { exportNotes as exportNotesFile } from "./api";
import type { SearchHit } from "./reader/search";
import { Toolbar } from "./components/Toolbar";
import { Sidebar, type SearchRequest, type SidebarTab } from "./components/Sidebar";
import { SettingsPanel } from "./components/SettingsPanel";
import { DisplayPanel } from "./components/DisplayPanel";
import { READING_STATUS_MIN_MARGIN, ReadingStatus } from "./components/ReadingStatus";
import { useIframeTitles } from "./hooks/useIframeTitles";
import { PageAnnouncer } from "./components/PageAnnouncer";
import { Viewer } from "./components/Viewer";
import { PositionSlider } from "./components/PositionSlider";
import { ImageViewer } from "./components/ImageViewer";
import { PageZoomControls } from "./components/PageZoomControls";
import { NoteEditor } from "./components/NoteEditor";
import { KeyboardHelp } from "./components/KeyboardHelp";
import { LicensesDialog } from "./components/LicensesDialog";
import { NextVolumeBanner } from "./components/NextVolumeBanner";
import { useOpenLink } from "./hooks/useOpenLink";
import { useLinkSelection } from "./hooks/useLinkSelection";
import { LinkFocus } from "./components/LinkFocus";
import { pageLinkTargets } from "./reader/linkTargets";
import { routePageClick } from "./reader/pageClick";
import { SelectionMenu } from "./components/SelectionMenu";
import { FootnotePopup } from "./components/FootnotePopup";
import { NoticeBanner } from "./components/NoticeBanner";
import { useTheme } from "./hooks/useTheme";
import { useCloseFlush } from "./hooks/useCloseFlush";
import { useDisplayPresets } from "./hooks/useDisplayPresets";
import { settleSettingsFile, useSettingsFile } from "./hooks/useSettingsFile";
import { useEpub } from "./hooks/useEpub";
import { useFullscreen } from "./hooks/useFullscreen";
import { useOpenedBook } from "./hooks/useOpenedBook";
import { useRecentBooks } from "./hooks/useRecentBooks";
import { useKeyboardNavigation, useWheelNavigation } from "./hooks/useReaderInput";
import { useSliderVisibility } from "./hooks/useSliderVisibility";
import { useBookSearch } from "./hooks/useBookSearch";
import { useReadingPace } from "./hooks/useReadingPace";
import { useNextVolume } from "./hooks/useNextVolume";
import { useNotice } from "./hooks/useNotice";
import { useEscape } from "./hooks/useEscape";
import { useChromeIdle } from "./hooks/useChromeIdle";
import { bookmarkExcerpt, bookmarkHeading, tocLabelFor } from "./reader/bookmarks";
import { authorsText } from "./reader/authors";
import { queryFromSelection } from "./reader/searchQuery";
import { notesMarkdown } from "./reader/notesExport";
import { useI18n } from "./i18n/useI18n";
import { toReaderError, type ReaderError } from "./i18n/errors";
import type { Footnote, NoteLink } from "./reader/footnotes";
import type { PageLink } from "./reader/links";
import "./App.css";

/** 変わらない空のスパイン。本を開いていない間も、検索パネルの memo が保たれるように */
const NO_SPINE: never[] = [];

function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isTocOpen, setIsTocOpen] = useState(false);
  /**
   * 選んだサイドパネルのタブと、選んだときの本。ほかの本では、前の本の
   * 検索ではなく目次から始める
   */
  const [chosenTab, setChosenTab] = useState<{ bookPath: string | null; tab: SidebarTab } | null>(null);
  /** 上げると検索欄にカーソルを置く */
  const [focusSearch, setFocusSearch] = useState(0);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  /** 「表示」のパネル (テーマ・文字・縦書きと横書き・見開き) */
  const [isDisplayOpen, setIsDisplayOpen] = useState(false);
  /** ページの上に拡大している画像 (あれば) */
  const [zoomedImage, setZoomedImage] = useState<string | null>(null);
  const closeImage = useCallback(() => setZoomedImage(null), []);
  /**
   * 書いているメモ。属する印かマーカー。読んでいるページにまだ印が無ければ id は無い。
   * 編集を閉じている間は null
   */
  const [noteTarget, setNoteTarget] = useState<{ bookmarkId?: string; highlightId?: string } | null>(null);
  const closeNote = useCallback(() => setNoteTarget(null), []);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const closeHelp = useCallback(() => setIsHelpOpen(false), []);
  const openHelp = useCallback(() => setIsHelpOpen(true), []);
  const [isLicensesOpen, setIsLicensesOpen] = useState(false);
  const closeLicenses = useCallback(() => setIsLicensesOpen(false), []);
  const openLicenses = useCallback(() => setIsLicensesOpen(true), []);

  const { isFullscreen, toggleFullscreen, exitFullscreen } = useFullscreen();
  const { m, language } = useI18n();
  const { notice, show: showNotice, dismiss: dismissNotice } = useNotice();

  const {
    settings,
    themeChoice,
    setTheme,
    saveCustomTheme,
    deleteCustomTheme,
    setFontSize,
    setLineHeight,
    setPrerenderAhead,
    setFontFamily,
    setCustomFont,
    setSpreadMode,
    setMargin,
    setGutter,
    setPageWidth,
    setLetterSpacing,
    setShowRuby,
    applyDisplayValues,
  } = useTheme();
  const displayPresets = useDisplayPresets(settings, applyDisplayValues);

  const {
    toc,
    isLoading,
    error,
    title,
    author,
    authors,
    book,
    writingMode,
    pageDirection,
    layout,
    setWritingMode,
    canChangePageDirection,
    setPageDirection,
    canShiftFixedSpread,
    fixedSpreadActive,
    fixedSpreadShifted,
    toggleFixedSpreadShift,
    canChooseFixedView,
    fixedView,
    setFixedView,
    toggleFixedView,
    totalChapters,
    currentPage,
    totalPages,
    isPageCountComplete,
    loadBook,
    goToNext,
    goToPrev,
    goToHref,
    goToSearchHit,
    goToPage,
    bookPath,
    annotationsUnsaved,
    retryAnnotations,
    bookmarks,
    currentBookmark,
    isCurrentPageBookmarked,
    toggleBookmark,
    saveNote,
    removeBookmark,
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
    isAtEnd,
    isImagePage,
    currentChapterIndex,
    currentPageInChapter,
    totalPagesInChapter,
    paneCount,
    spineItems,
    textRange,
    canGoBack,
    goBack,
    imageAt,
    pageZoom,
    noteAt,
    linkAt,
    hoverAt,
    pageIframes,
    readFootnote,
    chapterError,
    retryChapter,
    dismissChapterError,
    flushPending,
    cleanup,
    getSessionSeq,
    pageRead,
  } = useEpub(containerRef, settings, showNotice);
  // 変えた設定のファイルへの書き込みを、画面の出入りと閉じるときに結ぶ (./hooks/useSettingsFile.ts)
  const onSettingsSaveFailed = useCallback((error: ReaderError) => showNotice({ kind: "error", error }), [showNotice]);
  useSettingsFile(onSettingsSaveFailed);
  const flushAll = useCallback(async () => {
    await Promise.all([flushPending(), settleSettingsFile()]);
  }, [flushPending]);
  useCloseFlush(flushAll);

  const { openFile, isDragging } = useOpenedBook(loadBook);

  const hasBook = !!book;
  // 表示する著者 (一覧があれば全員。無ければ最初の 1 人)。記録や識別子には、これを使わない
  const authorLine = authorsText(authors, author, m.book);
  const bookSearch = useBookSearch(hasBook ? bookPath : null);
  const sidebarTab = chosenTab && chosenTab.bookPath === bookPath ? chosenTab.tab : null;
  const setSidebarTab = useCallback(
    (tab: SidebarTab | null) => setChosenTab(tab ? { bookPath, tab } : null),
    [bookPath]
  );
  const openSearch = useCallback(() => {
    setSidebarTab("search");
    setIsTocOpen(true);
    setFocusSearch((n) => n + 1);
  }, [setSidebarTab]);
  /** 検索の欄に入れる言葉 (選んだ文字から)。番号は、同じ言葉をもう一度頼まれたと分けるため */
  const [searchRequest, setSearchRequest] = useState<SearchRequest | null>(null);
  /** 現在の検索実行で開いている一致の位置 (本や検索実行が変わると無効) */
  const [searchHit, setSearchHit] = useState<{ bookPath: string | null; searchId: number; index: number } | null>(
    null
  );
  const activeSearchHitIndex =
    searchHit &&
    bookSearch.searchId > 0 &&
    searchHit.bookPath === bookPath &&
    searchHit.searchId === bookSearch.searchId
      ? searchHit.index
      : -1;
  const handleNavigateSearchHit = useCallback(
    (hit: SearchHit, query: string, index: number) => {
      setSearchHit({ bookPath, searchId: bookSearch.searchId, index });
      goToSearchHit(hit, query);
    },
    [bookPath, bookSearch.searchId, goToSearchHit]
  );
  const stepSearchHit = useCallback(
    (delta: 1 | -1): boolean => {
      const hits = bookSearch.results?.hits;
      if (!hits || hits.length === 0) return false;
      const nextIndex =
        activeSearchHitIndex < 0
          ? delta > 0
            ? 0
            : hits.length - 1
          : (activeSearchHitIndex + delta + hits.length) % hits.length;
      setSearchHit({ bookPath, searchId: bookSearch.searchId, index: nextIndex });
      goToSearchHit(hits[nextIndex], bookSearch.query);
      return true;
    },
    [bookSearch.results, bookSearch.query, bookSearch.searchId, activeSearchHitIndex, bookPath, goToSearchHit]
  );
  const [pageJumpRequest, setPageJumpRequest] = useState(0);
  const bookSearchRun = bookSearch.search;
  /** `query` を検索の欄に入れ、検索を始めて、検索のタブを開く (選んだ文字をこの本で検索) */
  const searchFor = useCallback(
    (query: string) => {
      setSearchRequest((prev) => ({ query, n: (prev?.n ?? 0) + 1 }));
      void bookSearchRun(query);
      openSearch();
    },
    [bookSearchRun, openSearch]
  );
  // 一覧は本を開いていない間だけ画面にあるので、そのときに取る
  const { books: recentBooks, forget: forgetRecent } = useRecentBooks(!hasBook);

  /** 読んでいるページのメモを書く (m、ツールバーのメモのボタン) */
  const currentBookmarkId = currentBookmark?.id;
  const openNote = useCallback(() => setNoteTarget({ bookmarkId: currentBookmarkId }), [currentBookmarkId]);
  // メモのある印は利用者が書いたもの。b はそれを捨てずにメモを開き、そこで意図して印を
  // 外せるようにする
  const hasNote = !!currentBookmark?.note;
  const toggleBookmarkOrNote = useCallback(() => {
    if (hasNote) openNote();
    else toggleBookmark();
  }, [hasNote, openNote, toggleBookmark]);

  // ---- 選んだ文字とマーカー ----

  /**
   * 選んだ文字か、クリックしたマーカーのそばのメニュー。開いたページのもので、
   * ページをめくると消える
   */
  const pageKey = `${bookPath}:${currentChapterIndex}:${currentPageInChapter}:${isFullscreen}`;
  const [menu, setMenu] = useState<{
    rect: DOMRect;
    page: string;
    highlightId?: string;
    link?: PageLink;
    note?: NoteLink;
    /** 選んだ文字を検索の言葉にしたもの (新しい選択の上だけ。長すぎる選択には無い) */
    query?: string;
  } | null>(null);
  const menuOpen = !!menu && menu.page === pageKey;
  const menuHighlight = menuOpen && menu.highlightId ? highlights.find((h) => h.id === menu.highlightId) : undefined;
  const closeMenu = useCallback(() => {
    setMenu(null);
    dropSelection();
  }, [dropSelection]);
  const onSelectEnd = useCallback(() => {
    const selected = endSelection();
    setMenu(selected ? { rect: selected.rect, page: pageKey, query: queryFromSelection(selected.text) ?? undefined } : null);
  }, [endSelection, pageKey]);
  const onClickText = useCallback(
    (clientX: number, clientY: number, link?: PageLink, note?: NoteLink) => {
      const highlight = highlightAtPoint(clientX, clientY);
      if (!highlight) return false;
      setMenu({ rect: new DOMRect(clientX, clientY, 0, 0), page: pageKey, highlightId: highlight.id, link, note });
      return true;
    },
    [highlightAtPoint, pageKey]
  );
  // ---- 脚注 ----

  /**
   * クリックした番号のそばに出す注 (読んでいる間は null)。メニューと同じく、
   * 開いたページのもの
   */
  const [footnote, setFootnote] = useState<{ rect: DOMRect; page: string; note: Footnote | null } | null>(null);
  const footnoteOpen = !!footnote && footnote.page === pageKey;
  const footnoteSeqRef = useRef(0);
  const [popupFullscreen, setPopupFullscreen] = useState(isFullscreen);
  if (popupFullscreen !== isFullscreen) {
    setPopupFullscreen(isFullscreen);
    setMenu(null);
    setFootnote(null);
  }
  // 全画面を切り替えると、ページ番号が同じでも選択範囲の座標が動く。
  useLayoutEffect(() => {
    footnoteSeqRef.current += 1;
    dropSelection();
  }, [isFullscreen, dropSelection]);

  const closeFootnote = useCallback(() => {
    footnoteSeqRef.current += 1;
    setFootnote(null);
  }, []);
  const openFootnote = useCallback(
    async (link: NoteLink) => {
      const seq = ++footnoteSeqRef.current;
      setFootnote({ rect: link.rect, page: pageKey, note: null });
      const note = await readFootnote(link);
      if (seq !== footnoteSeqRef.current) return;
      if (note) {
        setFootnote({ rect: link.rect, page: pageKey, note });
      } else {
        // 単独では読めない注は、その場所に移って見せる
        setFootnote(null);
        goToHref(link.href);
      }
    },
    [pageKey, readFootnote, goToHref]
  );
  const goToFootnote = useCallback(
    (href: string) => {
      closeFootnote();
      goToHref(href);
    },
    [closeFootnote, goToHref]
  );
  /** 本文の中の普通のリンクをたどる (直接押したときも、マーカーのメニューの項目からも) */
  const openLink = useOpenLink(goToHref, showNotice);
  /** Esc か閉じるボタンで閉じたあと、キーボードで選んでいたリンクに戻る (hooks/useLinkSelection.ts)。選ぶ状態は後ろで作るので ref 越し */
  const resumeLinkSelection = useRef<() => void>(() => {});
  const closeFootnoteAndResume = useCallback(() => {
    closeFootnote();
    resumeLinkSelection.current();
  }, [closeFootnote]);
  const closeMenuAndResume = useCallback(() => {
    closeMenu();
    resumeLinkSelection.current();
  }, [closeMenu]);
  const closePopups = useCallback(() => {
    closeMenu();
    closeFootnote();
  }, [closeMenu, closeFootnote]);

  const copyText = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        showNotice({ kind: "copied" });
      } catch (err) {
        console.error("Failed to copy:", err);
      }
    },
    [showNotice]
  );

  /** 本のしおり・メモ・マーカーを Markdown のファイルに書き出す */
  const exportNotes = useCallback(async () => {
    const dates = new Intl.DateTimeFormat(language, { dateStyle: "medium" });
    const formatDate = (iso: string) => {
      const time = Date.parse(iso);
      return Number.isFinite(time) ? dates.format(time) : "";
    };
    const markdown = notesMarkdown(
      { title, author: authorLine },
      bookmarks,
      highlights,
      {
        untitled: m.book.untitled,
        section: m.sidebar.untitledSection,
        bookmark: m.export.bookmark,
        page: m.sidebar.pageLabel,
        exportedAt: m.export.exportedAt,
      },
      formatDate,
      new Date().toISOString()
    );
    try {
      const saved = await exportNotesFile(m.export.dialogTitle, title || m.book.untitled, markdown);
      if (saved) showNotice({ kind: "exported" });
    } catch (err) {
      showNotice({ kind: "error", error: toReaderError(err) });
    }
  }, [language, title, authorLine, bookmarks, highlights, m, showNotice]);

  // 画像を拡大している間は、ホイールとキーは拡大表示のもの。メモ・キーボード操作の
  // 一覧・メニューが開いている間はそれらのもの
  const turnsPages = hasBook && !zoomedImage && !noteTarget && !isHelpOpen && !isLicensesOpen && !menuOpen && !footnoteOpen;
  useWheelNavigation(turnsPages, { goToNext, goToPrev, wheelPage: pageZoom.wheel });
  // 固定ページの本 (漫画) には向きを変える本文が無い
  const canChangeWritingMode = layout !== "PrePaginated";
  const toggleWritingMode = useCallback(() => {
    if (canChangeWritingMode) setWritingMode(writingMode === "vertical" ? "horizontal" : "vertical");
  }, [canChangeWritingMode, setWritingMode, writingMode]);
  const toggleSpreadMode = useCallback(() => {
    setSpreadMode(settings.spreadMode === "none" ? "auto" : "none");
  }, [settings.spreadMode, setSpreadMode]);
  const togglePageDirection = useCallback(() => {
    setPageDirection(pageDirection === "rtl" ? "ltr" : "rtl");
  }, [pageDirection, setPageDirection]);

  const anyPanelOpen = isTocOpen || isSettingsOpen || isDisplayOpen;
  // キーボードでページのリンクと注の番号を選ぶ (f。開くのはクリックと同じ処理)
  const linkSelection = useLinkSelection({
    enabled: turnsPages && !anyPanelOpen,
    pageKey,
    collect: () =>
      pageLinkTargets(pageIframes(), (iframe) => iframe.dataset.chapterHref ?? null, { noteAt, linkAt }),
    open: (target) =>
      routePageClick(target.point.x, target.point.y, {
        noteAt,
        imageAt,
        linkAt,
        onOpenNote: (link) => void openFootnote(link),
        onOpenImage: setZoomedImage,
        onOpenLink: openLink,
        onClickText,
      }),
  });

  const resumeSelection = linkSelection.resume;
  useLayoutEffect(() => {
    resumeLinkSelection.current = resumeSelection;
  }, [resumeSelection]);

  const slider = useSliderVisibility(hasBook);
  const showSlider = slider.show;
  const openPageJump = useCallback(() => {
    if (totalChapters <= 0) return;
    showSlider();
    setPageJumpRequest((n) => n + 1);
  }, [totalChapters, showSlider]);
  const nextSearchHit = useCallback(() => stepSearchHit(1), [stepSearchHit]);
  const prevSearchHit = useCallback(() => stepSearchHit(-1), [stepSearchHit]);

  useKeyboardNavigation(turnsPages, pageDirection, totalPages, {
    goToNext,
    goToPrev,
    goToPage,
    toggleBookmark: toggleBookmarkOrNote,
    goBack,
    openSearch,
    openNote,
    openHelp,
    toggleWritingMode,
    toggleSpreadMode,
    togglePageDirection,
    toggleFixedSpreadShift,
    toggleFixedView,
    openPageJump,
    nextSearchHit,
    prevSearchHit,
    zoom: pageZoom.zoom,
    panStep: pageZoom.step,
  });

  const pace = useReadingPace({
    bookPath: hasBook ? bookPath : null,
    chapterIndex: currentChapterIndex,
    pageInChapter: currentPageInChapter,
    totalPagesInChapter,
    paneCount,
    spineItems,
    currentPage,
    totalPages,
    textRange,
  }, pageRead);
  const nextVolume = useNextVolume(hasBook ? bookPath : null, isAtEnd);
  const noteBookmark = noteTarget?.bookmarkId
    ? bookmarks.find((bookmark) => bookmark.id === noteTarget.bookmarkId)
    : undefined;
  const noteHighlight = noteTarget?.highlightId
    ? highlights.find((highlight) => highlight.id === noteTarget.highlightId)
    : undefined;

  const closeCurrentBook = useCallback(async () => {
    const sessionSeq = getSessionSeq();
    await flushPending();
    if (getSessionSeq() !== sessionSeq) return;
    const closed = await cleanup(sessionSeq);
    if (!closed) return;
    setIsTocOpen(false);
    setZoomedImage(null);
    setNoteTarget(null);
    setMenu(null);
    setFootnote(null);
    setSearchRequest(null);
    setSearchHit(null);
  }, [getSessionSeq, flushPending, cleanup]);
  const handleCloseBook = useCallback(() => {
    void closeCurrentBook();
  }, [closeCurrentBook]);

  const toggleToc = useCallback(() => {
    setIsTocOpen((prev) => !prev);
    // 目次のボタンは目次かしおりで開き、前に開いたままの検索では開かない
    if (sidebarTab === "search") setSidebarTab(null);
  }, [sidebarTab, setSidebarTab]);
  const closeToc = useCallback(() => setIsTocOpen(false), []);
  const closeDisplay = useCallback(() => setIsDisplayOpen(false), []);
  const closeSettings = useCallback(() => setIsSettingsOpen(false), []);
  const editBookmarkNote = useCallback((bookmark: { id: string }) => setNoteTarget({ bookmarkId: bookmark.id }), []);
  const editHighlightNote = useCallback((highlight: { id: string }) => setNoteTarget({ highlightId: highlight.id }), []);
  const handleExportNotes = useCallback(() => {
    void exportNotes();
  }, [exportNotes]);

  // 表示と設定のパネルはどちらも右から出るので、片方を開けばもう片方は閉じる
  const toggleDisplay = useCallback(() => {
    setIsSettingsOpen(false);
    setIsDisplayOpen((prev) => !prev);
  }, []);
  const toggleSettings = useCallback(() => {
    setIsDisplayOpen(false);
    setIsSettingsOpen((prev) => !prev);
  }, []);
  // 窓・メニュー・拡大表示は自分で Esc を受ける。パネルが無ければ全画面を解除する。
  useEscape((anyPanelOpen || isFullscreen) && !zoomedImage, () => {
    if (anyPanelOpen) {
      setIsTocOpen(false);
      setIsSettingsOpen(false);
      setIsDisplayOpen(false);
    } else {
      void exitFullscreen();
    }
  });

  const chrome = useChromeIdle(
    hasBook && !isLoading && !anyPanelOpen && !noteTarget && !isHelpOpen && !isLicensesOpen && !menuOpen && !footnoteOpen,
    isFullscreen
  );
  const spine = book?.spine ?? NO_SPINE;
  const chapterLabel = useMemo(
    () => (hasBook ? tocLabelFor(toc, spine, currentChapterIndex) : ""),
    [hasBook, toc, spine, currentChapterIndex]
  );
  // 読み上げが「フレーム」とだけ言わないよう、本文の枠に章の名前を付ける
  useIframeTitles(containerRef, chapterLabel || m.viewer.bookText);

  const hideCursor = isFullscreen && hasBook && chrome.idle && !slider.isVisible && !zoomedImage;

  return (
    <div className={`app${isDragging ? " dragging" : ""}${linkSelection.selection ? " link-selecting" : ""}${isFullscreen && hasBook ? " fullscreen-reading" : ""}${hideCursor ? " cursor-hidden" : ""}`}>
      <Toolbar
        title={title}
        author={authorLine}
        onCloseBook={handleCloseBook}
        onOpenFile={openFile}
        onToggleToc={toggleToc}
        onOpenSearch={openSearch}
        isBookmarked={isCurrentPageBookmarked}
        onToggleBookmark={toggleBookmarkOrNote}
        hasNote={hasNote}
        onOpenNote={openNote}
        canGoBack={canGoBack}
        onGoBack={goBack}
        isSidebarOpen={isTocOpen}
        isSettingsOpen={isSettingsOpen}
        isDisplayOpen={isDisplayOpen}
        onToggleDisplay={toggleDisplay}
        onToggleSettings={toggleSettings}
        onToggleFullscreen={toggleFullscreen}
        isFullscreen={isFullscreen}
        hasBook={hasBook}
        idle={chrome.idle}
        onHoverChange={chrome.setHovering}
      />

      <Sidebar
        isOpen={isTocOpen}
        onClose={closeToc}
        tab={sidebarTab}
        onTabChange={setSidebarTab}
        focusSearch={focusSearch}
        toc={toc}
        spine={spine}
        currentChapterIndex={hasBook ? currentChapterIndex : -1}
        onNavigate={goToHref}
        bookmarks={bookmarks}
        onNavigateBookmark={goToBookmark}
        onRemoveBookmark={removeBookmark}
        onEditNote={editBookmarkNote}
        highlights={highlights}
        onNavigateHighlight={goToHighlight}
        onRemoveHighlight={removeHighlight}
        onEditHighlightNote={editHighlightNote}
        onExport={handleExportNotes}
        search={bookSearch}
        searchRequest={searchRequest}
        onSearch={bookSearch.search}
        onNavigateSearchHit={handleNavigateSearchHit}
        activeSearchHitIndex={activeSearchHitIndex}
        onStepSearchHit={stepSearchHit}
      />

      <DisplayPanel
        isOpen={isDisplayOpen}
        onClose={closeDisplay}
        settings={settings}
        themeChoice={themeChoice}
        onThemeChange={setTheme}
        onSaveCustomTheme={saveCustomTheme}
        onDeleteCustomTheme={deleteCustomTheme}
        canChangeWritingMode={hasBook && canChangeWritingMode}
        writingMode={writingMode}
        onWritingModeChange={setWritingMode}
        imagePageDirection={hasBook && canChangePageDirection ? { value: pageDirection, onChange: setPageDirection } : undefined}
        onSpreadModeChange={setSpreadMode}
        fixedSpreadShifted={settings.spreadMode === "auto" && fixedSpreadActive && canShiftFixedSpread
          ? fixedSpreadShifted : null}
        onFixedSpreadShiftToggle={toggleFixedSpreadShift}
        fixedView={hasBook && canChooseFixedView ? fixedView : null}
        onFixedViewChange={setFixedView}
        onFontSizeChange={setFontSize}
        onLineHeightChange={setLineHeight}
        onFontFamilyChange={setFontFamily}
        onCustomFontChange={setCustomFont}
        onMarginChange={setMargin}
        onGutterChange={setGutter}
        onPageWidthChange={setPageWidth}
        onLetterSpacingChange={setLetterSpacing}
        onShowRubyChange={setShowRuby}
        presets={displayPresets.presets}
        activePresetId={displayPresets.activePresetId}
        onUsePreset={displayPresets.use}
        onSavePreset={displayPresets.savePreset}
        onOverwritePreset={displayPresets.overwrite}
        onRenamePreset={displayPresets.rename}
        onDeletePreset={displayPresets.remove}
      />

      <SettingsPanel
        isOpen={isSettingsOpen}
        onClose={closeSettings}
        settings={settings}
        onPrerenderAheadChange={setPrerenderAhead}
        onShowKeyboardHelp={openHelp}
        onShowLicenses={openLicenses}
        onCopyText={copyText}
      />

      <Viewer
        ref={containerRef}
        isLoading={isLoading}
        error={error}
        chapterError={chapterError}
        onRetryChapter={retryChapter}
        onDismissChapterError={dismissChapterError}
        hasBook={hasBook}
        writingMode={writingMode}
        pageDirection={pageDirection}
        onOpenFile={openFile}
        onPrev={goToPrev}
        onNext={goToNext}
        onStepPage={(side) => pageZoom.step(side)}
        onPanStart={pageZoom.beginPan}
        onPanMove={pageZoom.movePan}
        onPanEnd={pageZoom.endPan}
        pannable={pageZoom.pageZoom.pannable}
        imageAt={imageAt}
        onOpenImage={setZoomedImage}
        noteAt={noteAt}
        onOpenNote={(link) => void openFootnote(link)}
        linkAt={linkAt}
        onOpenLink={openLink}
        hoverAt={hoverAt}
        onSelectStart={beginSelection}
        onSelectMove={extendSelection}
        onSelectEnd={onSelectEnd}
        onClickText={onClickText}
        hasMenu={menuOpen || footnoteOpen}
        onCloseMenu={closePopups}
        isDragging={isDragging}
        recentBooks={recentBooks}
        onOpenRecent={loadBook}
        onForgetRecent={forgetRecent}
      />

      {/* 本文の下の余白に重ねる。余白が狭いときと、ページいっぱいの画像 (固定レイアウトの本と、
          挿絵だけの章) では出さない */}
      {hasBook &&
        totalChapters > 0 &&
        layout !== "PrePaginated" &&
        !isImagePage &&
        settings.margin >= READING_STATUS_MIN_MARGIN && (
        <ReadingStatus
          margin={settings.margin}
          chapterLabel={chapterLabel}
          currentPage={currentPage}
          totalPages={totalPages}
          pace={pace}
        />
      )}

      <PageAnnouncer
        active={hasBook && totalChapters > 0}
        bookKey={bookPath ?? ""}
        chapterLabel={chapterLabel}
        currentPage={currentPage}
        totalPages={totalPages}
        isPageCountComplete={isPageCountComplete}
      />

      {hasBook && pageZoom.pageZoom.zoomed && (
        <PageZoomControls
          scale={pageZoom.pageZoom.scale}
          onZoomIn={() => pageZoom.zoom("in")}
          onZoomOut={() => pageZoom.zoom("out")}
          onReset={() => pageZoom.zoom("reset")}
        />
      )}

      <ImageViewer src={hasBook ? zoomedImage : null} onClose={closeImage} />

      {hasBook && menuOpen && menu && (
        <SelectionMenu
          anchor={menu.rect}
          current={menuHighlight?.color}
          onColor={(color) => {
            if (menuHighlight) setHighlightColor(menuHighlight.id, color);
            else highlightSelection(color);
            setMenu(null);
          }}
          onCopy={() => {
            if (menuHighlight) void copyText(menuHighlight.text);
            else void copySelected().then((copied) => copied && showNotice({ kind: "copied" }));
            closeMenu();
          }}
          onSearchSelection={
            !menuHighlight && menu.query
              ? () => {
                  const query = menu.query!;
                  closeMenu();
                  searchFor(query);
                }
              : undefined
          }
          onOpenSearch={() => {
            // 選んでいる文字があれば、それを検索の言葉にして開く。無ければ今までどおり
            const query = menuHighlight ? undefined : menu.query;
            closeMenu();
            if (query) searchFor(query);
            else openSearch();
          }}
          onNote={
            menuHighlight
              ? () => {
                  setNoteTarget({ highlightId: menuHighlight.id });
                  setMenu(null);
                }
              : undefined
          }
          onFollowLink={
            menu.link
              ? () => {
                  const link = menu.link!;
                  closeMenu();
                  openLink(link);
                }
              : undefined
          }
          onOpenNote={
            menu.note
              ? () => {
                  const note = menu.note!;
                  closeMenu();
                  void openFootnote(note);
                }
              : undefined
          }
          onRemove={
            menuHighlight
              ? () => {
                  removeHighlight(menuHighlight.id);
                  setMenu(null);
                }
              : undefined
          }
          onClose={closeMenuAndResume}
        />
      )}

      {hasBook && footnoteOpen && footnote && (
        <FootnotePopup anchor={footnote.rect} note={footnote.note} onGoTo={goToFootnote} onClose={closeFootnoteAndResume} />
      )}

      {hasBook && noteTarget && noteTarget.highlightId && noteHighlight && (
        <NoteEditor
          key={noteHighlight.id}
          subject={{
            heading: noteHighlight.label || m.sidebar.untitledSection(noteHighlight.chapterIndex + 1),
            excerpt: noteHighlight.text,
            note: noteHighlight.note ?? "",
          }}
          onSave={(note) => setHighlightNote(noteHighlight.id, note)}
          onRemove={() => removeHighlight(noteHighlight.id)}
          removeLabel={m.note.removeHighlight}
          onClose={closeNote}
        />
      )}

      {hasBook && noteTarget && !noteTarget.highlightId && (
        <NoteEditor
          key={noteTarget.bookmarkId ?? "new"}
          subject={
            noteBookmark && {
              heading: bookmarkHeading(noteBookmark, { page: m.sidebar.pageLabel, section: m.sidebar.untitledSection }),
              excerpt: bookmarkExcerpt(noteBookmark),
              note: noteBookmark.note ?? "",
            }
          }
          onSave={(note) => saveNote(note, noteBookmark?.id)}
          onRemove={() => {
            if (noteBookmark) removeBookmark(noteBookmark.id);
          }}
          removeLabel={m.note.removeBookmark}
          onClose={closeNote}
        />
      )}

      {hasBook && annotationsUnsaved && (
        <div className="annotations-unsaved" role="status">
          <span>{m.notice.annotationsUnsaved}</span>
          <button type="button" className="chapter-error-retry" onClick={retryAnnotations}>{m.viewer.retry}</button>
        </div>
      )}

      {linkSelection.selection && <LinkFocus selection={linkSelection.selection} />}

      {notice && <NoticeBanner notice={notice} onDismiss={dismissNotice} onCopy={copyText} />}

      {isHelpOpen && <KeyboardHelp onClose={closeHelp} />}
      {isLicensesOpen && <LicensesDialog onClose={closeLicenses} />}

      {hasBook && nextVolume.next && (
        <NextVolumeBanner next={nextVolume.next} onOpen={(path) => void loadBook(path)} onDismiss={nextVolume.dismiss} />
      )}

      {hasBook && totalChapters > 0 && (
        <PositionSlider
          isVisible={slider.isVisible}
          onKeepVisible={slider.show}
          onLeave={slider.hideAfterLeave}
          currentPage={currentPage}
          totalPages={totalPages}
          isPageCountComplete={isPageCountComplete}
          pageDirection={pageDirection}
          onSeek={goToPage}
          pace={pace}
          jumpRequest={pageJumpRequest}
        />
      )}
    </div>
  );
}

export default App;
