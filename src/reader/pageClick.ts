// ページの点を「押した」ときに起きること。マウスのクリック (components/Viewer.tsx) と、キーボードで
// 選んだリンク・注の番号の Enter (hooks/useLinkSelection.ts) が、同じこの 1 か所を通る。
//
// 判定の順は「注の番号 → 画像 → リンク」。マーカーのかかった注の番号・リンクの文字は、開かずに
// マーカーのメニューを開く (注・リンクはそのメニューの項目から開く)。

import type { NoteLink } from "./footnotes";
import type { PageLink } from "./links";

export interface PageClickDeps {
  noteAt: (clientX: number, clientY: number) => NoteLink | null;
  imageAt: (clientX: number, clientY: number) => string | null;
  linkAt: (clientX: number, clientY: number) => PageLink | null;
  onOpenNote: (link: NoteLink) => void;
  onOpenImage: (src: string) => void;
  onOpenLink: (link: PageLink) => void;
  /** マーカーのメニューを開いたら true。押した位置にリンクがあれば `link`、注の番号があれば `note` */
  onClickText: (clientX: number, clientY: number, link?: PageLink, note?: NoteLink) => boolean;
}

/**
 * 点 (clientX, clientY) にある注・画像・リンクを開く。何も開かなかった (マーカーのメニューを開いた
 * ときは開いたものとして数える) とき false。呼ぶ側 (クリック) はそのとき、ページをめくる。
 * `ignoreLink` はドラッグの終わりのクリック。リンクをたどらない。
 */
export function routePageClick(
  clientX: number,
  clientY: number,
  deps: PageClickDeps,
  ignoreLink = false
): boolean {
  // 注の番号は、画像よりもリンクよりも先。ただしマーカーを引いた注の番号の文字は、注の窓を
  // 出さずにマーカーのメニューを開く。マーカーのかかっていない文字は、1 回で注の窓を出す
  const note = deps.noteAt(clientX, clientY);
  if (note) {
    if (!deps.onClickText(clientX, clientY, undefined, note)) deps.onOpenNote(note);
    return true;
  }
  const src = deps.imageAt(clientX, clientY);
  if (src) {
    deps.onOpenImage(src);
    return true;
  }
  // 普通のリンクは、ページ送りよりもマーカーよりも先。マーカーを引いたリンクの文字は、リンクを
  // たどらずにマーカーのメニューを開く。マーカーのかかっていない文字は、たどる
  const link = ignoreLink ? null : deps.linkAt(clientX, clientY);
  if (link) {
    if (!deps.onClickText(clientX, clientY, link)) deps.onOpenLink(link);
    return true;
  }
  return deps.onClickText(clientX, clientY);
}
