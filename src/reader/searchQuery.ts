// 選んだ文字を、本文の検索の言葉に整える。
//
// 選んだ文字 (`useHighlights` の `selection`) は、ルビの読み (rt・rp) を含まない読める文字だけで
// できている。コピーも検索の数え方 (search.ts・src-tauri/src/search.rs) も同じ読み方なので、
// ここでルビを除くことはしない。整えるのは空白と長さだけ。

/**
 * 検索の言葉にする選択の最大の長さ (文字数)。これを超える選択は、切らずに検索の言葉にしない。
 * 切ると、選んだ文のうち前の半分だけで探すことになり、選んだ範囲とは違う言葉の結果が出るため。
 * 長い選択は、そもそも別の場所にもう 1 度出てくることがほとんど無い。Rust 側が受け付ける
 * 200 字 (search.rs の MAX_QUERY_CHARS) の半分にして、サイドバーの検索欄にも収める
 */
export const MAX_SELECTION_QUERY_CHARS = 100;

/**
 * 選んだ文字から検索の言葉を作る。前後の空白と改行を除き、途中の改行 (前後の空白ごと) は空白
 * 1 つにする。検索欄は 1 行なので、改行はそのままは入れられない。空になるときと
 * `MAX_SELECTION_QUERY_CHARS` を超えるときは null。
 */
export function queryFromSelection(text: string): string | null {
  const query = text.trim().replace(/[ \t\u3000]*[\r\n\u2028\u2029]+[ \t\u3000]*/g, " ");
  if (!query) return null;
  return Array.from(query).length <= MAX_SELECTION_QUERY_CHARS ? query : null;
}
