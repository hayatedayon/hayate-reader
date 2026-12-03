// 本の書き方と、ページのめくる向きを決める。
//
// どちらの答えも 2 つの元から、順に当てて決める。パッケージ文書が宣言することと、最初の章の
// CSS が示すこと。CSS が勝つ。何も言わないパッケージはよくある (日本の本は、
// スタイルシートでしか縦書きと分からないことが多い) が、何かを言うパッケージが自分の章に
// 打ち消されることはまれなので。
//
// 注意: 右綴じの本が縦書きとは限らない。RTL は、アラビア語・ヘブライ語 (横書きの
// 右から左) と日本語の縦書きの両方を含み、日本の技術書の多くは横書きの左から右。そのため、
// どちらの答えを推測するのにも言語は使わない。

import type { EpubMetadata } from "../types/epub";
import type { PageDirection, WritingMode } from "./types";

export interface WritingModeResult {
  writingMode: WritingMode;
  pageDirection: PageDirection;
}

/**
 * 本が `writing-mode` の 1 つの値に使いうる書き方。接頭辞の無いプロパティはコロンの後に
 * 空白がある形も無い形もあり、2 つのベンダー接頭辞は同じ名前の前に付く。
 *
 * `horizontal-tb` の並びには、わざと `-webkit-` を入れていない。この確かめ方はずっとそう書
 * いてあり、足すと、これまで無視していた宣言に従うようになってしまう。呼び出し側に
 * 隠さずここに並べ、この非対称が見えるようにしている。
 */
const spellings = (value: string, prefixes: string[]): string[] => [
  `writing-mode: ${value}`,
  `writing-mode:${value}`,
  ...prefixes.map((prefix) => `${prefix}writing-mode: ${value}`),
];

const VERTICAL_RL = spellings("vertical-rl", ["-epub-", "-webkit-"]);
const HORIZONTAL_RL = spellings("horizontal-rl", ["-epub-", "-webkit-"]);
const HORIZONTAL_TB = spellings("horizontal-tb", ["-epub-"]);

const declares = (css: string, needles: string[]): boolean => needles.some((needle) => css.includes(needle));

/**
 * 本の書誌と最初の章の CSS から決める、本の組み方。`chapterContent` は空でもよく、
 * そのときは書誌だけを使う。
 */
export const detectWritingMode = (
  metadata: EpubMetadata,
  chapterContent: string
): WritingModeResult => {
  // 横書きなら左から右を既定にし、右から左は縦書きのときだけ
  let writingMode: WritingMode = "horizontal";
  let pageDirection: PageDirection = "ltr";

  // ---- パッケージ文書が宣言すること ----
  if (metadata.direction === "rtl") {
    pageDirection = "rtl";
  }
  if (metadata.writing_mode === "vertical-rl") {
    writingMode = "vertical";
    pageDirection = "rtl";
  }
  if (metadata.writing_mode === "horizontal-rl") {
    writingMode = "horizontal";
    pageDirection = "rtl";
  }

  if (!chapterContent) return { writingMode, pageDirection };

  // ---- 最初の章の CSS が示すこと ----
  // 後の確かめが前のものを上書きするので、本が行ういちばん詳しい宣言が効く。
  const css = chapterContent.toLowerCase();

  if (declares(css, VERTICAL_RL)) {
    writingMode = "vertical";
    pageDirection = "rtl";
  }
  if (declares(css, HORIZONTAL_RL)) {
    writingMode = "horizontal";
    pageDirection = "rtl";
  }
  if (declares(css, HORIZONTAL_TB)) {
    writingMode = "horizontal";
    // はっきり横書き: パッケージが右から左を求めていなければ、左から右に戻す。横書きの
    // 文字でも、正当に右から左を求めることがある
    if (metadata.direction !== "rtl") {
      pageDirection = "ltr";
    }
  }

  // CSS で page-progression-direction をはっきり指定していれば、それが最後の決め手
  if (css.includes("page-progression-direction: rtl")) {
    pageDirection = "rtl";
  } else if (css.includes("page-progression-direction: ltr")) {
    pageDirection = "ltr";
  }

  return { writingMode, pageDirection };
};

/**
 * 利用者が本に書字方向を選んだ後の、本の組み方。選んでいないか、選んだのが本の求めるものと
 * 同じなら、本自身のレイアウトのまま (綴じ方向も。横書きの右綴じの本はそのまま)。本を逆の
 * 向きにすると、その向きに合う綴じ方向をとる。縦書きは右から左、横書きは左から右に読む。
 */
export const chooseWritingMode = (own: WritingModeResult, choice: WritingMode | null): WritingModeResult => {
  if (!choice || choice === own.writingMode) return own;
  return { writingMode: choice, pageDirection: choice === "vertical" ? "rtl" : "ltr" };
};
