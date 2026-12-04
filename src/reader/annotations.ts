// 本に付けた印と書いたもの。ただの値として持つ。
//
// しおり (メモのあるものも無いものも) とマーカーは、Hayate Library と共有する専用の
// ファイルに持つ (src-tauri/src/annotations.rs)。読書位置と違い、ほかの本のために場所を
// 空けようとして何かを落とすことはせず、本のファイルが移れば記録もついていく。
// フィールド名は Rust 側と同じ。
//
// Rust 側は、保存するものとファイルにあるもの (その本のほかの記録が届いていることがある) を
// 合わせる。そのため記録は、どの印を持つかだけでなく、それぞれを最後に変えた日時と、どれを
// 外したかも持つ (withBookmarks)。

import type { Creator } from "../types/epub";
import { inReadingOrder as bookmarksInReadingOrder } from "./bookmarks";
import { inReadingOrder as highlightsInReadingOrder } from "./highlights";
import { stampAfter } from "./timestamps";

/** 後で戻ってくるために印を付けた、本の中の場所 */
export interface Bookmark {
  id: string;
  chapterIndex: number;
  pageInChapter: number;
  /**
   * 印を付けたページが章のどのあたりから始まるか (0..1)。ページ番号と違い、フォントや
   * ウィンドウを変えても保たれるので、あれば移動にはこれを使う (chapterPosition.ts を参照)。
   * 分からなかったときは無い
   */
  chapterProgress?: number;
  /**
   * 印を付けたページが始まる、章の本文の文字 (textPosition.ts を参照)。どのレイアウトでも
   * 同じページを見つけられる。ページの始まりに文字が無かった (画像だった) ときは無い
   */
  chapterTextOffset?: number;
  /** 目次が見出しを与えていれば、その見出し */
  label: string;
  /** 印を付けたページの書き出し (読み取れたとき) */
  excerpt: string;
  /**
   * 表示用。印を付けたときの、本全体での何ページ目か (1 から)。分からなかったときは 0。
   * 位置スライダーと同じく文字サイズで変わる。移動に使うのは上の位置
   */
  page: number;
  /** 表示用。本の中のどのあたりか (0..1) */
  progress: number;
  createdAt: string;
  /**
   * 印を付けたか、最後に変えた日時。記録を保存するときに付ける (withBookmarks)。一度も
   * 保存していない印にはまだ無い
   */
  updatedAt?: string;
  /** その場所について書いたこと (あれば)。メモのある印がメモになる。無ければ無い */
  note?: string;
}

/** マーカーの色。annotations.rs の HIGHLIGHT_COLORS と揃える */
export const HIGHLIGHT_COLORS = ["yellow", "green", "blue", "pink"] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

/** 利用者がマーカーを引いた箇所 */
export interface Highlight {
  id: string;
  chapterIndex: number;
  /**
   * マーカーの最初の文字と、最後の文字の次。章の読める本文で数え (textPosition.ts を参照)、
   * どのレイアウトでも同じ
   */
  start: number;
  end: number;
  /** 章のどのあたりから始まるか (0..1)。本文が変わったときの行き先 */
  chapterProgress?: number;
  /** マーカーを引いた言葉。ルビの読みは除く */
  text: string;
  /** 目次が名前を付けていれば、それがある節 */
  label: string;
  color: HighlightColor;
  /** それについて書いたこと (あれば) */
  note?: string;
  /** 表示用。しおりと同じ */
  page: number;
  progress: number;
  createdAt: string;
  /** 付けたか、最後に変えた日時。しおりと同じ */
  updatedAt?: string;
}

/** 外したしおりかマーカーと、外した日時 */
export interface DeletedMark {
  id: string;
  deletedAt: string;
}

/** 印のファイルの、本 1 冊の記録 */
export interface BookAnnotations {
  path: string;
  identifier: string;
  fingerprint: string;
  title: string;
  /** 最初の 1 人。識別子と記録の結び付けが使う */
  author: string;
  /** 表示用の著者・訳者などの一覧。無ければ (相手の古い書き方) `author` を出す */
  authors?: Creator[];
  updatedAt: string;
  bookmarks: Bookmark[];
  highlights: Highlight[];
  /** 外した印。ほかの記録と合わせたときに戻ってこないように */
  deleted: DeletedMark[];
}

/** 記録の対象の本。本を開いたときに分かる形で */
export interface AnnotatedBook {
  path: string;
  identifier: string;
  fingerprint: string;
  title: string;
  author: string;
  /** 表示用の著者の一覧。省略は空 */
  authors?: Creator[];
}

/**
 * 本を開いたときの出発点になる記録。その本に保存したものを、実際に開いたファイルのパスと
 * 題名で持つ (指紋で見つけた本は移動していて、記録もついていく)。
 */
export function createAnnotations(book: AnnotatedBook, saved: BookAnnotations | null): BookAnnotations {
  return {
    path: book.path,
    identifier: book.identifier || (saved?.identifier ?? ""),
    fingerprint: book.fingerprint || (saved?.fingerprint ?? ""),
    title: book.title,
    author: book.author,
    authors: book.authors ?? [],
    updatedAt: saved?.updatedAt ?? "",
    // 合わせた記録は、よそからとった印を最後に並べる
    bookmarks: bookmarksInReadingOrder(saved?.bookmarks ?? []),
    highlights: highlightsInReadingOrder(
      (saved?.highlights ?? []).map((highlight) => ({
        ...highlight,
        color: isHighlightColor(highlight.color) ? highlight.color : HIGHLIGHT_COLORS[0],
      }))
    ),
    deleted: saved?.deleted ?? [],
  };
}

export function isHighlightColor(value: unknown): value is HighlightColor {
  return typeof value === "string" && (HIGHLIGHT_COLORS as readonly string[]).includes(value);
}

/**
 * しおりの組を差し替えた同じ記録。新しい印と、場所やメモが変わった印には `now` を付け、
 * 一覧から無くなった印は外したものとして覚える (印自身の日時より前にはしない。
 * ./timestamps.ts を参照)。名前が変わっただけでは変更にしない。名前は本を組むたびに
 * 本から読み直すもので、それで古い印が、ほかの場所で書いたメモより新しく見えてはいけない。
 */
export function withBookmarks(record: BookAnnotations, bookmarks: Bookmark[], now: string): BookAnnotations {
  const stamped = stamp(record.bookmarks, bookmarks, now, bookmarkChanged);
  return { ...record, bookmarks: stamped.marks, deleted: [...record.deleted, ...stamped.deleted], updatedAt: now };
}

/** マーカーの組を差し替えた同じ記録。日時の付け方は withBookmarks と同じ。 */
export function withHighlights(record: BookAnnotations, highlights: Highlight[], now: string): BookAnnotations {
  const stamped = stamp(record.highlights, highlights, now, highlightChanged);
  return { ...record, highlights: stamped.marks, deleted: [...record.deleted, ...stamped.deleted], updatedAt: now };
}

function stamp<T extends { id: string; updatedAt?: string }>(
  before: T[],
  after: T[],
  now: string,
  changed: (before: T, after: T) => boolean
): { marks: T[]; deleted: DeletedMark[] } {
  const previous = new Map(before.map((mark) => [mark.id, mark]));
  const marks = after.map((mark) => {
    const old = previous.get(mark.id);
    if (old?.updatedAt && !changed(old, mark)) return { ...mark, updatedAt: old.updatedAt };
    return { ...mark, updatedAt: stampAfter(now, old?.updatedAt) };
  });
  const kept = new Set(after.map((mark) => mark.id));
  const deleted = before
    .filter((mark) => !kept.has(mark.id))
    .map((mark) => ({ id: mark.id, deletedAt: stampAfter(now, mark.updatedAt) }));
  return { marks, deleted };
}

function bookmarkChanged(before: Bookmark, after: Bookmark): boolean {
  return (
    before.chapterIndex !== after.chapterIndex ||
    before.pageInChapter !== after.pageInChapter ||
    before.chapterProgress !== after.chapterProgress ||
    before.chapterTextOffset !== after.chapterTextOffset ||
    (before.note ?? "") !== (after.note ?? "")
  );
}

function highlightChanged(before: Highlight, after: Highlight): boolean {
  return (
    before.chapterIndex !== after.chapterIndex ||
    before.start !== after.start ||
    before.end !== after.end ||
    before.color !== after.color ||
    (before.note ?? "") !== (after.note ?? "")
  );
}

/**
 * Hayate Library がある印の位置で頼んだ本を開く場所 (`--bookmark=<id>`)。しおりか、
 * マーカーの最初の文字。その印が無いか、今の本の終わりより後ろなら undefined。
 */
export function annotationStart(
  record: Pick<BookAnnotations, "bookmarks" | "highlights">,
  id: string | undefined,
  totalChapters: number
): { chapterIndex: number; pageInChapter: number; chapterProgress?: number; chapterTextOffset?: number } | undefined {
  if (!id) return undefined;
  const bookmark = record.bookmarks.find((mark) => mark.id === id && mark.chapterIndex < totalChapters);
  if (bookmark) return bookmark;
  const highlight = record.highlights.find((mark) => mark.id === id && mark.chapterIndex < totalChapters);
  if (!highlight) return undefined;
  return {
    chapterIndex: highlight.chapterIndex,
    pageInChapter: 0,
    ...(highlight.chapterProgress === undefined ? {} : { chapterProgress: highlight.chapterProgress }),
    chapterTextOffset: highlight.start,
  };
}
