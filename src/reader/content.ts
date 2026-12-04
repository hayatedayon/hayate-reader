// 描く前に、章のマークアップを調べる。
//
// 章の中身は本から来る信頼できない HTML で、サンドボックスにした iframe にしか入れない
// (./views.ts)。ここではそれを文書に解析することはしない。描く側がページを組む前に答えを
// 知っておく必要のある問いに、文字のまま読んで答えるものと、大きな画像を HTML の外へ
// 出す書き換えが 1 つあるだけ。

import type { ChapterContent } from "../types/epub";

/**
 * body が <image> を 1 つ包む <svg> 1 つだけのページ。ほとんどの EPUB の
 * 表紙がこの書き方をする。デスクトップが文字の拡大率に端数を求めると、WebKit は SVG の
 * 中身を違う大きさで描く。画像がその倍率で拡大され、箱の左上に寄せられて、ページが片側に
 * 押し出されたように見える。ただの <img> は別の経路を通って正しく描かれ、画像だけの
 * ページならどちらも同じことを言うので、描く前に包みを外す。
 */
const SOLE_SVG_IMAGE =
  /^\s*<svg\b[^>]*>\s*<image\b([^>]*?)\/?>(?:\s*<\/image>)?\s*<\/svg>\s*$/i;

export const unwrapSvgImage = (body: string): string => {
  const svg = body.match(SOLE_SVG_IMAGE);
  if (!svg) return body;
  const href = svg[1].match(/(?:xlink:)?href\s*=\s*"([^"]*)"/i);
  if (!href) return body;
  return `<img src="${href[1]}" alt="" />`;
};

/**
 * 章の body が文字の無い画像 1 枚 (表紙・挿絵) なら true。そうしたページは、
 * ビューポートいっぱいに 1 枚で出す。
 */
export const isImageOnlyChapter = (content: string): boolean => {
  // ほとんどの章は画像の無い文字だけ。body を切り出して写さずにそう答える。長い章では毎回数
  // MB になる
  if (!/<(?:img|svg)\b/i.test(content)) return false;
  const bodyMatch = content.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  const body = (bodyMatch ? bodyMatch[1] : content)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "");
  const imageCount = (body.match(/<(img|svg)\b/gi) ?? []).length;
  if (imageCount !== 1) return false;
  // 青空文庫のキャプションは文字の位置を保つため擬似要素で出す。画像だけとして全面に
  // 拡大すると、その説明を置く余地が無くなる。
  if (/\bclass\s*=\s*["'][^"']*\baozora-image-label\b/i.test(body)) return false;
  const text = body
    .replace(/<svg[\s\S]*?<\/svg>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|&#160;/g, "")
    .trim();
  return text.length === 0;
};

/**
 * 章ごとに一度だけ判定した [`isImageOnlyChapter`] の答え。章はビューを組むたびと、ページを
 * 数えるたびに問われるが、マークアップは変わらない。画像のある長い章では 1 回の判定が本文
 * 全体をたどるので、覚えておく。弱い参照を鍵にするので、読み込み側が手放した章は項目も
 * 一緒に消える。
 */
const imageOnlyChapters = new WeakMap<ChapterContent, boolean>();

export const chapterIsImageOnly = (chapter: ChapterContent): boolean => {
  let imageOnly = imageOnlyChapters.get(chapter);
  if (imageOnly === undefined) {
    imageOnly = isImageOnlyChapter(chapter.content);
    imageOnlyChapters.set(chapter, imageOnly);
  }
  return imageOnly;
};

// ---- 本自身のスタイルシートから読むセレクタ ----
//
// リーダーは本の組版 (フォント・色・書字方向) を上書きし、本自身の
// 規則のいくつかはその上書きを越えて残る必要がある。CSS で「本がこう組んでいる要素」を
// 求める方法は無いので、本の <style> の塊から該当する規則を探し、そのセレクタを上書きの中で
// 使い直す。詳細度を上げて勝つようにする。それぞれの並びの当て方は ./chapterHtml.ts の
// getReflowableStyles を参照。

const STYLE_BLOCK_PATTERN = /<style[^>]*>([\s\S]*?)<\/style>/gi;
const CSS_RULE_PATTERN = /([^{}]+)\{([^{}]*)\}/g;

/** 上書きが見逃さなければならない、本自身の規則のセレクタを種類ごとに。 */
export interface BookSelectors {
  monospace: string[];
  horizontal: string[];
  rubyUnder: string[];
}

/**
 * 本のスタイルの塊を一巡りするだけで、すべての種類のセレクタを読む。章の <style> の塊は本の
 * スタイルシート全体を持ち (Rust 側が埋め込む)、大きな本では数百の規則になる。
 * 種類ごとにたどらずに 1 回で済ませることが、章を組む手間のほとんどを占める。
 */
export const extractBookSelectors = (html: string): BookSelectors => {
  const monospace = new Set<string>();
  const horizontal = new Set<string>();
  const rubyUnder = new Set<string>();
  for (const block of html.matchAll(STYLE_BLOCK_PATTERN)) {
    for (const rule of block[1].matchAll(CSS_RULE_PATTERN)) {
      const selector = rule[1].trim();
      // アットルールの前置き (@media・@font-face) はセレクタではない。中の規則は
      // 同じ一巡りで別に合わせる。
      if (!selector || selector.startsWith("@")) continue;
      const declarations = rule[2];
      if (isMonospace(declarations)) monospace.add(selector);
      if (HORIZONTAL_LAYOUT_PATTERN.test(declarations)) horizontal.add(selector);
      if (RUBY_UNDER_PATTERN.test(declarations)) rubyUnder.add(selector);
    }
  }
  return { monospace: [...monospace], horizontal: [...horizontal], rubyUnder: [...rubyUnder] };
};

// コードの見本は <pre>・<code> ではなく、ただの <p class="..."> であることが多い。
// そのため本文のフォントの上書きは、本のどのクラスに触らないかを知る必要がある。
const MONOSPACE_FONT_PATTERN = /mono|courier|consolas|menlo|monaco/i;

const isMonospace = (declarations: string): boolean => {
  const declared = /font-family\s*:\s*([^;]+)/i.exec(declarations);
  return declared !== null && MONOSPACE_FONT_PATTERN.test(declared[1]);
};

export const extractMonospaceSelectors = (html: string): string[] => extractBookSelectors(html).monospace;

// 本が縦書きの中で横に組むもののセレクタ。横書きの表・キャプションと縦中横。-webkit-・
// -epub- の接頭辞の付いたプロパティにも合う。接頭辞は同じ名前の前に付くので。
const HORIZONTAL_LAYOUT_PATTERN =
  /writing-mode\s*:\s*horizontal-tb|text-combine-upright\s*:\s*(?:all|digits)|text-combine\s*:\s*horizontal/i;

export const extractHorizontalSelectors = (html: string): string[] => extractBookSelectors(html).horizontal;

// 本が、ルビを親文字の下・後ろに置くときのセレクタ (古い -webkit-ruby-position: after の
// 形も)。
const RUBY_UNDER_PATTERN = /ruby-position\s*:\s*(?:under|after)\b/i;

export const extractRubyUnderSelectors = (html: string): string[] => extractBookSelectors(html).rubyUnder;

// ---- 大きな画像を HTML の外へ出す ----

// Rust 側は章の画像を book-resource プロトコルから返すが、スタイルシートが参照するもの
// (プロトコルが無ければすべての画像) は今も base64 の data URI で埋め込む。
// 大きいものはここで blob URL に出し直す。そうすると文書を解析する時間がわずかになり、
// 画像のバイトが HTML のトークナイザを通らない (固定レイアウトのページはたいてい大きな画像
// 1 枚)。
const DATA_URI_RE = /data:([\w/+.-]+);base64,([A-Za-z0-9+/=]+)/g;
const EXTERNALIZE_MIN_BYTES = 32 * 1024;

/**
 * `content` の大きな data URI を blob URL に置き換える。返した URL は呼び出し側のもので、
 * それを持つビューを捨てるときに無効にしなければならない。変換できない画像は data
 * URI のまま。
 */
export const externalizeImages = async (content: string): Promise<{ content: string; urls: string[] }> => {
  const large = Array.from(content.matchAll(DATA_URI_RE)).filter((m) => m[0].length >= EXTERNALIZE_MIN_BYTES);
  if (large.length === 0) return { content, urls: [] };
  const urls = await Promise.all(
    large.map(async (m) => {
      try {
        return URL.createObjectURL(await (await fetch(m[0])).blob());
      } catch {
        return null; // この画像は data URI のまま
      }
    })
  );
  let next = 0;
  const converted = content.replace(DATA_URI_RE, (whole) => {
    if (whole.length < EXTERNALIZE_MIN_BYTES) return whole;
    return urls[next++] ?? whole;
  });
  return { content: converted, urls: urls.filter((u): u is string => u !== null) };
};
