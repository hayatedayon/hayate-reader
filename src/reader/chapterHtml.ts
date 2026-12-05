// 章の HTML を組み立てる唯一の場所。
//
// 章は 1 つの HTML 文書として、サンドボックスにした iframe に渡して画面に出す。リーダーが
// 足すスタイルと包む要素は、すべてここで足す。iframe が受け取るものを、このファイル 1 つを
// 読めば分かるようにするため。ほかの場所からもマークアップや CSS を差し込むと、両者の
// 絡み合いを呼び出し側のすべてで考えなければならなくなる。
//
// 2 つのレイアウトがこの入口を共有する。
//   - リフロー: CSS の段組みで本文をページに分け、1 段が 1 ページになる。ページへは
//     #epub-content-wrapper を平行移動して移る (./pagination.ts)。ページ送りはこの構造に
//     頼っているので、ここを変えるときはページ分けも一緒に変える。
//   - 固定レイアウト (pre-paginated): 文書は宣言したビューポートの大きさを保ち、
//     ページ全体を枠に合わせて縮める。

import type { ChapterContent } from "../types/epub";
import type { ThemeSettings } from "../hooks/useTheme";
import { MONOSPACE_STACK, resolveFontStack, resolveThemeColors, usesBundledFont } from "../hooks/useTheme";
import { appBaseUrl, bundledFontFaces, bundledFontsIn, preloadBundledFonts } from "../theme/bundledFonts";
import { selectionColor } from "../theme/colors";
import { extractBookSelectors, type BookSelectors, unwrapSvgImage } from "./content";
import { ceilFloat32Scale } from "./rendition";
import type { FixedPageParams, WritingMode } from "./types";
import { HIGHLIGHT_COLORS, type HighlightColor } from "./annotations";
import { highlightName } from "./selection";

/**
 * 本のアーカイブの画像とフォントを返す、アプリの独自プロトコルのスキームの名前。Rust 側の
 * `resources::SCHEME` と同じ (chapterCsp.test.ts が照らす)。Windows の WebView2 は独自のスキームを
 * `http://<スキーム>.localhost` で扱うので、CSP には両方の書き方を並べる。
 */
export const BOOK_RESOURCE_SCHEME = "book-resource";
export const BOOK_RESOURCE_SOURCES = `${BOOK_RESOURCE_SCHEME}: http://${BOOK_RESOURCE_SCHEME}.localhost`;

/**
 * 章の文書そのものに入れる CSP。本文は信頼できない HTML で、外へ出る要求 (画像・スタイルシート・
 * フォント・メディア・フレーム・フォームなど) をここで止める。親の文書の CSP (tauri.conf.json の
 * `csp`・`devCsp`) は、blob: の文書が継ぐものの、開発版では Vite の応答に付けるまで届かなかった。
 * 章の側にも置いて二重にする。重なった CSP は厳しい方が効くので、本が自分の `<meta>` で書いても
 * これを緩められない。
 *
 * 読み込んでよいのは、本のアーカイブの画像とフォント (book-resource)、同梱フォント (blob: の
 * URL。読めなかったときだけアプリのオリジンの URL 'self')、本が埋め込む data: の画像とフォント、
 * 大きな画像を出し直した blob: の画像、インラインのスタイルだけ。`default-src 'none'` で、
 * スクリプト・フレーム・オブジェクト・メディア・通信は書かずに止まる。`base-uri` と `form-action` は
 * default-src に従わないので別に書く。許す範囲は、tauri.conf.json の `csp` の `img-src`・
 * `font-src` の部分集合 (chapterCsp.test.ts が確かめる)。今の `csp` が許す `media-src` は、
 * 本のアーカイブのメディアが元から読めない (media-src に book-resource が無い) ので、残さない。
 */
export const CHAPTER_CSP = [
  "default-src 'none'",
  `img-src data: blob: ${BOOK_RESOURCE_SOURCES}`,
  `font-src 'self' data: blob: ${BOOK_RESOURCE_SOURCES}`,
  "style-src 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/**
 * 文書の先頭に CSP の meta を入れる。doctype があればその直後、無ければ先頭の空白の直後。
 * meta は最初の要素になるので、本の head より前に効き、`<html>` の前の内容や head を持たない
 * 本でも、head の外に出る要素は無い。parser は meta で head を暗黙に開き、あとから来る本の
 * `<html>`・`<head>` の開始タグは、属性を足すか読み飛ばすだけで、中身は同じ head に入る。
 * doctype の前には入れない (描画モードが quirks に変わる)。doctype の前に置けるのは空白・コメント・
 * `<?xml … ?>` (HTML としては読み飛ばされるコメント) だけ。
 */
const DOCTYPE_PREFIX = /^(?:\s|<!--[\s\S]*?-->|<\?[^>]*>)*<!doctype[^>]*>/i;
const withChapterCsp = (content: string): string => {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${CHAPTER_CSP}">`;
  const at = (DOCTYPE_PREFIX.exec(content) ?? /^\s*/.exec(content))![0].length;
  return content.slice(0, at) + meta + content.slice(at);
};

/**
 * 動きを減らす設定 (prefers-reduced-motion: reduce) では、本の CSS の動き (アニメーション・移り変わり・
 * なめらかなスクロール) も止める。リーダー自身のページ送りに動きは無い (transform を直接当てる)
 */
const REDUCED_MOTION_CSS = `@media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation: none !important;
        transition: none !important;
        scroll-behavior: auto !important;
      }
    }`;

/** 強制色でマーカーを見分ける下線の種類 (色に頼らない) */
const HIGHLIGHT_UNDERLINE: Record<HighlightColor, string> = {
  yellow: "solid",
  green: "dashed",
  blue: "dotted",
  pink: "wavy",
};

/** マーカーの色ごとの、本文への塗り方 */
export const HIGHLIGHT_PAINT: Record<HighlightColor, string> = {
  yellow: "rgba(255, 213, 0, 0.38)",
  green: "rgba(76, 175, 80, 0.32)",
  blue: "rgba(66, 133, 244, 0.30)",
  pink: "rgba(236, 64, 122, 0.30)",
};

// 縦書き用の字形を頼む必要があるか (getReflowableStyles の規則を参照)。縦書きで OpenType の
// 'vert' を効かせないのは WebKitGTK (Linux で Tauri が使う webview) だけ。Windows の
// WebView2 はすでに効かせていて、そこで重ねて頼むと置き換えの上に置き換えがかかり、
// 三点リーダーが横倒しになる。macOS の WKWebView は CoreText が字形を扱うので、こちらも
// 触らない。
const NEEDS_VERT_FEATURE =
  typeof navigator !== "undefined" &&
  /\bLinux\b/.test(navigator.userAgent) &&
  /AppleWebKit/.test(navigator.userAgent) &&
  !/Chrome|Chromium|Edg/.test(navigator.userAgent);


/** リフローのページの本文の周りの余白 (CSS ピクセル)。 */
export interface PageInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * ページを出す枠。1 つだけのページか、見開きの左か右のページか。もう片方のページと
 * 接する側が内側。
 */
export type PaneSide = "single" | "left" | "right";

/** ページの余白の元になる設定 */
export type PageMargins = Pick<ThemeSettings, "margin" | "gutter" | "fontSize" | "lineHeight">;

/**
 * 本文の基準の行送り (px)。設定の文字の大きさ × 倍率に最も近い整数。WebKitGTK は行の高さを
 * 整数ピクセルに切り捨てて組む (32px・1.8 は 57.6px でなく 57px ごとに並ぶ)。ほかの
 * WebView の扱いに依らず設定の値どおりに組み、縦書きの行の格子 (pageInsets) と実際の
 * 行の幅を一致させるために、行送りを使うところはすべてこの関数を通す。
 */
export const baseLineHeightPx = (margins: Pick<ThemeSettings, "fontSize" | "lineHeight">): number =>
  Math.max(1, Math.round(Number((margins.fontSize * margins.lineHeight).toFixed(6))));

/**
 * 章の CSS に書く `line-height` の倍率。px で書くと見出しなど文字の大きさが違う子の要素に
 * その px がそのまま継承されて行が重なるので、倍率のまま書き、本文では `baseLineHeightPx`
 * になるようにする。割り切れない倍率は、本文の行の高さが整数をわずかに (0.0001px) 上回る
 * ように丸める。ちょうどの値では、浮動小数点の誤差で整数の直前になり、切り捨てで 1px 縮む。
 */
export const lineHeightRatio = (margins: Pick<ThemeSettings, "fontSize" | "lineHeight">): number =>
  Number(((baseLineHeightPx(margins) + 0.0001) / margins.fontSize).toFixed(8));

/** 幅が決まった後の、ページを組む枠 */
/** 横書きの見開きの 2 ページの間の最小の余白 (字数) */
export const MIN_HORIZONTAL_GUTTER = 2;

/**
 * 見開きの 2 ページの本文の間の余白。設定の値だが、横書きでは MIN_HORIZONTAL_GUTTER
 * 字より狭くしない。
 */
export const spreadGutter = (writingMode: WritingMode, margins: Pick<ThemeSettings, "gutter" | "fontSize">): number =>
  writingMode === "horizontal" ? Math.max(margins.gutter, MIN_HORIZONTAL_GUTTER * margins.fontSize) : margins.gutter;

/**
 * 縦書きのページの最後の行の横に残すゆとり。丸めの誤差でぎりぎり収まる行が、ちゃんと
 * 収まるように (レイアウトは 1/64 ピクセル単位)
 */
const GRID_SLACK = 1;

/**
 * リフローのページを組むときの余白。余白の設定から、設定のピクセルのまま決める。本文の
 * 上下と外側には余白を、見開きのもう片方のページと接する側には中央の余白の半分をとる。
 * 見開きの 2 ページは本文の幅が同じになり、ページの区切りもそろう。
 *
 * 縦書きは右から左へ 1 行ずつページを埋め、もう 1 行入らなくなったときの余りは最後の行の
 * 横に来る。見開きなら右ページの真ん中寄りになる。そこで、枠に合わせて縦書きの本文の幅を
 * 行の送りの整数倍にし (印刷した本と同じ)、余りは外側に回す (1 ページだけなら両側)。
 * 見開きの 2 ページは、中央の余白だけを挟んで向き合う。
 *
 * 横書きのページは、設定にかかわらず MIN_HORIZONTAL_GUTTER 以上の間をあける。狭いと
 * 左ページの行が右ページの行に続いて、1 行に読めてしまう。(中央の余白が 0 の縦書きは、
 * 代わりに 1 ページとして組む。joinsSpread を参照)
 */
export const pageInsets = (
  margins: PageMargins,
  side: PaneSide,
  writingMode: WritingMode,
  paneWidth?: number
): PageInsets => {
  const { margin } = margins;
  const inner = spreadGutter(writingMode, margins) / 2;
  const insets = {
    top: margin,
    right: side === "left" ? inner : margin,
    bottom: margin,
    left: side === "right" ? inner : margin,
  };
  if (writingMode !== "vertical" || paneWidth === undefined) return insets;

  const pitch = baseLineHeightPx(margins);
  const available = paneWidth - insets.left - insets.right;
  const lines = Math.max(1, Math.floor((available - GRID_SLACK) / pitch));
  const spare = Math.max(0, available - lines * pitch - GRID_SLACK);
  const px = (value: number) => Math.round(value * 100) / 100;
  if (side === "left") return { ...insets, left: px(insets.left + spare) };
  if (side === "right") return { ...insets, right: px(insets.right + spare) };
  return { ...insets, left: px(insets.left + spare / 2), right: px(insets.right + spare / 2) };
};

/**
 * 見開きの 2 ページを 1 枚の続いたページとして組むか。中央の余白が 0 の縦書きのとき。2
 * ページをそれぞれの最後の行で区切ると、どこで終わってどこから始まるかがまだ見える。幅 2
 * 倍の 1 ページなら、行が真ん中をまっすぐ横切る。横書きは 2 ページのまま。1 ページにすると
 * 行が 2 倍の長さになるため。
 */
export const joinsSpread = (writingMode: WritingMode, settings: Pick<ThemeSettings, "gutter">): boolean =>
  writingMode === "vertical" && settings.gutter === 0;

/**
 * ウィンドウの幅のページでの、横書きの 1 行の最大の字数。40 字ほどを超えると、目が次の行の
 * 頭に戻りにくくなる。広いウィンドウの残りはページの横に空けておく。縦書きには上限が
 * 要らない。ページが広くなっても入る行が増えるだけで、1 行の長さはウィンドウの高さで決まる。
 */
export const MAX_LINE_CHARS = 40;

/**
 * ウィンドウの幅のページ (./pagination.ts の getReflowPaneWidth) で、リフローの
 * ページがとれる最大の幅 (CSS ピクセル)。設定の字間で MAX_LINE_CHARS 字が入る幅と、
 * その周りの余白。
 */
export const maxPaneWidth = (writingMode: WritingMode, settings: ThemeSettings, side: PaneSide): number => {
  if (writingMode === "vertical") return Infinity;
  const { left, right } = pageInsets(settings, side, writingMode);
  return MAX_LINE_CHARS * settings.fontSize * (1 + settings.letterSpacing) + left + right;
};

/** 章の文書の組み方を決める、そのほかのこと */
export interface ChapterHtmlOptions {
  /** 固定レイアウトのページと、枠への縮め方 */
  fixed?: FixedPageParams;
  /** 画像だけのページ。枠いっぱいに出す */
  imageOnly?: boolean;
  /** 利用者が、本の指定と違う書字方向を選んだ */
  forceWritingMode?: boolean;
  /** ページを出す枠。内側と外側がこれで決まる */
  side?: PaneSide;
  /** その枠の幅。縦書きの行を格子にそろえるのに使う */
  paneWidth?: number;
  /**
   * 本の言語 (書誌の dc:language)。章の文書が言語を書いていないときに使う。フォントは言語で
   * 字を選ぶ (読書 UD は、日本語の文書の中の引用符を全角のままにする) ので、言語の無い章は
   * 本の言語で組む
   */
  language?: string;
}

/** 言語タグ (BCP 47) の形。本から来る値なので、属性に書く前に確かめる */
const LANGUAGE_TAG = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;

/** 章の html 要素に lang も xml:lang も無ければ、本の言語を足す */
const withLanguage = (content: string, language: string | undefined): string => {
  const tag = language?.trim() ?? "";
  if (!LANGUAGE_TAG.test(tag)) return content;
  return content.replace(/<html\b([^>]*)>/i, (match, attrs: string) =>
    /(?:^|\s)(?:xml:)?lang\s*=/i.test(attrs) ? match : `<html lang="${tag}"${attrs}>`
  );
};

/**
 * 設定のうち、リフローの章のページの区切りを動かすものすべて。ページ数と先に
 * 用意したビューはレイアウトごとのものなので、これはそれらが古くなったと判断する鍵の
 * 一部になる (useChapterViews)。
 */
export const reflowLayoutKey = (settings: ThemeSettings): string =>
  [
    settings.fontSize,
    settings.lineHeight,
    resolveFontStack(settings),
    settings.margin,
    settings.gutter,
    settings.pageWidth,
    settings.letterSpacing,
    settings.showRuby ? "ruby" : "no-ruby",
  ].join("|");

const SCROLLBAR_HIDING_CSS = `
  html::-webkit-scrollbar,
  body::-webkit-scrollbar,
  *::-webkit-scrollbar {
    display: none;
  }
  html, body, * {
    scrollbar-width: none;
    -ms-overflow-style: none;
  }
`;

// 固定レイアウト (pre-paginated): 文書は宣言したビューポートの大きさを保ち、描く枠に
// 合わせて全体を縮める。見開きの左ページは右端 (ノド側) を基点にして、丸め誤差が
// 2 ページの真ん中の継ぎ目に出ないようにする。
const getFixedLayoutStyles = (
  themeSettings: ThemeSettings,
  fixed: FixedPageParams,
  side: PaneSide = "single"
): string => {
  const colors = resolveThemeColors(themeSettings);
  const { viewport } = fixed;
  const rawWidth = viewport.width * fixed.scale;
  const targetWidth = Math.abs(rawWidth - Math.round(rawWidth)) < 1e-6 ? Math.round(rawWidth) : rawWidth;
  const scale = ceilFloat32Scale(targetWidth, viewport.width);
  const anchorRight = side === "left";
  return `
    * {
      box-sizing: border-box;
    }
    html {
      height: 100%;
      width: 100%;
      margin: 0;
      padding: 0;
      overflow: hidden;
      background: ${colors.background} !important;
    }
    ${SCROLLBAR_HIDING_CSS}
    body {
      margin: 0 !important;
      padding: 0 !important;
      background: ${colors.background} !important;
      width: ${viewport.width}px !important;
      height: ${viewport.height}px !important;
      overflow: hidden;
      transform: scale(${scale});
      transform-origin: ${anchorRight ? "top right" : "top left"};
      /* 自分の <body> に writing-mode: vertical-rl を指定する本 (日本の漫画の表紙によくある)
          は、その向きが最初の包含ブロックに伝わり、body を右端から内側へ組む。上の縮小は
         transform なので、レイアウト上の body の幅は宣言したビューポートの幅のままで、
         iframe は枠の幅しかない。body が左にはみ出して切れてしまう。見開きの左ページは右上
         (ノド側)、それ以外は左上に留めて、縮小が想定する場所にページを置く。 */
      position: absolute;
      top: 0;
      ${anchorRight ? "right: 0;" : "left: 0;"}
    }
    #epub-content-wrapper {
      width: ${viewport.width}px;
      height: ${viewport.height}px;
      overflow: hidden;
      position: relative;
    }
    img, svg, image {
      max-width: 100%;
      max-height: 100%;
      object-fit: contain;
    }
    a {
      color: ${colors.link} !important;
    }
    ${REDUCED_MOTION_CSS}
  `;
};

/**
 * 「後ろに中身が続く」兄弟のセレクタ。見出しが章の最後かどうか (後ろの 3 行ぶんの箱を足すか) の
 * 判定に使う。空の要素・br・表示されない要素は数えない。置換要素 (img・hr など) は空でも数える。
 */
const FOLLOWING_CONTENT =
  ":not(br, script, style, link, template, meta, noscript, [hidden], :empty:not(img, hr, svg, picture, video, canvas, iframe, object, embed, math))";

/** 後ろに、要素に包まれていない文字が続く見出しに付ける印。CSS では「文字の兄弟」を見分けられない */
export const TEXT_FOLLOWS_ATTRIBUTE = "data-text-follows";

/**
 * 見出し (`h1`〜`h6`) の直後に、要素に包まれていない文字が続くとき、その見出しの開始タグに
 * `data-text-follows` を足す (`<body><h2>…</h2>本文の文字…</body>` のような書き方。電書協の
 * ガイドは段落に `p` を使うが、`body`・`div` の直下に文字を置く本もある)。見出しの後ろの 3 行ぶんの
 * 箱 (`getReflowableStyles` の `::after`) は、後ろに中身のある兄弟「要素」があるときだけ付くので、
 * 文字だけが続く見出しには付かず、段の最後に 1 つだけ残ることがあった。
 *
 * 足すのは開始タグの名前の直後の属性 1 つだけで、文字のノード・要素の数と並びは変えない (文字を
 * `span` で包むと、本のスタイルの `:last-child`・`h2 + p` などの判定や、読書位置の数え方の基になる
 * 文字のノードの親が変わる)。読み取るのは、見出しの終わりのタグの後ろの空白・`br`・コメントを
 * 飛ばした先が `<` でない (文字) ことだけ。先に要素が見つかる見出しには何もしない (すでに箱が付く)。
 */
const HAS_HEADING_TAG = /<h[1-6][\s/>]/i;

export const markHeadingsBeforeText = (html: string): string => {
  if (!HAS_HEADING_TAG.test(html)) return html;
  return html.replace(
    // 見出しの中身は、次の見出しの開始タグの手前までしか探さない (閉じていない見出しが多い章でも
    // 探す長さが積み重ならない。見出しの入れ子は HTML で許されない)
    /(<h([1-6]))(?=[\s/>])([^>]*>(?:(?!<\/h\2[\s>]|<h[1-6][\s/>])[\s\S])*<\/h\2\s*>(?:\s|<br\s*\/?>|<!--[\s\S]*?-->)*[^<\s])/gi,
    // 最後の 1 文字は文字の先頭 (`<` でも空白でもない)。見出しの中に `>` を含む属性の値があって
    // 開始タグを切り違えても、足すのは名前の直後なので壊れない
    (_match, open: string, _level: string, rest: string) => `${open} ${TEXT_FOLLOWS_ATTRIBUTE}${rest}`
  );
};

// リフローのレイアウト: iframe の中で、CSS の段組みで章をページに分ける
const getReflowableStyles = (
  themeSettings: ThemeSettings,
  writingMode: WritingMode,
  monoSelectors: string[] = [],
  horizontalSelectors: string[] = [],
  rubyUnderSelectors: string[] = [],
  forceWritingMode: boolean = false,
  side: PaneSide = "single",
  paneWidth?: number
): string => {
  const { fontSize, letterSpacing, showRuby } = themeSettings;
  const colors = resolveThemeColors(themeSettings);
  const fontStack = resolveFontStack(themeSettings);
  // 同梱したフォントは、選んだときだけ @font-face を入れる (章は blob: の文書なので、絶対の URL で)
  const bundledFontCss = usesBundledFont(themeSettings) ? bundledFontFaces(appBaseUrl()) : "";
  // 選んだフォントを 1 度だけ読んでおき、次からの章は blob: URL で指す (フォントを切り替えた
  // ときのため。起動したときに保存したフォントは main.tsx が読み始める)
  if (bundledFontCss) void preloadBundledFonts(bundledFontsIn(fontStack));
  const isVertical = writingMode === "vertical";
  const insets = pageInsets(themeSettings, side, writingMode, paneWidth);
  // 段と段はちょうど 1 ページ離れる。段と段の間の合計がちょうど 1 ビューポートなので、段の
  // 間は行の両端の余白になる
  const columnGap = isVertical ? insets.top + insets.bottom : insets.left + insets.right;
  // 本文の中の画像の高さの上限: ページの上下の余白の内側。ビューポートの高さ (100vh) まで
  // 許すと、1 ページに 1 枚だけの画像が下の余白にはみ出し、余白に重ねた読書位置の表示
  // (components/ReadingStatus.tsx) と重なる
  const imageMaxHeight = `calc(100vh - ${insets.top + insets.bottom}px)`;
  // 縦書きの段組みで % の幅だけを上限にすると、WebKitGTK は画像を段より広く組み、
  // break-inside: avoid でも複数ページに切る。ページの左右の余白の内側でも制限する。
  const imageMaxWidth = `calc(100vw - ${insets.left + insets.right}px)`;
  // `:is()` は寛容なセレクタの並びなので、本の CSS が使うセレクタで
  // 解釈できないものがあっても、規則全体が落ちずにそれだけが無視される。
  const monoMatch = ["pre", "code", "kbd", "samp", "tt", '[style*="mono" i]', '[style*="courier" i]']
    .concat(monoSelectors)
    .join(", ");
  // 向きを変えたときは、本の horizontal-tb のブロックも縦になる (下の強制した書字方向を参照)。
  // そのため縦書き用の字形が要る
  const horizontalMatch = (forceWritingMode ? [] : ['[style*="horizontal-tb" i]'])
    .concat(".aozora-tcy", ".aozora-horizontal", '[style*="text-combine" i]', horizontalSelectors)
    .join(", ");
  const cssWritingMode = isVertical ? "vertical-rl" : "horizontal-tb";
  const rubyUnderMatch = rubyUnderSelectors.join(", ");

  return `
    ${bundledFontCss}
    * {
      box-sizing: border-box;
    }
    html {
      height: 100% !important;
      width: 100% !important;
      margin: 0 !important;
      padding: 0 !important;
      overflow: hidden !important;
      background: ${colors.background} !important;
    }
    ${SCROLLBAR_HIDING_CSS}
    body {
      margin: 0 !important;
      padding: 0 !important;
      background: ${colors.background} !important;
      color: ${colors.text} !important;
      font-size: ${fontSize}px !important;
      line-height: ${lineHeightRatio(themeSettings)} !important;
      font-family: ${fontStack} !important;
      height: 100% !important;
      width: 100% !important;
      overflow: hidden !important;
      ${isVertical ? `
        writing-mode: vertical-rl;
        -webkit-writing-mode: vertical-rl;
        text-orientation: mixed;
      ` : `
        writing-mode: horizontal-tb;
      `}
    }
    ${forceWritingMode ? `
    /* 利用者が、本の指定と逆の向きを選んだ。本は書字方向を html や body や自分のクラスに
       指定し、クラスは包む要素から受け継ぐ値に勝つので、すべての要素に選んだ向きを与える。
       縦書きの中の本自身の横書きのブロックも一緒に変える。縦にした本では横書きのために
       書かれたものだし、横にした本ではもともと横書き。 */
    html, body, #epub-content-wrapper, #epub-content-wrapper * {
      writing-mode: ${cssWritingMode} !important;
      -webkit-writing-mode: ${cssWritingMode} !important;
    }
    ` : ""}
    /* フォントの上書き。EPUB のスタイルシートはほぼ必ず自分のクラス (.class_43-1、
       .heading_s10 など) に font-family を指定し、そうした規則は body から受け継ぐ値に、
       body の値がどれだけ !important でも勝つ。フォントの切り替えが効くように、
       選んだフォントをすべての要素に当て直す。埋め込みの @font-face が勝つことも防ぐ。 */
    #epub-content-wrapper, #epub-content-wrapper * {
      font-family: ${fontStack} !important;
    }
    /* …ただし、本自身が等幅の書体で組んだものは等幅のまま。複合セレクタを 1 つ足して上の
       全体の規則より詳細度を上げ、どちらも !important でもこちらが勝つようにする。 */
    #epub-content-wrapper :is(${monoMatch}),
    #epub-content-wrapper :is(${monoMatch}) * {
      font-family: ${MONOSPACE_STACK} !important;
    }
    ${isVertical && NEEDS_VERT_FEATURE ? `
    /* Vertical punctuation. WebKitGTK does not turn on the OpenType 'vert'
       feature by itself in vertical-rl, so brackets, 、。 and ー keep their
       horizontal glyphs (as if the text were merely stacked). Request the
       feature explicitly; it is a no-op where the browser already applies
       it and for glyphs without a vertical form. Blocks the book lays out
       horizontally inside the vertical text (writing-mode: horizontal-tb,
       tate-chu-yoko) must keep the horizontal forms, so they are reset by
       the more specific rule below. */
    #epub-content-wrapper, #epub-content-wrapper * {
      font-feature-settings: "vert" 1 !important;
    }
    #epub-content-wrapper :is(${horizontalMatch}),
    #epub-content-wrapper :is(${horizontalMatch}) * {
      font-feature-settings: normal !important;
    }
    ` : ""}
    /* 本文を包む要素。ページ分けのための CSS の段組み。包む要素はビューポートと
       同じ決まった大きさを持ち、ちょうど 1 段が収まる。あふれた段はきっかりビューポート
       1 つ分ずつ進み (column-width + column-gap = 100vw か 100vh)、ページの境目が行と段の
       境目にそろう。 */
    #epub-content-wrapper {
      padding: ${insets.top}px ${insets.right}px ${insets.bottom}px ${insets.left}px;
      /* 下のほうのブロックの余白の規則は、この包む要素を含むすべての div に合う。
         ちょうどビューポート 1 つ分の幅なので、押し出される先が無い。vertical-rl では余白で
         左の端の外へずれ、body の overflow: hidden がその帯をページから切り落とす。 */
      margin: 0;
      box-sizing: border-box;
      width: 100vw;
      height: 100vh;
      ${isVertical ? `
        /* 縦書き (日本語): vertical-rl では段は行の方向 (縦) に分かれるので、1 段がまるごと
           1 ページになり、あふれたページは 100vh ずつ下に重なる。 */
        writing-mode: vertical-rl;
        text-orientation: mixed;
        column-width: calc(100vh - ${columnGap}px);
        column-gap: ${columnGap}px;
        column-fill: auto;
      ` : `
        /* 横書き: 段は 100vw ずつ横に並ぶ */
        writing-mode: horizontal-tb;
        column-width: calc(100vw - ${columnGap}px);
        column-gap: ${columnGap}px;
        column-fill: auto;
      `}
    }
    /* 画像だけのページ (表紙や挿絵): 包む要素は buildChapterHtml から epub-image-page の
       クラスをもらう。切り取らずにビューポートいっぱいに出す。大きさは vw・vh で指定し、
       間の要素に頼らない (vertical-rl の flex では大きさが当てにならない)。 */
    #epub-content-wrapper.epub-image-page {
      padding: 0;
      width: 100vw;
      height: 100vh;
      display: flex;
      justify-content: center;
      align-items: center;
      column-width: auto;
      overflow: hidden;
    }
    /* 包む要素 (div・p・figure・a) をつぶし、画像そのものを中央に置く flex の子にする */
    #epub-content-wrapper.epub-image-page :not(img):not(svg):not(svg *) {
      display: contents;
    }
    #epub-content-wrapper.epub-image-page img {
      /* 高さいっぱいまで大きくするが、ビューポートより広くはしない。その枠の中で
         object-fit が縦横比を保つ */
      display: block;
      width: auto;
      height: 100vh;
      max-width: 100vw;
      max-height: 100vh;
      object-fit: contain;
      margin: 0;
    }
    #epub-content-wrapper.epub-image-page svg {
      display: block;
      width: 100vw;
      height: 100vh;
      margin: 0;
    }
    a {
      color: ${colors.link} !important;
    }
    /* 高コントラストの設定 (prefers-contrast: more) では、リンクを色だけでなく下線でも示す */
    @media (prefers-contrast: more) {
      a {
        text-decoration: underline !important;
      }
    }
    ${REDUCED_MOTION_CSS}
    /* 選んだ文字。webview の選択の色は、ページにフォーカスが無いと薄い灰色になり
       (ページ送りの領域がクリックを受けるので常にそうなる)、暗いページではまったく見えない */
    ::selection {
      background-color: ${selectionColor(colors)} !important;
      color: ${colors.text} !important;
    }
    /* 利用者が引いたマーカー。./selection.ts が CSS Custom Highlight API で描く (本に
       マークアップは足さない)。半透明なので、どのテーマでも本文が読める */
    ${HIGHLIGHT_COLORS.map((color) => `::highlight(${highlightName(color)}) { background-color: ${HIGHLIGHT_PAINT[color]}; }`).join("\n    ")}
    /* 強制色 (Windows のハイコントラストなど) では、作者の色は利用者のシステムの色に置き換えられ、
       4 色のマーカーが同じ色になりうる。色の違いに頼らず、下線の種類で見分けられるようにする
       (置き換えられなければ、半透明の色にこの下線が重なるだけ) */
    @media (forced-colors: active) {
      ${HIGHLIGHT_COLORS.map(
        (color) =>
          `::highlight(${highlightName(color)}) { background-color: Highlight; color: HighlightText; text-decoration: underline ${HIGHLIGHT_UNDERLINE[color]}; text-decoration-color: HighlightText; }`,
      ).join("\n      ")}
    }
    /* 本文の中の画像: 1 ページより広く・高くしない (高さは上下の余白の内側まで) */
    img, svg, image {
      max-width: 100%;
      max-height: ${imageMaxHeight};
      width: auto;
      height: auto;
      object-fit: contain;
      display: block;
      margin: 0 auto;
      break-inside: avoid;
    }
    ${isVertical ? `
    /* 横組みの段落を一つの横向きの箱にすると、WebKit の縦の段組みで分割されず、
       ページより高い箱の下が見えなくなる。各段落を横向きの箱にし、外の縦組みで
       上から下に並べる。ページの高さを超えた分は左の列とその次のページへ進む。 */
    #epub-content-wrapper span.aozora-horizontal,
    #epub-content-wrapper .aozora-horizontal-block > * {
      display: inline-block;
      writing-mode: horizontal-tb;
      inline-size: fit-content;
      max-inline-size: min(24em, ${imageMaxWidth});
      vertical-align: text-top;
    }
    #epub-content-wrapper span.aozora-horizontal {
      text-indent: 0;
    }
    #epub-content-wrapper .aozora-horizontal-block > * {
      vertical-align: bottom;
    }
    ` : ""}
    /* 大きな字も、本文の行送りに収まる範囲。line-height: 0 で行ボックスは親の値を使う。 */
    body .aozora-size {
      font-size: min(var(--aozora-size), max(100%, ${Math.max(fontSize, baseLineHeightPx(themeSettings) - Math.ceil(fontSize * 0.12))}px));
      line-height: 0;
    }
    ${isVertical ? "body .aozora-small-kana { inset-block-start: -0.2em; } body .aozora-horizontal .aozora-small-kana { inset-block-start: auto; }" : ""}
    /* 鎖線はダッシュと点が交互になる。text-decoration-style に鎖線はないので背景で組む。 */
    .aozora-line-chain {
      --aozora-chain: currentColor 0 0.28em, transparent 0.28em 0.43em,
                     currentColor 0.43em 0.5em, transparent 0.5em 0.65em;
      background-image: repeating-linear-gradient(${isVertical ? "to bottom" : "to right"}, var(--aozora-chain));
      background-size: ${isVertical ? "1px 100%" : "100% 1px"};
      background-position: ${isVertical ? "right center" : "center bottom"};
      background-repeat: no-repeat;
      padding-block-${isVertical ? "start" : "end"}: 0.14em;
      -webkit-box-decoration-break: clone;
      box-decoration-break: clone;
    }
    ${isVertical ? `
    .aozora-line-chain.aozora-line-left {
      background-position: left center;
      padding-block-start: 0;
      padding-block-end: 0.14em;
    }
    .aozora-horizontal .aozora-line-chain {
      background-image: repeating-linear-gradient(to right, var(--aozora-chain));
      background-size: 100% 1px;
      background-position: center bottom;
      padding-block-start: 0;
      padding-block-end: 0.14em;
    }
    ` : ""}
    img.aozora-illustration {
      max-width: ${imageMaxWidth};
    }
    /* 青空文庫の画像の注記は、本文の文字の位置を動かさずに表示する。 */
    .aozora-image-label::after {
      content: attr(data-label);
      overflow-wrap: anywhere;
    }
    img.aozora-illustration + .aozora-image-label {
      display: block;
    }
    /* 青空文庫の訓点 (漢文の返り点と送り仮名)。字の間に置く、文字のノードを持たない空の要素で、
       字の横に CSS の ::after で小さく (本文の半分の大きさで) 描く。文字のノードを足すと読書位置・
       検索・コピーに混ざる。::after の文字は選択にもコピーにも入らない。
       ::after は幅 (進む向きの大きさ) を 0 にした inline-block で、字の間隔は変わらない。位置は
       relative の left・top で寄せる。absolute は使わない: 空の inline が作る包含ブロックを、
       縦書きの WebKit が正しく測らない。::before の WORD JOINER は、字と訓点の間と訓点と後ろの
       句読点の間で行を折らせない (訓点だけが次の行の頭に回らない)。
       縦書きは、返り点が字の左下 (下端をそろえ、2 字なら上に積む)、送り仮名が右下 (中ほどから下へ)。
       横書きは、どちらも字の下に、返り点が左下、送り仮名が右下 (半角ぶん右へずらして、後ろの字の
       返り点とぶつからないようにする)。 */
    .aozora-kaeri::before, .aozora-okuri::before {
      content: "\\2060";
    }
    .aozora-kaeri::after, .aozora-okuri::after {
      content: attr(data-kunten);
      display: inline-block;
      inline-size: 0;
      white-space: nowrap;
      font-size: 0.5em;
      line-height: 1;
      font-weight: normal;
      font-style: normal;
      position: relative;
    }
    ${isVertical ? `
    .aozora-kaeri::after { direction: rtl; left: -1.5em; top: -0.5em; }
    .aozora-okuri::after { direction: ltr; left: 1.5em; top: -1em; }
    ` : `
    .aozora-kaeri::after { direction: ltr; left: -2em; top: 1em; }
    .aozora-okuri::after { direction: ltr; left: -1em; top: 1em; }
    `}
    p, div, section, article {
      /* 横書きの段落の間の余白。縦書きは印刷した日本語の本と同じく行の格子に乗り
         (pageInsets)、段落は字下げで示す。1 行に満たない隙間を入れると、その後のすべての
         行が格子からずれる。 */
      ${isVertical ? "margin: 0;" : "margin: 0 0 0.8em 0;"}
      word-wrap: break-word;
      overflow-wrap: break-word;
    }
    /* ルビ。WebKit はルビの箱を親文字の内容領域の外に積み、その分だけ行の箱を大きくするので、
       ルビのある行は無い行より行の送りが広くなる。ルビをその厚さだけ引き戻して行間に収める
       (Chromium はこの余白を無視して、もともとそこに置く)。これで行の送りがそろう。-1.5em
       (ルビのフォントの) あれば、どの CJK フォントの内容領域も覆える (Noto CJK は 1.43em)。
       余った分はルビを少し外へ押すだけ。 */
    rt {
      margin-block-start: -1.5em !important;
    }
    /* 青空文庫の割り注（［＃割り注］…［＃割り注終わり］）。行の中に、半分の大きさの字を 2 行に積む。
       進む向きの大きさ (inline-size) は、変換が字数の半分 (改行があれば最長の行) を style で書く
       ので、2 行にちょうど割れる (全角の字の近似。欧字は狭いので、行が短めに余る)。縦書きは 2 列で、
       右の列から読む。1 つの箱で、途中で行や段を折らない (長いものは行の幅で 3 行以上に折る)。
       本の字なので文字のノードは普通に数える。周りの字下げ・地付きは受け継がない。 */
    .aozora-warichu {
      display: inline-block;
      max-inline-size: 100%;
      font-size: 0.5em;
      line-height: 1.2;
      white-space: normal;
      text-indent: 0;
      text-align: start;
      /* 縦書きは、middle だと 2 列が本文の列の中心から 5px ほど右にずれる (18px の字で測った)。
         text-top だと 1px 以内。横書きは middle で中央に来る。 */
      vertical-align: ${isVertical ? "text-top" : "middle"};
    }
    /* 青空文庫の左ルビ（［＃「…」の左に「…」のルビ］）。縦書きは字の左、横書きは字の下。
       上のルビとは反対側から引き戻す。読みは rt で、読書位置には数えない (./textPosition.ts)。 */
    ruby.aozora-ruby-left {
      ruby-position: under;
    }
    #epub-content-wrapper ruby.aozora-ruby-left > rt {
      margin-block-start: 0 !important;
      margin-block-end: -1.5em !important;
    }
    ${rubyUnderMatch ? `
    /* 親文字の下に置くルビ: 反対側から引き戻す。 */
    #epub-content-wrapper :is(${rubyUnderMatch}) rt,
    #epub-content-wrapper rt:is(${rubyUnderMatch}) {
      margin-block-start: 0 !important;
      margin-block-end: -1.5em !important;
    }
    ` : ""}
    ${letterSpacing > 0 ? `
    /* 字間。本の指定より優先する。フォントと同じく、本のクラスは body から受け継ぐ値に
       勝ってしまうため。ルビと縦中横と訓点は自分の字間のまま。広げると 2 桁の数字が 1em に
       収まらなくなる。 */
    #epub-content-wrapper, #epub-content-wrapper * {
      letter-spacing: ${letterSpacing}em !important;
    }
    #epub-content-wrapper rt,
    #epub-content-wrapper .aozora-kaeri::after,
    #epub-content-wrapper .aozora-okuri::after,
    #epub-content-wrapper :is(${horizontalMatch}),
    #epub-content-wrapper :is(${horizontalMatch}) * {
      letter-spacing: normal !important;
    }
    ` : ""}
    ${showRuby ? "" : `
    /* ルビを隠す: 読みと、読みがとっていた場所を消す。本文の位置はもともとルビを
       数えないので (./textPosition.ts)、ルビを出しても隠しても本の中の場所は変わらない。 */
    rt, rp {
      display: none !important;
    }
    `}
    /* 見出しも行の格子に乗せる。見出しの文字は本文より大きく、UA の既定の余白 (em) や本の指定の
       行の高さのままだと、見出し 1 つが行送りの端数 (18px・1.8 で 3.13 行) を取り、後ろの本文が
       ほかのページの行から 3px ほどずれる。行の高さは、見出しの文字が収まる最小の行送りの整数倍
       (文字が行送り以下なら 1 行ぶん、超えれば 2 行ぶん…。折り返しても整数倍のまま)。本文の行送りと
       同じく、本のクラスの指定より優先する (!important)。余白は前 2 行・後 1 行で、本の
       クラスが決めた余白 (章扉の大きな余白など) は残す。要素名だけの規則なので、本の
       h2 { margin } は上書きし、.heading { margin } のようなクラスの規則には負ける。
       round() が無い webview では宣言が落ち、これまでの行の高さのまま。 */
    h1, h2, h3, h4, h5, h6 {
      line-height: round(up, 1em, ${baseLineHeightPx(themeSettings)}px) !important;
      margin-block: ${2 * baseLineHeightPx(themeSettings)}px ${baseLineHeightPx(themeSettings)}px;
      break-inside: avoid;
    }
    /* Chromium では break-after も効く。末尾では空要素や br と見出しを同じ段に縛らない。 */
    :is(h1, h2, h3, h4, h5, h6):has(~ ${FOLLOWING_CONTENT}),
    :is(h1, h2, h3, h4, h5, h6)[${TEXT_FOLLOWS_ATTRIBUTE}],
    #epub-content-wrapper :has(~ ${FOLLOWING_CONTENT}) :is(h1, h2, h3, h4, h5, h6) {
      break-after: avoid;
    }
    /* 見出しが段の最後に 1 つだけ残らないようにする。WebKitGTK の段組みは break-after: avoid を
       無視する (break-inside: avoid は守る) ので、見出しの箱に、後ろの余白 1 行と本文 2 行ぶんを
       含めて、残りの段に収まらなければ見出しごと次の段へ送らせる。空の ::after を 3 行ぶんの
       高さにし、同じ大きさの負の余白で打ち消す。負の余白は見出しの下の余白と重なって (余白の
       相殺)、見出しの下の余白は max(本の指定, 次の要素の上の余白) − 3 行ぶんの分だけ引かれ、
       箱の分とちょうど釣り合う。見出しの文字・後ろの本文の位置は変わらず、DOM も文字も増えない。
       見出しに下の枠線や余白があって相殺が起きないときは、箱が見出しの中に収まって何も起きない。
       後ろに何も続かない見出し (章の最後の見出し。入れ物に包まれていても、見出しもその祖先も後ろに
       中身のある兄弟がないもの) には当てない。当てると、見出しの文字は段に収まるのに箱が収まらず、
       前の本文と同じページに残るはずの見出しだけが次のページに送られる。後ろに続くのは、中身の
       ある兄弟要素 (空の要素・br・script などは数えない。img・hr などの置換要素は数える) で、見出し自身か、
       見出しを包む祖先 (#epub-content-wrapper の内側) のどれかに続くときに当てる。要素に包まれていない
       文字の兄弟は CSS では見分けられないので、見出しの直後に文字が続くときは
       markHeadingsBeforeText が開始タグに印 (data-text-follows) を付け、その見出しにも当てる。空白
       だけの <p> は「続く」と扱う。 */
    :is(h1, h2, h3, h4, h5, h6):has(~ ${FOLLOWING_CONTENT})::after,
    :is(h1, h2, h3, h4, h5, h6)[${TEXT_FOLLOWS_ATTRIBUTE}]::after,
    #epub-content-wrapper :has(~ ${FOLLOWING_CONTENT}) :is(h1, h2, h3, h4, h5, h6)::after {
      content: "";
      display: block;
      block-size: ${3 * baseLineHeightPx(themeSettings)}px;
      margin-block-end: ${-3 * baseLineHeightPx(themeSettings)}px;
      pointer-events: none;
    }
    figure {
      margin: 0.5em 0;
      text-align: center;
      break-inside: avoid;
    }
    figure img {
      display: block;
      margin: 0 auto;
      max-width: 100%;
      max-height: ${imageMaxHeight};
      height: auto;
    }
  `;
};

/**
 * 章ごとに持つ本のセレクタ。章ごとに 1 回だけ読む。章は何度も組む (見開きのページごとに 1
 * 回、ページを数えるためにもう 1 回、設定を変えるたびにまた) が、マークアップは変わらない。
 * 弱い参照を鍵にするので、読み込み側が手放した章は項目も一緒に消える。
 */
const chapterSelectors = new WeakMap<ChapterContent, BookSelectors>();

const selectorsOf = (chapter: ChapterContent): BookSelectors => {
  let selectors = chapterSelectors.get(chapter);
  if (!selectors) {
    selectors = extractBookSelectors(chapter.content);
    chapterSelectors.set(chapter, selectors);
  }
  return selectors;
};

/** 見出しの印付けを済ませた章の body。同じ章を見開きや設定変更で組み直すたびに正規表現を走らせない */
const markedBodies = new WeakMap<ChapterContent, string>();

const markedBodyOf = (chapter: ChapterContent, body: string): string => {
  const cached = markedBodies.get(chapter);
  if (cached !== undefined) return cached;
  const marked = markHeadingsBeforeText(body);
  markedBodies.set(chapter, marked);
  return marked;
};

// テーマのスタイルとページ分けの包む要素を付けて、HTML を組み立てる
export const buildChapterHtml = (
  chapter: ChapterContent,
  themeSettings: ThemeSettings,
  writingMode: WritingMode,
  options: ChapterHtmlOptions = {}
): string => {
  const { fixed, imageOnly = false, forceWritingMode = false, side = "single", paneWidth, language } = options;
  const themeStyles = fixed
    ? getFixedLayoutStyles(themeSettings, fixed, side)
    : getReflowableStyles(
        themeSettings,
        writingMode,
        selectorsOf(chapter).monospace,
        writingMode === "vertical" && !forceWritingMode ? selectorsOf(chapter).horizontal : [],
        selectorsOf(chapter).rubyUnder,
        forceWritingMode,
        side,
        paneWidth
      );
  const styleTag = `<style id="epub-theme">${themeStyles}</style>`;
  let content = chapter.content;

  // テーマのスタイルを入れた、正しい HTML の構造にする。スタイルには本のスタイルシートから
  // 読んだセレクタが入るので、置き換えは関数で渡す。文字列で渡すと、セレクタの中の `$&`・
  // `$'` などが置き換えの記法として読まれ、本文の一部がスタイルに紛れ込む。
  if (content.includes("</head>")) {
    content = content.replace("</head>", () => `${styleTag}</head>`);
  } else if (content.includes("<body")) {
    content = content.replace("<body", () => `<head>${styleTag}</head><body`);
  } else if (content.includes("<html")) {
    // html タグはあるが head が無い
    content = content.replace(/<html([^>]*)>/i, (_match, attrs: string) => `<html${attrs}><head>${styleTag}</head>`);
  } else {
    // HTML の構造が整っていない
    content = `<!DOCTYPE html><html><head>${styleTag}</head><body>${content}</body></html>`;
  }
  content = withChapterCsp(withLanguage(content, language));

  // body の中身をページ分けの包む要素で包む
  const wrapperClass = imageOnly ? ' class="epub-image-page"' : "";
  return content.replace(
    /<body([^>]*)>([\s\S]*)<\/body>/i,
    (_match, attrs: string, body: string) =>
      `<body${attrs}><div id="epub-content-wrapper"${wrapperClass}>${
        imageOnly ? unwrapSvgImage(body) : fixed ? body : markedBodyOf(chapter, body)
      }</div></body>`
  );
};

