// しおり: 本の中で、後で戻ってきたいと頼まれた場所。
//
// 本のほかの印と一緒に (./annotations.ts)、Rust 側が持つファイルに保存するので、ここで
// 扱うのは一覧そのもの。すでに印があるか、新しい印を何と呼ぶか、一覧をどう上限に収めるか。
// このモジュールは React にも Rust 側にも触らない。

import type { SpineItem, TocItem } from "../types/epub";
import type { Bookmark } from "./annotations";
import { spineIndexOfHref } from "./hrefs";
import { pageAtFraction } from "./chapterPosition";
import type { TextRange } from "./textPosition";

export type { Bookmark };

/** src-tauri/src/annotations.rs の MAX_BOOKMARKS と揃える */
export const MAX_BOOKMARKS = 1000;
/**
 * しおりとマーカーに付けられるメモの最大の長さ (文字数)。src-tauri/src/annotations.rs の
 * MAX_NOTE_CHARS と揃える
 */
export const MAX_NOTE_LENGTH = 2000;

export interface BookmarkPosition {
  chapterIndex: number;
  pageInChapter: number;
  /** ページが章のどのあたりから始まるか (0..1。chapterPosition.ts を参照) */
  chapterProgress?: number;
  /** ページが始まる、章の本文の文字 (textPosition.ts を参照) */
  chapterTextOffset?: number;
}

/**
 * 今組んである章。ページがいくつあり、そのうちいくつを同時に画面に出すか (見開きなら 2)。
 */
export interface PagesOnScreen {
  totalPages: number;
  paneCount: number;
  /** 固定レイアウトで画面に並ぶスパインの項目 */
  fixedSpread?: { start: number; count: number };
  /** 画面にある章の本文の文字。本文があれば */
  textRange?: TextRange | null;
}

/**
 * 画面のページにあるしおり (あれば)。
 *
 * ページの始まりの文字を知っている印 (Bookmark を参照) は、その文字が画面にあるかで
 * 見つけるので、フォントやウィンドウを変えた後でも見つかる。章のどのあたりかだけを
 * 知っている印はそれで探し、古い印はページ番号しか持たず、それがぴったり合わなければならな
 * い。
 */
export function findBookmark(
  bookmarks: Bookmark[],
  position: BookmarkPosition,
  layout?: PagesOnScreen
): Bookmark | undefined {
  return bookmarks.find((bookmark) => {
    const spread = layout?.fixedSpread;
    if (spread) return bookmark.chapterIndex >= spread.start && bookmark.chapterIndex < spread.start + spread.count;
    if (bookmark.chapterIndex !== position.chapterIndex) return false;
    const range = layout?.textRange;
    if (range && typeof bookmark.chapterTextOffset === "number") {
      return bookmark.chapterTextOffset >= range.start && bookmark.chapterTextOffset <= range.end;
    }
    if (layout && typeof bookmark.chapterProgress === "number") {
      const page = pageAtFraction(bookmark.chapterProgress, layout.totalPages);
      return page >= position.pageInChapter && page < position.pageInChapter + layout.paneCount;
    }
    return bookmark.pageInChapter === position.pageInChapter;
  });
}

export function isBookmarked(
  bookmarks: Bookmark[],
  position: BookmarkPosition,
  layout?: PagesOnScreen
): boolean {
  return findBookmark(bookmarks, position, layout) !== undefined;
}

/** 新しい印が、場所のほかに記録するもの (useBookmarks を参照)。 */
export interface NewBookmark {
  id: string;
  label: string;
  excerpt: string;
  page: number;
  progress: number;
  createdAt: string;
  note?: string;
}

/**
 * この位置にしおりを挟む。すでにあれば外す。
 *
 * 一覧は読む順に並べておき、サイドバーが 2 つ目の目次のように出せるようにする。
 * いっぱいのときは、いちばん古い印が落ちる (addBookmark を参照)。
 */
export function toggleBookmark(
  bookmarks: Bookmark[],
  position: BookmarkPosition,
  created: NewBookmark,
  layout?: PagesOnScreen
): Bookmark[] {
  const existing = findBookmark(bookmarks, position, layout);
  if (existing) return bookmarks.filter((bookmark) => bookmark !== existing);
  return addBookmark(bookmarks, position, created);
}

/**
 * この位置にしおりを挟む。
 *
 * いっぱいの一覧はそのまま。同じ配列を返し、呼び出し側はそれでそう知らせることが分かる。
 * 場所を空けるために印を落とすことはしない。どれも利用者が挟んだもので、
 * どれがもう要らないかを決めるのは利用者。
 */
export function addBookmark(bookmarks: Bookmark[], position: BookmarkPosition, created: NewBookmark): Bookmark[] {
  if (bookmarks.length >= MAX_BOOKMARKS) return bookmarks;
  const note = normalizeNote(created.note ?? "");
  const added: Bookmark = {
    id: created.id,
    chapterIndex: position.chapterIndex,
    pageInChapter: position.pageInChapter,
    ...(position.chapterProgress === undefined ? {} : { chapterProgress: position.chapterProgress }),
    ...(position.chapterTextOffset === undefined ? {} : { chapterTextOffset: position.chapterTextOffset }),
    label: created.label,
    excerpt: created.excerpt,
    page: created.page,
    progress: created.progress,
    createdAt: created.createdAt,
    ...(note ? { note } : {}),
  };
  return inReadingOrder([...bookmarks, added]);
}

/** 改行をそろえ、前後の空行を除いたメモ。長さはそのまま (上限を超えたかを数えるため) */
export function tidyNote(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/^\s*\n|\s+$/g, "");
}

/**
 * 持っておく形のメモ。改行をそろえ、前後の空行を除き、メモの上限の長さまでにする。
 * 空になればメモは無い。
 */
export function normalizeNote(text: string): string {
  return Array.from(tidyNote(text)).slice(0, MAX_NOTE_LENGTH).join("");
}

/** 印 `id` のメモを置き換えた同じ一覧 (空のメモはメモを消す)。 */
export function setBookmarkNote(bookmarks: Bookmark[], id: string, text: string): Bookmark[] {
  const note = normalizeNote(text);
  let changed = false;
  const next = bookmarks.map((bookmark) => {
    if (bookmark.id !== id || (bookmark.note ?? "") === note) return bookmark;
    changed = true;
    const rest = { ...bookmark };
    delete rest.note;
    return note ? { ...rest, note } : rest;
  });
  return changed ? next : bookmarks;
}

/** 印のメモ。無ければ空の文字列。 */
export function bookmarkNote(bookmark: Bookmark): string {
  return bookmark.note?.trim() ? bookmark.note : "";
}

export function removeBookmark(bookmarks: Bookmark[], id: string): Bookmark[] {
  return bookmarks.filter((bookmark) => bookmark.id !== id);
}

/**
 * 読んでいくときに印に出会う順。同じ章の中では、両方の印が知っていれば始まりの文字で決め、
 * 次に割合で決める。ページ番号は違うレイアウトで数えたものかもしれないため。
 */
export function inReadingOrder(bookmarks: Bookmark[]): Bookmark[] {
  return [...bookmarks].sort((a, b) => {
    if (a.chapterIndex !== b.chapterIndex) return a.chapterIndex - b.chapterIndex;
    if (typeof a.chapterTextOffset === "number" && typeof b.chapterTextOffset === "number") {
      return a.chapterTextOffset - b.chapterTextOffset;
    }
    if (typeof a.chapterProgress === "number" && typeof b.chapterProgress === "number") {
      return a.chapterProgress - b.chapterProgress;
    }
    return a.pageInChapter - b.pageInChapter;
  });
}

/**
 * 一覧での印の呼び名。
 *
 * 本の目次が名前を与えていれば、その節の名前。ただし固定レイアウトの本は
 * 散文ではなくページの束で、目次はたいてい何も名前を付けないので、本当は 1
 * ページでしかない「章」の番号より、ページ番号の方がよい答えになる。章の番号は、ページを
 * 記録する前に付けた印のための最後の手段。
 */
export function bookmarkHeading(
  bookmark: Bookmark,
  name: { page: (page: number) => string; section: (chapter: number) => string }
): string {
  if (bookmark.label) return bookmark.label;
  if (bookmark.page > 0) return name.page(bookmark.page);
  return name.section(bookmark.chapterIndex + 1);
}

/**
 * 印を付けたページにあった言葉 (読み取れたとき)。同じ番号の節にある 2 つの印を
 * 見分けるのはこれなので、見出しがすでに印の場所を言っていても出す。
 */
export function bookmarkExcerpt(bookmark: Bookmark): string {
  return bookmark.excerpt?.trim() ?? "";
}

/**
 * 見出しの下の行。同じ節の 2 つの印を見分けるのに足りるだけのもの。見出しがすでにページなら、
 * ページは出さない。
 */
export function bookmarkDetails(
  bookmark: Bookmark,
  name: { page: (page: number) => string; progress: (percent: number) => string }
): string[] {
  const details: string[] = [];
  if (bookmark.label && bookmark.page > 0) details.push(name.page(bookmark.page));
  if (bookmark.progress > 0) details.push(name.progress(Math.round(bookmark.progress * 100)));
  return details;
}

/** 印に付けられる名前の最大の長さと、そのうち印を含む上位の節がとってよい長さ */
export const MAX_BOOKMARK_LABEL = 48;
const MAX_CONTEXT_LENGTH = 20;
/** 印を含む上位の節と、印のある節の間 */
const CONTEXT_SEPARATOR = " \u203a ";

/** 番号を飾る言葉。同じ文字でできた題名 (Rain・Note) を残すため、まるごとだけ取り除く */
const NUMBERING_WORDS = /\b(part|chapter|section|book|volume|vol|no)\b/gi;

/**
 * Characters that only number a section rather than name it: kanji and Arabic
 * numerals, the words Japanese numbers them with (第一章, 其の二), and the
 * punctuation around them.
 */
const NUMBERING =
  /[\s0-9０-９一二三四五六七八九十百千万零壱弐参第章話節巻篇編部回幕其之の.．,、・:：;；()（）「」『』［］[\]{}<>\-‐―ー〜~]/g;

/**
 * Whether a heading says nothing on its own.
 *
 * Old novels number their sections and leave it at that: 『こころ』 is 上・
 * 中・下, each holding 一, 二, 三 …, so a mark called 「五」 names nothing a
 * reader would recognise. A heading counts as weak when nothing is left of it
 * once the numbering is taken away.
 */
export function isWeakLabel(label: string): boolean {
  return label.replace(NUMBERING_WORDS, "").replace(NUMBERING, "") === "";
}

/** 平らにした目次の 1 項目。書かれた順。 */
interface TocEntry {
  /** 目次の項目の id */
  id: string;
  label: string;
  /** 指すスパインの項目。無ければ -1 */
  index: number;
  /** その項目の中で指す要素。項目の始まりなら '' */
  fragment: string;
  /** 入れ子の深さ。いちばん上の項目は 0 */
  depth: number;
}

/** 目次とスパインの組ごとに、平らにした目次を覚える (本を閉じれば弱い参照から解放される) */
const flattenedTocCache = new WeakMap<TocItem[], WeakMap<SpineItem[], TocEntry[]>>();

function flattenToc(toc: TocItem[], spine: SpineItem[]): TocEntry[] {
  let bySpine = flattenedTocCache.get(toc);
  const cached = bySpine?.get(spine);
  if (cached) return cached;
  const entries: TocEntry[] = [];
  const visit = (items: TocItem[], depth: number) => {
    for (const item of items) {
      entries.push({
        id: item.id,
        label: (item.label ?? "").trim(),
        index: spineIndexOfHref(spine, item.href),
        fragment: item.href.split("#")[1] ?? "",
        depth,
      });
      visit(item.children ?? [], depth + 1);
    }
  };
  visit(toc, 0);
  if (!bySpine) {
    bySpine = new WeakMap();
    flattenedTocCache.set(toc, bySpine);
  }
  bySpine.set(spine, entries);
  return entries;
}

/**
 * 読んでいる章が属する目次の項目の id (目次で今の場所を示すため)。`chapterIndex` 以前の章を指す
 * 項目のうち、いちばん後ろの章を指すもの。同じ章を指す項目が並ぶときは、章の始まりを指す
 * 項目のうちいちばん詳しいもの (入れ子の下の方) を採る。章の途中 (#…) を指す項目は、ページの
 * 位置が分からないので、章の始まりを指す項目があればそちらにする。見つからなければ null。純関数
 */
export function currentTocItemId(toc: TocItem[], spine: SpineItem[], chapterIndex: number): string | null {
  if (chapterIndex < 0) return null;
  let nearest = -1;
  let id: string | null = null;
  for (const entry of flattenToc(toc, spine)) {
    if (entry.index < 0 || entry.index > chapterIndex) continue;
    if (entry.index > nearest || (entry.index === nearest && !entry.fragment)) {
      nearest = entry.index;
      id = entry.id;
    }
  }
  return id;
}

/**
 * The section the mark is inside, for a heading that only numbers itself.
 *
 * The answer is above the entry in the contents: 「五」 sits under 「上 先生と
 * 私」. Only ancestors are looked at, never the entries before it at its own
 * level - in a table of contents written flat there is nothing to tell a part
 * title from the chapter before ours, and 「序 › 第一章」 would claim a
 * structure the book never had. A book like that keeps its bare number, and
 * the words on the page are what tells its marks apart (see ./excerpt.ts).
 *
 * An ancestor that only numbers itself as well (「第 1 巻」) is passed over
 * for the one above it, and the result is empty when none of them says
 * anything.
 */
function contextFor(entries: TocEntry[], at: number): string {
  let depth = entries[at].depth;
  for (let index = at - 1; index >= 0 && depth > 0; index--) {
    if (entries[index].depth >= depth) continue;
    depth = entries[index].depth;
    if (!isWeakLabel(entries[index].label)) return entries[index].label;
  }
  return "";
}

/** 画面に組んである章。その節を見分けるため。 */
export interface ChapterLayout {
  /** 印のある、章の中のページ (0 から) */
  page: number;
  /** リンクのフラグメントが指す要素のあるページ (そこにあれば) */
  anchorPage: (fragment: string) => number | undefined;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}\u2026` : text;
}

/**
 * The section a mark falls in, as the table of contents names it.
 *
 * The contents name where a section starts, not every page in it: a
 * fixed-layout book lists the page an episode opens on, and a mark made three
 * pages later belongs to that same episode. So the answer is the nearest entry
 * at or before the mark, rather than one that points exactly at it. Entries
 * nested deeper come later in the walk and win a tie, being the more specific
 * name for the same page.
 *
 * That name is used on its own when it says something. When it only numbers
 * itself, the section it is inside is put in front of it (see contextFor), so
 * that a list of marks does not read 一, 二, 五, 二, 三.
 *
 * One spine item can hold several sections - an Aozora Bunko chapter runs from
 * one page break to the next, and 『こころ』 has 一 to 九 in its first - and
 * then the contents point inside it, at each heading. Which of those the mark
 * is past depends on where the headings fell when the chapter was laid out,
 * so `laidOut` says what page of the chapter the mark is on and what page
 * each heading is on. Without it such a chapter cannot be answered for, and
 * the result is empty.
 *
 * An empty result otherwise means the mark sits before anything the contents
 * name (a cover, say), and the screen names it after its page instead (see
 * bookmarkHeading).
 */
export function tocLabelFor(
  toc: TocItem[],
  spine: SpineItem[],
  chapterIndex: number,
  laidOut?: ChapterLayout
): string {
  const entries = flattenToc(toc, spine);
  const inside = new Set(
    entries.filter((entry) => entry.index === chapterIndex && entry.fragment).map((entry) => entry.fragment)
  );
  if (!laidOut && inside.size > 1) return "";

  // 印が、項目の始まり以降にあるか。見つからない要素は章の先頭にあるとみなす。目次が章の
  // 中を指せるようになる前は、いつもそうだった。
  const reached = (entry: TocEntry) =>
    entry.index < chapterIndex ||
    !laidOut ||
    !entry.fragment ||
    (laidOut.anchorPage(entry.fragment) ?? 0) <= laidOut.page;

  let nearest = -1;
  let at = -1;
  entries.forEach((entry, index) => {
    if (entry.index >= 0 && entry.index <= chapterIndex && entry.index >= nearest && reached(entry)) {
      nearest = entry.index;
      at = index;
    }
  });
  if (at < 0) return "";

  const label = entries[at].label;
  if (!label || !isWeakLabel(label)) return truncate(label, MAX_BOOKMARK_LABEL);

  const context = contextFor(entries, at);
  if (!context || label.includes(context)) return truncate(label, MAX_BOOKMARK_LABEL);
  return `${truncate(context, MAX_CONTEXT_LENGTH)}${CONTEXT_SEPARATOR}${truncate(
    label,
    MAX_BOOKMARK_LABEL - MAX_CONTEXT_LENGTH
  )}`;
}

/**
 * Name the marks of a book again from the contents it was just opened with.
 *
 * A mark keeps the name it was given, but the naming has changed between
 * builds, and a name computed two versions ago would keep a list of 一, 二,
 * 五 looking the way it did before. A name is only replaced when the contents
 * have something to say, so a book whose contents went missing keeps what it
 * had, and so does a mark in a chapter holding several sections, until that
 * chapter is laid out and `onScreen` can say which of them it is in.
 *
 * With `onScreen`, only the marks in the chapter on screen are named again.
 * The list comes back as it was when no name changed.
 */
export function refreshBookmarkLabels(
  bookmarks: Bookmark[],
  toc: TocItem[],
  spine: SpineItem[],
  onScreen?: { chapterIndex: number; anchorPage: ChapterLayout["anchorPage"] }
): Bookmark[] {
  let changed = false;
  const next = bookmarks.map((bookmark) => {
    if (onScreen && bookmark.chapterIndex !== onScreen.chapterIndex) return bookmark;
    const layout = onScreen && { page: bookmark.pageInChapter, anchorPage: onScreen.anchorPage };
    const label = tocLabelFor(toc, spine, bookmark.chapterIndex, layout);
    if (!label || label === bookmark.label) return bookmark;
    changed = true;
    return { ...bookmark, label };
  });
  return changed ? next : bookmarks;
}

