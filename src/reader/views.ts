// 章を出す iframe を作り、壊す。
//
// 章のビューは、リーダーの入れ物に足す、隠した枠の並び。ビューは読んでいる位置の先に
// 用意しておくので、ページ送りは読み込みとレイアウトではなく、表示の切り替えで済む。
// このファイルはすべてただの DOM の作業で、どのビューを用意し、どれを見せ、いつ落とすかは
// ../hooks/useEpub.ts が決める。この関数たちが項目を返す登録を持つのもそちら。
//
// セキュリティ: 章のマークアップは信頼できない (./content.ts を参照)。各枠の iframe には
// `sandbox = 'allow-same-origin'` だけを付ける。文書を読み込む blob: URL はこの文書の
// オリジンを受け継ぐので、サンドボックスを広げると、本の中の <script> が window.parent に
// 届いて Tauri の IPC を動かせてしまう。allow-same-origin は、スクリプトを止めたまま、親が
// contentDocument を測ってページに分けられるようにするもの。ほかのトークンを
// 足してはならない。

import type { ChapterContent, SpineItem } from "../types/epub";
import type { ThemeSettings } from "../hooks/useTheme";
import { resolveThemeColors } from "../hooks/useTheme";
import { buildChapterHtml, type ChapterHtmlOptions, type PaneSide } from "./chapterHtml";
import { chapterIsImageOnly, externalizeImages } from "./content";
import { matchNoteLink } from "./footnotes";
import { isViewableImageSource, isZoomableSize } from "./imageZoom";
import { pageLinkFromHit } from "./links";
import { pointInFrame } from "./framePoint";
import { calculateTotalPages } from "./pagination";
import { fitViewportToPixels, getPageSpread, spreadHalfWidth } from "./rendition";
import type { Block } from "./pageZoom";
import type {
  ChapterView,
  FixedView,
  PageDirection,
  ReflowLayout,
  ViewportSize,
  WritingMode,
} from "./types";

/**
 * 各 iframe の文書を読み込んだ blob URL。iframe を外したらすぐに無効にできるように。
 * iframe を弱い参照の鍵にするので、cleanupIframe を通らずに落ちた iframe は項目も一緒に
 * 消える。
 */
const iframeBlobUrls = new WeakMap<HTMLIFrameElement, string>();

/** ビューを組むのに要る、本とリーダーの設定について知っておくこと。 */
export interface ViewContext {
  settings: ThemeSettings;
  writingMode: WritingMode;
  /** 利用者が、本の指定と違う `writingMode` を選んだ */
  forceWritingMode: boolean;
  pageDirection: PageDirection;
  /** 利用者が、本の指定と逆の `pageDirection` を選んだ (固定ページの左右指定も反転する) */
  reversePageDirection?: boolean;
  /** コミック・固定レイアウトの表示 (窓に収める・幅に合わせる) */
  fixedView: FixedView;
  /** 本の言語。言語を書いていない章の文書に使う (chapterHtml.ts の `language`) */
  language: string;
  spine: SpineItem[];
  /** 固定レイアウトの章のページの大きさ。章かパッケージから */
  chapterViewport: (chapter: ChapterContent) => ViewportSize;
  /** ビューを組み終えたときに 1 回呼ぶ。組む行列を進めるため */
  onViewReady: () => void;
}

/** iframe を外し、その文書の画像・DOM と元の blob URL を手放す。 */
export const cleanupIframe = (iframe: HTMLIFrameElement) => {
  iframe.onload = null;
  // 展開済みの画像ビットマップや DOM を先に空にし、WebView がメモリを解放しやすくする
  const doc = iframe.contentDocument;
  if (doc) {
    for (const img of doc.querySelectorAll("img")) {
      img.removeAttribute("src");
      img.removeAttribute("srcset");
    }
    doc.body?.replaceChildren();
  }
  const blobUrl = iframeBlobUrls.get(iframe);
  if (blobUrl) {
    URL.revokeObjectURL(blobUrl);
    iframeBlobUrls.delete(iframe);
  }
  iframe.remove();
};

/**
 * アニメーションフレームが届かないとき、load の後に待つ長さの上限 (ミリ秒)。
 * 通常のフレームの間隔 (約 16ms) の数倍。
 */
const FRAME_WAIT_LIMIT_MS = 100;

/**
 * 文書が load した後、組み終えるのを待つ。ふつうは 2 アニメーションフレーム。
 *
 * ウィンドウを最初に描くまでは (ソフトウェア描画の Xvfb では、起動の直後に約 0.5 秒。CPU が
 * 混んでいると数秒)、WebKitGTK がアニメーションフレームを届けない。フレームだけを待つと、
 * 文書は組み終えているのに、本を開いた直後の最初のビューがその間ずっと隠れたままになり、本文が
 * 空の画面に見える。そこで上限を過ぎたら、`usePageCounts` が測るときと同じに、フォントの読み込みを
 * 待って先へ進む (フレームは文書を測るのに要らない。測るとレイアウトが決まり、フォントの
 * 読み込みが始まる)。
 */
const afterLoad = (iframe: HTMLIFrameElement): Promise<void> =>
  new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      // 測ってレイアウトを決めさせてから、組むのに要るフォントを待つ
      void iframe.contentDocument?.body?.getBoundingClientRect();
      const fonts = iframe.contentDocument?.fonts;
      void (fonts ? fonts.ready : Promise.resolve()).then(finish, finish);
    }, FRAME_WAIT_LIMIT_MS);
    requestAnimationFrame(() => {
      requestAnimationFrame(finish);
    });
  });

/**
 * blob URL から読み込んだ、章を 1 つ出す iframe。
 *
 * `onLoad` は load イベントの後、文書が組み終えてから動く (`afterLoad`)。load の時点では文書は
 * 解析済みだが、組み終えているとは限らず、それより前に測るとページ数を誤る。
 */
export const createChapterIframe = (
  chapter: ChapterContent,
  settings: ThemeSettings,
  writingMode: WritingMode,
  options: ChapterHtmlOptions & { onLoad?: (iframe: HTMLIFrameElement) => void } = {},
): HTMLIFrameElement => {
  const { onLoad, ...htmlOptions } = options;
  const blobUrl = URL.createObjectURL(buildChapterBlob(chapter, settings, writingMode, htmlOptions));
  const iframe = createChapterIframeFromUrl(chapter.href, blobUrl);
  iframeBlobUrls.set(iframe, blobUrl);
  if (onLoad) {
    iframe.addEventListener("load", () => {
      void afterLoad(iframe).then(() => onLoad(iframe));
    }, { once: true });
  }

  return iframe;
};

export const buildChapterBlob = (
  chapter: ChapterContent,
  settings: ThemeSettings,
  writingMode: WritingMode,
  options: ChapterHtmlOptions,
): Blob => new Blob([buildChapterHtml(chapter, settings, writingMode, options)], { type: "text/html; charset=utf-8" });

/** 呼び出し側が持つ章の blob URL を読む。外した後も URL の破棄は呼び出し側が行う。 */
export const createChapterIframeFromUrl = (href: string, blobUrl: string): HTMLIFrameElement => {
  const iframe = document.createElement("iframe");
  // ここに触る前に、このファイルの先頭のセキュリティの説明を読むこと。
  iframe.sandbox = "allow-same-origin";
  // どの章か。中のリンクをたどれるように (footnotes.ts)
  iframe.dataset.chapterHref = href;
  iframe.style.width = "100%";
  iframe.style.height = "100%";
  iframe.style.border = "none";
  iframe.style.display = "block";

  // キーボードのフォーカスを文書に入れない (Tab で中のリンクに移って Enter を押すと、iframe が
  // 自分で移動してしまう)。リンクの行き先は親が決める (links.ts)
  iframe.tabIndex = -1;
  iframe.src = blobUrl;

  return iframe;
};

/**
 * 画像の要素の出どころ。拡大する価値のあるときだけ。要素は iframe の文書のもので、
 * こちらとは違う realm にあるので、instanceof ではなく名前で見分ける。
 */
const zoomableImageSource = (el: Element | null): string | null => {
  if (!el) return null;
  let src: string | null = null;
  if (el.localName === "img") {
    const img = el as HTMLImageElement;
    src = img.currentSrc || img.src;
  } else if (el.localName === "image") {
    // <svg> の中の <image>。href はどちらの書き方もある
    src = el.getAttribute("href") ?? el.getAttributeNS("http://www.w3.org/1999/xlink", "href");
  }
  if (!src || !isViewableImageSource(src)) return null;
  const rect = el.getBoundingClientRect();
  return isZoomableSize(rect.width, rect.height) ? src : null;
};

/**
 * 画面のある点にある、拡大する価値のある画像を、渡した iframe (画面のビュー) の中から探す。
 * ページ送りの領域がページ全体を覆っているので、クリックが iframe そのものに届くことはない。
 * 領域がまずここに聞く。allow-same-origin を通して iframe の文書で当たり判定をするのは親の
 * コードで、本のスクリプトはやはり動かない。ページ分けと固定レイアウトの縮小はその文書の
 * 中の transform で、elementFromPoint はそれを考慮する。
 */
export const imageSourceAt = (iframes: HTMLIFrameElement[], clientX: number, clientY: number): string | null => {
  for (const iframe of iframes) {
    const rect = iframe.getBoundingClientRect();
    if (clientX < rect.left || clientX >= rect.right || clientY < rect.top || clientY >= rect.bottom) continue;
    const doc = iframe.contentDocument;
    const at = pointInFrame(iframe, rect, clientX, clientY);
    return zoomableImageSource(doc?.elementFromPoint(at.x, at.y) ?? null);
  }
  return null;
};

export type HoverTarget = "note" | "image" | "link";

/**
 * 画面のある点にあるポインタの対象 (注の番号 → 画像 → 普通のリンク) を、1 回の当たり判定で決める。
 * ホバーごとに 3 回 iframe を走査して `elementFromPoint` を呼ばずに、クリックと同じ優先順を保つ。
 */
export const hoverTargetAt = (
  iframes: HTMLIFrameElement[],
  clientX: number,
  clientY: number,
  options: { allowImage: boolean; chapterHrefOf: (iframe: HTMLIFrameElement) => string | null }
): HoverTarget | null => {
  for (const iframe of iframes) {
    const box = iframe.getBoundingClientRect();
    if (clientX < box.left || clientX >= box.right || clientY < box.top || clientY >= box.bottom) continue;
    const doc = iframe.contentDocument;
    if (!doc) return null;
    const at = pointInFrame(iframe, box, clientX, clientY);
    const hit = doc.elementFromPoint(at.x, at.y);
    if (!hit) return null;
    const chapterHref = options.chapterHrefOf(iframe);
    if (matchNoteLink(doc, hit, chapterHref) !== null) return "note";
    if (options.allowImage && zoomableImageSource(hit) !== null) return "image";
    if (pageLinkFromHit(hit, chapterHref) !== null) return "link";
    return null;
  }
  return null;
};

/** すべてのビューが共有する並び。絶対配置で、隠してあり、不透明。 */
const createViewRow = (settings: ThemeSettings): HTMLDivElement => {
  const row = document.createElement("div");
  row.dataset.chapterView = "";
  row.style.position = "absolute";
  row.style.inset = "0";
  row.style.display = "flex";
  row.style.justifyContent = "center";
  row.style.visibility = "hidden";
  // 不透明にし、差し替えの間、上の並びが下のものを完全に覆うようにする
  row.style.background = resolveThemeColors(settings).background;
  return row;
};

const emptyView = (
  kind: ChapterView["kind"],
  chapterIndex: number,
  count: number,
  chapter: ChapterContent,
  layout: ReflowLayout,
  paneCount: number,
  row: HTMLDivElement
): ChapterView => ({
  kind,
  chapterIndex,
  count,
  chapter,
  layoutKey: layout.layoutKey,
  viewKey: layout.viewKey,
  paneCount,
  row,
  iframes: [],
  page: 0,
  totalPages: 1,
  ready: false,
  loaded: 0,
  blobUrls: [],
  discarded: false,
  onReady: null,
});

/**
 * ビューの枠 `paneIndex` が画面のどちら側にあるか。右から左の見開きは最初の枠を右に出す。
 */
export const paneSide = (paneIndex: number, paneCount: number, pageDirection: PageDirection): PaneSide => {
  if (paneCount < 2) return "single";
  return (paneIndex === 0) === (pageDirection === "rtl") ? "right" : "left";
};

/**
 * リフローの章を隠した枠に組む。見開きでは、どの枠も同じ文書を同じ大きさで持つ
 * (違うのはもう片方のページに向く側だけで、本文の幅は同じ)。そのため各枠は独立にページを
 * 分け、ページ (view.page + paneIndex) を出す。
 */
export const buildReflowView = (
  chapter: ChapterContent,
  chapterIndex: number,
  layout: ReflowLayout,
  ctx: ViewContext
): ChapterView => {
  const { writingMode, forceWritingMode, pageDirection, settings, language } = ctx;
  // 画像だけの章は、いつもビューポート全体を使って 1 枚で出す
  const imageOnly = chapterIsImageOnly(chapter);
  const paneCount = layout.textPanes === 2 && !imageOnly ? 2 : 1;
  const paneWidth = imageOnly ? layout.containerWidth : layout.textPaneWidth;

  const row = createViewRow(settings);
  // 右綴じの本は右ページから読む
  row.style.flexDirection = paneCount === 2 && pageDirection === "rtl" ? "row-reverse" : "row";

  const view = emptyView("reflow", chapterIndex, 1, chapter, layout, paneCount, row);

  for (let paneIndex = 0; paneIndex < paneCount; paneIndex++) {
    const pane = document.createElement("div");
    pane.style.width = `${paneWidth}px`;
    pane.style.height = "100%";
    pane.style.flex = "0 0 auto";
    pane.style.overflow = "hidden";
    const iframe = createChapterIframe(chapter, settings, writingMode, {
      imageOnly,
      forceWritingMode,
      side: paneSide(paneIndex, paneCount, pageDirection),
      paneWidth,
      language,
      onLoad: (frame) => {
        if (view.discarded || view.ready) return;
        if (paneIndex === 0) {
          view.totalPages = calculateTotalPages(frame, writingMode);
        }
        // 先に読み込めた片側だけを出さない。両方を求めるページに移すのは showView に任せる。
        view.loaded += 1;
        if (view.loaded === view.paneCount) {
          view.ready = true;
          view.onReady?.();
          ctx.onViewReady();
        }
      },
    });

    pane.appendChild(iframe);
    row.appendChild(pane);
    view.iframes.push(iframe);
  }

  layout.container.appendChild(row);
  return view;
};

/**
 * 固定レイアウトのページ (または向かい合う 2 ページ) を隠した並びに組む。画像を含め、
 * すべてのページの文書を読み込んだら用意ができる。
 */
export const buildFixedView = (
  chapter: ChapterContent,
  secondChapter: ChapterContent | undefined,
  chapterIndex: number,
  layout: ReflowLayout,
  ctx: ViewContext
): ChapterView => {
  const { writingMode, pageDirection, settings, spine, fixedView } = ctx;
  const { containerWidth, containerHeight, spreadActive } = layout;
  // 幅に合わせるなら、高さには収めない (縦に長いページは窓からはみ出し、上下に動かして読む)
  const fitHeight = fixedView === "width" ? Infinity : containerHeight;

  const row = createViewRow(settings);
  row.style.alignItems = "center";

  const paneCount = secondChapter ? 2 : 1; // 待つページの文書の数
  const view = emptyView("fixed", chapterIndex, paneCount, chapter, layout, paneCount, row);

  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;

  // `centerWidth`: 中央に置くときの、ページを置く場所の幅 (余りを整数にする)。真ん中に寄せるページは渡さない
  const makePane = (
    pageChapter: ChapterContent,
    maxWidth: number,
    side: PaneSide = "single",
    centerWidth?: number
  ): HTMLDivElement => {
    const viewport = ctx.chapterViewport(pageChapter);
    // 大きさは整数のピクセルにする。小数だと、body が最後の 1 列を塗り切れず、背景が線に見える
    const fit = fitViewportToPixels(
      viewport,
      maxWidth,
      fitHeight,
      { width: centerWidth, height: fitHeight === Infinity ? undefined : containerHeight },
      dpr
    );
    const pane = document.createElement("div");
    // ページの拡大 (./pageZoom.ts) が、組んだ塊の場所と大きさをここから測る
    pane.dataset.fixedPane = "";
    pane.style.width = `${fit.width}px`;
    pane.style.height = `${fit.height}px`;
    pane.style.flex = "0 0 auto";
    pane.style.overflow = "hidden";

    void externalizeImages(pageChapter.content).then(({ content, urls }) => {
      if (view.discarded) {
        urls.forEach((url) => URL.revokeObjectURL(url));
        return;
      }
      view.blobUrls.push(...urls);
      const iframe = createChapterIframe({ ...pageChapter, content }, settings, writingMode, {
        fixed: { viewport, scale: fit.scale },
        side,
        language: ctx.language,
      });
      iframe.addEventListener("load", () => {
        if (view.discarded) return;
        // 隠したままでページの画像を展開しておき、差し替えのときに、画像ごとに空の
        // フレームではなく出来上がったページを描く
        const doc = iframe.contentDocument;
        const images = doc ? Array.from(doc.images) : [];
        void Promise.all(images.map((img) => img.decode().catch(() => undefined))).then(() => {
          if (view.discarded) return;
          view.loaded += 1;
          if (view.loaded === view.paneCount) {
            view.ready = true;
            view.onReady?.();
            ctx.onViewReady();
          }
        });
      });
      pane.appendChild(iframe);
      view.iframes.push(iframe);
    });
    return pane;
  };

  // 見開きの半分。ページは真ん中の余白に寄せる
  const makeCell = (justify: string, flex: string): HTMLDivElement => {
    const cell = document.createElement("div");
    cell.style.flex = flex;
    cell.style.minWidth = "0";
    cell.style.height = "100%";
    cell.style.display = "flex";
    cell.style.alignItems = "center";
    cell.style.justifyContent = justify;
    return cell;
  };

  if (spreadActive) {
    const spreadEl = document.createElement("div");
    spreadEl.style.display = "flex";
    spreadEl.style.width = "100%";
    spreadEl.style.height = "100%";

    // 継ぎ目 X 座標 (= 左セルの幅) を物理ピクセルでも整数になる位置にそろえ、右セルで残りを埋める
    const leftWidth = spreadHalfWidth(containerWidth, dpr);
    const rightWidth = Math.max(1, containerWidth - leftWidth);
    const rawSide = getPageSpread(spine[chapterIndex]?.properties ?? []);
    const firstSide = ctx.reversePageDirection
      ? rawSide === "left"
        ? "right"
        : rawSide === "right"
          ? "left"
          : rawSide
      : rawSide;

    if (secondChapter) {
      // page-spread の指定があればそちらが勝つ。無ければ読む向きで決める
      const firstGoesLeft = firstSide === "left" ? true : firstSide === "right" ? false : pageDirection !== "rtl";
      const pageMaxWidth = Math.min(leftWidth, rightWidth);
      const leftCell = makeCell("flex-end", `0 0 ${leftWidth}px`);
      const rightCell = makeCell("flex-start", "1 1 0");
      leftCell.appendChild(makePane(firstGoesLeft ? chapter : secondChapter, pageMaxWidth, "left"));
      rightCell.appendChild(makePane(firstGoesLeft ? secondChapter : chapter, pageMaxWidth, "right"));
      spreadEl.append(leftCell, rightCell);
    } else if (firstSide === "left" || firstSide === "right") {
      // 1 枚だけのページは見開きの自分の側に置き、もう片側は空ける
      const leftCell = makeCell("flex-end", `0 0 ${leftWidth}px`);
      const rightCell = makeCell("flex-start", "1 1 0");
      (firstSide === "left" ? leftCell : rightCell).appendChild(
        makePane(chapter, firstSide === "left" ? leftWidth : rightWidth, firstSide)
      );
      spreadEl.append(leftCell, rightCell);
    } else {
      // 表紙・page-spread-center: 中央に置き、幅いっぱいを使ってよい
      const cell = makeCell("center", "1 1 100%");
      cell.appendChild(makePane(chapter, containerWidth, "single", containerWidth));
      spreadEl.appendChild(cell);
    }
    row.appendChild(spreadEl);
  } else {
    row.appendChild(makePane(chapter, containerWidth, "single", containerWidth));
  }

  layout.container.appendChild(row);
  return view;
};

/**
 * 固定レイアウトのビューの、組んだ塊 (1 枚か、向かい合う 2 枚) の場所と大きさ。ビューの並び
 * (`row`) の中の座標で、`transform` には左右されない。ページが無ければ null。
 */
export const measureFixedBlock = (row: HTMLElement): Block | null => {
  const panes = Array.from(row.querySelectorAll<HTMLElement>("[data-fixed-pane]"));
  if (panes.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const pane of panes) {
    // 並びは位置を持つので、各ページの offsetParent はその並び
    left = Math.min(left, pane.offsetLeft);
    top = Math.min(top, pane.offsetTop);
    right = Math.max(right, pane.offsetLeft + pane.offsetWidth);
    bottom = Math.max(bottom, pane.offsetTop + pane.offsetHeight);
  }
  return { left, top, width: right - left, height: bottom - top };
};

/**
 * ビューを画面から外し、持っているものをすべて放す。先に捨てた印を付けるので、
 * まだ届いていない読み込みや展開のコールバックは、壊したビューに触らずに抜ける。
 */
export const destroyView = (view: ChapterView) => {
  view.discarded = true;
  view.iframes.forEach(cleanupIframe);
  view.blobUrls.forEach((url) => URL.revokeObjectURL(url));
  view.row.remove();
};
