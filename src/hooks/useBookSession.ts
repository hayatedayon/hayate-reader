// 本を開く・閉じる。前の本を閉じ、キャッシュと画面のビューを空にし、新しい本の書誌と
// 記録 (読書位置・印) を読んで、前回の場所で最初のビューを出す。
//
// 開くたびに世代 (`loadSeqRef`) を増やし、開いている途中に別の本を開いた・閉じたら、前の
// 開き方は `await` の後で自分が古いと気づいてやめる。ほかのサブフックと同じく、useEpub の
// ref を読む getter の文脈オブジェクトを受け取る。

import { useCallback, useEffect, useRef } from "react";
import { beginBookClient, closeBook, getChapter, openBook, openBookRecords, type BookRecords } from "../api";
import type { Bookmark } from "../reader/annotations";
import { annotationStart } from "../reader/annotations";
import { recordedPosition, type StartPosition } from "../reader/chapterPosition";
import type { Highlight } from "../reader/highlights";
import { canChooseFixedView, canShiftFixedSpread } from "../reader/rendition";
import { restorablePosition } from "../reader/readingState";
import { cleanupIframe } from "../reader/views";
import { chooseWritingMode, detectWritingMode } from "../reader/writingMode";
import { choiceKey } from "../reader/writingModeChoices";
import {
  initialBookState,
  initialNavState,
  type BookState,
  type LoadingState,
  type Locator,
  type NavPosition,
  type NavState,
} from "../reader/types";
import type { ChapterContent, EpubBookInfo, TocItem } from "../types/epub";
import { toReaderError } from "../i18n/errors";
import type { ChapterError } from "./useChapterDisplay";
import type { useAnnotations } from "./useAnnotations";
import type { useReadingState } from "./useReadingState";
import type { useReadingLog } from "./useReadingLog";
import { loadBookSettings } from "../bookSettings";

/**
 * 本を開く・閉じるときに useEpub が持つもの。getter と `setPosition`・`setIframes`・
 * `setBook` は ref を読み書きする。それ以外の関数はどれも変わらないものなので、最初の
 * 描画のものを持ち続けてよい。
 */
export interface BookSessionContext {
  book: BookState;
  /** 本の状態を替える (ref と state の両方) */
  setBook: (state: BookState) => void;
  setPosition: (position: NavPosition) => void;
  /** 見えているビューの iframe。枠の順 */
  iframes: HTMLIFrameElement[];
  setIframes: (iframes: HTMLIFrameElement[]) => void;
  setNavState: (state: NavState) => void;
  setLoadingState: (state: LoadingState) => void;
  setChapterError: (error: ChapterError | null) => void;
  showLocation: (index: number, page: StartPosition, force?: boolean, locate?: Locator) => Promise<void>;
  /** 待っている移動と描画を無効にする (useChapterDisplay) */
  invalidateLocation: () => void;
  /** 読書位置 (useReadingState) と印の書き出し (useAnnotations) */
  reading: Pick<ReturnType<typeof useReadingState>, "openBook" | "closeBook">;
  /** 読んでいた時間と読み終えた回の記録 (useReadingLog) */
  readingLog: Pick<ReturnType<typeof useReadingLog>, "openBook" | "closeBook">;
  annotations: Pick<ReturnType<typeof useAnnotations>, "open" | "close">;
  restoreBookmarks: (saved: Bookmark[], toc: TocItem[], spine: EpubBookInfo["spine"]) => void;
  restoreHighlights: (saved: Highlight[]) => void;
  clearBookmarks: () => void;
  clearHighlights: () => void;
  resetHistory: () => void;
  resetViews: () => void;
  /** 固定ページの拡大を捨てる (usePageZoom) */
  resetPageZoom: () => void;
  /** 縦スクロールの表示を捨てる (useScrollMode) */
  resetScroll: () => void;
  resetLoader: () => void;
  cacheChapter: (index: number, chapter: ChapterContent) => void;
  resetPageCounts: (key: string) => void;
}

/**
 * WebView の初期化時に Rust 側で確定させるクライアント ID。
 * 読み込みごとに単調増加する ID を Rust から受け取るため、WebView 再読み込み後に
 * 要求番号が 1 から戻っても同じ本を開き直せ、旧ページの遅い初回オープンが現行ページを
 * 無効化することもない。
 */
let clientIdPromise: Promise<number> | null = null;
let resolvedClientId: number | undefined;

function getClientId(): Promise<number> {
  if (!clientIdPromise) {
    clientIdPromise = beginBookClient()
      .then((id) => {
        resolvedClientId = id;
        return id;
      })
      .catch((err) => {
        clientIdPromise = null;
        throw err;
      });
  }
  return clientIdPromise;
}

/** Rust 側の `BookStore` と突き合わせる単調増加の要求番号 (再マウントをまたいでも戻らない) */
let nextSessionSeq = 0;

export function useBookSession(ctxRef: React.RefObject<BookSessionContext>) {
  /**
   * 本を開くたび (と閉じるとき) に増やす。開いている途中に別の本を開いた・閉じたら、前の
   * 開き方は `await` の後で自分が古いと気づいてやめる。やめずに続けると、画面の本と
   * 読書位置を記録している本 (useReadingState) が食い違い、画面の本の位置が別の本の
   * 記録として保存される。
   */
  const loadSeqRef = useRef(0);

  /**
   * 本を前回読んだところで開く。Hayate Library が頼んだときは `bookmarkId` のしおりの位置で
   * 開く。
   */
  const loadBook = useCallback(
    async (path: string, options: { bookmarkId?: string } = {}) => {
      const ctx = ctxRef.current;
      const seq = ++nextSessionSeq;
      loadSeqRef.current = seq;
      const superseded = () => seq !== loadSeqRef.current;
      let openedId: number | undefined;
      /**
       * やめた開き方が Rust 側へ登録した本だけを閉じる。オープン失敗時 (`undefined`) や
       * Rust 側で古い要求として登録されなかった場合 (`0`) は何も送らず、別の要求が開き直した
       * 同じパスの本を誤って閉じないようにする
       */
      const abandon = () => {
        if (!openedId) return;
        closeBook(path, openedId, undefined, resolvedClientId).catch(() => {
          // 閉じるときのエラーは無視する
        });
      };
      ctx.setLoadingState({ isLoading: true, error: null });
      ctx.setChapterError(null);

      try {
        const clientId = resolvedClientId ?? (await getClientId());
        if (superseded()) return;

        // 前の本の位置を書き出してから、前の本を閉じる
        ctx.reading.closeBook();
        ctx.readingLog.closeBook();
        ctx.annotations.close();
        const previousPath = ctx.book.bookPath;
        const previousOpenId = ctx.book.bookInfo?.open_id;
        if (previousPath && previousPath !== path && previousOpenId) {
          try {
            await closeBook(previousPath, previousOpenId, undefined, clientId);
          } catch {
            // 閉じるときのエラーは無視する
          }
        }
        if (superseded()) return;

        // キャッシュ・ページ数・今のビューを空にする
        ctx.resetLoader();
        ctx.resetPageCounts("");
        ctx.resetViews();
        ctx.resetPageZoom();
        ctx.resetScroll();
        ctx.iframes.forEach(cleanupIframe);
        ctx.setIframes([]);

        // 書誌と目次だけ。章はたどり着いたときに取る
        const bookInfo = await openBook(path, seq, clientId);
        openedId = bookInfo.open_id;
        if (superseded()) return abandon();

        const { layout, spread, viewport_width: viewportWidth, viewport_height: viewportHeight } = bookInfo.metadata;
        const shiftAvailable = canShiftFixedSpread(bookInfo.spine, layout);
        const viewChoosable = canChooseFixedView(bookInfo.spine, layout);
        const canChangePageDirection = layout === "PrePaginated";
        // 本が書いていなければ空のまま。画面が、表示している言語で「無題」にあたる言葉を
        // 出す
        const { title, author } = bookInfo.metadata;
        // 表示用の著者の一覧。記録や識別子には使わない (それは上の `author`)
        const authors = bookInfo.metadata.authors ?? [];
        const bookKey = choiceKey(bookInfo.fingerprint ?? "", path);

        // 前に読んだことがあれば前回読んだところと、付けた印。どちらも、ファイルが
        // 前にあった場所で、指紋から見つかることがある。ほかの端末の記録は Rust 側が
        // ここで 1 度だけ合わせる
        const opened = {
          path,
          identifier: bookInfo.metadata.identifier ?? "",
          fingerprint: bookInfo.fingerprint ?? "",
          title,
          author,
          // 共有ファイルにも書く。Library と、ほかの端末の最近読んだ本が全員を出せるように
          authors,
        };
        // 最初の章・読書記録・本ごとの設定はどれも書誌だけで始められるので並べて待つ
        const [firstChapter, records, bookSettings] = await Promise.all([
          getChapter(path, 0),
          openBookRecords(opened).catch((err): BookRecords => {
            // 記録を読めなくても、本は最初から開ける
            console.error("Failed to read the records of the book:", err);
            return { state: null, annotations: null };
          }),
          loadBookSettings(bookKey),
        ]);
        if (superseded()) return abandon();
        ctx.cacheChapter(0, firstChapter);

        // 本が求めるレイアウトと、前回利用者が逆の向きにしたなら、そのときの選択
        const own = detectWritingMode(bookInfo.metadata, firstChapter.content ?? "");
        const { writingMode, pageDirection } = chooseWritingMode(own, bookSettings.writingMode);
        const reverseDirection = canChangePageDirection && bookSettings.reversePageDirection;
        ctx.reading.openBook(opened, records.state);
        ctx.readingLog.openBook(opened, records.readingLog);
        const marks = ctx.annotations.open(opened, records.annotations);
        const start =
          annotationStart(marks, options.bookmarkId, bookInfo.total_chapters) ??
          restorablePosition(records.state, bookInfo.total_chapters);
        ctx.restoreBookmarks(marks.bookmarks, bookInfo.toc, bookInfo.spine);
        ctx.restoreHighlights(marks.highlights);
        ctx.resetHistory();

        ctx.setBook({
          bookInfo,
          toc: bookInfo.toc,
          title,
          author,
          authors,
          writingMode,
          pageDirection: reverseDirection ? (own.pageDirection === "rtl" ? "ltr" : "rtl") : pageDirection,
          ownWritingMode: own.writingMode,
          ownPageDirection: own.pageDirection,
          bookPath: path,
          canShiftFixedSpread: shiftAvailable,
          fixedSpreadShifted: shiftAvailable && bookSettings.spreadShift,
          canChooseFixedView: viewChoosable,
          fixedView: viewChoosable ? (bookSettings.fixedView ?? "fit") : "fit",
          canChangePageDirection,
          layout,
          spread,
          viewportWidth,
          viewportHeight,
        });

        ctx.setPosition({ chapterIndex: 0, page: 0, totalPages: 1, settled: true });
        ctx.setNavState({ ...initialNavState, currentChapter: firstChapter });
        ctx.setLoadingState({ isLoading: false, error: null });

        // 読んだ位置が無ければ、最初のスパインの項目 (表紙)
        await ctx.showLocation(start?.chapterIndex ?? 0, start ? recordedPosition(start) : 0, true);
      } catch (err) {
        if (superseded()) return abandon();
        ctx.setLoadingState({ isLoading: false, error: toReaderError(err) });
      }
    },
    [ctxRef]
  );

  const getSessionSeq = useCallback(() => loadSeqRef.current, []);

  const cleanup = useCallback(
    async (expectedSeq?: number): Promise<boolean> => {
      if (expectedSeq !== undefined && expectedSeq !== loadSeqRef.current) {
        return false;
      }
      const ctx = ctxRef.current;
      // 待っている描画と移動、開いている途中の本を無効にする
      ctx.invalidateLocation();
      const seq = ++nextSessionSeq;
      loadSeqRef.current = seq;
      ctx.reading.closeBook();
      ctx.readingLog.closeBook();
      ctx.annotations.close();
      ctx.clearBookmarks();
      ctx.clearHighlights();
      ctx.resetHistory();

      ctx.resetViews();
      ctx.resetPageZoom();
      ctx.resetScroll();
      ctx.iframes.forEach(cleanupIframe);
      ctx.setIframes([]);
      ctx.resetLoader();
      ctx.resetPageCounts("");

      const path = ctx.book.bookPath;
      const openId = ctx.book.bookInfo?.open_id;
      if (path && openId) {
        try {
          const clientId = resolvedClientId ?? (await getClientId());
          await closeBook(path, openId, seq, clientId);
        } catch {
          // 無視する
        }
      }
      // 閉じている間に別の本が開かれたら、新しい本の画面を初期化しない
      if (seq !== loadSeqRef.current) {
        return false;
      }

      ctx.setBook(initialBookState);
      ctx.setPosition({ chapterIndex: 0, page: 0, totalPages: 1, settled: true });
      ctx.setNavState(initialNavState);
      ctx.setChapterError(null);
      ctx.setLoadingState({ isLoading: false, error: null });
      return true;
    },
    [ctxRef]
  );

  useEffect(() => {
    // WebView の初期化時点で現行クライアント ID を Rust 側に確定させておく
    void getClientId().catch(() => {});
    return () => {
      void cleanup();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { loadBook, cleanup, getSessionSeq };
}
