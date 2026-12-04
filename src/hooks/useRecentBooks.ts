// 最近読んだ本。最初の画面のため。
//
// 読書位置と同じ共有ファイル (src-tauri/src/reading_state.rs) から来るので、別に
// 足並みをそろえる一覧は無い。本がここに出るのは読んだからで、上に来るのも同じ理由。一覧は
// 本を開いていない間だけ取る。画面に出るのはそのときだけなので。
//
// この端末の記録をすぐに出し、それからほかの端末の記録 (同期のフォルダ。遅いディスクに
// あることもある) に合わせ、変わったら取り直す。最初の画面を、同期のフォルダを読み終える
// まで待たせない。

import { useCallback, useEffect, useState } from "react";
import { forgetRecentBook, listRecentBooks, pullRecentBooks, type RecentBook } from "../api";
import { stampAfter } from "../reader/timestamps";

export function useRecentBooks(enabled: boolean) {
  const [books, setBooks] = useState<RecentBook[]>([]);

  /** 本を一覧から外す。ファイルを移したものなど。 */
  const forget = useCallback(async (path: string) => {
    // 本を最後に読んだ後。時計の進んだ端末で読んだものでも
    const lastReadAt = books.find((book) => book.path === path)?.lastReadAt;
    const forgottenAt = stampAfter(new Date().toISOString(), lastReadAt);
    setBooks((previous) => previous.filter((book) => book.path !== path));
    try {
      await forgetRecentBook(path, forgottenAt);
    } catch (err) {
      console.error("Failed to forget a book:", err);
    }
  }, [books]);

  // 最初の画面が出るたびに取る。本を閉じると、その本をいちばん上にして戻ってくる
  useEffect(() => {
    if (!enabled) {
      return;
    }
    let cancelled = false;
    const list = () =>
      listRecentBooks()
        .then((list) => {
          if (!cancelled) setBooks(list);
        })
        .catch((err) => {
          // 読めない一覧のために、最初の画面にエラーを出すほどのことはない
          console.error("Failed to list the books read recently:", err);
          if (!cancelled) setBooks([]);
        });
    void list()
      .then(() => (cancelled ? false : pullRecentBooks()))
      .then((changed) => {
        if (changed && !cancelled) return list();
      })
      .catch((err) => {
        console.error("Failed to sync the books read recently:", err);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return { books, forget };
}
