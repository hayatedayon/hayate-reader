// 開いている本のしおり。描画の仕組みが持つ形で。
//
// しおりの一覧が何か (その順番、印の呼び名、2 つの印が同じかどうか) は
// ../reader/bookmarks.ts が決める。このフックは開いている本の一覧を持ち、新しい印が
// 記録すべきことを画面のページから読み、変更をすべて印のファイル (useAnnotations) に渡す。

import { useCallback, useRef, useState } from "react";
import type { SpineItem, TocItem } from "../types/epub";
import type { BookState } from "../reader/types";
import {
  addBookmark,
  inReadingOrder,
  refreshBookmarkLabels,
  removeBookmark as withoutBookmark,
  setBookmarkNote,
  toggleBookmark as withToggledBookmark,
  tocLabelFor,
  type Bookmark,
  type BookmarkPosition,
  type NewBookmark,
  type PagesOnScreen,
} from "../reader/bookmarks";
import type { PageInsets } from "../reader/chapterHtml";
import { chapterFraction } from "../reader/chapterPosition";
import type { TextRange } from "../reader/textPosition";
import { pageExcerpt } from "../reader/excerpt";
import { pageOfAnchor } from "../reader/pagination";
import { computeBookPosition } from "../reader/progress";
import { computeProgress } from "../reader/readingState";

/**
 * 新しい印を読み取る元。useEpub がこの ref を新しく保つ。ChapterLoaderContext の説明を参照。
 */
export interface BookmarkContext {
  book: BookState;
  /** 利用者がいる場所。章、その中のページ、ページの数、画面の本文 */
  position: {
    chapterIndex: number;
    page: number;
    totalPages: number;
    textRange?: TextRange | null;
    textAnchor?: number | null;
    fixedPageIndex?: number;
    spineItems?: number;
  };
  /** 画面のビューの iframe。枠の順 */
  iframes: HTMLIFrameElement[];
  /** ここまでの本全体のページ数。印が出すページ番号のため */
  pageCounts: (number | undefined)[];
  /** 画面のページを組んだときの余白。書き出しの言葉を探すため */
  insets: PageInsets;
}

export function useBookmarks(
  ctxRef: React.RefObject<BookmarkContext>,
  /** 一覧を印のファイルに記録する */
  save: (bookmarks: Bookmark[]) => void,
  /** 一覧がいっぱいで、印を足さなかった */
  onFull: () => void
) {
  /** 開いている本のしおり (読む順) と、コールバックのための写し */
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const bookmarksRef = useRef<Bookmark[]>([]);

  const show = useCallback((next: Bookmark[]) => {
    bookmarksRef.current = next;
    setBookmarks(next);
  }, []);

  /** 変わったしおりの一覧を、画面と共有ファイルに記録する。 */
  const apply = useCallback(
    (next: Bookmark[]) => {
      show(next);
      save(next);
    },
    [show, save]
  );

  /**
   * 開いたばかりの本に保存した印から始める。このビルドが読む目次から名前を付け直し、
   * 古いビルドが付けた印も、新しいビルドが付ける名前で呼ぶ。
   */
  const restore = useCallback(
    (saved: Bookmark[], toc: TocItem[], spine: SpineItem[]) => {
      show(refreshBookmarkLabels(inReadingOrder(saved), toc, spine));
    },
    [show]
  );

  const clear = useCallback(() => show([]), [show]);

  /**
   * 章を組み終えたら、その章の印に名前を付け直す。印が章の中のどの節にあるかは、
   * 見出しがどのページに来たかで決まる (tocLabelFor を参照)。
   */
  const relabelIn = useCallback(
    (chapterIndex: number, iframe: HTMLIFrameElement | undefined) => {
      const { book } = ctxRef.current;
      if (!book.bookInfo || bookmarksRef.current.length === 0) return;
      const next = refreshBookmarkLabels(bookmarksRef.current, book.toc, book.bookInfo.spine, {
        chapterIndex,
        anchorPage: (fragment) => pageOfAnchor(iframe, fragment, book.writingMode),
      });
      if (next !== bookmarksRef.current) apply(next);
    },
    [ctxRef, apply]
  );

  /**
   * 読んでいるページに付ける印が記録すること。場所、呼び名、ページの言葉。本を
   * 開いていなければ null。
   */
  const here = useCallback((): {
    position: BookmarkPosition;
    created: NewBookmark;
    layout: PagesOnScreen;
  } | null => {
    const { book, position, iframes, pageCounts, insets } = ctxRef.current;
    if (!book.bookInfo) return null;
    const { fixedPageIndex, page, totalPages, textRange } = position;
    const chapterIndex = fixedPageIndex ?? position.chapterIndex;
    const iframe = fixedPageIndex === undefined ? iframes[0] :
      iframes.find((frame) => frame.dataset.chapterHref === book.bookInfo?.spine[chapterIndex]?.href);
    // 今スライダーが出しているページ番号と割合。同じ節にある 2 つの印を一覧で
    // 見分けられるように
    const at = computeBookPosition(pageCounts, book.bookInfo.total_chapters, chapterIndex, page);
    return {
      position: {
        chapterIndex,
        pageInChapter: page,
        chapterProgress: chapterFraction(page, totalPages),
        // ページの始まりの文字で、どのレイアウトでもそのページを見つけ直せる
        ...(textRange ? { chapterTextOffset: textRange.start } : {}),
      },
      created: {
        id: `bm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        // 本の目次が名前を付けていれば、ページのある節
        label: tocLabelFor(book.toc, book.bookInfo.spine, chapterIndex, {
          page,
          anchorPage: (fragment) => pageOfAnchor(iframe, fragment, book.writingMode),
        }),
        // 同じ番号の節にある印は、印を付けたページの言葉で見分ける。
        excerpt: pageExcerpt(iframe, book.writingMode, insets),
        page: at.currentPage + 1,
        progress: computeProgress(at.currentPage, at.totalPages),
        createdAt: new Date().toISOString(),
      },
      layout: {
        totalPages,
        paneCount: iframes.length || 1,
        textRange,
        fixedSpread: fixedPageIndex !== undefined
          ? { start: position.chapterIndex, count: position.spineItems ?? 1 }
          : undefined,
      },
    };
  }, [ctxRef]);

  /** 読んでいるページに印を付ける。すでにあれば外す。 */
  const toggle = useCallback(() => {
    const mark = here();
    if (!mark) return;
    const next = withToggledBookmark(bookmarksRef.current, mark.position, mark.created, mark.layout);
    if (next === bookmarksRef.current) onFull();
    else apply(next);
  }, [here, apply, onFull]);

  /**
   * 印 `id` のメモを書く。id が無ければ、このメモで読んでいるページに印を付ける。新しい印に
   * 空のメモなら印は付けない。空のメモを閉じるのは、しおりを頼んでいるのではないので。
   */
  const saveNote = useCallback(
    (note: string, id?: string) => {
      if (id) {
        const next = setBookmarkNote(bookmarksRef.current, id, note);
        if (next !== bookmarksRef.current) apply(next);
        return;
      }
      if (!note.trim()) return;
      const mark = here();
      if (!mark) return;
      const next = addBookmark(bookmarksRef.current, mark.position, { ...mark.created, note });
      if (next === bookmarksRef.current) onFull();
      else apply(next);
    },
    [here, apply, onFull]
  );

  const remove = useCallback(
    (id: string) => apply(withoutBookmark(bookmarksRef.current, id)),
    [apply]
  );

  return { bookmarks, restore, clear, relabelIn, toggle, saveNote, remove };
}
