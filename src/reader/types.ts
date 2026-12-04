// 描画の仕組みが扱う型。Rust 側が送る型は ../types/epub.ts にあり、こちらは本を
// 画面にどう組むかを表す。

import type { ChapterContent, Creator, RenditionLayout, RenditionSpread, TocItem, EpubBookInfo } from "../types/epub";
import type { ReaderError } from "../i18n/errors";
import type { TextRange } from "./textPosition";

export type WritingMode = "horizontal" | "vertical";
export type PageDirection = "ltr" | "rtl";

/**
 * コミック・固定レイアウトの本の表示。`fit` は 1 ページ (見開き) を窓に収める、`width` はページの
 * 幅を窓の幅に合わせて縦に長いページを上下に動かして読む、`scroll` はページを縦に続けて並べて
 * スクロールで読む。本ごとに覚える。
 */
export type FixedView = "fit" | "width" | "scroll";

/// ページが見開きのどちらの半分に属するか。`rendition:page-spread-*` の宣言のとおり。
/// `null` はページが何も言っていないこと。
export type PageSide = "left" | "right" | "center" | null;

export interface ViewportSize {
  width: number;
  height: number;
}

/** 一緒に出すスパインの項目のまとまり (1 は 1 ページ、2 は向かい合う 2 ページ) */
export interface SpreadRange {
  start: number;
  count: 1 | 2;
}

/** 1 ページ分の固定レイアウトの描き方 */
export interface FixedPageParams {
  viewport: ViewportSize;
  scale: number;
}

/** 本の情報の状態。読み込んだ後はめったに変わらない */
export interface BookState {
  bookInfo: EpubBookInfo | null;
  toc: TocItem[];
  title: string;
  /** 最初の著者 1 人。識別子と記録に使う */
  author: string;
  /** 表示用の著者・訳者などの一覧 (`author` とは別。表示のためだけに使う) */
  authors: Creator[];
  /** 本の組み方。本自身のレイアウトか、利用者が選んだもの */
  writingMode: WritingMode;
  pageDirection: PageDirection;
  /** 本が求めるレイアウト (./writingMode.ts を参照) */
  ownWritingMode: WritingMode;
  ownPageDirection: PageDirection;
  bookPath: string | null;
  /** 本の見開きの組をずらせるか、利用者がずらしたか。 */
  canShiftFixedSpread: boolean;
  fixedSpreadShifted: boolean;
  /** 表示を選べる本 (すべての項目が固定レイアウト) か、選んだ表示 */
  canChooseFixedView: boolean;
  fixedView: FixedView;
  canChangePageDirection: boolean;
  // EPUB 3.3 の rendition のプロパティ
  layout: RenditionLayout;
  spread: RenditionSpread;
  viewportWidth: number | null;
  viewportHeight: number | null;
}

/** 移動の状態。読んでいる間によく変わる */
export interface NavState {
  currentChapterIndex: number;
  currentChapter: ChapterContent | null;
  currentPageInChapter: number;
  totalPagesInChapter: number;
  /** 同時に画面に出す章のページの数。リフローの見開きなら 2 */
  paneCount: number;
  /** 画面にあるスパインの項目。固定レイアウトの見開きなら 2、それ以外は 1 */
  spineItems: number;
  /** 固定レイアウトで開いたページ。見開きの先頭とは限らない */
  fixedPageIndex: number | null;
  fixedSpreadActive: boolean;
  /**
   * 画面にある章の本文の文字の最初と最後 (../reader/textPosition.ts を参照)。文字の
   * 無いページなら null
   */
  textRange: TextRange | null;
  /**
   * 利用者がいる文字。このページにめくったときの画面の最初の文字で、その後レイアウトが
   * 何度変わっても同じもの。組み直すたびにその文字を含むページを開き、読書位置が
   * 記録するのもこれ。文字の無いページなら null
   */
  textAnchor: number | null;
}

export interface LoadingState {
  isLoading: boolean;
  /** 本を開けなかった理由 */
  error: ReaderError | null;
}

/** 外に見せるためにまとめた状態 */
export interface EpubState extends BookState, NavState, LoadingState {}

/** 今の読書位置。移動のコールバックが古い値を見ないよう、ref にも映す */
export interface NavPosition {
  chapterIndex: number;
  page: number;
  totalPages: number;
  // リフローのビューを組んでいる間は false で、`page`・`totalPages` はまだ仮の値。
  // ページ単位の移動は本当の数を待つ
  settled: boolean;
  /** 固定レイアウトで開いたページと、今の画面にあるスパインの項目数 */
  fixedPageIndex?: number;
  spineItems?: number;
  /** 画面にある章の本文の文字 (NavState を参照) */
  textRange?: TextRange | null;
  /** 利用者がいる文字 (NavState を参照) */
  textAnchor?: number | null;
}

/**
 * 用意した章のビュー。枠は入れ物の中に (隠して) 残し、隣の章を先に用意できるようにする。
 * 章が変わっても、読み込みとレイアウトを待たずに表示の切り替えで済む。
 */
export interface ChapterView {
  kind: "reflow" | "fixed";
  chapterIndex: number;
  count: number; // 出すスパインの項目 (固定レイアウトの見開きは 2 つ)
  chapter: ChapterContent;
  layoutKey: string; // 枠の大きさ・フォントの設定 (ページ数はこれに属する)
  viewKey: string; // layoutKey と、文書に焼き込むそのほかのすべて
  paneCount: number; // リフロー: 続いたページを出す枠
  row: HTMLDivElement;
  iframes: HTMLIFrameElement[];
  page: number; // リフロー: 最初に出すページ (枠 n はページ + n を出す)
  totalPages: number; // リフロー: 用意ができたら正しい
  ready: boolean; // リフロー: 最初の枠を組み終えた。固定: すべてのページを読み込んだ
  loaded: number; // 固定: ここまでに読み込んだページ
  blobUrls: string[]; // このビューが持つ画像の blob
  discarded: boolean;
  onReady: (() => void) | null;
}

/** 今のレイアウトのすべてのビューが共有する大きさ */
export interface ReflowLayout {
  container: HTMLDivElement;
  containerWidth: number;
  containerHeight: number;
  spreadActive: boolean;
  /**
   * リフローの章を出す枠。見開きなら 2 つ。ただし見開きを 1 枚の続いたページにするときは
   * 1 つ (./chapterHtml.ts の joinsSpread を参照)
   */
  textPanes: 1 | 2;
  /** その枠 1 つの幅 */
  textPaneWidth: number;
  layoutKey: string;
  viewKey: string;
}

export const initialBookState: BookState = {
  bookInfo: null,
  toc: [],
  title: "",
  author: "",
  authors: [],
  writingMode: "horizontal",
  pageDirection: "ltr",
  ownWritingMode: "horizontal",
  ownPageDirection: "ltr",
  bookPath: null,
  canShiftFixedSpread: false,
  fixedSpreadShifted: false,
  canChooseFixedView: false,
  fixedView: "fit",
  canChangePageDirection: false,
  layout: "Reflowable",
  spread: "Auto",
  viewportWidth: null,
  viewportHeight: null,
};

export const initialNavState: NavState = {
  currentChapterIndex: 0,
  currentChapter: null,
  currentPageInChapter: 0,
  totalPagesInChapter: 1,
  paneCount: 1,
  spineItems: 1,
  fixedPageIndex: null,
  fixedSpreadActive: false,
  textRange: null,
  textAnchor: null,
};

/**
 * 章を組んだ後に、開くページを見つける。リンクの行き先か検索の一致のある場所。ビューの
 * iframe (枠ごとに 1 つ) を受け取る。そこに無ければ undefined。
 */
export type Locator = (iframes: HTMLIFrameElement[]) => number | undefined;
