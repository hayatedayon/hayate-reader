// 本ごとにどこまで読んだかを覚える。
//
// 記録は Hayate Library と共有するファイルにあるので、書くのは Rust 側の仕事
// (本を開くときに読む `open_book_records` と、書く `save_reading_state`。src/api.ts)。このフックは
// いつ書くかを決める。ページ送りは
// 1 回ずつ書かずに少しの間まとめる。矢印キーを押しっぱなしにする人がいると、そのままでは 1
// 秒に何十回もファイルを書くことになる。
//
// 開いている本の記録は ref に持ち、いつもまるごと送るので、Rust 側は合わせる必要がない。
// しおり・メモ・マーカーは含まない。それらは専用のファイルに持つ (./useAnnotations.ts)。

import { useCallback, useEffect, useRef } from "react";
import { useSaveFeedback } from "./useSaveFeedback";
import type { ReaderError } from "../i18n/errors";
import { saveReadingState } from "../api";
import {
  SAVE_DELAY_MS,
  createEntry,
  isWorthSaving,
  withPosition,
  type BookReadingState,
  type OpenedBook,
  type ReadingPosition,
} from "../reader/readingState";

const ignoreFailure = () => {};

export function useReadingState(onSaveFailed: (error: ReaderError) => void = ignoreFailure) {
  const { failed, saved } = useSaveFeedback(onSaveFailed);
  /** 開いている本の記録。ディスクにあるべき形で */
  const entryRef = useRef<BookReadingState | null>(null);
  /** 最後に Rust 側に渡した記録。同じものを 2 回書かないため */
  const writtenRef = useRef<BookReadingState | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Rust 側に渡して、まだ終わっていない書き込み。ウィンドウを閉じる前に、終わるのを待つ */
  const pendingRef = useRef(new Set<Promise<void>>());

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const entry = entryRef.current;
    if (!entry || entry === writtenRef.current) return;
    writtenRef.current = entry;
    const write = saveReadingState(entry).then(saved).catch((err) => {
      if (writtenRef.current === entry) writtenRef.current = null;
      // 位置を覚えられなくても、読むのを邪魔してはならない
      console.error("Failed to save the reading position:", err);
      failed(err);
    });
    pendingRef.current.add(write);
    void write.finally(() => pendingRef.current.delete(write));
  }, [failed, saved]);

  /**
   * 貯めている位置を書き出し、書き込みが終わるのを待つ。ウィンドウを閉じる前に呼ぶ
   * (src/hooks/useCloseFlush.ts)。`flush` は IPC を送るだけで待たないので、そのまま閉じると
   * プロセスの終了に間に合わない。失敗しても、待つ側は失敗を受け取らない (`flush` が記録する)
   */
  const settle = useCallback(async () => {
    flush();
    await Promise.all(pendingRef.current);
  }, [flush]);

  const scheduleFlush = useCallback(() => {
    if (timerRef.current !== null) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      flush();
    }, SAVE_DELAY_MS);
  }, [flush]);

  /**
   * 本を追い始める。`saved` はその本の前回の記録 (src/api.ts の openBookRecords が読んだもの)。
   * 前の本は先に書き出すので、本を替えても位置を失わない。
   */
  const openBook = useCallback(
    (book: OpenedBook, saved: BookReadingState | null) => {
      flush();
      const entry = createEntry(book, saved);
      entryRef.current = entry;
      writtenRef.current = entry;
    },
    [flush]
  );

  const updatePosition = useCallback(
    (position: ReadingPosition) => {
      const entry = entryRef.current;
      if (!entry) return;
      const next = withPosition(entry, position, new Date().toISOString());
      if (!isWorthSaving(entry, next)) return;
      entryRef.current = next;
      scheduleFlush();
    },
    [scheduleFlush]
  );

  /** 追うのをやめ、まだ書いていないものを書き出す。 */
  const closeBook = useCallback(() => {
    flush();
    entryRef.current = null;
    writtenRef.current = null;
  }, [flush]);

  // ウィンドウを閉じるのが位置を記録する最後の機会。消えていく webview では pagehide が起き、
  // アンマウントの effect は動かないことがある
  useEffect(() => {
    const onHide = () => flush();
    const onVisibility = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("blur", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("blur", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, [flush]);

  return { openBook, updatePosition, closeBook, settle };
}
