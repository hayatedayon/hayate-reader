// 用意した章のビュー。どれがあるか、読んでいる位置の周りにどれが欲しいか、そして 1 つを
// 画面に差し替えること。
//
// 章は隠した「ビュー」として用意し (../reader/views.ts)、表示を切り替えて見せるので、
// ページ送りが読み込みやレイアウトを待つことはない。このフックはその登録と、登録を
// 埋める行列を持つ。どのビューをどのページで出すかは ./useEpub.ts が決め、決まったらここを
// 呼ぶ。
//
// ほかのサブフックと同じ理由で、すべてを ref に持ち、文脈の ref を通して読む。
// コールバックは読み込みの処理やアニメーションのフレームから呼ばれ、古いクロージャで
// 動いてはならない。

import { useCallback, useEffect, useRef } from "react";
import type { ChapterContent } from "../types/epub";
import type { ThemeSettings } from "./useTheme";
import { resolveThemeColors } from "./useTheme";
import { getFixedSpreadRange } from "../reader/rendition";
import { getReflowPaneWidth } from "../reader/pagination";
import { joinsSpread, maxPaneWidth, reflowLayoutKey } from "../reader/chapterHtml";
import { buildFixedView, buildReflowView, destroyView, type ViewContext } from "../reader/views";
import type { BookState, ChapterView, ReflowLayout, ViewportSize } from "../reader/types";
import type { StartPosition } from "../reader/chapterPosition";
import { rangesAhead, turnsThrough, type ViewRange } from "../reader/prerender";

/** 同時に読み込み・組んでいるビューの数 (pumpBuilds を参照) */
const MAX_CONCURRENT_BUILDS = 3;

/** 1 つのビューとして欲しいスパインの項目の範囲。 */
export type WantedView = ViewRange;

/**
 * 登録がリーダーについて知っておく必要のあること。useEpub がこの ref を新しく保つ。
 * ChapterLoaderContext の説明を参照。
 */
export interface ChapterViewsContext {
  book: BookState;
  settings: ThemeSettings;
  /** ビューを組む要素 */
  container: HTMLDivElement | null;
  /** リーダーがいるスパインの番号。ビューはこの周りに置く */
  currentChapter: number;
  isChapterPrePaginated: (index: number) => boolean;
  isSpreadActive: () => boolean;
  /** 固定レイアウトの章のページの大きさ。章かパッケージから */
  chapterViewport: (chapter: ChapterContent) => ViewportSize;
  loadChapter: (path: string, index: number) => Promise<ChapterContent>;
  /** リーダーの進む向き。その先のビューを用意するため */
  direction: () => 1 | -1;
  /** リフローの章のページ数。数え終えたら */
  pageCount: (index: number) => number | undefined;
}

export function useChapterViews(ctxRef: React.RefObject<ChapterViewsContext>) {
  /** 入れ物に置いておくビュー。見えている章と、その隣 */
  const viewsRef = useRef<Map<number, ChapterView>>(new Map());
  /** 組み終えたらすぐに出すビュー */
  const pendingViewRef = useRef<{ view: ChapterView; startPage: StartPosition } | null>(null);
  /**
   * 今画面にあるビューと番号。画像の展開が済んだとき、最後に頼んだ差し替えだけが効くように
   */
  const visibleViewRef = useRef<ChapterView | null>(null);
  const detachedViewsRef = useRef(new Set<ChapterView>());
  const swapSeqRef = useRef<number>(0);
  /**
   * 見えているビューの周りに欲しいビュー (近いものから)、章をまだ読み込んでいるもの、
   * 新しく組み始める行列の動かし手
   */
  const wantedViewsRef = useRef<WantedView[]>([]);
  const loadingViewsRef = useRef<Set<number>>(new Set());
  const pumpBuildsRef = useRef<() => void>(() => {});

  const viewCtxRef = useRef<ViewContext>({
    get settings() {
      return ctxRef.current.settings;
    },
    get writingMode() {
      return ctxRef.current.book.writingMode;
    },
    get forceWritingMode() {
      const { writingMode, ownWritingMode } = ctxRef.current.book;
      return writingMode !== ownWritingMode;
    },
    get pageDirection() {
      return ctxRef.current.book.pageDirection;
    },
    get reversePageDirection() {
      const { pageDirection, ownPageDirection } = ctxRef.current.book;
      return pageDirection !== ownPageDirection;
    },
    get fixedView() {
      return ctxRef.current.book.fixedView;
    },
    get language() {
      return ctxRef.current.book.bookInfo?.metadata.language ?? "";
    },
    get spine() {
      return ctxRef.current.book.bookInfo?.spine ?? [];
    },
    chapterViewport: (chapter) => ctxRef.current.chapterViewport(chapter),
    onViewReady: () => pumpBuildsRef.current(),
  });

  /**
   * 今のレイアウトのすべてのビューが共有する大きさと、用意したビューが古くなったと判断する
   * 2 つの鍵。`layoutKey` はページの区切りを変えるものすべて (ページ数はこれに属する)、
   * `viewKey` はそれに加えて文書に焼き込むそのほかのすべて。
   */
  const getReflowLayout = useCallback((): ReflowLayout | null => {
    const { container, book, settings, isSpreadActive } = ctxRef.current;
    if (!container || !book.bookInfo) return null;
    // style の flex は隠した状態のクラスに勝つので、React が見せる前に測っても入れ物は
    // 本当の大きさを持つ
    container.style.display = "flex";
    container.style.justifyContent = "center";
    container.style.alignItems = "center";
    container.style.position = "relative";
    const containerWidth = container.clientWidth;
    const containerHeight = container.clientHeight;
    const spreadActive = isSpreadActive();
    // リフローの本文の見開きは、1 ページずつの 2 つの枠か、1 枚の続いたページとして
    // 出すときは両方の幅の 1 つの枠
    const joined = spreadActive && joinsSpread(book.writingMode, settings);
    const textPanes = spreadActive && !joined ? 2 : 1;
    // 本文の枠の大きさでページ数が決まる。本全体の数をそろえておく
    const pageWidth = getReflowPaneWidth(
      containerWidth,
      containerHeight,
      spreadActive ? 2 : 1,
      settings.pageWidth,
      maxPaneWidth(book.writingMode, settings, textPanes === 2 ? "left" : "single")
    );
    const textPaneWidth = joined ? pageWidth * 2 : pageWidth;
    // テーマの名前ではなく色を使う。自作のテーマを編集しても id は変わらないため
    const colors = resolveThemeColors(settings);
    const layoutKey = [
      book.bookPath,
      book.writingMode,
      Math.round(textPaneWidth),
      containerHeight,
      // 見開きのページは片側に中央の余白を持ち、1 ページだけのときは持たない
      textPanes,
      reflowLayoutKey(settings),
    ].join("|");
    const alignment = spreadActive && book.fixedSpreadShifted;
    const dpr = typeof window !== "undefined" ? Math.round((window.devicePixelRatio || 1) * 1000) : 1000;
    const viewKey = `${layoutKey}|${colors.background}|${colors.text}|${colors.link}|${containerWidth}|${dpr}|${spreadActive ? 2 : 1}|${alignment}|${book.fixedView}|${book.pageDirection}`;
    return { container, containerWidth, containerHeight, spreadActive, textPanes, textPaneWidth, layoutKey, viewKey };
  }, [ctxRef]);

  const discardView = useCallback((view: ChapterView) => {
    destroyView(view);
    detachedViewsRef.current.delete(view);
    if (viewsRef.current.get(view.chapterIndex) === view) viewsRef.current.delete(view.chapterIndex);
    if (pendingViewRef.current?.view === view) pendingViewRef.current = null;
    if (visibleViewRef.current === view) visibleViewRef.current = null;
    pumpBuildsRef.current();
  }, []);

  const discardAllViews = useCallback(() => {
    [...viewsRef.current.values(), ...detachedViewsRef.current].forEach(discardView);
  }, [discardView]);

  /** `range` のビューを組んで登録する。 */
  const buildView = useCallback(
    (chapters: ChapterContent[], range: WantedView, layout: ReflowLayout): ChapterView => {
      const view = range.fixed
        ? buildFixedView(chapters[0], chapters[1], range.start, layout, viewCtxRef.current)
        : buildReflowView(chapters[0], range.start, layout, viewCtxRef.current);
      viewsRef.current.set(range.start, view);
      return view;
    },
    []
  );

  /**
   * `view` の周りに欲しいビュー。進む向きに `prerenderAhead` 回のページ送りの分
   * (続く見開きの読み込みが重なるように。章の数え方は ../reader/prerender.ts) と、後ろに
   * 1 つ。
   */
  const neighbourRanges = useCallback(
    (view: ChapterView, layout: ReflowLayout): WantedView[] => {
      const { book, settings, isChapterPrePaginated, direction, pageCount } = ctxRef.current;
      if (!book.bookInfo) return [];
      const spine = book.bookInfo.spine;
      const total = book.bookInfo.total_chapters;
      const rangeAt = (index: number): WantedView => {
        const fixed = isChapterPrePaginated(index);
        const range =
          fixed && layout.spreadActive
            ? getFixedSpreadRange(
                spine,
                index,
                book.pageDirection,
                isChapterPrePaginated,
                book.fixedSpreadShifted,
                book.pageDirection !== book.ownPageDirection
              )
            : { start: index, count: 1 };
        return { ...range, fixed };
      };
      const travel = direction();
      const out: WantedView[] = rangesAhead(
        { start: view.chapterIndex, count: view.count },
        total,
        travel,
        settings.prerenderAhead,
        rangeAt,
        (range) => turnsThrough(range, pageCount(range.start))
      );
      const behind = travel > 0 ? view.chapterIndex - 1 : view.chapterIndex + view.count;
      if (behind >= 0 && behind < total) out.push(rangeAt(behind));
      return out;
    },
    [ctxRef]
  );

  /**
   * 欲しいビューを近いものから、いくつかずつ組み始める。次のページがいちばん早く用意でき、
   * 先に多くのページ送りを用意するときも、いっぺんに並んだ読み込みで
   * メインスレッドがあふれない。
   */
  const pumpBuilds = useCallback(() => {
    const { book, loadChapter } = ctxRef.current;
    if (!book.bookInfo || !book.bookPath) return;
    const bookPath = book.bookPath;
    const layout = getReflowLayout();
    const current = viewsRef.current.get(ctxRef.current.currentChapter);
    if (!layout || !current || current.viewKey !== layout.viewKey) return;

    let inFlight = loadingViewsRef.current.size;
    viewsRef.current.forEach((view) => {
      if (!view.ready) inFlight += 1;
    });

    for (const range of wantedViewsRef.current) {
      if (inFlight >= MAX_CONCURRENT_BUILDS) break;
      if (viewsRef.current.has(range.start) || loadingViewsRef.current.has(range.start)) continue;
      inFlight += 1;
      loadingViewsRef.current.add(range.start);

      const indices = range.count === 2 ? [range.start, range.start + 1] : [range.start];
      Promise.all(indices.map((i) => loadChapter(bookPath, i)))
        .then((chapters) => {
          loadingViewsRef.current.delete(range.start);
          // まだ欲しいか: 同じ本とレイアウトで、見えているものの近くにあり、その間に
          // 組まれていない
          const now = getReflowLayout();
          const shown = viewsRef.current.get(ctxRef.current.currentChapter);
          if (!now || !shown || ctxRef.current.book.bookPath !== bookPath || shown.viewKey !== now.viewKey) return;
          if (layout.viewKey !== now.viewKey) {
            pumpBuildsRef.current();
            return;
          }
          if (viewsRef.current.has(range.start) || !wantedViewsRef.current.some((r) => r.start === range.start)) {
            pumpBuildsRef.current();
            return;
          }
          buildView(chapters, range, now);
        })
        .catch((err) => {
          loadingViewsRef.current.delete(range.start);
          console.error("Failed to prepare chapter:", err);
          pumpBuildsRef.current();
        });
    }
  }, [ctxRef, getReflowLayout, buildView]);

  useEffect(() => {
    pumpBuildsRef.current = pumpBuilds;
  }, [pumpBuilds]);

  /**
   * `view` の周りのビューを用意し、そこへすぐ移れるようにする (押しっぱなしの矢印キーが
   * 読み込みやレイアウトを待たない)。もう近くにないものは落とす。
   */
  const prerenderNeighbours = useCallback(
    (view: ChapterView) => {
      const layout = getReflowLayout();
      if (!layout) return;
      const wanted = neighbourRanges(view, layout);
      const keep = new Set([view.chapterIndex, ...wanted.map((range) => range.start)]);
      // 画面にまだあるビューは、覆われた後で差し替えが落とす
      const visible = visibleViewRef.current;
      viewsRef.current.forEach((other) => {
        if (!keep.has(other.chapterIndex) && other !== visible) discardView(other);
      });
      wantedViewsRef.current = wanted;
      pumpBuilds();
    },
    [getReflowLayout, neighbourRanges, discardView, pumpBuilds]
  );

  /**
   * 見た目の差し替え。画像をここで展開し直し (隠したビューの展開したデータは、用意した後で
   * 捨てられていることがある)、新しいビューが描かれるまで前のビューを上に残す。ページと
   * ページの間に入れ物の背景が見えることはない。
   */
  const swapIn = useCallback(
    (view: ChapterView) => {
      const seq = ++swapSeqRef.current;
      const previous = visibleViewRef.current;
      const reveal = () => {
        if (seq !== swapSeqRef.current || view.discarded) return;
        if (previous && previous !== view && !previous.discarded) {
          previous.row.style.zIndex = "1";
          delete previous.row.dataset.activeChapterView;
        }
        view.row.style.zIndex = "0";
        view.row.style.visibility = "";
        view.row.dataset.activeChapterView = "";
        visibleViewRef.current = view;
        for (const detached of detachedViewsRef.current) {
          if (detached !== previous) discardView(detached);
        }
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            // この 2 つのフレームは、届くまで長くかかることがある。ウィンドウが
            // 表示されていないか隠れている間は rAF が回らず、開いたダイアログがまさにそうす
            // る。動くころには新しい描画がこのビューを置き換えているかもしれず、
            // 置き換えたものはここでは単なる「ほかの」ビューに見える。それを捨てると、
            // リーダーは空の背景に残され、ページを組み直すものが何も無くなる。
            // 後始末をしてよいのは、まだ今のものであるビューだけで、何かが
            // 待っているビューは残り物ではない。
            if (seq !== swapSeqRef.current || view.discarded) return;
            detachedViewsRef.current.forEach(discardView);
            viewsRef.current.forEach((other) => {
              if (other === view || pendingViewRef.current?.view === other) return;
              other.row.style.visibility = "hidden";
              if (!wantedViewsRef.current.some((range) => range.start === other.chapterIndex)) discardView(other);
            });
          });
        });
      };
      const images = view.iframes.flatMap((iframe) => Array.from(iframe.contentDocument?.images ?? []));
      if (images.length === 0) {
        reveal();
      } else {
        void Promise.all(images.map((img) => img.decode().catch(() => undefined))).then(reveal);
      }
    },
    [discardView]
  );

  /**
   * 古いレイアウトのビューをすべて消す。`fresh` なら同じレイアウトのものも作り直す。
   * ページを組み直す間は、画面にあるビューを登録から外し、差し替えまで表示しておく。
   */
  const dropStale = useCallback(
    (layout: ReflowLayout, fresh: boolean, keepVisible: boolean = false) => {
      if (fresh || !keepVisible) wantedViewsRef.current = [];
      if (!keepVisible) detachedViewsRef.current.forEach(discardView);
      const visible = visibleViewRef.current;
      if (!keepVisible && visible) discardView(visible);
      viewsRef.current.forEach((view) => {
        if (!fresh && view.viewKey === layout.viewKey) return;
        if (view === visible && keepVisible) {
          viewsRef.current.delete(view.chapterIndex);
          detachedViewsRef.current.add(view);
        } else {
          discardView(view);
        }
      });
      Array.from(layout.container.children).forEach((el) => {
        if (!(el instanceof HTMLElement) || el.dataset.chapterView === undefined) el.remove();
      });
    },
    [discardView]
  );

  /** `start` から始まる、今のレイアウトの用意できたビュー (あれば)。 */
  const readyView = useCallback(
    (start: number): ChapterView | undefined => {
      const view = viewsRef.current.get(start);
      const layout = getReflowLayout();
      return view?.ready && layout && view.viewKey === layout.viewKey ? view : undefined;
    },
    [getReflowLayout]
  );

  /** `start` のために用意したビュー。用意できたかどうかにかかわらず。 */
  const viewAt = useCallback((start: number) => viewsRef.current.get(start), []);

  /** `view` を組み終えるのを待ち、頼まれた開く場所で `show` を呼ぶ。 */
  const setPending = useCallback((view: ChapterView, startPage: StartPosition, show: (start: StartPosition) => void) => {
    pendingViewRef.current = { view, startPage };
    view.onReady = () => {
      const pending = pendingViewRef.current;
      if (pending?.view === view) show(pending.startPage);
    };
  }, []);

  /** 組んでいる途中のビューが頼まれた開く場所 (あれば)。 */
  const pendingStart = useCallback((): StartPosition | undefined => pendingViewRef.current?.startPage, []);

  /** 出すのを待っているものはもう無い。ビューを画面に出したところ。 */
  const clearPending = useCallback(() => {
    pendingViewRef.current = null;
  }, []);

  /** すべてのビューと、組んでいる途中のすべてを忘れる (本を閉じたときなど)。 */
  const reset = useCallback(() => {
    swapSeqRef.current += 1;
    wantedViewsRef.current = [];
    loadingViewsRef.current.clear();
    discardAllViews();
  }, [discardAllViews]);

  return {
    getReflowLayout,
    buildView,
    dropStale,
    readyView,
    viewAt,
    prerenderNeighbours,
    swapIn,
    setPending,
    pendingStart,
    clearPending,
    reset,
  };
}
