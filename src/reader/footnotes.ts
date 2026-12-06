// 脚注。注を指す本文のリンクと、注そのもの。
//
// 本が注の番号を示すやり方は 1 つではない。EPUB 3 はリンクに epub:type="noteref" (または
// role="doc-noteref") を、注に epub:type="footnote"・"endnote" を付ける。日本の本の
// 多くはどちらも付けず、番号を小さな数字や星印で (よく <sup> の中に) 書き、注の章の段落を
// 指す。どちらでも、リーダーはページを離れずに番号のそばの小さな窓に注を出し、そこで
// 読むには長すぎる注には移動も出す。
//
// ページ送りの領域がページ全体を覆っているので、クリックがリンクそのものに届くことはない。
// 画像のとき (views.ts の imageSourceAt) と同じく、領域がまずここに聞く。
//
// 注は本自身の HTML で、信頼できない。文字だけを段落ごとに取り、窓はそれを文字として出し、
// マークアップとしては出さない。リーダーが本文を読むどこでもそうするように、ルビの読みは
// 除く。

import { frameScale, pointInFrame } from "./framePoint";

/** ポインタの下の注の番号 */
export interface NoteLink {
  /** 指す先。パッケージ文書からの相対で、フラグメントを含む */
  href: string;
  /** 番号の画面上の場所。そのそばに窓を置くため */
  rect: DOMRect;
  /** 番号と同じ文書にあれば、その注 */
  target: Element | null;
}

/** 窓に出す形の注 */
export interface Footnote {
  paragraphs: string[];
  /** 本の中の場所。そこへ移るため */
  href: string;
}

/** 窓に出す注の最大の長さ (文字数)。残りは移動した先で読む */
export const MAX_NOTE_CHARS = 3000;

/** 注の番号と注の epub:type の値と ARIA の role */
const NOTEREF_TYPES = new Set(["noteref", "doc-noteref"]);
const NOTE_TYPES = new Set([
  "footnote",
  "endnote",
  "rearnote",
  "note",
  "footnotes",
  "endnotes",
  "rearnotes",
  "doc-footnote",
  "doc-endnote",
  "doc-endnotes",
]);

/**
 * How a reference with nothing else to go on is recognised: a few
 * characters, a number or a mark - 1, *1, ※2, (3), 注4, [５], 〔六〕.
 */
const MARKER = /^[[(（［〔【<＜]?\s*(?:[*＊※†‡]+|注)?\s*[0-9０-９一二三四五六七八九十〇]*\s*[\])）］〕】>＞]?$/;

/** リンクの文字が注の印として読めるか。 */
export function looksLikeNoteMarker(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === "" || [...trimmed].length > 8) return false;
  // 番号の無い印だけ (* だけ) も数え、番号だけも数える
  return MARKER.test(trimmed) && /[*＊※†‡0-9０-９一二三四五六七八九十〇]/.test(trimmed);
}

/** epub:type か role の値が注の番号を指すか。 */
export function namesNoteref(...values: (string | null)[]): boolean {
  return values.some((value) => (value ?? "").split(/\s+/).some((token) => NOTEREF_TYPES.has(token)));
}

/** epub:type か role の値が注 (またはその周りの注のまとまり) を指すか。 */
export function namesNote(...values: (string | null)[]): boolean {
  return values.some((value) => (value ?? "").split(/\s+/).some((token) => NOTE_TYPES.has(token)));
}

/**
 * 章 `chapterHref` に書かれた `href` が指す先。パッケージ文書からの相対のパスで、
 * フラグメントを残す (スパインの href と同じ書き方)。本の外へのリンク (http:・
 * mailto: など) と、フラグメントの無いもの (注ではなく章全体) は null。
 */
export function resolveNoteHref(chapterHref: string, href: string): string | null {
  const trimmed = href.trim();
  if (!trimmed.includes("#") || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
  // オリジンは何でもよい。残すのはパスとフラグメントだけ
  const base = new URL(chapterHref.replace(/^\/+/, ""), "https://book.invalid/");
  const url = new URL(trimmed, base);
  if (url.origin !== base.origin || url.hash.length <= 1) return null;
  return `${url.pathname.replace(/^\/+/, "")}${url.hash}`;
}

/** フラグメントが指す id。文書の書き方でデコードしたもの。 */
export function fragmentId(href: string): string {
  const fragment = href.slice(href.indexOf("#") + 1);
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

/** 文字を読まない要素 (ルビの読みと、文字でないもの) */
const HIDDEN = new Set(["rt", "rp", "script", "style", "title"]);
/** 自分で段落を始める要素 */
const BLOCKS = new Set([
  "p",
  "div",
  "li",
  "dd",
  "dt",
  "blockquote",
  "aside",
  "section",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "tr",
  "table",
  "ol",
  "ul",
  "dl",
]);

/**
 * id が指す注を持つ要素。注の印の付いた要素か段落にある id なら、それが注。その中の何か
 * (注の段落の先頭のアンカーがよくある) にある id なら、それを囲むブロック。
 * 節より大きいものはとらない。
 */
export function noteElement(target: Element): Element | null {
  for (let el: Element | null = target; el; el = el.parentElement) {
    const name = el.localName;
    if (name === "body" || name === "html") return null;
    if (namesNote(el.getAttribute("epub:type"), el.getAttribute("role"))) return el;
    if (BLOCKS.has(name)) return el;
  }
  return null;
}

/**
 * 注の文字。段落ごとに空白を詰め、MAX_NOTE_CHARS で切る。ページ自身の文書でも、DOMParser で
 * 解析したものでも同じように動く (そのため、realm によって違う instanceof はここでは
 * 使わない)。
 */
export function noteParagraphs(note: Element): string[] {
  const paragraphs: string[] = [];
  let current = "";
  let total = 0;
  const flush = () => {
    const text = current.replace(/\s+/g, " ").trim();
    if (text) paragraphs.push(text);
    current = "";
  };
  const walk = (node: Node) => {
    if (total >= MAX_NOTE_CHARS) return;
    if (node.nodeType === 3 /* TEXT_NODE */) {
      const text = node.textContent ?? "";
      const room = MAX_NOTE_CHARS - total;
      current += text.length > room ? `${text.slice(0, room)}…` : text;
      total += Math.min(text.length, room);
      return;
    }
    if (node.nodeType !== 1 /* ELEMENT_NODE */) return;
    const el = node as Element;
    const name = el.localName;
    if (HIDDEN.has(name)) return;
    if (name === "br") {
      flush();
      return;
    }
    const block = BLOCKS.has(name);
    if (block) flush();
    el.childNodes.forEach(walk);
    if (block) flush();
  };
  walk(note);
  flush();
  return paragraphs;
}

/**
 * すでに当たり判定で得た要素 `hit` が注の番号なら、そのリンクと参照先を返す。
 * ホバー判定 (`views.ts` の `hoverTargetAt`) が同じ判定を共有できるように切り出している。
 */
export function matchNoteLink(
  doc: Document,
  hit: Element | null,
  chapterHref: string | null
): { href: string; link: Element; target: Element | null } | null {
  const link = hit?.closest("a[href]");
  if (!link || chapterHref === null) return null;

  const raw = link.getAttribute("href") ?? "";
  const href = resolveNoteHref(chapterHref, raw);
  if (!href) return null;
  // フラグメントだけならこの文書。そうでなければ注はよそにある
  const target = raw.trim().startsWith("#") ? doc.getElementById(fragmentId(raw)) : null;
  const marked = namesNoteref(link.getAttribute("epub:type"), link.getAttribute("role"));
  const pointsAtNote =
    !!target && !!noteElement(target) && namesNote(target.getAttribute("epub:type"), target.getAttribute("role"));
  const looksLikeOne = looksLikeNoteMarker(link.textContent ?? "");
  if (!marked && !pointsAtNote && !looksLikeOne) return null;

  return { href, link, target };
}

/**
 * 画面のある点にある注の番号を、渡した iframe (画面のビュー) の中から探す。無ければ null。
 * `chapterHrefOf` は iframe が出す章を答え、ほかの章への番号もたどれるようにする。
 */
export function noteLinkAt(
  iframes: HTMLIFrameElement[],
  clientX: number,
  clientY: number,
  chapterHrefOf: (iframe: HTMLIFrameElement) => string | null
): NoteLink | null {
  for (const iframe of iframes) {
    const box = iframe.getBoundingClientRect();
    if (clientX < box.left || clientX >= box.right || clientY < box.top || clientY >= box.bottom) continue;
    const doc = iframe.contentDocument;
    if (!doc) return null;
    const at = pointInFrame(iframe, box, clientX, clientY);
    const hit = doc.elementFromPoint(at.x, at.y);
    const matched = matchNoteLink(doc, hit, chapterHrefOf(iframe));
    if (!matched) return null;

    // リンク自身の箱を、ウィンドウの座標に移したもの
    const own = matched.link.getBoundingClientRect();
    const scale = frameScale(iframe, box);
    const rect = new DOMRect(box.left + own.left * scale.x, box.top + own.top * scale.y, own.width * scale.x, own.height * scale.y);
    return { href: matched.href, rect, target: matched.target };
  }
  return null;
}
