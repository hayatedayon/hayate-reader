// ウィンドウの上のツールバー。
//
// 並べるのは、読んでいる間に手を伸ばすものだけ (開く・目次・検索・しおり・メモ・戻る、表示・
// 全画面・設定)。テーマ・縦書きと横書き・見開きのような、一度決めたら変えないものは「表示」の
// パネル (DisplayPanel) に置く。狭いウィンドウでは文字を隠してアイコンだけにする (styles/responsive.css)。
//
// 読んでいる間は、ポインタを動かすまでボタンを隠す (`idle`。hooks/useChromeIdle.ts)。
// ツールバーの帯は残すので、本文の場所は変わらずページの区切りも動かない。

import { memo, useRef } from "react";
import type { MouseEvent } from "react";
import { useI18n } from "../i18n/useI18n";

interface ToolbarProps {
  title: string;
  author: string;
  onCloseBook?: () => void;
  onOpenFile: () => void;
  onToggleToc: () => void;
  onOpenSearch: () => void;
  isBookmarked: boolean;
  onToggleBookmark: () => void;
  /** 読んでいるページにメモがあるか */
  hasNote: boolean;
  onOpenNote: () => void;
  canGoBack: boolean;
  onGoBack: () => void;
  /** 目次・しおり・マーカー・検索のパネル (サイドバー) が開いているか */
  isSidebarOpen: boolean;
  /** 設定のパネルが開いているか */
  isSettingsOpen: boolean;
  /** 「表示」のパネルが開いているか */
  isDisplayOpen: boolean;
  onToggleDisplay: () => void;
  onToggleSettings: () => void;
  onToggleFullscreen: () => void;
  isFullscreen: boolean;
  hasBook: boolean;
  /** 読んでいる間でポインタが止まっている。ボタンを隠す */
  idle: boolean;
  /** ポインタがツールバーの上に入った・出た。上にいる間は隠さない */
  onHoverChange: (hovering: boolean) => void;
}

export const Toolbar = memo(function Toolbar({
  title,
  author,
  onCloseBook,
  onOpenFile,
  onToggleToc,
  onOpenSearch,
  isBookmarked,
  onToggleBookmark,
  hasNote,
  onOpenNote,
  canGoBack,
  onGoBack,
  isSidebarOpen,
  isSettingsOpen,
  isDisplayOpen,
  onToggleDisplay,
  onToggleSettings,
  onToggleFullscreen,
  isFullscreen,
  hasBook,
  idle,
  onHoverChange,
}: ToolbarProps) {
  const { m } = useI18n();
  const fullscreenLabel = isFullscreen ? m.toolbar.exitFullscreen : m.toolbar.enterFullscreen;
  const bookmarkLabel = isBookmarked ? m.toolbar.removeBookmark : m.toolbar.addBookmark;
  const noteLabel = hasNote ? m.toolbar.editNote : m.toolbar.note;
  // ウィンドウの全画面化でレイアウトが動いただけの合成 mousemove ではホバーを復活させない
  const lastPointerRef = useRef<{ screenX: number; screenY: number; clientX: number; clientY: number } | null>(null);
  const pointerMoved = (e: MouseEvent<HTMLElement>) => {
    const prev = lastPointerRef.current;
    const next = { screenX: e.screenX, screenY: e.screenY, clientX: e.clientX, clientY: e.clientY };
    lastPointerRef.current = next;
    if (!prev) return true;
    const hasScreen = prev.screenX !== 0 || prev.screenY !== 0 || next.screenX !== 0 || next.screenY !== 0;
    return hasScreen
      ? prev.screenX !== next.screenX || prev.screenY !== next.screenY
      : prev.clientX !== next.clientX || prev.clientY !== next.clientY;
  };

  return (
    <header
      className={`toolbar${idle ? " idle" : ""}${hasBook ? "" : " no-book"}`}
      onMouseEnter={(e) => {
        lastPointerRef.current = { screenX: e.screenX, screenY: e.screenY, clientX: e.clientX, clientY: e.clientY };
        onHoverChange(true);
      }}
      onMouseMove={(e) => {
        if (pointerMoved(e)) onHoverChange(true);
      }}
      onMouseLeave={() => {
        lastPointerRef.current = null;
        onHoverChange(false);
      }}
    >
      <div className="toolbar-left">
        {/* 本を開いているとき、最初の画面 (最近読んだ本) へ戻る */}
        {hasBook && onCloseBook && (
          <button
            className="toolbar-button icon-only"
            onClick={onCloseBook}
            title={m.toolbar.closeBook}
            aria-label={m.toolbar.closeBook}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 10.5L12 3l9 7.5" />
              <path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5" />
            </svg>
          </button>
        )}
        {/* 本の無い最初の画面では、画面の真ん中の「ファイルを開く」が同じことをする */}
        {hasBook && (
          <button
            className="toolbar-button"
            onClick={onOpenFile}
            title={m.toolbar.openFile}
            aria-label={m.toolbar.openFile}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
            <span className="toolbar-label">{m.toolbar.open}</span>
          </button>
        )}
        {hasBook && (
          <button
            className="toolbar-button"
            onClick={onToggleToc}
            title={m.toolbar.toc}
            aria-label={m.toolbar.toc}
            aria-expanded={isSidebarOpen}
            aria-controls="sidebar-panel"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
            <span className="toolbar-label">{m.toolbar.toc}</span>
          </button>
        )}
        {hasBook && (
          <button
            className="toolbar-button icon-only"
            onClick={onOpenSearch}
            title={m.toolbar.search}
            aria-label={m.toolbar.search}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="11" cy="11" r="7" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
          </button>
        )}
        {hasBook && (
          <button
            className={`toolbar-button icon-only ${isBookmarked ? "active" : ""}`}
            onClick={onToggleBookmark}
            title={bookmarkLabel}
            // 押した状態は aria-pressed で伝える。名前まで変えると「外す、押されている」と読まれる
            aria-label={m.toolbar.bookmark}
            aria-pressed={isBookmarked}
          >
            {/* このページに印があれば塗り、無ければ輪郭だけ */}
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill={isBookmarked ? "currentColor" : "none"}
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
            </svg>
          </button>
        )}
        {hasBook && (
          <button
            className={`toolbar-button icon-only ${hasNote ? "active" : ""}`}
            onClick={onOpenNote}
            title={noteLabel}
            aria-label={noteLabel}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
            </svg>
          </button>
        )}
        {hasBook && canGoBack && (
          <button
            className="toolbar-button icon-only"
            onClick={onGoBack}
            title={m.toolbar.goBack}
            aria-label={m.toolbar.goBack}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M9 14L4 9l5-5" />
              <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
            </svg>
          </button>
        )}
      </div>

      <div className="toolbar-center">
        {hasBook && (
          <div className="book-info" title={author ? `${title || m.book.untitled} / ${author}` : title || m.book.untitled}>
            <span className="book-title">{title || m.book.untitled}</span>
            {author && <span className="book-author">/ {author}</span>}
          </div>
        )}
      </div>

      <div className="toolbar-right">
        {/* テーマ・文字・縦書きと横書き・見開き。本を開く前でも、テーマは選べる */}
        <button
          className={`toolbar-button icon-only display-button ${isDisplayOpen ? "active" : ""}`}
          onClick={onToggleDisplay}
          title={m.toolbar.display}
          aria-label={m.toolbar.display}
          aria-expanded={isDisplayOpen}
          aria-controls="display-panel"
        >
          <span className="display-button-glyph" aria-hidden="true">
            Aa
          </span>
        </button>

        <button
          className="toolbar-button icon-only"
          onClick={(e) => {
            // マウスで押した直後にフォーカスがボタンへ残ると、全画面のツールバーが
            // :focus-visible / :focus-within で隠れず、次の Space でも全画面を解除してしまう
            if (e.detail > 0) e.currentTarget.blur();
            onToggleFullscreen();
          }}
          title={`${fullscreenLabel} (F11)`}
          aria-label={fullscreenLabel}
          aria-keyshortcuts="F11"
        >
          {isFullscreen ? (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M8 3v3a2 2 0 0 1-2 2H3" />
              <path d="M21 8h-3a2 2 0 0 1-2-2V3" />
              <path d="M3 16h3a2 2 0 0 1 2 2v3" />
              <path d="M16 21v-3a2 2 0 0 1 2-2h3" />
            </svg>
          ) : (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M8 3H5a2 2 0 0 0-2 2v3" />
              <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
              <path d="M3 16v3a2 2 0 0 0 2 2h3" />
              <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
            </svg>
          )}
        </button>

        <button
          className="toolbar-button icon-only settings-button"
          onClick={onToggleSettings}
          title={m.toolbar.settings}
          aria-label={m.toolbar.settings}
          aria-expanded={isSettingsOpen}
          aria-controls="settings-panel"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </header>
  );
});
