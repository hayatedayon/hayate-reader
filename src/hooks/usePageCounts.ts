// 本全体のページを数える。ページ番号と位置スライダーのため。
//
// 組んであるのは画面の章だけなので、残りは裏で測る。リフローの章をそれぞれ 1 回、
// 見えている本文の枠と同じ大きさの画面の外の iframe に描いて段を数える。アイドルの
// コールバック 1 回につき 1 章で、読むのを待たせない。固定レイアウトの章は定義から 1
// ページで、測る手間は無い。
//
// 数はレイアウトの鍵 (本、枠の大きさ、フォントの設定、書字方向) に属する。どれもページの
// 区切りを変えるため。鍵が変わったら数を捨てて測り直す。セッションの番号で、
// 動いている途中の測定は、新しい鍵に対して書かずに結果を捨てる。

import { useCallback, useEffect, useRef, useState } from "react";
import type { ChapterContent } from "../types/epub";
import type { ThemeSettings } from "./useTheme";
import { chapterIsImageOnly } from "../reader/content";
import { calculateTotalPages } from "../reader/pagination";
import { cleanupIframe, createChapterIframe } from "../reader/views";
import type { WritingMode } from "../reader/types";
import type { PaneSide } from "../reader/chapterHtml";

/**
 * 同時に測る章の数。1 章を測る時間の半分ほどは、アイドルのコールバックと章の読み込みと
 * iframe の読み込みを待っているだけなので、2 章を重ねると待ちが重なって全体が速くなる。
 * 画面の外の iframe はその分だけ増える
 */
const MEASURERS = 2;

/** 測っている途中の数を画面に渡す間隔 */
const PUBLISH_EVERY_MS = 250;

/** 壊れた文書 1 つで、測定全体を止めない。 */
const MEASURE_TIMEOUT_MS = 15000;

/**
 * 測るのに要る、今の状態について知っておくこと。useEpub がこの ref を新しく保つ。
 * ChapterLoaderContext の説明を参照。
 */
export interface PageCountsContext {
  bookPath: string | null;
  totalChapters: number;
  /** リーダーがいるスパインの番号。最初に測り、その番号が最初に落ち着くようにする */
  currentChapter: number;
  settings: ThemeSettings;
  /**
   * 利用者が、本の指定と違う書字方向を選んだ。書字方向から決まり、レイアウトの鍵はそちらを
   * 持つ
   */
  forceWritingMode: boolean;
  /** 本の言語。画面に出すビューと同じく、言語を書いていない章の文書に使う */
  language: string;
  isChapterPrePaginated: (index: number) => boolean;
  loadChapter: (path: string, index: number) => Promise<ChapterContent>;
}

const idle = () =>
  new Promise<void>((resolve) => {
    if ("requestIdleCallback" in window) window.requestIdleCallback(() => resolve(), { timeout: 1000 });
    else setTimeout(resolve, 50);
  });

export function usePageCounts(ctxRef: React.RefObject<PageCountsContext>) {
  const countsRef = useRef<(number | undefined)[]>([]);
  const [pageCounts, setPageCounts] = useState<(number | undefined)[]>([]);
  const keyRef = useRef<string>("");
  const sessionRef = useRef<number>(0);
  const runningRef = useRef<boolean>(false);
  const hostRef = useRef<HTMLDivElement | null>(null);
  /** 測定中の iframe とタイマーをすぐ片付けるための解除関数 */
  const activeCleanupsRef = useRef<Set<() => void>>(new Set());

  const cancelActiveMeasurements = useCallback(() => {
    const active = activeCleanupsRef.current;
    if (active.size === 0) return;
    const cleanups = Array.from(active);
    active.clear();
    for (const cancel of cleanups) cancel();
  }, []);

  useEffect(() => {
    return () => {
      sessionRef.current += 1;
      runningRef.current = false;
      cancelActiveMeasurements();
      hostRef.current?.remove();
      hostRef.current = null;
    };
  }, [cancelActiveMeasurements]);

  const publish = useCallback(() => {
    setPageCounts([...countsRef.current]);
  }, []);

  /**
   * 測っている途中の数は、PUBLISH_EVERY_MS に 1 回だけ画面に渡す。渡すたびに画面全体を
   * 描き直すので、章ごとには渡さない。すべて測り終えたときの数は必ず渡す (run の publish)。
   */
  const lastPublishRef = useRef<number>(0);
  const publishSoon = useCallback(() => {
    const now = performance.now();
    if (now - lastPublishRef.current < PUBLISH_EVERY_MS) return;
    lastPublishRef.current = now;
    publish();
  }, [publish]);

  /** すべての数を捨て、動いている途中の測定を止める。`key` は新しいレイアウト。 */
  const reset = useCallback(
    (key: string) => {
      sessionRef.current += 1;
      runningRef.current = false;
      keyRef.current = key;
      countsRef.current = new Array<number | undefined>(ctxRef.current.totalChapters).fill(undefined);
      cancelActiveMeasurements();
      hostRef.current?.remove();
      hostRef.current = null;
      publish();
    },
    [ctxRef, cancelActiveMeasurements, publish]
  );

  /**
   * 本物として描いたばかりの章の数を記録する。見えている描画は、その章については正しい。
   * 本物の枠を使ったので、裏の測定が出すものより優先する。
   */
  const record = useCallback(
    (index: number, count: number, key: string) => {
      if (key !== keyRef.current) return;
      if (countsRef.current[index] === count) return;
      countsRef.current[index] = count;
      publish();
    },
    [publish]
  );

  /** 章を 1 つ画面の外に組み、ページを数える。 */
  const measureChapter = useCallback(
    (
      chapter: ChapterContent,
      writingMode: WritingMode,
      paneWidth: number,
      paneHeight: number,
      side: PaneSide
    ): Promise<number> => {
      if (chapterIsImageOnly(chapter)) return Promise.resolve(1);

      return new Promise((resolve) => {
        let host = hostRef.current;
        if (!host) {
          host = document.createElement("div");
          host.style.position = "fixed";
          host.style.left = "-100000px";
          host.style.top = "0";
          host.style.visibility = "hidden";
          host.style.pointerEvents = "none";
          document.body.appendChild(host);
          hostRef.current = host;
        }
        host.style.width = `${paneWidth}px`;
        host.style.height = `${paneHeight}px`;

        let timer: ReturnType<typeof setTimeout> | null = null;
        let done = false;
        const finish = (frame: HTMLIFrameElement, count: number) => {
          if (done) return;
          done = true;
          activeCleanupsRef.current.delete(cancel);
          if (timer) clearTimeout(timer);
          cleanupIframe(frame);
          resolve(count);
        };
        const iframe = createChapterIframe(chapter, ctxRef.current.settings, writingMode, {
          forceWritingMode: ctxRef.current.forceWritingMode,
          side,
          paneWidth,
          language: ctxRef.current.language,
        });
        const cancel = () => finish(iframe, 1);
        activeCleanupsRef.current.add(cancel);
        // 画面に出すビューは load の後 2 フレーム待つ (views.ts) が、数えるだけなら描くのを
        // 待たなくてよい。load の時点で画像はそろっている。軽いレイアウト参照で組み方と必要な
        // フォントの読み込みを始め、読み込みが終わってから 1 回だけページを数える。章ごとに 2
        // フレーム (約 33ms) 待たずに済む
        iframe.addEventListener("load", () => {
          if (done) return;
          void iframe.contentDocument?.getElementById("epub-content-wrapper")?.scrollWidth;
          const fonts = iframe.contentDocument?.fonts;
          const measureAndFinish = () => {
            if (done) return;
            finish(iframe, calculateTotalPages(iframe, writingMode));
          };
          void (fonts ? fonts.ready : Promise.resolve()).then(measureAndFinish, measureAndFinish);
        });
        timer = setTimeout(cancel, MEASURE_TIMEOUT_MS);
        host.appendChild(iframe);
      });
    },
    [ctxRef]
  );

  /**
   * すべての章が `key` の数を持つまで、測り始める (または続ける)。`side` は章を出す枠。
   * 見開きの 2 ページは同じ幅の本文を持つので、どちらでも両方の分を数えられる。
   */
  const ensureMeasurement = useCallback(
    (key: string, writingMode: WritingMode, paneWidth: number, paneHeight: number, side: PaneSide) => {
      if (key !== keyRef.current) reset(key);
      if (runningRef.current) return;

      const { bookPath, totalChapters: total } = ctxRef.current;
      if (!bookPath || total === 0) return;
      const session = sessionRef.current;
      runningRef.current = true;

      // まず今の章から先へ測り、次に残りを。ほかの測り手が測っている章は飛ばす
      const measuring = new Set<number>();
      const nextIndex = (): number => {
        const counts = countsRef.current;
        const current = ctxRef.current.currentChapter;
        const open = (i: number) => counts[i] === undefined && !measuring.has(i);
        for (let i = current; i < total; i++) if (open(i)) return i;
        for (let i = 0; i < current; i++) if (open(i)) return i;
        return -1;
      };

      const measureAll = async () => {
        while (session === sessionRef.current) {
          const index = nextIndex();
          if (index < 0) return;
          if (ctxRef.current.isChapterPrePaginated(index)) {
            // 固定レイアウト: スパインの項目 1 つがちょうど 1 ページ
            countsRef.current[index] = 1;
            continue;
          }
          measuring.add(index);
          try {
            await idle();
            if (session !== sessionRef.current) return;
            const chapter = await ctxRef.current.loadChapter(bookPath, index);
            if (session !== sessionRef.current) return;
            const count = await measureChapter(chapter, writingMode, paneWidth, paneHeight, side);
            if (session !== sessionRef.current) return;
            countsRef.current[index] = count;
            publishSoon();
          } finally {
            measuring.delete(index);
          }
        }
      };

      const run = async () => {
        try {
          await Promise.all(Array.from({ length: MEASURERS }, measureAll));
          if (session === sessionRef.current) publish();
        } catch (err) {
          console.error("Failed to measure pages:", err);
        } finally {
          if (session === sessionRef.current) runningRef.current = false;
        }
      };
      void run();
    },
    [ctxRef, reset, measureChapter, publish, publishSoon]
  );

  return { pageCounts, countsRef, ensureMeasurement, record, reset };
}
