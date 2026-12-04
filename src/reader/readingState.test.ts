import { describe, expect, it } from "vitest";
import {
  computeProgress,
  createEntry,
  isFinished,
  isWorthSaving,
  restorablePosition,
  withPosition,
  type BookReadingState,
} from "./readingState";

const book = {
  path: "/books/neko.epub",
  identifier: "urn:uuid:1234",
  fingerprint: "v1:6:da01564fe7117561",
  title: "吾輩は猫である",
  author: "夏目漱石",
};

const saved = (overrides: Partial<BookReadingState> = {}): BookReadingState => ({
  ...createEntry(book, null),
  chapterIndex: 4,
  pageInChapter: 2,
  progress: 0.4,
  lastReadAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

describe("computeProgress", () => {
  it("runs from the first page to the last", () => {
    expect(computeProgress(0, 11)).toBe(0);
    expect(computeProgress(5, 11)).toBe(0.5);
    expect(computeProgress(10, 11)).toBe(1);
  });

  it("is zero while the book has no pages to speak of", () => {
    expect(computeProgress(0, 0)).toBe(0);
    expect(computeProgress(3, 1)).toBe(0);
    expect(computeProgress(Number.NaN, 10)).toBe(0);
  });

  it("stays within 0..1 when the position is past the count", () => {
    expect(computeProgress(99, 11)).toBe(1);
    expect(computeProgress(-5, 11)).toBe(0);
  });
});

describe("isFinished", () => {
  it("needs the last page and a settled page count", () => {
    expect(isFinished(10, 11, true)).toBe(true);
    expect(isFinished(10, 11, false)).toBe(false);
    expect(isFinished(9, 11, true)).toBe(false);
  });

  it("counts the last page seen on the right of a spread, which starts one page before it", () => {
    // 見開きの左が最後の 1 つ手前 (11 ページの本の 10 ページ目と 11 ページ目の見開き)
    expect(isFinished(9, 11, true, 2)).toBe(true);
    expect(isFinished(8, 11, true, 2)).toBe(false);
    expect(isFinished(9, 11, false, 2)).toBe(false);
    // 1 ページの本は読み終えたとは数えない。画面に並ぶページの数が 0 でも 1 として数える
    expect(isFinished(0, 1, true, 2)).toBe(false);
    expect(isFinished(10, 11, true, 0)).toBe(true);
    expect(isFinished(9, 11, true, 0)).toBe(false);
  });
});

describe("restorablePosition", () => {
  it("returns the saved position", () => {
    expect(restorablePosition(saved(), 10)).toEqual({ chapterIndex: 4, pageInChapter: 2 });
  });

  it("starts over when there is nothing saved", () => {
    expect(restorablePosition(null, 10)).toBeNull();
  });

  it("starts over for a book that was finished", () => {
    expect(restorablePosition(saved({ finished: true }), 10)).toBeNull();
  });

  it("starts over when the book no longer has that chapter", () => {
    // ファイルが、同じ本を短く変換したものに置き換わった
    expect(restorablePosition(saved({ chapterIndex: 40 }), 10)).toBeNull();
    expect(restorablePosition(saved({ chapterIndex: -1 }), 10)).toBeNull();
  });

  it("ignores a position that is the beginning anyway", () => {
    expect(restorablePosition(saved({ chapterIndex: 0, pageInChapter: 0 }), 10)).toBeNull();
  });

  it("rejects positions that are not whole pages", () => {
    expect(restorablePosition(saved({ pageInChapter: 1.5 }), 10)).toBeNull();
    expect(restorablePosition(saved({ pageInChapter: -2 }), 10)).toBeNull();
  });

  it("keeps the character the page started with", () => {
    expect(restorablePosition(saved({ chapterProgress: 0.4, chapterTextOffset: 900 }), 10)).toEqual({
      chapterIndex: 4,
      pageInChapter: 2,
      chapterProgress: 0.4,
      chapterTextOffset: 900,
    });
    expect(restorablePosition(saved({ chapterTextOffset: -1 }), 10)).toEqual({ chapterIndex: 4, pageInChapter: 2 });
  });

  it("keeps the fraction of the chapter when it is in range", () => {
    expect(restorablePosition(saved({ chapterProgress: 0.4 }), 10)).toEqual({
      chapterIndex: 4,
      pageInChapter: 2,
      chapterProgress: 0.4,
    });
    expect(restorablePosition(saved({ chapterProgress: 3 }), 10)).toEqual({ chapterIndex: 4, pageInChapter: 2 });
  });
});

describe("createEntry", () => {
  it("starts a fresh record for a book that has not been read", () => {
    const entry = createEntry(book, null);
    expect(entry).toMatchObject({ ...book, chapterIndex: 0, progress: 0, finished: false });
  });

  it("keeps the saved position", () => {
    const entry = createEntry(book, saved());
    expect(entry.chapterIndex).toBe(4);
  });

  it("keeps the fingerprint it was saved with when the book gives none", () => {
    const entry = createEntry({ ...book, fingerprint: "" }, saved({ fingerprint: "v1:1:0000000000000001" }));
    expect(entry.fingerprint).toBe("v1:1:0000000000000001");
  });

  it("writes the authors of the book beside the first author, and replaces what was saved", () => {
    const authors = [
      { name: "John Doe", role: "aut" },
      { name: "神西清", role: "trl" },
    ];
    const entry = createEntry({ ...book, author: "John Doe", authors }, saved({ author: "古い著者", authors: [{ name: "古い著者", role: "" }] }));
    expect(entry.author).toBe("John Doe");
    expect(entry.authors).toEqual(authors);
    // 本が一覧を持たなければ、空 (共有ファイルには書かれず、読む側は `author` を出す)
    expect(createEntry(book, null).authors).toEqual([]);
  });

  it("follows a book that moved, taking the new path and title", () => {
    const before = saved({ path: "/old/place.epub", title: "古い題" });
    const entry = createEntry(book, before);
    expect(entry.path).toBe(book.path);
    expect(entry.title).toBe(book.title);
    expect(entry.chapterIndex).toBe(4);
  });
});

describe("withPosition", () => {
  const now = "2026-02-02T00:00:00.000Z";

  it("moves the record and stamps the time", () => {
    const entry = withPosition(
      saved(),
      { chapterIndex: 6, pageInChapter: 1, chapterProgress: 0.1, progress: 0.6, finished: false },
      now
    );
    expect(entry).toMatchObject({ chapterIndex: 6, pageInChapter: 1, chapterProgress: 0.1, progress: 0.6 });
    expect(entry.lastReadAt).toBe(now);
  });

  it("stamps the time after a record from a computer whose clock runs ahead", () => {
    const entry = withPosition(
      saved({ lastReadAt: "2026-02-02T00:00:00.000Z" }),
      { chapterIndex: 6, pageInChapter: 1, chapterProgress: 0.1, progress: 0.6, finished: false },
      now
    );
    expect(entry.lastReadAt).toBe("2026-02-02T00:00:00.001Z");
  });

  it("stamps now after a record dated more than a day ahead, which the merge does not use", () => {
    const entry = withPosition(
      saved({ lastReadAt: "9999-12-31T23:59:59.999Z" }),
      { chapterIndex: 6, pageInChapter: 1, chapterProgress: 0.1, progress: 0.6, finished: false },
      now
    );
    expect(entry.lastReadAt).toBe(now);
  });

  it("does not unmark a book that was read", () => {
    const entry = withPosition(
      saved({ finished: true }),
      { chapterIndex: 1, pageInChapter: 0, chapterProgress: 0, progress: 0.1, finished: false },
      now
    );
    expect(entry.finished).toBe(true);
  });
});

describe("isWorthSaving", () => {
  const now = "2026-02-02T00:00:00.000Z";

  it("is false when only the clock moved", () => {
    const before = saved({ chapterProgress: 0.2 });
    const after = withPosition(
      before,
      {
        chapterIndex: before.chapterIndex,
        pageInChapter: before.pageInChapter,
        chapterProgress: 0.2,
        progress: before.progress,
        finished: false,
      },
      now
    );
    expect(isWorthSaving(before, after)).toBe(false);
  });

  it("is true once the page changes", () => {
    const before = saved();
    const after = withPosition(
      before,
      { chapterIndex: 4, pageInChapter: 3, chapterProgress: 0.3, progress: 0.41, finished: false },
      now
    );
    expect(isWorthSaving(before, after)).toBe(true);
  });

  it("ignores a progress estimate that barely drifted", () => {
    const before = saved();
    const after = { ...before, progress: before.progress + 0.0001, lastReadAt: now };
    expect(isWorthSaving(before, after)).toBe(false);
  });

});
