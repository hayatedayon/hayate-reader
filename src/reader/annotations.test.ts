import { describe, expect, it } from "vitest";
import {
  annotationStart,
  createAnnotations,
  withBookmarks,
  withHighlights,
  type Bookmark,
  type Highlight,
} from "./annotations";

const bookmark: Bookmark = {
  id: "bm-1",
  chapterIndex: 2,
  pageInChapter: 3,
  chapterTextOffset: 120,
  label: "",
  excerpt: "",
  page: 0,
  progress: 0,
  createdAt: "",
};
const highlight: Highlight = {
  id: "hl-1",
  chapterIndex: 4,
  start: 50,
  end: 60,
  chapterProgress: 0.25,
  text: "言葉",
  label: "",
  color: "blue",
  page: 0,
  progress: 0,
  createdAt: "",
};
const book = { path: "/new/a.epub", identifier: "", fingerprint: "v1:2:00000000000000aa", title: "A", author: "" };

describe("createAnnotations", () => {
  it("takes the path and title of the file opened, and keeps what was marked", () => {
    const record = createAnnotations(book, {
      ...book,
      path: "/old/a.epub",
      title: "古い題",
      identifier: "urn:x",
      updatedAt: "2026-01-01T00:00:00Z",
      bookmarks: [bookmark],
      highlights: [{ ...highlight, color: "purple" as Highlight["color"] }],
      deleted: [{ id: "bm-0", deletedAt: "2026-01-01T00:00:00Z" }],
    });
    expect(record).toMatchObject({ path: "/new/a.epub", title: "A", identifier: "urn:x" });
    expect(record.bookmarks).toEqual([bookmark]);
    // このビルドが知らない色は、最初の色として読む
    expect(record.highlights[0].color).toBe("yellow");
    expect(record.deleted).toEqual([{ id: "bm-0", deletedAt: "2026-01-01T00:00:00Z" }]);
  });

  it("writes the authors of the book, and none when the book lists none", () => {
    const authors = [{ name: "神西清", role: "trl" }];
    expect(createAnnotations({ ...book, authors }, null).authors).toEqual(authors);
    expect(createAnnotations(book, { ...book, authors, updatedAt: "", bookmarks: [], highlights: [], deleted: [] }).authors).toEqual([]);
  });

  it("puts marks a merged record took from elsewhere in reading order", () => {
    const later = { ...bookmark, id: "bm-2", chapterIndex: 5 };
    const earlier = { ...bookmark, id: "bm-3", chapterIndex: 0 };
    const record = createAnnotations(book, {
      ...book,
      updatedAt: "",
      bookmarks: [later, earlier],
      highlights: [],
      deleted: [],
    });
    expect(record.bookmarks.map((mark) => mark.id)).toEqual(["bm-3", "bm-2"]);
  });

  it("starts empty for a book with no record", () => {
    expect(createAnnotations(book, null)).toMatchObject({ bookmarks: [], highlights: [], deleted: [], updatedAt: "" });
  });
});

describe("withBookmarks and withHighlights", () => {
  const T1 = "2026-01-01T00:00:00.000Z";
  const T2 = "2026-01-02T00:00:00.000Z";
  const saved = createAnnotations(book, null);

  it("stamps a new mark, and a mark whose note or place changed", () => {
    const first = withBookmarks(saved, [bookmark], T1);
    expect(first.bookmarks[0].updatedAt).toBe(T1);
    expect(first.updatedAt).toBe(T1);

    const noted = withBookmarks(first, [{ ...first.bookmarks[0], note: "メモ" }], T2);
    expect(noted.bookmarks[0].updatedAt).toBe(T2);
  });

  it("does not stamp a mark that was only named again", () => {
    const first = withBookmarks(saved, [bookmark], T1);
    const renamed = withBookmarks(first, [{ ...first.bookmarks[0], label: "第二章" }], T2);
    expect(renamed.bookmarks[0]).toMatchObject({ label: "第二章", updatedAt: T1 });
  });

  it("remembers a mark taken away", () => {
    const first = withBookmarks(saved, [bookmark, { ...bookmark, id: "bm-2" }], T1);
    const removed = withBookmarks(first, [first.bookmarks[1]], T2);
    expect(removed.bookmarks.map((mark) => mark.id)).toEqual(["bm-2"]);
    expect(removed.deleted).toEqual([{ id: "bm-1", deletedAt: T2 }]);
  });

  it("stamps a highlight whose colour changed, and remembers one taken away", () => {
    const first = withHighlights(saved, [highlight], T1);
    const recoloured = withHighlights(first, [{ ...first.highlights[0], color: "pink" }], T2);
    expect(recoloured.highlights[0].updatedAt).toBe(T2);
    const removed = withHighlights(recoloured, [], T2);
    // 時計が同じ時刻を示していても、打ち消す変更の後で外したことにする
    expect(removed.deleted).toEqual([{ id: "hl-1", deletedAt: "2026-01-02T00:00:00.001Z" }]);
  });

  it("stamps a change after the mark it changes, when that came from a clock running ahead", () => {
    const ahead = "2026-01-01T12:00:00.000Z";
    const fromElsewhere = createAnnotations(book, {
      ...book,
      updatedAt: ahead,
      bookmarks: [{ ...bookmark, updatedAt: ahead }],
      highlights: [],
      deleted: [],
    });
    const noted = withBookmarks(fromElsewhere, [{ ...fromElsewhere.bookmarks[0], note: "メモ" }], T1);
    expect(noted.bookmarks[0].updatedAt).toBe("2026-01-01T12:00:00.001Z");
    const removed = withBookmarks(fromElsewhere, [], T1);
    expect(removed.deleted).toEqual([{ id: "bm-1", deletedAt: "2026-01-01T12:00:00.001Z" }]);
  });

  it("does not follow a mark dated more than a day ahead: the change is stamped now and so wins", () => {
    const far = "9999-12-31T23:59:59.999Z";
    const fromElsewhere = createAnnotations(book, {
      ...book,
      updatedAt: far,
      bookmarks: [{ ...bookmark, updatedAt: far }],
      highlights: [],
      deleted: [],
    });
    const noted = withBookmarks(fromElsewhere, [{ ...fromElsewhere.bookmarks[0], note: "メモ" }], T1);
    expect(noted.bookmarks[0].updatedAt).toBe(T1);
  });
});

describe("annotationStart", () => {
  const record = { bookmarks: [bookmark], highlights: [highlight] };

  it("opens at a bookmark or at the first character of a highlight", () => {
    expect(annotationStart(record, "bm-1", 10)).toBe(bookmark);
    expect(annotationStart(record, "hl-1", 10)).toEqual({
      chapterIndex: 4,
      pageInChapter: 0,
      chapterProgress: 0.25,
      chapterTextOffset: 50,
    });
  });

  it("knows no mark that is missing, or past the end of the book", () => {
    expect(annotationStart(record, undefined, 10)).toBeUndefined();
    expect(annotationStart(record, "bm-9", 10)).toBeUndefined();
    expect(annotationStart(record, "hl-1", 4)).toBeUndefined();
  });
});
