// 本のしおり・メモ・マーカーを Markdown の文書にする。サイドパネルの「書き出す」
// ボタンのため。
//
// どれも本の中で出会う順に、それがある節の下に並べ、記録を吐き出したものではなく、
// 本についてのメモとして読めるようにする。言葉は画面の言語のもの (呼び出し側が渡す) で、
// Rust 側は利用者が選んだ場所に文章を書くだけ。

import type { Bookmark, Highlight } from "./annotations";
import { bookmarkExcerpt, bookmarkNote } from "./bookmarks";
import { highlightNote } from "./highlights";

export interface NotesWords {
  /** 本に題名が無いときの題名 */
  untitled: string;
  /** 目次に名前の無い節 */
  section: (chapter: number) => string;
  /** しおりの前置き。分かればページも */
  bookmark: (page: number) => string;
  /** 箇所の下の行: ページと日付 */
  page: (page: number) => string;
  /** メモを書き出した日時 */
  exportedAt: (date: string) => string;
}

interface Entry {
  chapterIndex: number;
  offset: number;
  label: string;
  lines: string[];
}

/** 本のメモを Markdown で。 */
export function notesMarkdown(
  book: { title: string; author: string },
  bookmarks: Bookmark[],
  highlights: Highlight[],
  words: NotesWords,
  formatDate: (iso: string) => string,
  now: string
): string {
  const entries: Entry[] = [
    ...highlights.map((highlight) => ({
      chapterIndex: highlight.chapterIndex,
      offset: highlight.start,
      label: highlight.label,
      lines: [
        quote(highlight.text),
        ...paragraph(highlightNote(highlight)),
        `<sub>${[highlight.page > 0 ? words.page(highlight.page) : "", formatDate(highlight.createdAt)]
          .filter(Boolean)
          .join(" · ")}</sub>`,
      ],
    })),
    ...bookmarks.map((bookmark) => ({
      chapterIndex: bookmark.chapterIndex,
      offset: bookmark.chapterTextOffset ?? Math.round((bookmark.chapterProgress ?? 0) * 1e6),
      label: bookmark.label,
      lines: [
        `**${words.bookmark(bookmark.page)}**${bookmarkExcerpt(bookmark) ? ` ${escapeInline(bookmarkExcerpt(bookmark))}` : ""}`,
        ...paragraph(bookmarkNote(bookmark)),
        `<sub>${formatDate(bookmark.createdAt)}</sub>`,
      ],
    })),
  ].sort((a, b) => a.chapterIndex - b.chapterIndex || a.offset - b.offset);

  const out: string[] = [`# ${escapeInline(book.title.trim() || words.untitled)}`, ""];
  if (book.author.trim()) out.push(escapeInline(book.author.trim()), "");
  out.push(`<sub>${words.exportedAt(formatDate(now))}</sub>`, "");

  let section: string | null = null;
  for (const entry of entries) {
    const label = entry.label.trim() || words.section(entry.chapterIndex + 1);
    if (label !== section) {
      out.push(`## ${escapeInline(label)}`, "");
      section = label;
    }
    for (const line of entry.lines) out.push(line, "");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

/** 箇所を引用のブロックにする。各行を引用する。 */
function quote(text: string): string {
  return text
    .trim()
    .split("\n")
    .map((line) => `> ${escapeInline(line)}`)
    .join("\n");
}

/** メモを、書いたときの段落のまま。 */
function paragraph(note: string): string[] {
  return note.trim() ? [note.trim().split("\n").map(escapeInline).join("  \n")] : [];
}

/**
 * 本か利用者から来た文字を、文字として読めるようにする。行頭や言葉の前後で Markdown が
 * マークアップと受け取るものはエスケープし、HTML は通さない。
 */
function escapeInline(text: string): string {
  return text
    .replace(/[\\`*_[\]<>|]/g, (c) => `\\${c}`)
    .replace(/^(\s*)([#>+-]|\d+\.)(?=\s)/, "$1\\$2");
}
