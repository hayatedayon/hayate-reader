// 本の著者の、表示用の一覧。
//
// 本が名前を挙げる人は 1 人とは限らない (EPUB の複数の `dc:creator`、青空文庫の翻訳作品の原著者と
// 翻訳者)。Rust 側は、識別子や読書の記録が使う「最初の 1 人」(`author`) とは別に、表示のための
// 一覧 (`authors`) を渡す。ここはその一覧を 1 本の文字列にする。画面の著者の欄はどこも、ここを通す。
//
// 並べ方は Hayate Library に合わせる (書かれた順に ", " で区切る。長いときの省略は、欄の側の
// `text-overflow: ellipsis` と、全員を出す `title`)。Library と違うのは、役割が分かっている人
// (EPUB の `opf:role`・`refines` の `role`) のうち、著者でない役割には、その役割を添えること
// (訳者なら「神西清（訳）」)。青空文庫の翻訳者は、名前に「訳」を含めて書かれているので添えない。

import type { Creator } from "../types/epub";

/** 役割を添える言葉 (i18n の `book`)。`creatorRoles` に無い役割・著者 (`aut`) は添えない */
export interface RoleWords {
  creatorRoles: Partial<Record<string, string>>;
  withRole: (name: string, role: string) => string;
}

/**
 * 表示する著者。一覧が空 (本が書いていない・古い形) なら `fallback` (最初の 1 人 `author`)。
 */
export function authorsText(authors: Creator[] | undefined, fallback: string, words: RoleWords): string {
  const names = (authors ?? [])
    .filter((creator) => creator.name.trim() !== "")
    .map((creator) => {
      const label = creator.role ? words.creatorRoles[creator.role] : undefined;
      // 名前がすでにその言葉で終わっているとき (青空文庫の「神西清訳」) は重ねない
      return label && !creator.name.endsWith(label) ? words.withRole(creator.name, label) : creator.name;
    });
  return names.length > 0 ? names.join(", ") : fallback;
}
