// 縦スクロールの表示 (reader/scrollView.ts) を持つ。コミック・固定レイアウトのページを縦に
// 続けて並べ、スクロールで読む。ビューを差し替える今までの表示 (窓に収める・幅に合わせる)
// とは別に、スクロールする枠を入れ物の中に 1 つ置く。
//
// useChapterDisplay の showLocation が、この表示の本ならここへ回す (`show`)。いま読んでいる
// ページが変わるたびに useEpub に知らせ (`reportPage`)、位置スライダー・読書位置・しおり・
// 残りのページ・次の巻の案内は、ほかの固定ページと同じ道を通る (ページ 1 つ = スパインの項目 1 つ)。

import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getChaptersBatch } from "../api";
import type { ChapterContent } from "../types/epub";
import { ScrollView } from "../reader/scrollView";
import type { PanIntent, ZoomAction } from "../reader/pageZoom";
import type { BookState, ViewportSize } from "../reader/types";
import type { ThemeSettings } from "./useTheme";
import { DEFAULT_VIEWPORT, parseViewportMeta } from "../reader/rendition";

export interface ScrollModeContext {
  book: BookState;
  settings: ThemeSettings;
  /** スクロールする枠を置く入れ物 */
  container: HTMLDivElement | null;
  loadChapter: (path: string, index: number) => Promise<ChapterContent>;
  /** ページの文書が宣言する大きさ (文書、無ければ本の指定) */
  chapterViewport: (chapter: ChapterContent) => ViewportSize;
  /** 持っているページの iframe (見えているビューの iframe として覚える) */
  setIframes: (iframes: HTMLIFrameElement[]) => void;
  /** いま読んでいるページが変わった */
  reportPage: (index: number) => void;
}

/** 画面が見る、縦スクロールの状態 */
export interface ScrollModeState {
  /** 縦スクロールの表示を出している */
  active: boolean;
  /** 幅の倍率 (1 が窓の幅) */
  zoom: number;
}

const OFF: ScrollModeState = { active: false, zoom: 1 };

/** Rust 側 (lib.rs の block_pinch_zoom) が送るタッチパッドのピンチ */
interface TouchpadPinch {
  phase: "begin" | "update" | "end";
  scale: number;
  x: number;
  y: number;
}

export function useScrollMode(ctxRef: React.RefObject<ScrollModeContext>) {
  const viewRef = useRef<ScrollView | null>(null);
  /** どの本のビューか。本が替わったら作り直す */
  const bookRef = useRef<string | null>(null);
  const [state, setState] = useState<ScrollModeState>(OFF);

  const setActive = useCallback((zoom: number | null) => {
    setState((prev) => {
      const next = zoom === null ? OFF : { active: true, zoom };
      return prev.active === next.active && prev.zoom === next.zoom ? prev : next;
    });
  }, []);

  /** 縦スクロールの表示をやめる (別の表示へ・本を替える・閉じる) */
  const destroy = useCallback(() => {
    viewRef.current?.destroy();
    viewRef.current = null;
    bookRef.current = null;
    setActive(null);
  }, [setActive]);

  /** この本は縦スクロールの表示か */
  const wanted = useCallback((): boolean => {
    const { book } = ctxRef.current;
    return book.canChooseFixedView && book.fixedView === "scroll";
  }, [ctxRef]);

  const options = useCallback(() => {
    const ctx = ctxRef.current;
    const info = ctx.book.bookInfo!;
    const book = ctx.book;
    return {
      settings: ctx.settings,
      writingMode: book.writingMode,
      pageDirection: book.pageDirection,
      language: info.metadata.language ?? "",
      fallback: {
        width: book.viewportWidth ?? DEFAULT_VIEWPORT.width,
        height: book.viewportHeight ?? DEFAULT_VIEWPORT.height,
      },
    };
  }, [ctxRef]);

  /**
   * ページ `index` を窓の上端に出す。ビューがまだ無ければ作る。`force` は設定や窓の大きさが
   * 変わった (描き直す) こと: 読んでいる線を保ったまま組み直す。
   */
  const show = useCallback(
    (index: number, force: boolean) => {
      const ctx = ctxRef.current;
      const { bookInfo, bookPath } = ctx.book;
      const container = ctx.container;
      if (!bookInfo || !bookPath || !container) return;
      if (viewRef.current && bookRef.current !== bookPath) destroy();
      let view = viewRef.current;
      if (!view) {
        view = new ScrollView({
          ...options(),
          container,
          total: bookInfo.total_chapters,
          load: (i) => ctxRef.current.loadChapter(bookPath, i),
          sizeOf: (chapter) => ctxRef.current.chapterViewport(chapter),
          loadSizes: async (indices) => {
            const chapters = await getChaptersBatch(bookPath, indices);
            const sizes = new Map<number, ViewportSize>();
            for (const [key, chapter] of Object.entries(chapters)) {
              const declared = parseViewportMeta(chapter.content);
              if (declared) sizes.set(Number(key), declared);
            }
            return sizes;
          },
          onPage: (page) => ctxRef.current.reportPage(page),
          onIframes: (iframes) => ctxRef.current.setIframes(iframes),
          onZoom: (zoom) => setActive(zoom),
        });
        viewRef.current = view;
        bookRef.current = bookPath;
        setActive(1);
        view.show(index);
        return;
      }
      if (force) {
        view.reconfigure(options());
        // 読んでいるページへ戻るだけなら、読んでいた線のまま
        if (index === view.page) return;
      }
      view.show(index);
    },
    [ctxRef, destroy, options, setActive]
  );

  // ---- 移動・拡大 (usePageZoom と同じ形) ----

  const step = useCallback((direction: 1 | -1): boolean => viewRef.current?.step(direction) ?? false, []);
  const stepIntent = useCallback((intent: PanIntent): boolean => viewRef.current?.stepIntent(intent) ?? false, []);
  const wheel = useCallback((event: WheelEvent): boolean => viewRef.current?.wheel(event) ?? false, []);
  const zoom = useCallback((action: ZoomAction): boolean => {
    const view = viewRef.current;
    if (!view) return false;
    view.zoomAction(action);
    return true;
  }, []);
  const beginPan = useCallback((x: number, y: number): boolean => {
    const view = viewRef.current;
    if (!view) return false;
    view.beginPan(x, y);
    return true;
  }, []);
  const movePan = useCallback((x: number, y: number) => viewRef.current?.movePan(x, y), []);
  const endPan = useCallback(() => viewRef.current?.endPan(), []);

  // タッチパッドのピンチ
  useEffect(() => {
    let from = 1;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen<TouchpadPinch>("touchpad-pinch", ({ payload }) => {
      const view = viewRef.current;
      if (!view) return;
      if (payload.phase === "begin") from = view.zoomLevel;
      else if (payload.phase === "update") view.pinch(from, payload.scale, payload.x);
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {
        // アプリの外 (Vite の開発サーバーだけ) では、受けるものが何も無い
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // 画面から外れるときに、持っているページを放す
  useEffect(
    () => () => {
      viewRef.current?.destroy();
      viewRef.current = null;
    },
    []
  );

  return {
    scrollMode: state,
    scroll: { wanted, show, destroy, step, stepIntent, wheel, zoom, beginPan, movePan, endPan, active: () => viewRef.current !== null },
  };
}
