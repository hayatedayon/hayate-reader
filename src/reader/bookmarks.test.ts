import { describe, expect, it } from "vitest";
import {
  MAX_BOOKMARKS,
  MAX_NOTE_LENGTH,
  addBookmark,
  bookmarkDetails,
  bookmarkNote,
  normalizeNote,
  setBookmarkNote,
  bookmarkHeading,
  findBookmark,
  inReadingOrder,
  isBookmarked,
  removeBookmark,
  toggleBookmark,
  currentTocItemId,
  isWeakLabel,
  refreshBookmarkLabels,
  tocLabelFor,
  type Bookmark,
} from "./bookmarks";
import type { SpineItem, TocItem } from "../types/epub";

const mark = (
  chapterIndex: number,
  pageInChapter: number,
  id = `${chapterIndex}-${pageInChapter}`,
  extra: Partial<Bookmark> = {}
): Bookmark => ({
  id,
  chapterIndex,
  pageInChapter,
  label: "",
  excerpt: "",
  page: 0,
  progress: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...extra,
});

const created = {
  id: "new",
  label: "第一章",
  excerpt: "",
  page: 12,
  progress: 0.25,
  createdAt: "2026-02-01T00:00:00.000Z",
};

describe("findBookmark / isBookmarked", () => {
  it("finds a fixed-page bookmark only while its page is in the spread", () => {
    const bookmark = mark(3, 0);
    const position = { chapterIndex: 2, pageInChapter: 0 };
    const layout = { totalPages: 1, paneCount: 1, fixedSpread: { start: 2, count: 2 } };
    expect(findBookmark([bookmark], position, layout)).toBe(bookmark);
    expect(findBookmark([bookmark], position, { ...layout, fixedSpread: { start: 1, count: 2 } })).toBeUndefined();
  });

  const bookmarks = [mark(1, 0), mark(3, 4)];

  it("matches a position exactly", () => {
    expect(isBookmarked(bookmarks, { chapterIndex: 3, pageInChapter: 4 })).toBe(true);
    expect(findBookmark(bookmarks, { chapterIndex: 3, pageInChapter: 4 })?.id).toBe("3-4");
  });

  it("does not match a different page of the same chapter", () => {
    expect(isBookmarked(bookmarks, { chapterIndex: 3, pageInChapter: 5 })).toBe(false);
  });
  it("finds a mark by its place in the chapter once the layout has changed", () => {
    // 10 ページ中 4 ページ目で付け、その後フォントでページが 2 倍になった
    const moved = [{ ...mark(3, 4), chapterProgress: 0.4 }];
    const layout = { totalPages: 20, paneCount: 1 };
    expect(isBookmarked(moved, { chapterIndex: 3, pageInChapter: 8 }, layout)).toBe(true);
    expect(isBookmarked(moved, { chapterIndex: 3, pageInChapter: 4 }, layout)).toBe(false);
    // 見開きでは、画面の 2 ページのどちらでもよい
    expect(isBookmarked(moved, { chapterIndex: 3, pageInChapter: 7 }, { totalPages: 20, paneCount: 2 })).toBe(true);
  });

  it("finds a mark by the character its page started with, wherever that is now", () => {
    const marked = [{ ...mark(3, 4), chapterProgress: 0.4, chapterTextOffset: 500 }];
    const on = { totalPages: 20, paneCount: 1, textRange: { start: 480, end: 620 } };
    const off = { totalPages: 20, paneCount: 1, textRange: { start: 621, end: 760 } };
    // 割合なら 8 ページ目だが、本文はそう言わない
    expect(isBookmarked(marked, { chapterIndex: 3, pageInChapter: 2 }, on)).toBe(true);
    expect(isBookmarked(marked, { chapterIndex: 3, pageInChapter: 8 }, off)).toBe(false);
  });

  it("matches an older mark without a fraction by its page", () => {
    expect(isBookmarked(bookmarks, { chapterIndex: 3, pageInChapter: 4 }, { totalPages: 20, paneCount: 1 })).toBe(true);
  });
});

describe("toggleBookmark", () => {
  it("adds a mark for a position that has none", () => {
    const next = toggleBookmark([], { chapterIndex: 2, pageInChapter: 1 }, created);
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({
      id: "new",
      chapterIndex: 2,
      pageInChapter: 1,
      label: "第一章",
      page: 12,
      progress: 0.25,
    });
  });

  it("takes away the mark that is already there", () => {
    const before = [mark(2, 1)];
    expect(toggleBookmark(before, { chapterIndex: 2, pageInChapter: 1 }, created)).toEqual([]);
  });

  it("keeps the list in reading order", () => {
    const before = [mark(5, 0), mark(1, 2)];
    const next = toggleBookmark(before, { chapterIndex: 3, pageInChapter: 0 }, created);
    expect(next.map((b) => b.chapterIndex)).toEqual([1, 3, 5]);
  });

  it("leaves a full list as it is rather than dropping a mark", () => {
    const full: Bookmark[] = Array.from({ length: MAX_BOOKMARKS }, (_, i) => mark(i + 1, 0, `m${i}`));
    const next = toggleBookmark(full, { chapterIndex: 0, pageInChapter: 0 }, created);

    // 同じ配列: 呼び出し側は、一覧がいっぱいだと利用者に伝える
    expect(next).toBe(full);
  });

  it("does not change the list it was given", () => {
    const before = [mark(1, 0)];
    toggleBookmark(before, { chapterIndex: 2, pageInChapter: 0 }, created);
    expect(before).toHaveLength(1);
  });
});

describe("removeBookmark", () => {
  it("removes by id", () => {
    expect(removeBookmark([mark(1, 0, "a"), mark(2, 0, "b")], "a").map((b) => b.id)).toEqual(["b"]);
  });
});

describe("inReadingOrder", () => {
  it("sorts by chapter and then by page", () => {
    const sorted = inReadingOrder([mark(2, 5), mark(2, 1), mark(1, 9)]);
    expect(sorted.map((b) => [b.chapterIndex, b.pageInChapter])).toEqual([
      [1, 9],
      [2, 1],
      [2, 5],
    ]);
  });

  it("orders marks in a chapter by their fraction when both have one", () => {
    // 2 つのレイアウトのページ番号: 30 ページ中 6 ページ目は、10 ページ中 4 ページ目より前
    const early = { ...mark(2, 6), id: "early", chapterProgress: 0.2 };
    const late = { ...mark(2, 4), id: "late", chapterProgress: 0.4 };
    expect(inReadingOrder([late, early]).map((b) => b.id)).toEqual(["early", "late"]);
  });

  it("orders marks in a chapter by the character they start at when both know it", () => {
    const early = { ...mark(2, 6), id: "early", chapterProgress: 0.5, chapterTextOffset: 100 };
    const late = { ...mark(2, 4), id: "late", chapterProgress: 0.4, chapterTextOffset: 300 };
    expect(inReadingOrder([late, early]).map((b) => b.id)).toEqual(["early", "late"]);
  });
});

describe("tocLabelFor", () => {
  // 3 つ目は、目次が別のディレクトリ基準で書いている綴り (../Text/002.xhtml)
  const spine: SpineItem[] = [
    "text/000.xhtml",
    "text/001.xhtml",
    "Text/002.xhtml",
    "text/003.xhtml",
  ].map((href, i) => ({ id: `s${i}`, href, linear: true, properties: [] }));

  const toc: TocItem[] = [
    { id: "1", label: "序", href: "text/000.xhtml", children: [] },
    {
      id: "2",
      label: "第一章",
      href: "text/001.xhtml#start",
      children: [{ id: "3", label: "第一節", href: "../Text/002.xhtml", children: [] }],
    },
  ];

  it("names a spine item after its table-of-contents entry", () => {
    expect(tocLabelFor(toc, spine, 0)).toBe("序");
  });

  it("ignores a fragment on the nav link", () => {
    expect(tocLabelFor(toc, spine, 1)).toBe("第一章");
  });

  it("matches a nav link written from another directory", () => {
    expect(tocLabelFor(toc, spine, 2)).toBe("第一節");
  });

  it("names a page inside a section after that section", () => {
    // 固定レイアウトの本の目次は話の先頭ページだけを指す。その途中のページも
    // 同じ話に属するので、手前でいちばん近い項目の名前を使う
    expect(tocLabelFor(toc, spine, 3)).toBe("第一節");
  });

  it("prefers the most specific name when two entries share a page", () => {
    const nested: TocItem[] = [
      {
        id: "1",
        label: "第 1 巻",
        href: "text/001.xhtml",
        children: [{ id: "2", label: "第 1 話", href: "text/001.xhtml", children: [] }],
      },
    ];
    expect(tocLabelFor(nested, spine, 1)).toBe("第 1 話");
  });

  it("keeps the nearest entry when the contents are not in spine order", () => {
    const outOfOrder: TocItem[] = [
      { id: "1", label: "後書き", href: "text/003.xhtml", children: [] },
      { id: "2", label: "第一章", href: "text/001.xhtml", children: [] },
    ];
    expect(tocLabelFor(outOfOrder, spine, 2)).toBe("第一章");
  });

  it("has nothing to say about a mark before anything the contents name", () => {
    const later: TocItem[] = [{ id: "1", label: "第一章", href: "text/002.xhtml", children: [] }];
    expect(tocLabelFor(later, spine, 1)).toBe("");
    expect(tocLabelFor([], spine, 1)).toBe("");
  });

  it("ignores a nav link that points at nothing in the spine", () => {
    const missing: TocItem[] = [{ id: "1", label: "無い章", href: "text/999.xhtml", children: [] }];
    expect(tocLabelFor(missing, spine, 3)).toBe("");
  });

  // 『こころ』のように、節が番号しか持たない本。番号だけでは、しおりの一覧で
  // どこの「一」なのか分からない
  describe("a section that only numbers itself", () => {
    const numbered: TocItem[] = [
      {
        id: "1",
        label: "上 先生と私",
        href: "text/000.xhtml",
        children: [
          { id: "2", label: "一", href: "text/000.xhtml", children: [] },
          { id: "3", label: "二", href: "text/001.xhtml", children: [] },
        ],
      },
      {
        id: "4",
        label: "中 両親と私",
        href: "Text/002.xhtml",
        children: [{ id: "5", label: "一", href: "Text/002.xhtml", children: [] }],
      },
    ];

    it("is named after the part it is inside", () => {
      expect(tocLabelFor(numbered, spine, 1)).toBe("上 先生と私 \u203a 二");
      expect(tocLabelFor(numbered, spine, 2)).toBe("中 両親と私 \u203a 一");
    });

    it("keeps a name that says something on its own", () => {
      expect(tocLabelFor(toc, spine, 2)).toBe("第一節");
    });

    it("says nothing more when the part only numbers itself either", () => {
      const bothNumbered: TocItem[] = [
        {
          id: "1",
          label: "第 1 巻",
          href: "text/000.xhtml",
          children: [{ id: "2", label: "第 1 話", href: "text/001.xhtml", children: [] }],
        },
      ];
      expect(tocLabelFor(bothNumbered, spine, 1)).toBe("第 1 話");
    });

    it("leaves a flat table of contents alone, where nothing says what is inside what", () => {
      // 平坦な目次では、手前の項目が親なのか前の章なのか区別がつかない
      const flat: TocItem[] = [
        { id: "1", label: "上 先生と私", href: "text/000.xhtml", children: [] },
        { id: "2", label: "一", href: "text/001.xhtml", children: [] },
      ];
      expect(tocLabelFor(flat, spine, 1)).toBe("一");
    });
  });

  // 青空文庫の章は改ページから改ページまでで、『こころ』の最初の章には一〜九が
  // 入っている。目次はその中の見出しを指すので、どれを過ぎたかはページで決まる
  describe("several sections inside one spine item", () => {
    const kokoro: TocItem[] = [
      {
        id: "1",
        label: "上 先生と私",
        href: "text/000.xhtml#heading-0",
        children: [
          { id: "2", label: "一", href: "text/000.xhtml#heading-1", children: [] },
          { id: "3", label: "二", href: "text/000.xhtml#heading-2", children: [] },
          { id: "4", label: "三", href: "text/000.xhtml#heading-3", children: [] },
        ],
      },
    ];
    // 見出しが載っているページ
    const headingPages: Record<string, number> = { "heading-0": 0, "heading-1": 0, "heading-2": 4, "heading-3": 9 };
    const at = (page: number) => ({ page, anchorPage: (fragment: string) => headingPages[fragment] });

    it("is named after the last heading at or before the page", () => {
      expect(tocLabelFor(kokoro, spine, 0, at(0))).toBe("上 先生と私 \u203a 一");
      expect(tocLabelFor(kokoro, spine, 0, at(3))).toBe("上 先生と私 \u203a 一");
      expect(tocLabelFor(kokoro, spine, 0, at(4))).toBe("上 先生と私 \u203a 二");
      expect(tocLabelFor(kokoro, spine, 0, at(12))).toBe("上 先生と私 \u203a 三");
    });

    it("carries the last section of the chapter before into one with no heading on top", () => {
      const cut: TocItem[] = [
        { id: "1", label: "序", href: "text/000.xhtml#heading-0", children: [] },
        { id: "2", label: "後書き", href: "text/001.xhtml#heading-9", children: [] },
        { id: "3", label: "付録", href: "text/001.xhtml#heading-10", children: [] },
      ];
      const pages: Record<string, number> = { "heading-9": 2, "heading-10": 5 };
      const layout = (page: number) => ({ page, anchorPage: (fragment: string) => pages[fragment] });
      expect(tocLabelFor(cut, spine, 1, layout(1))).toBe("序");
      expect(tocLabelFor(cut, spine, 1, layout(2))).toBe("後書き");
    });

    it("takes a heading that cannot be found to be at the top of its chapter", () => {
      expect(tocLabelFor(kokoro, spine, 0, { page: 0, anchorPage: () => undefined })).toBe(
        "上 先生と私 \u203a 三"
      );
    });

    it("cannot tell which section a mark is in until the chapter is laid out", () => {
      expect(tocLabelFor(kokoro, spine, 0)).toBe("");
    });
  });
});

describe("isWeakLabel", () => {
  it.each(["一", "五", "十二", "１２", "第一章", "第一節", "其の二", "Chapter 3", "3-1"])(
    "counts %s as numbering only",
    (label) => {
      expect(isWeakLabel(label)).toBe(true);
    }
  );

  it.each(["上 先生と私", "先生と遺書", "あとがき", "序", "Rain", "ノート", "第三部 完結編"])(
    "counts %s as a name",
    (label) => {
      expect(isWeakLabel(label)).toBe(false);
    }
  );
});

describe("refreshBookmarkLabels", () => {
  const spine: SpineItem[] = ["text/000.xhtml", "text/001.xhtml"].map((href, i) => ({
    id: `s${i}`,
    href,
    linear: true,
    properties: [],
  }));
  const toc: TocItem[] = [
    {
      id: "1",
      label: "上 先生と私",
      href: "text/000.xhtml",
      children: [{ id: "2", label: "二", href: "text/001.xhtml", children: [] }],
    },
  ];

  it("names marks again from the contents of the book just opened", () => {
    const [refreshed] = refreshBookmarkLabels([mark(1, 0, "a", { label: "二" })], toc, spine);
    expect(refreshed.label).toBe("上 先生と私 \u203a 二");
  });

  it("keeps the name a mark has when the contents say nothing", () => {
    const [kept] = refreshBookmarkLabels([mark(1, 0, "a", { label: "二" })], [], spine);
    expect(kept.label).toBe("二");
  });

  it("leaves a mark untouched when its name has not changed", () => {
    const bookmarks = [mark(1, 0, "a", { label: "上 先生と私 \u203a 二" })];
    expect(refreshBookmarkLabels(bookmarks, toc, spine)).toBe(bookmarks);
  });

  describe("a chapter holding several sections", () => {
    const sections: TocItem[] = [
      {
        id: "1",
        label: "上 先生と私",
        href: "text/000.xhtml#heading-0",
        children: [
          { id: "2", label: "一", href: "text/000.xhtml#heading-1", children: [] },
          { id: "3", label: "二", href: "text/000.xhtml#heading-2", children: [] },
        ],
      },
    ];
    // 以前は章の最後の見出しで名前を付けていたので、1 ページ目のしおりも「二」だった
    const stale = [mark(0, 1, "a", { label: "上 先生と私 \u203a 二" }), mark(1, 0, "b", { label: "二" })];

    it("keeps its names until the chapter is laid out", () => {
      expect(refreshBookmarkLabels(stale, sections, spine)[0]).toBe(stale[0]);
    });

    it("names the marks in the chapter on screen after the heading they are past", () => {
      const pages: Record<string, number> = { "heading-0": 0, "heading-1": 0, "heading-2": 6 };
      const refreshed = refreshBookmarkLabels(stale, sections, spine, {
        chapterIndex: 0,
        anchorPage: (fragment) => pages[fragment],
      });
      expect(refreshed[0].label).toBe("上 先生と私 \u203a 一");
      // 画面に出ていない章のしおりはそのまま
      expect(refreshed[1]).toBe(stale[1]);
    });
  });
});

describe("bookmarkHeading", () => {
  const name = {
    page: (page: number) => `${page} ページ`,
    section: (chapter: number) => `第 ${chapter} 章`,
  };

  it("uses the section name the book gave", () => {
    expect(bookmarkHeading(mark(2, 0, "a", { label: "第一章", page: 12 }), name)).toBe("第一章");
  });

  it("names a page of a fixed-layout book after the page, not a chapter", () => {
    // 固定レイアウトの本は 1 スパイン = 1 ページで、目次の見出しも無いことが多い
    expect(bookmarkHeading(mark(11, 0, "a", { page: 12 }), name)).toBe("12 ページ");
  });

  it("falls back to the chapter number for a mark made before pages were kept", () => {
    expect(bookmarkHeading(mark(4, 0), name)).toBe("第 5 章");
  });
});

describe("bookmarkDetails", () => {
  const name = {
    page: (page: number) => `${page} ページ`,
    progress: (percent: number) => `${percent}%`,
  };

  it("tells two marks in the same section apart by their page", () => {
    const first = bookmarkDetails(mark(1, 0, "a", { label: "第一章", page: 8, progress: 0.1 }), name);
    const second = bookmarkDetails(mark(1, 4, "b", { label: "第一章", page: 12, progress: 0.2 }), name);
    expect(first).toEqual(["8 ページ", "10%"]);
    expect(second).toEqual(["12 ページ", "20%"]);
  });

  it("does not repeat the page when the heading is already the page", () => {
    expect(bookmarkDetails(mark(11, 0, "a", { page: 12, progress: 0.5 }), name)).toEqual(["50%"]);
  });

  it("says nothing about a mark that has no numbers", () => {
    expect(bookmarkDetails(mark(1, 0), name)).toEqual([]);
  });
});

describe("notes", () => {
  it("adds a mark carrying a note", () => {
    const [added] = addBookmark([], { chapterIndex: 1, pageInChapter: 0 }, { ...created, note: "  ここが好き\n" });
    expect(added.note).toBe("  ここが好き");
    expect(bookmarkNote(added)).toBe("  ここが好き");
  });

  it("leaves the note out of a plain mark", () => {
    const [added] = addBookmark([], { chapterIndex: 1, pageInChapter: 0 }, { ...created, note: " \n " });
    expect("note" in added).toBe(false);
    expect(bookmarkNote(added)).toBe("");
  });

  it("keeps line breaks, made uniform, and caps the length", () => {
    expect(normalizeNote("\r\n一行目\r\n二行目\r\n\r\n")).toBe("一行目\n二行目");
    expect(Array.from(normalizeNote("𠮷".repeat(MAX_NOTE_LENGTH + 5)))).toHaveLength(MAX_NOTE_LENGTH);
  });

  it("writes, rewrites and removes the note of one mark", () => {
    const before = [mark(1, 0, "a"), mark(2, 0, "b")];
    const written = setBookmarkNote(before, "b", "メモ");
    expect(written[1].note).toBe("メモ");
    expect(written[0]).toBe(before[0]);
    expect(setBookmarkNote(written, "b", "メモ")).toBe(written);
    const removed = setBookmarkNote(written, "b", "");
    expect("note" in removed[1]).toBe(false);
  });

  it("never drops a memo, or any other mark, to make room", () => {
    const full: Bookmark[] = Array.from({ length: MAX_BOOKMARKS }, (_, i) => ({
      ...mark(i + 1, 0, `m${i}`),
      ...(i === 0 ? { note: "大事" } : {}),
    }));
    const next = addBookmark(full, { chapterIndex: 0, pageInChapter: 0 }, { ...created, note: "新しいメモ" });
    expect(next).toBe(full);
  });
});

describe("currentTocItemId", () => {
  const spine: SpineItem[] = ["text/000.xhtml", "text/001.xhtml", "text/002.xhtml", "text/003.xhtml"].map(
    (href, i) => ({ id: `s${i}`, href, linear: true, properties: [] })
  );

  it("marks the entry of the chapter being read, and of the chapter before when it has none", () => {
    const toc: TocItem[] = [
      { id: "a", label: "序", href: "text/000.xhtml", children: [] },
      { id: "b", label: "第一章", href: "text/001.xhtml", children: [] },
    ];
    expect(currentTocItemId(toc, spine, 0)).toBe("a");
    expect(currentTocItemId(toc, spine, 1)).toBe("b");
    // 目次に無い章は、手前の章に属する
    expect(currentTocItemId(toc, spine, 3)).toBe("b");
  });

  it("prefers the most specific entry for the start of a chapter, not one inside it", () => {
    const toc: TocItem[] = [
      {
        id: "vol",
        label: "第 1 巻",
        href: "text/001.xhtml",
        children: [
          { id: "ep", label: "第 1 話", href: "text/001.xhtml", children: [] },
          { id: "mid", label: "途中", href: "text/001.xhtml#later", children: [] },
        ],
      },
    ];
    expect(currentTocItemId(toc, spine, 1)).toBe("ep");
  });

  it("marks nothing before the first entry, or without a book", () => {
    const toc: TocItem[] = [{ id: "a", label: "第一章", href: "text/002.xhtml", children: [] }];
    expect(currentTocItemId(toc, spine, 1)).toBeNull();
    expect(currentTocItemId(toc, spine, -1)).toBeNull();
  });
});
