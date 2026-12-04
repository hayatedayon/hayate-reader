// ページの文字を選び、その上にマーカーを描く。
//
// ページ送りの領域がページ全体を覆っているので (components/Viewer.tsx)、マウスが本の文字に
// 届くことはない。代わりにここで、ページの上のドラッグを選択に変える。各点の
// 下にどの文字があるかを章の文書に聞く。選べる文字があるのはリフローの章だけで、
// 固定レイアウトのページには触らない。
//
// マーカーは CSS Custom Highlight API で描く。範囲を章の文書に登録し、
// chapterHtml.ts がすべての章に入れる ::highlight() の規則で見た目を決める。本の
// マークアップには何も足さないので、ページ分け・文字の位置・検索は、
// これまでとまったく同じ文書を見る。この API の無い webview (17.2 より前の WebKit) は、
// マーカーをサイドパネルに並べるが描かない。

import type { Highlight as MarkedPassage } from "./annotations";
import { HIGHLIGHT_COLORS } from "./annotations";
import { glyphRect } from "./rects";
import { rangeOfTextOffsets, textOffsetAt, textOffsetsOfRange } from "./textPosition";

/** 枠の文書の中の点。ポインタの下の文字 */
export interface Caret {
  pane: number;
  node: Node;
  offset: number;
}

/** 色ごとのマーカーを登録する名前。chapterHtml.ts が見た目を決める */
export const highlightName = (color: string) => `hayate-${color}`;

/** 画面の点の下にある枠と、その中の位置。 */
function paneAt(iframes: HTMLIFrameElement[], clientX: number, clientY: number) {
  for (let pane = 0; pane < iframes.length; pane++) {
    const rect = iframes[pane].getBoundingClientRect();
    if (clientX >= rect.left && clientX < rect.right && clientY >= rect.top && clientY < rect.bottom) {
      return { pane, x: clientX - rect.left, y: clientY - rect.top };
    }
  }
  return null;
}

/** 表示中のビューで、画面の点の下にある文字。 */
export function caretAt(iframes: HTMLIFrameElement[], clientX: number, clientY: number): Caret | null {
  const at = paneAt(iframes, clientX, clientY);
  if (!at) return null;
  try {
    const doc = iframes[at.pane].contentDocument as
      | (Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null })
      | null;
    if (!doc) return null;
    if (typeof doc.caretPositionFromPoint === "function") {
      const position = doc.caretPositionFromPoint(at.x, at.y);
      return position ? { pane: at.pane, node: position.offsetNode, offset: position.offset } : null;
    }
    const range = doc.caretRangeFromPoint?.(at.x, at.y);
    return range ? { pane: at.pane, node: range.startContainer, offset: range.startOffset } : null;
  } catch {
    // 文書を壊したばかりの枠
    return null;
  }
}

/**
 * ドラッグと同じように、同じ枠の 2 つのキャレットの間の文字を選ぶ。見開きのもう片方の枠に
 * 入ったドラッグは、自分の枠の端で止まる。枠はそれぞれ別の文書なので。
 */
export function selectBetween(iframes: HTMLIFrameElement[], from: Caret, to: Caret): boolean {
  const frame = iframes[from.pane];
  const selection = frame?.contentWindow?.getSelection();
  if (!selection || to.pane !== from.pane) return false;
  try {
    selection.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
    return !selection.isCollapsed;
  } catch {
    return false;
  }
}

/** どの枠で選んでいるものも外す。 */
export function clearSelection(iframes: HTMLIFrameElement[]): void {
  for (const iframe of iframes) {
    try {
      iframe.contentWindow?.getSelection()?.removeAllRanges();
    } catch {
      // もう壊してある
    }
  }
}

/** ビューで選んでいるもの。章の読める本文の文字で表す。 */
export function selectedText(iframes: HTMLIFrameElement[]): { pane: number; start: number; end: number; rect: DOMRect } | null {
  for (let pane = 0; pane < iframes.length; pane++) {
    try {
      const doc = iframes[pane].contentDocument;
      const selection = iframes[pane].contentWindow?.getSelection();
      if (!doc || !selection || selection.isCollapsed || selection.rangeCount === 0) continue;
      const range = selection.getRangeAt(0);
      const offsets = textOffsetsOfRange(doc, range);
      if (!offsets) continue;
      // 画面のどこにあるか。一緒に出すメニューのため
      const frame = iframes[pane].getBoundingClientRect();
      const box = glyphRect(range);
      const rect = new DOMRect(box.left + frame.left, box.top + frame.top, box.width, box.height);
      return { pane, ...offsets, rect };
    } catch {
      continue;
    }
  }
  return null;
}

/** ビューで選んだ言葉を、Ctrl+C と同じようにコピーする。 */
export async function copySelection(iframes: HTMLIFrameElement[], text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 非同期のクリップボードが無くても、枠自身のコピーのコマンドは、その選択に効く
    for (const iframe of iframes) {
      try {
        const doc = iframe.contentDocument;
        if (doc && !iframe.contentWindow?.getSelection()?.isCollapsed && doc.execCommand("copy")) return true;
      } catch {
        continue;
      }
    }
    return false;
  }
}

/** 枠の webview がマーカーを描けるか。 */
export function canPaintHighlights(iframe: HTMLIFrameElement | undefined): boolean {
  const win = iframe?.contentWindow as (Window & { CSS?: { highlights?: unknown } }) | null | undefined;
  return !!win?.CSS?.highlights && typeof (win as { Highlight?: unknown }).Highlight === "function";
}

/**
 * 章のマーカーを、そのビューの各枠の上に描く。ビューを出したときと、マーカーが変わるたびに
 * 呼ぶ。前に描いたものは置き換える。
 */
export function paintHighlights(iframes: HTMLIFrameElement[], highlights: MarkedPassage[]): void {
  for (const iframe of iframes) {
    if (!canPaintHighlights(iframe)) continue;
    try {
      const win = iframe.contentWindow as Window & {
        CSS: { highlights: Map<string, unknown> };
        Highlight: new (...ranges: Range[]) => unknown;
      };
      const doc = iframe.contentDocument;
      if (!doc) continue;
      for (const color of HIGHLIGHT_COLORS) {
        const ranges = highlights
          .filter((highlight) => highlight.color === color)
          .map((highlight) => rangeOfTextOffsets(doc, highlight.start, highlight.end))
          .filter((range): range is Range => range !== null);
        if (ranges.length > 0) win.CSS.highlights.set(highlightName(color), new win.Highlight(...ranges));
        else win.CSS.highlights.delete(highlightName(color));
      }
    } catch {
      // 描いている間に壊した枠
    }
  }
}

/**
 * 画面の点の下にある章の文字。そこにあるマーカーを探すため。キャレットがその前に立つ文字。
 */
export function textOffsetAtPoint(iframes: HTMLIFrameElement[], clientX: number, clientY: number): number | null {
  const caret = caretAt(iframes, clientX, clientY);
  const doc = caret ? iframes[caret.pane].contentDocument : null;
  if (!caret || !doc) return null;
  try {
    return textOffsetAt(doc, caret.node, caret.offset);
  } catch {
    return null;
  }
}
