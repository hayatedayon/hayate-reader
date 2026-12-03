// いま見えているページにあるリンクと注の番号を、読む順に並べる (キーボードで選ぶため。
// hooks/useLinkSelection.ts)。
//
// 本の DOM には何も足さず、読むだけ。ページの外 (ほかのページの段、余白の外) にあるものは対象に
// しない。順序は、見開きなら読む順の枠 (`iframes` の並び。右綴じは右の枠が先)、枠の中は文書の
// 順 (縦書き・横書きとも、文書の順がそのまま読む順で、CSS の段もその順に並ぶ)。
// 注の番号かどうか・リンクの行き先は、クリックと同じ判定 (`noteLinkAt`・`pageLinkAt`) を
// リンクの上の点に当てて決める。そのため、選んだものを Enter で開く処理も、クリックと同じになる。

import { frameScale } from "./framePoint";
import type { NoteLink } from "./footnotes";
import type { PageLink } from "./links";

/** 選べるもの 1 つ */
export interface LinkTarget {
  kind: "note" | "book" | "outside";
  /** 読み上げる文字 (リンクの文字。無ければ画像の alt・title など) */
  text: string;
  /** 本の外のとき、画面に出すアドレス */
  address?: string;
  /** 押す点 (ウィンドウの座標)。この点でクリックしたのと同じに開く */
  point: { x: number; y: number };
  /** 見えている部分の箱 (ウィンドウの座標)。複数行にまたがるリンクは複数 */
  rects: DOMRect[];
}

/** 読み上げる文字の最大の長さ (文字数) */
export const MAX_TARGET_TEXT = 60;

export interface LinkTargetDeps {
  noteAt: (clientX: number, clientY: number) => NoteLink | null;
  linkAt: (clientX: number, clientY: number) => PageLink | null;
}

/** 空白を詰め、長ければ切る。文字としてだけ使う */
function clip(raw: string): string {
  const text = raw.replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim();
  const chars = [...text];
  return chars.length > MAX_TARGET_TEXT ? `${chars.slice(0, MAX_TARGET_TEXT).join("")}…` : text;
}

/** リンクの名前。文字、なければ中の画像の alt、リンクの aria-label・title */
export function linkText(link: Element): string {
  const own = clip(link.textContent ?? "");
  if (own) return own;
  const img = link.querySelector("img[alt], svg title, image");
  return clip(img?.getAttribute("alt") ?? img?.textContent ?? link.getAttribute("aria-label") ?? link.getAttribute("title") ?? "");
}

/**
 * ページにあるリンクと注の番号。見えていない・押せないもの (点を当てても自分が返らない: 覆われている・
 * 大きさが無い) と、行き先の無いものは入れない。
 */
export function pageLinkTargets(
  iframes: HTMLIFrameElement[],
  chapterHrefOf: (iframe: HTMLIFrameElement) => string | null,
  { noteAt, linkAt }: LinkTargetDeps
): LinkTarget[] {
  const targets: LinkTarget[] = [];
  for (const iframe of iframes) {
    const doc = iframe.contentDocument;
    if (!doc || chapterHrefOf(iframe) === null) continue;
    const box = iframe.getBoundingClientRect();
    const scale = frameScale(iframe, box);
    const width = iframe.clientWidth || box.width;
    const height = iframe.clientHeight || box.height;
    for (const anchor of Array.from(doc.querySelectorAll("a[href]"))) {
      const rects: DOMRect[] = [];
      let point: { x: number; y: number } | null = null;
      for (const r of Array.from(anchor.getClientRects())) {
        // 文書の座標のうち、枠の中に見えている部分
        const left = Math.max(r.left, 0);
        const top = Math.max(r.top, 0);
        const right = Math.min(r.right, width);
        const bottom = Math.min(r.bottom, height);
        if (right - left < 1 || bottom - top < 1) continue;
        rects.push(new DOMRect(box.left + left * scale.x, box.top + top * scale.y, (right - left) * scale.x, (bottom - top) * scale.y));
        if (!point) {
          const cx = (left + right) / 2;
          const cy = (top + bottom) / 2;
          if (doc.elementFromPoint(cx, cy)?.closest("a[href]") === anchor) point = { x: box.left + cx * scale.x, y: box.top + cy * scale.y };
        }
      }
      if (!point) continue;
      const note = noteAt(point.x, point.y);
      if (note) {
        targets.push({ kind: "note", text: linkText(anchor), point, rects });
        continue;
      }
      const link = linkAt(point.x, point.y);
      if (!link) continue;
      targets.push(
        link.kind === "outside"
          ? { kind: "outside", text: linkText(anchor), address: link.address, point, rects }
          : { kind: "book", text: linkText(anchor), point, rects }
      );
    }
  }
  return targets;
}
