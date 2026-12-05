import { forwardRef, useEffect, useRef } from "react";
import type { MouseEvent, PointerEvent } from "react";
import { swipeDirection } from "../hooks/useReaderInput";
import type { WritingMode, PageDirection } from "../hooks/useEpub";
import type { RecentBook } from "../api";
import { RecentBooks } from "./RecentBooks";
import { useI18n } from "../i18n/useI18n";
import { errorMessage, type ReaderError } from "../i18n/errors";
import type { NoteLink } from "../reader/footnotes";
import type { PageLink } from "../reader/links";
import { routePageClick } from "../reader/pageClick";
import type { HoverTarget } from "../reader/views";

/** ボタンを押したままマウスがどれだけ動いたら、クリックではなくドラッグとみなすか */
const DRAG_THRESHOLD_PX = 6;

interface ViewerProps {
  isLoading: boolean;
  /** 本を開けなかった理由 */
  error: ReaderError | null;
  /** 本を開いている間に、求めたページを読み込めなかった理由 */
  chapterError: ReaderError | null;
  onRetryChapter: () => void;
  onDismissChapterError: () => void;
  hasBook: boolean;
  writingMode: WritingMode;
  pageDirection: PageDirection;
  onOpenFile: () => void;
  onPrev: () => void;
  onNext: () => void;
  /** 画面のある点にある拡大する価値のある画像 (あれば) */
  imageAt: (clientX: number, clientY: number) => string | null;
  onOpenImage: (src: string) => void;
  /** 画面のある点にある注の番号 (あれば) */
  noteAt: (clientX: number, clientY: number) => NoteLink | null;
  onOpenNote: (link: NoteLink) => void;
  /** 画面のある点にある普通のリンク (注の番号でないもの。あれば) */
  linkAt: (clientX: number, clientY: number) => PageLink | null;
  onOpenLink: (link: PageLink) => void;
  /** 画面のある点にあるホバー対象 (注・画像・リンク) を 1 回の当たり判定で返す */
  hoverAt?: (clientX: number, clientY: number) => HoverTarget | null;
  /** ページの上のマウスのドラッグがここから始まる。選ぶ文字が無ければ false */
  onSelectStart: (clientX: number, clientY: number) => boolean;
  onSelectMove: (clientX: number, clientY: number) => void;
  /** ドラッグが終わった。App が何を選んだかを見る */
  onSelectEnd: () => void;
  /**
   * ページの本文のクリック。何か (マーカー) を開いたら true。押した位置にリンクがあれば
   * `link`、注の番号があれば `note` で渡す (マーカーのメニューに、そのリンクをたどる項目・注を
   * 開く項目を足すため)
   */
  onClickText: (clientX: number, clientY: number, link?: PageLink, note?: NoteLink) => boolean;
  /**
   * 拡大した (幅に合わせた) 固定ページの見える部分を、押した側へ動かす。動かしたら true、端まで
   * 来ていて動かせなければ false (そのときはページをめくる。hooks/usePageZoom.ts)
   */
  onStepPage?: (side: "left" | "right") => boolean;
  /** ドラッグで固定ページを動かす。動かせなければ onPanStart が false (選択に任せる) */
  onPanStart?: (clientX: number, clientY: number) => boolean;
  onPanMove?: (clientX: number, clientY: number) => void;
  onPanEnd?: () => void;
  /** 固定ページが窓からはみ出していて、ドラッグで動かせる (カーソルを手にする) */
  pannable?: boolean;
  /** ページの上のメニューが開いている。クリックはページをめくらずにメニューを閉じる */
  hasMenu: boolean;
  onCloseMenu: () => void;
  isDragging?: boolean;
  recentBooks: RecentBook[];
  onOpenRecent: (path: string) => void;
  onForgetRecent: (path: string) => void;
}

export const Viewer = forwardRef<HTMLDivElement, ViewerProps>(
  (
    {
      isLoading,
      error,
      chapterError,
      onRetryChapter,
      onDismissChapterError,
      hasBook,
      writingMode,
      pageDirection,
      onOpenFile,
      onPrev,
      onNext,
      imageAt,
      onOpenImage,
      noteAt,
      onOpenNote,
      linkAt,
      onOpenLink,
      hoverAt,
      onSelectStart,
      onSelectMove,
      onSelectEnd,
      onClickText,
      onStepPage,
      onPanStart,
      onPanMove,
      onPanEnd,
      pannable,
      hasMenu,
      onCloseMenu,
      isDragging,
      recentBooks,
      onOpenRecent,
      onForgetRecent,
    },
    ref
  ) => {
    const { m } = useI18n();

    // 領域はページ全体を覆っているので、画像のクリックは本ではなく領域に届く。ポインタの
    // 下に注の番号があれば注を出し、画像なら拡大する。ページはめくらず、カーソルもそう示す。
    // タッチ画面でのスワイプは、紙と同じようにページをめくる。指が、次の
    // ページをそれがある側から引き入れる。スワイプの終わりのタップで、もう 1
    // 枚めくってはならない。
    const swipeStartRef = useRef<{ id: number; x: number; y: number; t: number } | null>(null);
    const swipedAtRef = useRef(-Infinity);
    /** 指で動かしている固定ページ (拡大したページ・縦スクロール)。指のポインタの番号 */
    const touchPanRef = useRef<number | null>(null);
    const zonePointerDown = (e: PointerEvent<HTMLDivElement>) => {
      draggedRef.current = false;
      if (e.pointerType !== "touch") return;
      // 動かせる固定ページでは、指の動きはページを動かすもの (めくらない)
      if (pannable && onPanStart?.(e.clientX, e.clientY)) {
        touchPanRef.current = e.pointerId;
        return;
      }
      swipeStartRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp };
    };
    const zonePointerMove = (e: PointerEvent<HTMLDivElement>) => {
      if (touchPanRef.current !== e.pointerId) return;
      draggedRef.current = true;
      onPanMove?.(e.clientX, e.clientY);
    };
    const zonePointerUp = (e: PointerEvent<HTMLDivElement>) => {
      if (touchPanRef.current === e.pointerId) {
        touchPanRef.current = null;
        selectedAtRef.current = e.timeStamp;
        onPanEnd?.();
        return;
      }
      const start = swipeStartRef.current;
      swipeStartRef.current = null;
      if (!start || start.id !== e.pointerId) return;
      // 拡大したページでは、指の動きはページを動かすもの (めくらない)
      if (pannable) return;
      const direction = swipeDirection(e.clientX - start.x, e.clientY - start.y, e.timeStamp - start.t);
      if (!direction) return;
      swipedAtRef.current = e.timeStamp;
      // 左へ動かすと右にあるものが見える。左から右の本なら次のページ、右から左の本なら前の
      // ページ
      const rtl = pageDirection === "rtl";
      if (direction === "left") (rtl ? onPrev : onNext)();
      else (rtl ? onNext : onPrev)();
    };

    // マウスのドラッグは、ページをめくらずにその下の文字を選ぶ。ドラッグは片方の
    // 領域からもう片方へ渡ることがあるのでウィンドウで追い、それが終わるクリックは
    // ページ送りにしない。
    const selectedAtRef = useRef(-Infinity);
    // 押してから離すまでにしきい値より動いた (選べる文字が無くても、ドラッグの終わりでリンクを
    // たどらない)。次に押したときに戻す
    const draggedRef = useRef(false);
    // ドラッグやパンの途中はホバーの当たり判定を省く
    const pointerDraggingRef = useRef(false);
    const hoverFrameRef = useRef<number | null>(null);
    const pendingHoverRef = useRef<{ zone: HTMLDivElement; x: number; y: number } | null>(null);
    const cancelHover = () => {
      if (hoverFrameRef.current !== null) {
        cancelAnimationFrame(hoverFrameRef.current);
        hoverFrameRef.current = null;
      }
      pendingHoverRef.current = null;
    };
    useEffect(() => cancelHover, []);

    const zoneMouseDown = (e: MouseEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      draggedRef.current = false;
      pointerDraggingRef.current = true;
      cancelHover();
      // ドラッグでリーダー自身の画面を選ばないようにする
      e.preventDefault();
      const start = { x: e.clientX, y: e.clientY };
      let selecting = false;
      let panning = false;
      const move = (event: globalThis.MouseEvent) => {
        if (!selecting && !panning) {
          if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_THRESHOLD_PX) return;
          draggedRef.current = true;
          // 拡大したページは、ドラッグで動かす。動かせるものが無ければ、下の文字を選ぶ
          panning = onPanStart?.(start.x, start.y) ?? false;
          if (!panning) {
            selecting = onSelectStart(start.x, start.y);
            if (!selecting) {
              stop();
              return;
            }
          }
        }
        if (panning) onPanMove?.(event.clientX, event.clientY);
        else onSelectMove(event.clientX, event.clientY);
      };
      const up = (event: globalThis.MouseEvent) => {
        stop();
        if (panning) {
          // ドラッグの終わりのクリックでページをめくらない
          selectedAtRef.current = event.timeStamp;
          onPanEnd?.();
          return;
        }
        if (!selecting) return;
        selectedAtRef.current = event.timeStamp;
        onSelectEnd();
      };
      const stop = () => {
        pointerDraggingRef.current = false;
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
    };

    const zoneClick = (side: "left" | "right", turn: () => void) => (e: MouseEvent<HTMLDivElement>) => {
      if (e.timeStamp - swipedAtRef.current < 500) return;
      if (e.timeStamp - selectedAtRef.current < 500) return;
      if (hasMenu) {
        onCloseMenu();
        return;
      }
      // 拡大した固定ページは、押した側へ見える部分を動かし、端まで来ていればめくる。ドラッグの
      // 終わりでは動かさない
      if (!draggedRef.current && onStepPage?.(side)) return;
      // 注・画像・リンク・マーカーの順 (reader/pageClick.ts。キーボードで選んだリンクの Enter も同じ)。
      // ドラッグの終わりではリンクをたどらない
      const handled = routePageClick(
        e.clientX,
        e.clientY,
        { noteAt, imageAt, linkAt, onOpenNote, onOpenImage, onOpenLink, onClickText },
        draggedRef.current
      );
      if (!handled) turn();
    };
    const applyHover = (zone: HTMLDivElement, x: number, y: number) => {
      let target: HoverTarget | null;
      if (hoverAt) {
        target = hoverAt(x, y);
      } else {
        const overNote = noteAt(x, y) !== null;
        const overImage = !overNote && imageAt(x, y) !== null;
        target = overNote ? "note" : overImage ? "image" : linkAt(x, y) !== null ? "link" : null;
      }
      zone.classList.toggle("over-note", target === "note");
      zone.classList.toggle("over-image", target === "image");
      zone.classList.toggle("over-link", target === "link");
    };
    // 高頻度の mousemove をアニメーションフレーム単位にまとめ、ドラッグ・パン中は当たり判定を省く
    const zoneHover = (e: MouseEvent<HTMLDivElement>) => {
      if (pointerDraggingRef.current || touchPanRef.current !== null) return;
      const zone = e.currentTarget;
      if (hoverFrameRef.current === null) {
        applyHover(zone, e.clientX, e.clientY);
        hoverFrameRef.current = requestAnimationFrame(() => {
          hoverFrameRef.current = null;
          const pending = pendingHoverRef.current;
          pendingHoverRef.current = null;
          if (pending && !pointerDraggingRef.current && touchPanRef.current === null) {
            applyHover(pending.zone, pending.x, pending.y);
          }
        });
      } else {
        pendingHoverRef.current = { zone, x: e.clientX, y: e.clientY };
      }
    };

    return (
      <main
        className={`viewer-container ${writingMode === "vertical" ? "vertical" : "horizontal"}${pannable ? " pannable" : ""}`}
      >
        {isDragging && (
          <div className="drag-overlay">
            <div className="drag-content">
              <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                <line x1="12" y1="11" x2="12" y2="17" />
                <polyline points="9 14 12 11 15 14" />
              </svg>
              <p>{m.viewer.dropToOpen}</p>
            </div>
          </div>
        )}
        {isLoading && (
          <div className="loading-overlay" role="status">
            <div className="loading-spinner" />
            <p>{m.viewer.loading}</p>
          </div>
        )}

        {error && (
          <div className="error-message" role="alert">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <p>{m.viewer.openFailed}</p>
            <p>{errorMessage(error, m)}</p>
            {/* 解析が出したそのままの知らせ。不具合の報告のために残す */}
            {error.detail && <p className="error-detail">{error.detail}</p>}
            {/* 開けなかったときの次の一手。本の無いときのツールバーには「開く」を置いていない */}
            {!hasBook && (
              <button className="open-button" onClick={onOpenFile}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                </svg>
                {m.viewer.openAnother}
              </button>
            )}
          </div>
        )}

        {hasBook && chapterError && (
          <div className="chapter-error" role="alert">
            <div className="chapter-error-text">
              <strong>{m.viewer.chapterFailed}</strong>
              <span>{errorMessage(chapterError, m)}</span>
              {chapterError.detail && <span className="error-detail">{chapterError.detail}</span>}
            </div>
            <button type="button" className="chapter-error-retry" onClick={onRetryChapter}>
              {m.viewer.retry}
            </button>
            <button
              type="button"
              className="chapter-error-close"
              onClick={onDismissChapterError}
              aria-label={m.common.close}
              title={m.common.close}
            >
              ×
            </button>
          </div>
        )}

        {!hasBook && !isLoading && !error && (
          <div className="welcome-screen">
            <div className="welcome-content">
              <img className="welcome-icon" src="/icon.png" alt="" width={96} height={96} />
              <h1>Hayate Reader</h1>
              <p>{m.viewer.tagline}</p>
              <button className="open-button" onClick={onOpenFile}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                </svg>
                {m.viewer.openEpub}
              </button>
              <p className="welcome-hint">{m.viewer.welcomeHint}</p>
              <RecentBooks books={recentBooks} onOpen={onOpenRecent} onForget={onForgetRecent} />
            </div>
          </div>
        )}

        <div
          ref={ref}
          className={`epub-content ${hasBook && !isLoading ? "epub-content-visible" : "epub-content-hidden"}`}
        />

        {/* ページ送りのクリックの領域。iframe の上に重ねる */}
        {/* 向きはページの進む向きで決める。右から左なら左をクリックして進む */}
        {hasBook && !isLoading && (
          <>
            <div
              className={`nav-zone nav-zone-left ${pageDirection === "rtl" ? "nav-next" : "nav-prev"}`}
              onClick={zoneClick("left", pageDirection === "rtl" ? onNext : onPrev)}
              onMouseDown={zoneMouseDown}
              onMouseMove={zoneHover}
              onMouseLeave={cancelHover}
              onPointerDown={zonePointerDown}
              onPointerMove={zonePointerMove}
              onPointerUp={zonePointerUp}
            />
            <div
              className={`nav-zone nav-zone-right ${pageDirection === "rtl" ? "nav-prev" : "nav-next"}`}
              onClick={zoneClick("right", pageDirection === "rtl" ? onPrev : onNext)}
              onMouseDown={zoneMouseDown}
              onMouseMove={zoneHover}
              onMouseLeave={cancelHover}
              onPointerDown={zonePointerDown}
              onPointerMove={zonePointerMove}
              onPointerUp={zonePointerUp}
            />
          </>
        )}
      </main>
    );
  }
);

Viewer.displayName = "Viewer";
