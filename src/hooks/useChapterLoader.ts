// Rust 側から章を取り、読んでいる位置の近くのものを取っておく。
//
// 2 つの仕組みが 1 つのキャッシュを共有する。
//   - loadChapter は、要るときに取る経路。キャッシュにある章はすぐ返し、
//     要求がまだ届いていない章 (たいていは先読みのもの) は、2 回目を頼まずにそれを待つ
//   - 先読みは、読んでいる位置の周りに、進む向きに寄せた範囲の章を置いておく。キーを
//     押しっぱなしにして着いたページも、もう読み込んである。一度に送るまとまりは 1 つだけで、
//     届いたら範囲を見直す。ページをめくるたびに取り消されずに、読む人についていく
//
// キャッシュには予算がある。本を読み通すと (裏でページを数えるとすべての章を 1 回読み込む)、
// そのままでは本全体のマークアップを閉じるまでメモリに持つことになる。予算を超えたら、
// 読んでいる位置から遠い章から放す。先読みの範囲が欲しい章は放さない。

import { useCallback, useRef } from "react";
import { getChapter, getChaptersBatch } from "../api";
import type { ChapterContent } from "../types/epub";

/**
 * 読み込み側が今の状態について知っておく必要のあること。useEpub がこの ref を新しく保つ。
 * これを通して読むので、下のコールバックは変わらないまま、古いクロージャで動くことがない。
 */
export interface ChapterLoaderContext {
  bookPath: string | null;
  totalChapters: number;
  /** リーダーがいるスパインの番号。先読みの範囲がついていくように */
  currentChapter: number;
  /** 利用者が先に用意しておきたいページ送りの回数 */
  prerenderAhead: number;
}

// 見えている章の周りの先読みの範囲 (スパインの項目)。固定レイアウトの本の見開きは、1 回の
// ページ送りで 2 つの項目を使う。範囲は、先に用意するページ送りの回数とともに広がる。
const PREFETCH_AHEAD_MIN = 12;
const PREFETCH_BEHIND = 2;
const PREFETCH_BATCH = 6;
/**
 * 持っておく章のマークアップの量。UTF-16 のコード単位 (1 つ 2 バイトなので約 16 MB)。
 * 長編小説の章は数万、漫画のページは数百。
 */
export const MAX_CACHED_CHARS = 8 * 1024 * 1024;

/**
 * 残りが `budget` に収まるように放す、キャッシュした章。`current` から遠いものから放し、
 * `keep` 章以内のものは放さない。
 */
export function chaptersToEvict(
  sizes: ReadonlyMap<number, number>,
  current: number,
  keep: number,
  budget: number
): number[] {
  let total = 0;
  for (const size of sizes.values()) total += size;
  if (total <= budget) return [];
  const out: number[] = [];
  const farthestFirst = [...sizes.keys()]
    .filter((index) => Math.abs(index - current) > keep)
    .sort((a, b) => Math.abs(b - current) - Math.abs(a - current));
  for (const index of farthestFirst) {
    if (total <= budget) break;
    total -= sizes.get(index) ?? 0;
    out.push(index);
  }
  return out;
}

export function useChapterLoader(ctxRef: React.RefObject<ChapterLoaderContext>) {
  const cacheRef = useRef<Map<number, ChapterContent>>(new Map());
  /** キャッシュ中のマークアップの合計文字数。予算内の間は退避計算を省く */
  const cachedCharsRef = useRef(0);
  /**
   * 届く途中の章の取得 (要るときのものも先読みも)。先読みがまだ動いている間に着いたページは、
   * Rust 側に 2 回目を頼まずにそれを待つ。
   */
  const requestsRef = useRef<Map<number, Promise<ChapterContent>>>(new Map());
  const prefetchRef = useRef<{ busy: boolean; direction: 1 | -1; lastChapter: number; failed: Set<number> }>({
    busy: false,
    direction: 1,
    lastChapter: 0,
    failed: new Set(),
  });

  /** 章をキャッシュに入れ、予算を超えたら遠いものを放す。 */
  const keep = useCallback(
    (chapters: [number, ChapterContent][]) => {
      const cache = cacheRef.current;
      for (const [index, chapter] of chapters) {
        const previous = cache.get(index);
        if (previous) cachedCharsRef.current -= previous.content.length;
        cache.set(index, chapter);
        cachedCharsRef.current += chapter.content.length;
      }
      if (cachedCharsRef.current <= MAX_CACHED_CHARS) return;
      const { currentChapter, prerenderAhead } = ctxRef.current;
      const sizes = new Map<number, number>();
      for (const [index, chapter] of cache) sizes.set(index, chapter.content.length);
      const nearby = Math.max(PREFETCH_AHEAD_MIN, prerenderAhead * 2 + 4);
      for (const index of chaptersToEvict(sizes, currentChapter, nearby, MAX_CACHED_CHARS)) {
        const evicted = cache.get(index);
        if (evicted) {
          cachedCharsRef.current -= evicted.content.length;
          cache.delete(index);
        }
      }
    },
    [ctxRef]
  );

  const loadChapter = useCallback((path: string, index: number): Promise<ChapterContent> => {
    const cached = cacheRef.current.get(index);
    if (cached) return Promise.resolve(cached);
    const pending = requestsRef.current.get(index);
    if (pending) return pending;

    const request = getChapter(path, index)
      .then((chapter) => {
        if (ctxRef.current.bookPath === path) keep([[index, chapter]]);
        return chapter;
      })
      .finally(() => {
        if (requestsRef.current.get(index) === request) requestsRef.current.delete(index);
      });
    requestsRef.current.set(index, request);
    return request;
  }, [ctxRef, keep]);

  const prefetchAround = useCallback(function pump() {
    const state = prefetchRef.current;
    if (state.busy) return;
    const { bookPath, totalChapters: total, currentChapter: current, prerenderAhead } = ctxRef.current;
    if (!bookPath || total === 0) return;

    const ahead = Math.max(PREFETCH_AHEAD_MIN, prerenderAhead * 2 + 4);
    const wanted: number[] = [];
    for (let d = 1; d <= ahead; d++) wanted.push(current + d * state.direction);
    for (let d = 1; d <= PREFETCH_BEHIND; d++) wanted.push(current - d * state.direction);
    const indices = wanted
      .filter((i) => i >= 0 && i < total && !cacheRef.current.has(i) && !requestsRef.current.has(i) && !state.failed.has(i))
      .slice(0, PREFETCH_BATCH);
    if (indices.length === 0) return;

    state.busy = true;
    let received = 0;
    const batch = getChaptersBatch(bookPath, indices).then(
      (chapters) => {
        if (ctxRef.current.bookPath === bookPath) {
          keep(Object.entries(chapters).map(([key, chapter]) => [parseInt(key, 10), chapter]));
          // Rust 側が渡せなかった章は、もう頼まない
          for (const index of indices) {
            if (chapters[index]) received += 1;
            else state.failed.add(index);
          }
        }
        return chapters;
      }
    );
    // まとまりの各章をそれぞれの要求として見せ、そのどれかを要るときに読み込むときは、2
    // 回目を取りに行かずにこのまとまりに加わるようにする
    const singles = indices.map((index) => {
      const single = batch.then((chapters) => {
        const chapter = chapters[index];
        if (!chapter) throw new Error(`Chapter ${index} was not returned`);
        return chapter;
      });
      single.catch(() => undefined); // 失敗は受け取る側がそれぞれ扱う
      requestsRef.current.set(index, single);
      return single;
    });
    batch
      .catch((e) => console.error("Failed to preload chapters:", e))
      .finally(() => {
        indices.forEach((index, i) => {
          if (requestsRef.current.get(index) === singles[i]) requestsRef.current.delete(index);
        });
        state.busy = false;
        // Rust 側が渡し続けている間だけ続ける (失敗で空回りしない)
        if (received > 0 && ctxRef.current.bookPath === bookPath) pump();
      });
  }, [ctxRef, keep]);

  /** 違う章が見えるようになるたびに呼ぶ。 */
  const trackChapterChange = useCallback(
    (chapterIndex: number) => {
      const state = prefetchRef.current;
      if (chapterIndex !== state.lastChapter) state.direction = chapterIndex > state.lastChapter ? 1 : -1;
      state.lastChapter = chapterIndex;
      prefetchAround();
    },
    [prefetchAround]
  );

  /** すべてを忘れる。違う本か、本が無くなった。 */
  const reset = useCallback(() => {
    cacheRef.current = new Map();
    cachedCharsRef.current = 0;
    requestsRef.current.clear();
    prefetchRef.current = { busy: false, direction: 1, lastChapter: 0, failed: new Set() };
  }, []);

  /** 取得済みの章をキャッシュに入れる (開いたときの最初の章)。 */
  const cacheChapter = useCallback(
    (index: number, chapter: ChapterContent) => {
      keep([[index, chapter]]);
    },
    [keep]
  );

  /** 進む向き。どの隣を用意する価値があるかを決める。 */
  const direction = useCallback((): 1 | -1 => prefetchRef.current.direction, []);

  return { loadChapter, trackChapterChange, cacheChapter, direction, reset };
}
