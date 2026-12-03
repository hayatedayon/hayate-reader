// 開いている本のマーカーと、マーカーを引くための本文の選択。
//
// マーカーの一覧が何か (その順番、ある文字の上にどれがあるか、編集が何を意味するか) は
// ../reader/highlights.ts が、DOM の作業 (ドラッグを選択に変えること、描くこと) は
// ../reader/selection.ts が決める。このフックは開いている本の一覧を持ち、画面のビューの上に
// 描き、変更をすべて印のファイル (useAnnotations) に渡す。

import { useCallback, useRef, useState } from "react";
import type { SpineItem, TocItem } from "../types/epub";
import type { HighlightColor } from "../reader/annotations";
import { tocLabelFor } from "../reader/bookmarks";
import { chapterFraction } from "../reader/chapterPosition";
import {
  MAX_HIGHLIGHTS,
  addHighlight,
  highlightAt,
  highlightsIn,
  inReadingOrder,
  newHighlightId,
  removeHighlight,
  setHighlightColor,
  setHighlightNote,
  type Highlight,
} from "../reader/highlights";
import { pageOfAnchor } from "../reader/pagination";
import { computeBookPosition } from "../reader/progress";
import { computeProgress } from "../reader/readingState";
import {
  caretAt,
  clearSelection,
  copySelection,
  paintHighlights,
  selectBetween,
  selectedText,
  textOffsetAtPoint,
  type Caret,
} from "../reader/selection";
import { readableTextBetween } from "../reader/textPosition";
import type { BookmarkContext } from "./useBookmarks";

/** マーカーを読み取る元。しおりの文脈と、ページに選べる文字があるか */
export interface HighlightContext extends BookmarkContext {
  /** リフローの章が画面にあって組み終えている。本文を選べる */
  selectable: boolean;
}

/** ページで選んだ文字と、画面のどこにあるか */
export interface PageSelection {
  text: string;
  rect: DOMRect;
}

export function useHighlights(
  ctxRef: React.RefObject<HighlightContext>,
  /** 一覧を印のファイルに記録する */
  save: (highlights: Highlight[]) => void,
  /** 一覧がいっぱいで、何も足さなかった */
  onFull: () => void
) {
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const listRef = useRef<Highlight[]>([]);
  /** ページの上のドラッグが始まった場所 */
  const anchorRef = useRef<Caret | null>(null);

  /** 章のマーカーを、そのビューの枠の上に描く。 */
  const paint = useCallback((chapterIndex: number, iframes: HTMLIFrameElement[]) => {
    paintHighlights(iframes, highlightsIn(listRef.current, chapterIndex));
  }, []);

  const show = useCallback(
    (next: Highlight[]) => {
      listRef.current = next;
      setHighlights(next);
      const { position, iframes } = ctxRef.current;
      paint(position.chapterIndex, iframes);
    },
    [ctxRef, paint]
  );

  const apply = useCallback(
    (next: Highlight[]) => {
      if (next === listRef.current) return;
      show(next);
      save(next);
    },
    [show, save]
  );

  /** 開いたばかりの本に保存したマーカーから始める。 */
  const restore = useCallback((saved: Highlight[]) => {
    listRef.current = inReadingOrder(saved);
    setHighlights(listRef.current);
  }, []);

  const clear = useCallback(() => {
    anchorRef.current = null;
    listRef.current = [];
    setHighlights([]);
  }, []);

  // ---- マウスで選ぶ ----

  /** この点からドラッグが始まる。そこに選べる文字が無ければ false。 */
  const beginSelection = useCallback(
    (clientX: number, clientY: number): boolean => {
      const { selectable, iframes } = ctxRef.current;
      if (!selectable) return false;
      const caret = caretAt(iframes, clientX, clientY);
      anchorRef.current = caret;
      clearSelection(iframes);
      return caret !== null;
    },
    [ctxRef]
  );

  const extendSelection = useCallback(
    (clientX: number, clientY: number) => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const { iframes } = ctxRef.current;
      const caret = caretAt(iframes, clientX, clientY);
      if (caret) selectBetween(iframes, anchor, caret);
    },
    [ctxRef]
  );

  /** 今ページで選んでいるもの (あれば)。 */
  const selection = useCallback((): PageSelection | null => {
    const { iframes } = ctxRef.current;
    const selected = selectedText(iframes);
    const doc = selected ? iframes[selected.pane]?.contentDocument : null;
    if (!selected || !doc) return null;
    const text = readableTextBetween(doc, selected.start, selected.end).trim();
    return text ? { text, rect: selected.rect } : null;
  }, [ctxRef]);

  /** ドラッグが終わった。選んだもの (あれば)。 */
  const endSelection = useCallback((): PageSelection | null => {
    anchorRef.current = null;
    return selection();
  }, [selection]);

  const dropSelection = useCallback(() => {
    anchorRef.current = null;
    clearSelection(ctxRef.current.iframes);
  }, [ctxRef]);

  const copySelected = useCallback(async (): Promise<boolean> => {
    const selected = selection();
    return selected ? copySelection(ctxRef.current.iframes, selected.text) : false;
  }, [ctxRef, selection]);

  /** ページで選んでいるものに `color` のマーカーを引く。 */
  const highlightSelection = useCallback(
    (color: HighlightColor) => {
      const { book, position, iframes, pageCounts } = ctxRef.current;
      const selected = selectedText(iframes);
      const doc = selected ? iframes[selected.pane]?.contentDocument : null;
      if (!book.bookInfo || !selected || !doc) return;
      const { chapterIndex, page, totalPages } = position;
      const pageOnScreen = page + selected.pane;
      const at = computeBookPosition(pageCounts, book.bookInfo.total_chapters, chapterIndex, pageOnScreen);
      const created: Highlight = {
        id: newHighlightId(),
        chapterIndex,
        start: selected.start,
        end: selected.end,
        chapterProgress: chapterFraction(pageOnScreen, totalPages),
        text: readableTextBetween(doc, selected.start, selected.end),
        label: labelOf(book.toc, book.bookInfo.spine, chapterIndex, pageOnScreen, iframes[0], book.writingMode),
        color,
        page: at.currentPage + 1,
        progress: computeProgress(at.currentPage, at.totalPages),
        createdAt: new Date().toISOString(),
      };
      const next = addHighlight(listRef.current, created);
      if (next === listRef.current && listRef.current.length >= MAX_HIGHLIGHTS) {
        onFull();
        return;
      }
      clearSelection(iframes);
      apply(next);
    },
    [ctxRef, apply, onFull]
  );

  /** ページの点の下にあるマーカー (あれば)。 */
  const highlightAtPoint = useCallback(
    (clientX: number, clientY: number): Highlight | undefined => {
      const { selectable, position, iframes } = ctxRef.current;
      if (!selectable || listRef.current.length === 0) return undefined;
      const offset = textOffsetAtPoint(iframes, clientX, clientY);
      return offset === null ? undefined : highlightAt(listRef.current, position.chapterIndex, offset);
    },
    [ctxRef]
  );

  const remove = useCallback((id: string) => apply(removeHighlight(listRef.current, id)), [apply]);
  const setNote = useCallback(
    (id: string, note: string) => apply(setHighlightNote(listRef.current, id, note)),
    [apply]
  );
  const setColor = useCallback(
    (id: string, color: HighlightColor) => apply(setHighlightColor(listRef.current, id, color)),
    [apply]
  );

  return {
    highlights,
    restore,
    clear,
    paint,
    beginSelection,
    extendSelection,
    endSelection,
    dropSelection,
    copySelected,
    highlightSelection,
    highlightAtPoint,
    remove,
    setNote,
    setColor,
  };
}

/** ページがある節。そこで付けたしおりの呼び名と同じ。 */
function labelOf(
  toc: TocItem[],
  spine: SpineItem[],
  chapterIndex: number,
  page: number,
  iframe: HTMLIFrameElement | undefined,
  writingMode: BookmarkContext["book"]["writingMode"]
): string {
  return tocLabelFor(toc, spine, chapterIndex, {
    page,
    anchorPage: (fragment) => pageOfAnchor(iframe, fragment, writingMode),
  });
}
