// 「どこまで読んだか」の意味を、ただの値で表す。
//
// 記録そのものは、Rust 側が Hayate Library と共有するファイルに持つ
// (src-tauri/src/reading_state.rs を参照)。このモジュールは、そこに何を入れるかと、
// 保存した位置が開いた本にまだ合うかを決めるだけ。フックではなくここに置くことで、
// ウィンドウ無しで試せる。
//
// しおり・メモ・マーカーはこれに含まない。それらは、場所を空けるために何も落とさない専用の
// ファイルに持つ (./annotations.ts)。

import type { Creator } from "../types/epub";
import { stampAfter } from "./timestamps";

/** 共有ファイルの、本 1 冊の記録。フィールド名は Rust 側と同じ。 */
export interface BookReadingState {
  path: string;
  identifier: string;
  /** ファイルの指紋。ファイルが移動した後も記録を見つけ直せる */
  fingerprint: string;
  title: string;
  /** 最初の 1 人。識別子と記録の結び付けが使う */
  author: string;
  /** 表示用の著者・訳者などの一覧。無ければ (相手の古い書き方) `author` を出す */
  authors?: Creator[];
  chapterIndex: number;
  pageInChapter: number;
  /** 同じ位置を章の割合 (0..1) で表したもの (./annotations.ts の Bookmark を参照) */
  chapterProgress?: number;
  /** ページが始まる、章の本文の文字 (./annotations.ts の Bookmark を参照) */
  chapterTextOffset?: number;
  /** 0..1。表示用。まだ測っていない章は見積もる */
  progress: number;
  finished: boolean;
  lastReadAt: string;
}

/** リーダーのほかの部分が知っている形の読書位置 */
export interface ReadingPosition {
  chapterIndex: number;
  pageInChapter: number;
  chapterProgress: number;
  /** 文字の無いページでは分からない */
  chapterTextOffset?: number;
  progress: number;
  finished: boolean;
}

/** 位置を書き出すまで、ページ送りをまとめておく時間 */
export const SAVE_DELAY_MS = 500;

/** 記録の対象の本。本を開いたときに分かる形で */
export interface OpenedBook {
  path: string;
  identifier: string;
  fingerprint: string;
  title: string;
  author: string;
  /** 表示用の著者の一覧。省略は空 */
  authors?: Creator[];
}

/**
 * 読書位置が本のどのあたりか (割合)。最後のページは本全体として数え、読み終えた本が 99% で
 * 止まらないようにする。
 */
export function computeProgress(currentPage: number, totalPages: number): number {
  if (!Number.isFinite(currentPage) || !Number.isFinite(totalPages) || totalPages <= 1) return 0;
  const ratio = currentPage / (totalPages - 1);
  return Math.min(1, Math.max(0, ratio));
}

/**
 * 本を読んだと数えるか。最後のページが画面にあって、すべての章を見積もらずに測り終えていること
 * (見積もった合計はずれるので、そうしないと途中で読み終えたことになってしまう)。見開きでは、
 * 画面の左のページが最後より手前でも、最後のページが右に見えていれば読んだと数える
 * (`paneCount` は画面に並ぶページの数。`isAtEnd` (src/hooks/useEpub.ts) と同じ数え方)。
 */
export function isFinished(
  currentPage: number,
  totalPages: number,
  isPageCountComplete: boolean,
  paneCount = 1
): boolean {
  return isPageCountComplete && totalPages > 1 && currentPage + Math.max(1, paneCount) >= totalPages;
}

/**
 * 本を開く位置。最初から始めるなら null。
 *
 * 記録は、それが表すファイルより長く残ることがある。本はダウンロードし直したり変換し直した
 * りされ、もう無い章を指したままだと、リーダーは空の画面に残される。そのためスパインの
 * 終わりより後ろの位置は、端に寄せずに落とす。どこか勝手な場所に着くより、
 * 最初からやり直す方が分かりやすい。読み終えた本も最初から始める。
 */
export function restorablePosition(
  saved: BookReadingState | null,
  totalChapters: number
): { chapterIndex: number; pageInChapter: number; chapterProgress?: number; chapterTextOffset?: number } | null {
  if (!saved || saved.finished) return null;
  const { chapterIndex, pageInChapter, chapterProgress, chapterTextOffset } = saved;
  if (!Number.isInteger(chapterIndex) || chapterIndex < 0 || chapterIndex >= totalChapters) {
    return null;
  }
  if (!Number.isInteger(pageInChapter) || pageInChapter < 0) return null;
  if (chapterIndex === 0 && pageInChapter === 0) return null;
  // 範囲の外の割合は落とし、代わりにページ番号を使う
  const fraction =
    typeof chapterProgress === "number" && chapterProgress >= 0 && chapterProgress <= 1
      ? chapterProgress
      : undefined;
  const textOffset =
    typeof chapterTextOffset === "number" && Number.isInteger(chapterTextOffset) && chapterTextOffset >= 0
      ? chapterTextOffset
      : undefined;
  return {
    chapterIndex,
    pageInChapter,
    ...(fraction === undefined ? {} : { chapterProgress: fraction }),
    ...(textOffset === undefined ? {} : { chapterTextOffset: textOffset }),
  };
}

/**
 * 本を開いたときの出発点になる記録。その本に前に保存したものを、実際に開いたファイルの
 * 題名とパスで持つ (指紋や識別子で見つけた本は移動していて、記録もそれについていくべき)。
 */
export function createEntry(book: OpenedBook, saved: BookReadingState | null): BookReadingState {
  return {
    ...emptyEntry(book),
    ...saved,
    path: book.path,
    identifier: book.identifier || (saved?.identifier ?? ""),
    fingerprint: book.fingerprint || (saved?.fingerprint ?? ""),
    title: book.title,
    author: book.author,
    authors: book.authors ?? [],
  };
}

function emptyEntry(book: OpenedBook): BookReadingState {
  return {
    path: book.path,
    identifier: book.identifier,
    fingerprint: book.fingerprint,
    title: book.title,
    author: book.author,
    authors: book.authors ?? [],
    chapterIndex: 0,
    pageInChapter: 0,
    progress: 0,
    finished: false,
    lastReadAt: "",
  };
}

/** 同じ記録を新しい位置に動かしたもの。 */
export function withPosition(
  entry: BookReadingState,
  position: ReadingPosition,
  now: string
): BookReadingState {
  return {
    ...entry,
    chapterIndex: position.chapterIndex,
    pageInChapter: position.pageInChapter,
    chapterProgress: position.chapterProgress,
    chapterTextOffset: position.chapterTextOffset,
    progress: position.progress,
    // 最後に着いたら読んだことにする。めくって戻っても取り消さない。ページ数が
    // 落ち着くときに位置が後ろへ動くことがあるため
    finished: entry.finished || position.finished,
    // 記録にある日時より後にする。ほかの端末の時計が書いた日時でも
    lastReadAt: stampAfter(now, entry.lastReadAt),
  };
}

/**
 * 2 つの記録が、書き出す価値のあることで違うか。日時は無視する。ページをめくるたびに変わり、
 * ただ読んでいるだけなのに無駄にファイルを書いてディスクを起こしてしまう。
 */
export function isWorthSaving(previous: BookReadingState, next: BookReadingState): boolean {
  return (
    previous.chapterIndex !== next.chapterIndex ||
    previous.pageInChapter !== next.pageInChapter ||
    // 新しいレイアウトでは、同じページ番号が違う場所のことがある
    Math.abs((previous.chapterProgress ?? -1) - (next.chapterProgress ?? -1)) >= 0.001 ||
    previous.chapterTextOffset !== next.chapterTextOffset ||
    previous.finished !== next.finished ||
    previous.title !== next.title ||
    previous.path !== next.path ||
    // 位置スライダーで見えるほどの動き
    Math.abs(previous.progress - next.progress) >= 0.001
  );
}
