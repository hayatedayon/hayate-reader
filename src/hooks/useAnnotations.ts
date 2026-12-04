// 開いている本のしおり・メモ・マーカーをディスクに持つ。
//
// Hayate Library と共有する専用のファイルにある (src-tauri/src/annotations.rs)。読書位置と
// 違い、変えたらすぐに書く (どれも利用者が意図してしたこと)。書き込みは行列に並べるので、
// 続けて 2 回変えても順番が入れ替わって古い方がディスクに残ることはない。
//
// 失敗した書き込みは知らせる (いっぱいのファイル、無くなったディスク)。付けたばかりの印が
// 何も言わずに消えてはならない。

import { useCallback, useRef, useState } from "react";
import { saveAnnotations } from "../api";
import {
  createAnnotations,
  withBookmarks,
  withHighlights,
  type AnnotatedBook,
  type BookAnnotations,
  type Bookmark,
  type Highlight,
} from "../reader/annotations";
import { useSaveFeedback } from "./useSaveFeedback";
import { type ReaderError } from "../i18n/errors";

export function useAnnotations(onSaveFailed: (error: ReaderError) => void) {
  const { failed, saved } = useSaveFeedback(onSaveFailed);
  const [unsaved, setUnsaved] = useState(false);
  const generationRef = useRef(0);
  /** 開いている本の記録。ディスクにあるべき形で */
  const recordRef = useRef<BookAnnotations | null>(null);
  /** 1 つずつ順に行う書き込み */
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const write = useCallback((record: BookAnnotations) => {
    const generation = generationRef.current;
    queueRef.current = queueRef.current.then(async () => {
      try {
        await saveAnnotations(record);
        saved();
        if (recordRef.current === record) setUnsaved(false);
      } catch (err) {
        console.error("Failed to save bookmarks and highlights:", err);
        if (generationRef.current === generation && recordRef.current) setUnsaved(true);
        failed(err);
      }
    });
  }, [failed, saved]);

  /**
   * 本を追い始め、その本の記録を答える。`saved` は前に付けた印 (src/api.ts の
   * openBookRecords が読んだもの)。
   */
  const open = useCallback((book: AnnotatedBook, saved: BookAnnotations | null): BookAnnotations => {
    generationRef.current++;
    setUnsaved(false);
    const record = createAnnotations(book, saved);
    recordRef.current = record;
    // 前にあった場所で見つけた本は、今の場所で記録する
    if (saved && saved.path !== book.path) write(record);
    return record;
  }, [write]);

  const saveBookmarks = useCallback(
    (bookmarks: Bookmark[]) => {
      const record = recordRef.current;
      if (!record) return;
      recordRef.current = withBookmarks(record, bookmarks, new Date().toISOString());
      write(recordRef.current);
    },
    [write]
  );

  const saveHighlights = useCallback(
    (highlights: Highlight[]) => {
      const record = recordRef.current;
      if (!record) return;
      recordRef.current = withHighlights(record, highlights, new Date().toISOString());
      write(recordRef.current);
    },
    [write]
  );

  const close = useCallback(() => {
    generationRef.current++;
    recordRef.current = null;
    setUnsaved(false);
  }, []);

  /** 渡した書き込みが、すべて終わるまで待つ。ウィンドウを閉じる前に呼ぶ (./useCloseFlush.ts)。失敗は `write` が知らせる */
  const settle = useCallback(() => queueRef.current, []);

  const retry = useCallback(() => {
    if (recordRef.current) write(recordRef.current);
  }, [write]);

  return { open, saveBookmarks, saveHighlights, close, settle, unsaved, retry };
}
