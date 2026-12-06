// サイドパネル。本自身の目次、戻ってくるために印を付けたページ、マーカーを引いた箇所、
// 本文の検索。どれも「本のどこにいたいか」という同じ問いに答えるので、1 つのパネルを
// 共有する。目次の無い本にもしおりはある。

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { SpineItem, TocItem as TocItemType } from "../types/epub";
import {
  bookmarkDetails,
  bookmarkExcerpt,
  bookmarkHeading,
  bookmarkNote,
  currentTocItemId,
  tocLabelFor,
  type Bookmark,
} from "../reader/bookmarks";
import type { SearchHit } from "../reader/search";
import { highlightNote, type Highlight } from "../reader/highlights";
import { HIGHLIGHT_PAINT } from "../reader/chapterHtml";
import type { BookSearch } from "../hooks/useBookSearch";
import { errorMessage } from "../i18n/errors";
import { useI18n } from "../i18n/useI18n";
import { usePanelFocus } from "../hooks/usePanelFocus";

export type SidebarTab = "toc" | "bookmarks" | "highlights" | "search";

/** 選んだ文字から頼まれた検索。番号は、同じ言葉をもう一度頼まれたと分けるため */
export interface SearchRequest {
  query: string;
  n: number;
}

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
  /** 選んだタブ。本に決めさせるなら null */
  tab: SidebarTab | null;
  onTabChange: (tab: SidebarTab) => void;
  /** 上げると検索欄にカーソルを置く (Ctrl+F、/) */
  focusSearch: number;
  toc: TocItemType[];
  spine: SpineItem[];
  /** 読んでいる章 (スパインの番号)。本を開いていなければ -1 */
  currentChapterIndex: number;
  onNavigate: (href: string) => void;
  bookmarks: Bookmark[];
  onNavigateBookmark: (bookmark: Bookmark) => void;
  onRemoveBookmark: (id: string) => void;
  /** 印へ移動せずに、そのメモを書く・変える */
  onEditNote: (bookmark: Bookmark) => void;
  highlights: Highlight[];
  onNavigateHighlight: (highlight: Highlight) => void;
  onRemoveHighlight: (id: string) => void;
  onEditHighlightNote: (highlight: Highlight) => void;
  /** 本のしおり・メモ・マーカーを Markdown のファイルに書き出す */
  onExport: () => void;
  search: BookSearch;
  /** 選んだ文字から検索を頼まれた。欄に入れる言葉 */
  searchRequest: SearchRequest | null;
  onSearch: (query: string) => void;
  onNavigateSearchHit: (hit: SearchHit, query: string, index: number) => void;
  activeSearchHitIndex?: number;
  onStepSearchHit?: (delta: 1 | -1) => void;
}

function TocItem({
  item,
  currentId,
  onNavigate,
  depth = 0,
}: {
  item: TocItemType;
  /** 読んでいる章の項目の id */
  currentId: string | null;
  onNavigate: (href: string) => void;
  depth?: number;
}) {
  const current = item.id === currentId;
  return (
    <li className="toc-item">
      <button
        className={`toc-link${current ? " current" : ""}`}
        aria-current={current ? "location" : undefined}
        onClick={() => onNavigate(item.href)}
        style={{ paddingLeft: `${16 + depth * 16}px` }}
      >
        {item.label}
      </button>
      {item.children && item.children.length > 0 && (
        <ul className="toc-sublist">
          {item.children.map((child) => (
            <TocItem key={child.id} item={child} currentId={currentId} onNavigate={onNavigate} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

function BookmarkList({
  bookmarks,
  language,
  onNavigate,
  onRemove,
  onEditNote,
}: {
  bookmarks: Bookmark[];
  language: string;
  onNavigate: (bookmark: Bookmark) => void;
  onRemove: (id: string) => void;
  onEditNote: (bookmark: Bookmark) => void;
}) {
  const { m } = useI18n();
  const dates = useMemo(
    () => new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }),
    [language]
  );

  if (bookmarks.length === 0) return <p className="toc-empty">{m.sidebar.bookmarksEmpty}</p>;

  return (
    <ul className="bookmark-list">
      {bookmarks.map((bookmark) => {
        // 本の目次が名前を付けていれば節の名前、そうでなければページ番号。固定レイアウトの
        // 本は章ではなくページでできている
        const heading = bookmarkHeading(bookmark, {
          page: m.sidebar.pageLabel,
          section: m.sidebar.untitledSection,
        });
        // ページにあったもの。古い小説は節に番号しか付けないので、見出しだけでは 2 つの印を
        // 見分けられない
        const excerpt = bookmarkExcerpt(bookmark);
        // 同じ節にある 2 つの印を見分けるのに足りるだけ
        const details = bookmarkDetails(bookmark, {
          page: m.sidebar.pageLabel,
          progress: m.sidebar.bookmarkProgress,
        });
        const added = Date.parse(bookmark.createdAt);
        if (Number.isFinite(added)) details.push(dates.format(added));
        // そこで書いたこと。これがあると印はメモになる
        const note = bookmarkNote(bookmark);
        const noteLabel = note ? m.sidebar.editNote : m.sidebar.addNote;
        return (
          <li className={`bookmark-item${note ? " has-note" : ""}`} key={bookmark.id}>
            <button className="bookmark-link" onClick={() => onNavigate(bookmark)}>
              <span className="bookmark-label">{heading}</span>
              {excerpt && <span className="bookmark-excerpt">{excerpt}</span>}
              {note && <span className="bookmark-note">{note}</span>}
              {details.length > 0 && (
                <span className="bookmark-meta">
                  {details.map((detail) => (
                    <span key={detail}>{detail}</span>
                  ))}
                </span>
              )}
            </button>
            <button
              className="bookmark-remove bookmark-edit-note"
              onClick={() => onEditNote(bookmark)}
              aria-label={noteLabel}
              title={noteLabel}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
              </svg>
            </button>
            <button
              className="bookmark-remove"
              onClick={() => onRemove(bookmark.id)}
              aria-label={m.sidebar.removeBookmark}
              title={m.sidebar.removeBookmark}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function HighlightList({
  highlights,
  language,
  onNavigate,
  onRemove,
  onEditNote,
}: {
  highlights: Highlight[];
  language: string;
  onNavigate: (highlight: Highlight) => void;
  onRemove: (id: string) => void;
  onEditNote: (highlight: Highlight) => void;
}) {
  const { m } = useI18n();
  const dates = useMemo(
    () => new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }),
    [language]
  );

  if (highlights.length === 0) return <p className="toc-empty">{m.sidebar.highlightsEmpty}</p>;

  return (
    <ul className="bookmark-list">
      {highlights.map((highlight) => {
        const details = [highlight.label, highlight.page > 0 ? m.sidebar.pageLabel(highlight.page) : ""].filter(Boolean);
        const added = Date.parse(highlight.createdAt);
        if (Number.isFinite(added)) details.push(dates.format(added));
        const note = highlightNote(highlight);
        const noteLabel = note ? m.sidebar.editNote : m.sidebar.addNote;
        return (
          <li className={`bookmark-item highlight-item${note ? " has-note" : ""}`} key={highlight.id}>
            <button
              className="bookmark-link"
              onClick={() => onNavigate(highlight)}
              style={{ borderInlineStartColor: HIGHLIGHT_PAINT[highlight.color] }}
            >
              <span className="highlight-text">{highlight.text}</span>
              {note && <span className="bookmark-note">{note}</span>}
              {details.length > 0 && (
                <span className="bookmark-meta">
                  {details.map((detail) => (
                    <span key={detail}>{detail}</span>
                  ))}
                </span>
              )}
            </button>
            <button
              className="bookmark-remove bookmark-edit-note"
              onClick={() => onEditNote(highlight)}
              aria-label={noteLabel}
              title={noteLabel}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
              </svg>
            </button>
            <button
              className="bookmark-remove"
              onClick={() => onRemove(highlight.id)}
              aria-label={m.sidebar.removeHighlight}
              title={m.sidebar.removeHighlight}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** メモの書き出し。しおりとマーカーの上に置く */
function ExportBar({ onExport, disabled }: { onExport: () => void; disabled: boolean }) {
  const { m } = useI18n();
  return (
    <div className="sidebar-export">
      <button type="button" className="text-button" onClick={onExport} disabled={disabled} title={m.sidebar.exportHint}>
        {m.sidebar.export}
      </button>
    </div>
  );
}

function SearchPanel({
  search,
  toc,
  spine,
  focusSearch,
  searchRequest,
  onSearch,
  onNavigate,
  activeHitIndex,
  onStepHit,
}: {
  search: BookSearch;
  toc: TocItemType[];
  spine: SpineItem[];
  focusSearch: number;
  searchRequest: SearchRequest | null;
  onSearch: (query: string) => void;
  onNavigate: (hit: SearchHit, index: number) => void;
  activeHitIndex: number;
  onStepHit?: (delta: 1 | -1) => void;
}) {
  const { m } = useI18n();
  const [draft, setDraft] = useState(search.query);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLUListElement>(null);
  /** 開いたときにあった頼みは、検索の履歴 (search.query) がもう映している。後から来た頼みだけ欄に入れる */
  const handledRequest = useRef(searchRequest?.n ?? 0);
  const selectDraft = useRef(false);

  useEffect(() => {
    if (focusSearch > 0) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [focusSearch]);

  useEffect(() => {
    if (searchRequest && searchRequest.n !== handledRequest.current) {
      handledRequest.current = searchRequest.n;
      selectDraft.current = true;
      setDraft(searchRequest.query);
    }
  }, [searchRequest]);

  // 欄に入れた言葉は、そのまま打ち直せるよう選んでおく (Ctrl+F で欄に移ったときと同じ)
  useEffect(() => {
    if (selectDraft.current) {
      selectDraft.current = false;
      inputRef.current?.select();
    }
  }, [draft]);

  // 目次が名前を付けていれば、それぞれの一致がある節。一致ごとではなく章ごとに 1
  // 回だけ求める
  const hits = search.results?.hits;
  const sections = useMemo(() => {
    const names = new Map<number, string>();
    for (const hit of hits ?? []) {
      if (!names.has(hit.chapterIndex)) names.set(hit.chapterIndex, tocLabelFor(toc, spine, hit.chapterIndex));
    }
    return names;
  }, [hits, toc, spine]);

  useEffect(() => {
    if (activeHitIndex < 0) return;
    resultsRef.current?.querySelector(".search-hit.active")?.scrollIntoView?.({ block: "nearest" });
  }, [activeHitIndex]);

  return (
    <div className="search-panel">
      <form
        className="search-form"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (hits && hits.length > 0 && draft.trim() === search.query && onStepHit) {
            onStepHit(1);
            return;
          }
          onSearch(draft);
        }}
      >
        <input
          ref={inputRef}
          className="search-input"
          type="search"
          value={draft}
          maxLength={200}
          placeholder={m.sidebar.searchPlaceholder}
          aria-label={m.sidebar.searchPlaceholder}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (!hits || hits.length === 0 || !onStepHit) return;
            if (e.key === "F3") {
              e.preventDefault();
              onStepHit(e.shiftKey ? -1 : 1);
            } else if (e.key === "Enter" && e.shiftKey && draft.trim() === search.query) {
              e.preventDefault();
              onStepHit(-1);
            }
          }}
        />
        <button className="search-button" type="submit">
          {m.sidebar.searchButton}
        </button>
      </form>

      {search.status === "searching" && !hits?.length && <p className="toc-empty">{m.sidebar.searching}</p>}
      {search.status === "error" && search.error && (
        <p className="toc-empty" role="alert">
          {m.sidebar.searchFailed}: {errorMessage(search.error, m)}
        </p>
      )}
      {search.status === "done" && hits && hits.length === 0 && (
        <p className="toc-empty">{m.sidebar.searchNone}</p>
      )}
      {(search.status === "done" || search.status === "searching") && hits && hits.length > 0 && (
        <>
          <div className="search-summary-row">
            <p className="search-summary" role="status">
              {search.status === "searching"
                ? m.sidebar.searchingCount(hits.length)
                : search.results?.truncated
                  ? m.sidebar.searchTruncated(hits.length)
                  : activeHitIndex >= 0 && activeHitIndex < hits.length
                    ? m.sidebar.searchPosition(activeHitIndex + 1, hits.length)
                    : m.sidebar.searchCount(hits.length)}
            </p>
            {onStepHit && (
              <div className="search-step-controls">
                <button
                  type="button"
                  className="search-step-button"
                  onClick={() => onStepHit(-1)}
                  title={m.sidebar.prevSearchHit}
                  aria-label={m.sidebar.prevSearchHit}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="search-step-button"
                  onClick={() => onStepHit(1)}
                  title={m.sidebar.nextSearchHit}
                  aria-label={m.sidebar.nextSearchHit}
                >
                  ↓
                </button>
              </div>
            )}
          </div>
          <ul className="search-results" ref={resultsRef}>
            {hits.map((hit, index) => {
              const section = sections.get(hit.chapterIndex);
              const isActive = index === activeHitIndex;
              return (
                <li key={`${hit.chapterIndex}-${hit.occurrence}`}>
                  <button
                    className={`search-hit${isActive ? " active" : ""}`}
                    aria-current={isActive ? "true" : undefined}
                    onClick={() => onNavigate(hit, index)}
                  >
                    {section && <span className="search-hit-section">{section}</span>}
                    <span className="search-hit-text">
                      {hit.before}
                      <mark>{hit.matched}</mark>
                      {hit.after}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

export const Sidebar = memo(function Sidebar({
  isOpen,
  onClose,
  tab: chosenTab,
  onTabChange,
  focusSearch,
  toc,
  spine,
  currentChapterIndex,
  onNavigate,
  bookmarks,
  onNavigateBookmark,
  onRemoveBookmark,
  onEditNote,
  highlights,
  onNavigateHighlight,
  onRemoveHighlight,
  onEditHighlightNote,
  onExport,
  search,
  searchRequest,
  onSearch,
  onNavigateSearchHit,
  activeSearchHitIndex = -1,
  onStepSearchHit,
}: SidebarProps) {
  const { m, language } = useI18n();
  // 目次の無い本は最初のタブに出すものが無いので、代わりにしおりのタブから始める
  const tab: SidebarTab = chosenTab ?? (toc.length === 0 && bookmarks.length > 0 ? "bookmarks" : "toc");
  const currentTocId = useMemo(
    () => currentTocItemId(toc, spine, currentChapterIndex),
    [toc, spine, currentChapterIndex]
  );
  // 開いたときに、今の章の項目が見えるようにする
  const tocRef = useRef<HTMLUListElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  usePanelFocus(isOpen, panelRef);
  // 4 つのタブが 1 行に入らないとき (英語や、数の印が付いたとき) は、2 段目に 1 つだけ残さず 2×2 に並べる。
  // 一度 1 行に戻して折り返すかを測り、折り返すときだけ `stacked` を付ける (描く前に決まる。付け外しは
  // この要素の class だけで、Preact が持つ class の値は変わらない)。
  // タブの幅は、あとからフォントが読み込まれたり差し替わったりしても変わる (描画の環境で字の幅が違い、
  // 行にぎりぎり入る・入らないが分かれる)。最初の一度だけの測りだと、あとで折り返しても 2×2 にならない。
  // そこでタブの大きさが変わるたびに測り直す
  const tabsRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tabs = tabsRef.current;
    if (!tabs) return;
    const measure = () => {
      tabs.classList.remove("stacked");
      const items = Array.from(tabs.children) as HTMLElement[];
      const wraps = items.some((item) => item.offsetTop !== items[0].offsetTop);
      tabs.classList.toggle("stacked", wraps);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    // 折り返しを測るためのクラスの付け外しは、ResizeObserver の通知中に行わない。
    let frame: number | null = null;
    const observer = new ResizeObserver(() => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        measure();
      });
    });
    observer.observe(tabs);
    for (const item of Array.from(tabs.children)) observer.observe(item);
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [isOpen, language, bookmarks.length, highlights.length]);
  useEffect(() => {
    if (!isOpen || tab !== "toc") return;
    tocRef.current?.querySelector(".toc-link.current")?.scrollIntoView({ block: "center" });
  }, [isOpen, tab, currentTocId]);

  const tabs: { id: SidebarTab; label: string; count: number }[] = [
    { id: "toc", label: m.sidebar.toc, count: 0 },
    { id: "bookmarks", label: m.sidebar.bookmarks, count: bookmarks.length },
    { id: "highlights", label: m.sidebar.highlights, count: highlights.length },
    { id: "search", label: m.sidebar.search, count: 0 },
  ];
  // タブの作法 (WAI-ARIA): 左右の矢印・Home・End でタブを動かし、動いた先を選ぶ (端では反対の端へ)。
  // 並びは 2×2 に折り返すことがあるが、順番は読む順のまま
  const onTabsKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = ["ArrowRight", "ArrowLeft", "Home", "End"];
    if (!keys.includes(e.key)) return;
    const at = tabs.findIndex(({ id }) => id === tab);
    const to =
      e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (at + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    e.preventDefault();
    onTabChange(tabs[to].id);
    document.getElementById(`sidebar-tab-${tabs[to].id}`)?.focus();
  };

  const handleNavigate = (href: string) => {
    onNavigate(href);
    onClose();
  };

  const handleNavigateBookmark = (bookmark: Bookmark) => {
    onNavigateBookmark(bookmark);
    onClose();
  };

  const handleNavigateHighlight = (highlight: Highlight) => {
    onNavigateHighlight(highlight);
    onClose();
  };
  const nothingToExport = bookmarks.length === 0 && highlights.length === 0;

  // 検索の一致を開いてもパネルは開いたままにし、次の一致をクリックひとつで開けるようにする
  const handleNavigateSearchHit = (hit: SearchHit, index: number) => {
    onNavigateSearchHit(hit, search.query, index);
  };

  return (
    <>
      <div className={`sidebar-overlay ${isOpen ? "open" : ""}`} onClick={onClose} />
      <aside
        ref={panelRef}
        id="sidebar-panel"
        className={`sidebar ${isOpen ? "open" : ""}`}
        aria-label={m.sidebar.title}
        // 閉じている間は画面の外にあるだけなので、Tab が入らないようにする
        inert={!isOpen}
        // 開いたときにフォーカスを受け取る (usePanelFocus)
        tabIndex={-1}
      >
        <div className="sidebar-header">
          <div className="sidebar-tabs" role="tablist" aria-label={m.sidebar.title} ref={tabsRef} onKeyDown={onTabsKeyDown}>
            {tabs.map(({ id, label, count }) => (
              <button
                key={id}
                role="tab"
                id={`sidebar-tab-${id}`}
                aria-selected={tab === id}
                aria-controls="sidebar-tabpanel"
                // タブの作法: 選んでいるタブだけが Tab で止まり、ほかのタブへは矢印キーで動く
                tabIndex={tab === id ? 0 : -1}
                className={`sidebar-tab ${tab === id ? "active" : ""}`}
                onClick={() => onTabChange(id)}
              >
                {label}
                {count > 0 && <span className="sidebar-tab-count">{count}</span>}
              </button>
            ))}
          </div>
          <button className="close-button" onClick={onClose} aria-label={m.common.close} title={m.common.close}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        <div className="toc-nav" role="tabpanel" id="sidebar-tabpanel" aria-labelledby={`sidebar-tab-${tab}`}>
          {tab === "search" ? (
            <SearchPanel
              search={search}
              toc={toc}
              spine={spine}
              focusSearch={focusSearch}
              searchRequest={searchRequest}
              onSearch={onSearch}
              onNavigate={handleNavigateSearchHit}
              activeHitIndex={activeSearchHitIndex}
              onStepHit={onStepSearchHit}
            />
          ) : tab === "toc" ? (
            toc.length > 0 ? (
              <nav aria-label={m.sidebar.toc}>
                <ul className="toc-list" ref={tocRef}>
                  {toc.map((item) => (
                    <TocItem key={item.id} item={item} currentId={currentTocId} onNavigate={handleNavigate} />
                  ))}
                </ul>
              </nav>
            ) : (
              <p className="toc-empty">{m.sidebar.empty}</p>
            )
          ) : tab === "highlights" ? (
            <>
              <ExportBar onExport={onExport} disabled={nothingToExport} />
              <HighlightList
                highlights={highlights}
                language={language}
                onNavigate={handleNavigateHighlight}
                onRemove={onRemoveHighlight}
                onEditNote={onEditHighlightNote}
              />
            </>
          ) : (
            <>
              <ExportBar onExport={onExport} disabled={nothingToExport} />
              <BookmarkList
                bookmarks={bookmarks}
                language={language}
                onNavigate={handleNavigateBookmark}
                onRemove={onRemoveBookmark}
                onEditNote={onEditNote}
              />
            </>
          )}
        </div>
      </aside>
    </>
  );
});
