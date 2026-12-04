import { describe, expect, it } from "vitest";
import type { Bookmark, Highlight } from "./annotations";
import { notesMarkdown, type NotesWords } from "./notesExport";

const words: NotesWords = {
  untitled: "無題",
  section: (n) => `第 ${n} 章`,
  bookmark: (page) => (page > 0 ? `しおり（${page} ページ）` : "しおり"),
  page: (page) => `${page} ページ`,
  exportedAt: (date) => `${date} に書き出し`,
};
const date = (iso: string) => iso.slice(0, 10);

const highlight = (overrides: Partial<Highlight>): Highlight => ({
  id: "h",
  chapterIndex: 0,
  start: 0,
  end: 5,
  text: "吾輩は猫である。",
  label: "一",
  color: "yellow",
  page: 3,
  progress: 0,
  createdAt: "2026-01-02T00:00:00.000Z",
  ...overrides,
});

const bookmark = (overrides: Partial<Bookmark>): Bookmark => ({
  id: "b",
  chapterIndex: 0,
  pageInChapter: 0,
  label: "一",
  excerpt: "名前はまだ無い。",
  page: 4,
  progress: 0,
  createdAt: "2026-01-03T00:00:00.000Z",
  ...overrides,
});

describe("notesMarkdown", () => {
  it("lists the notes in reading order under their sections", () => {
    const markdown = notesMarkdown(
      { title: "吾輩は猫である", author: "夏目漱石" },
      [bookmark({ chapterTextOffset: 50, note: "ここが好き" })],
      [
        highlight({ id: "late", chapterIndex: 1, label: "二", text: "二章の言葉", start: 0 }),
        highlight({ id: "early", start: 10, note: "一行目\n二行目" }),
      ],
      words,
      date,
      "2026-02-01T00:00:00.000Z"
    );
    expect(markdown).toBe(
      [
        "# 吾輩は猫である",
        "",
        "夏目漱石",
        "",
        "<sub>2026-02-01 に書き出し</sub>",
        "",
        "## 一",
        "",
        "> 吾輩は猫である。",
        "",
        "一行目  \n二行目",
        "",
        "<sub>3 ページ · 2026-01-02</sub>",
        "",
        "**しおり（4 ページ）** 名前はまだ無い。",
        "",
        "ここが好き",
        "",
        "<sub>2026-01-03</sub>",
        "",
        "## 二",
        "",
        "> 二章の言葉",
        "",
        "<sub>3 ページ · 2026-01-02</sub>",
        "",
      ].join("\n")
    );
  });

  it("names what has no name, and keeps markup in the text from being markup", () => {
    const markdown = notesMarkdown(
      { title: "", author: "" },
      [],
      [highlight({ label: "", chapterIndex: 2, text: "# <b>見出し</b> *強調*" })],
      words,
      date,
      "2026-02-01T00:00:00.000Z"
    );
    expect(markdown).toContain("# 無題\n");
    expect(markdown).toContain("## 第 3 章\n");
    expect(markdown).toContain("> \\# \\<b\\>見出し\\</b\\> \\*強調\\*");
    expect(markdown).not.toContain("<b>");
  });
});
