// 本文の中の普通のリンク。本の中の別の章や見出しへの `<a href>` (本の中に置かれた目次、
// 「第 3 章を参照」のような相互参照、索引) と、本の外へのリンク。
//
// 注の番号 (./footnotes.ts の noteLinkAt) とは別の経路で、注と判定されなかったリンクだけがここに来る。
// ページ送りの領域がページ全体を覆っているので、クリックがリンクそのものに届くことはない。
// 画像・注のときと同じく、領域がまずここに聞く。iframe の文書の中でリンクの既定の動き
// (ナビゲーション) が起きないように、章の iframe にはキーボードのフォーカスを入れない
// (views.ts の `tabIndex = -1`)。ここで読むのは `href` の文字列だけで、`target`・`download` などの
// 属性には左右されない。
//
// href は本が書いた信頼できない文字列。本の中を指すと確かめられたものだけを、パッケージ
// 文書からの相対のパスにして返す (スパインの項目との照合は ./hrefs.ts)。スキームを持つもの
// (http:・mailto:・javascript:・data:・blob:・file:・tauri:・book-resource: …) は、どれも
// 本の外として扱う。このアプリは本の外を開かない (通信をせず、外部のアプリを起動する権限も持たない)。

import { pointInFrame } from "./framePoint";

/** ポインタの下のリンクの行き先 */
export type PageLink =
  /** 本の中。パッケージ文書からの相対のパスで、フラグメントを含む (スパインの href と同じ書き方) */
  | { kind: "book"; href: string }
  /** 本の外。開かずに、アドレスだけを示す。`address` は文字として出せるように整えてある */
  | { kind: "outside"; address: string };

/** 画面に出すアドレスの最大の長さ (文字数) */
export const MAX_ADDRESS_CHARS = 200;

/** URL の解析が捨てる文字 (タブ・改行) と、先頭の制御文字・空白 (ブラウザより少し多く捨てる。スキームを見逃さないため) */
const stripForParsing = (raw: string): string => raw.replace(/[\t\n\r]/g, "").replace(/^[\p{Cc}\s]+/u, "");

/**
 * 画面に出すアドレス。制御文字と、文字の並びを偽る書式の文字 (向きの上書き・幅 0 の文字)
 * を除き、空白を詰め、長ければ切る。文字としてだけ出す (HTML には渡さない)。
 */
export function displayAddress(raw: string): string {
  const cleaned = raw
    .replace(/\p{Cf}/gu, "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...cleaned];
  return chars.length > MAX_ADDRESS_CHARS ? `${chars.slice(0, MAX_ADDRESS_CHARS).join("")}…` : cleaned;
}

/**
 * 章 `chapterHref` (パッケージ文書からの相対) に書かれた `href` の行き先。リンクが無い
 * (空) なら null。
 *
 * 本の中は、スキームもホストも持たない相対の参照だけ。`//host/…` や `\\host\…` も
 * 本の外 (ブラウザはどちらも host として読む)。相対の参照は章のファイルを基準に解決し
 * (`../` を含む。目次の href が目次のファイルを基準にするのとは基準が違う)、フラグメントが
 * 空でなければ残す。パーセントエンコードのままで、そろえるのは hrefs.ts の照合。
 */
export function resolveLink(chapterHref: string, raw: string): PageLink | null {
  const text = stripForParsing(raw);
  if (text.trim() === "") return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || /^[/\\]{2}/.test(text)) {
    return { kind: "outside", address: displayAddress(raw) };
  }
  try {
    // オリジンは何でもよい。残すのはパスとフラグメントだけ
    const base = new URL(chapterHref.replace(/^\/+/, ""), "https://book.invalid/");
    const url = new URL(text, base);
    if (url.origin !== base.origin) return { kind: "outside", address: displayAddress(raw) };
    const path = url.pathname.replace(/^\/+/, "");
    return { kind: "book", href: url.hash.length > 1 ? `${path}${url.hash}` : path };
  } catch {
    // 解析できない書き方。どこにも行けないものとして、書かれたまま示す
    return { kind: "outside", address: displayAddress(raw) };
  }
}

/**
 * すでに当たり判定で得た要素 `hit` がリンクなら、その行き先を返す。
 * ホバー判定 (`views.ts` の `hoverTargetAt`) が同じ判定を共有できるように切り出している。
 */
export function pageLinkFromHit(hit: Element | null, chapterHref: string | null): PageLink | null {
  const link = hit?.closest("a[href]");
  if (!link || chapterHref === null) return null;
  return resolveLink(chapterHref, link.getAttribute("href") ?? "");
}

/**
 * 画面のある点にあるリンクの行き先を、渡した iframe (画面のビュー) の中から探す。無ければ
 * null。`chapterHrefOf` は iframe が出す章を答える。リンクを探すだけで、何もしない。
 */
export function pageLinkAt(
  iframes: HTMLIFrameElement[],
  clientX: number,
  clientY: number,
  chapterHrefOf: (iframe: HTMLIFrameElement) => string | null
): PageLink | null {
  for (const iframe of iframes) {
    const box = iframe.getBoundingClientRect();
    if (clientX < box.left || clientX >= box.right || clientY < box.top || clientY >= box.bottom) continue;
    const at = pointInFrame(iframe, box, clientX, clientY);
    const hit = iframe.contentDocument?.elementFromPoint(at.x, at.y) ?? null;
    return pageLinkFromHit(hit, chapterHrefOf(iframe));
  }
  return null;
}
