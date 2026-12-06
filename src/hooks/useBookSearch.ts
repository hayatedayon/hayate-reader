// 開いている本の本文を探す。
//
// 検索そのものは Rust 側 (src-tauri/src/search.rs) が本自身のマークアップに対して行い、
// 見つけた一致を見つけ次第チャネルで送る。このフックは問い合わせと、ここまでに
// 返ってきたものを持ち、遅れて届いた答え (古い問い合わせのものや、前の本のもの) を出さずに
// 捨てる。検索を始めると、Rust 側でも前の検索を止める。

import { useCallback, useMemo, useRef, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { searchBook } from "../api";
import { toReaderError, type ReaderError } from "../i18n/errors";
import type { SearchEvent, SearchHit, SearchResults } from "../reader/search";

export type SearchStatus = "idle" | "searching" | "done" | "error";

export interface BookSearch {
  /** 検索を実行するたびに増える識別番号 (同じ語を再検索したときも別の結果として区別する) */
  searchId: number;
  /** 結果の元の問い合わせ */
  query: string;
  status: SearchStatus;
  /** 見つかったもの。探している間は、ここまでに見つかったもの */
  results: SearchResults | null;
  error: ReaderError | null;
}

const IDLE: BookSearch = { searchId: 0, query: "", status: "idle", results: null, error: null };

export function useBookSearch(bookPath: string | null) {
  // 作ったときの本と一緒に持つ。ほかの本を開いても、消すための effect 無しで古い結果を
  // 出さない
  const [state, setState] = useState<{ bookPath: string | null; search: BookSearch }>({
    bookPath: null,
    search: IDLE,
  });
  const seqRef = useRef(0);

  const search = useCallback(
    async (query: string) => {
      const seq = ++seqRef.current;
      const trimmed = query.trim();
      if (!bookPath || !trimmed) {
        setState({ bookPath, search: IDLE });
        return;
      }
      setState({ bookPath, search: { searchId: seq, query: trimmed, status: "searching", results: null, error: null } });
      let hits: SearchHit[] = [];
      const onEvent = new Channel<SearchEvent>();
      onEvent.onmessage = (event) => {
        if (seq !== seqRef.current) return;
        if (event.kind === "hits") {
          hits = hits.concat(event.hits);
          const results = { hits, truncated: false };
          setState({ bookPath, search: { searchId: seq, query: trimmed, status: "searching", results, error: null } });
        } else {
          const results = { hits, truncated: event.truncated };
          setState({ bookPath, search: { searchId: seq, query: trimmed, status: "done", results, error: null } });
        }
      };
      try {
        await searchBook(bookPath, trimmed, onEvent);
      } catch (err) {
        if (seq !== seqRef.current) return;
        console.error("Failed to search the book:", err);
        setState({
          bookPath,
          search: { searchId: seq, query: trimmed, status: "error", results: null, error: toReaderError(err) },
        });
      }
    },
    [bookPath]
  );

  const current = state.bookPath === bookPath ? state.search : IDLE;
  // 検索状態が変わらないページ送りでも Sidebar の memo が効くよう参照を保つ
  return useMemo(() => ({ ...current, search }), [current, search]);
}
