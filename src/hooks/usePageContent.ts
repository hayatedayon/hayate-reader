// 読んでいるページにあるものを、画面の点から取り出す。拡大する価値のある画像、注の番号、
// 普通のリンク、注の中身。ページの文書は信頼できない HTML なので、画像は `reader/views.ts`、注は
// `reader/footnotes.ts` を通して、文字や URL としてだけ取り出す。ほかのサブフックと同じく、
// useEpub の ref を読む getter の文脈オブジェクトを受け取る。

import { useCallback } from "react";
import { fragmentId, noteElement, noteLinkAt, noteParagraphs, type Footnote, type NoteLink } from "../reader/footnotes";
import { spineIndexOfHref } from "../reader/hrefs";
import { pageLinkAt } from "../reader/links";
import type { BookState } from "../reader/types";
import { hoverTargetAt, imageSourceAt } from "../reader/views";
import type { ChapterContent } from "../types/epub";

export interface PageContentContext {
  book: BookState;
  /** 見えているビューの iframe。枠の順 */
  iframes: HTMLIFrameElement[];
  /** 出しているのは固定レイアウトのページ (コミックなど。ページ全体が絵) */
  fixedPage: boolean;
  loadChapter: (path: string, index: number) => Promise<ChapterContent>;
}

export function usePageContent(ctxRef: React.RefObject<PageContentContext>) {
  /**
   * 読んでいるページの、画面のある点にある拡大する価値のある画像。固定レイアウトのページは
   * ページ全体が絵なので、クリックで拡大表示を開かず (ページ送りの邪魔になる)、ページそのものを
   * 拡大する (hooks/usePageZoom.ts)。
   */
  const imageAt = useCallback(
    (clientX: number, clientY: number) =>
      ctxRef.current.fixedPage ? null : imageSourceAt(ctxRef.current.iframes, clientX, clientY),
    [ctxRef]
  );

  /** 読んでいるページの、画面のある点にある注の番号 */
  const noteAt = useCallback(
    (clientX: number, clientY: number) =>
      noteLinkAt(ctxRef.current.iframes, clientX, clientY, (iframe) => iframe.dataset.chapterHref ?? null),
    [ctxRef]
  );

  /**
   * 読んでいるページの、画面のある点にある普通のリンク (注の番号でないもの)。呼ぶ側は、先に
   * `noteAt` で注の番号かを確かめる。
   */
  const linkAt = useCallback(
    (clientX: number, clientY: number) =>
      pageLinkAt(ctxRef.current.iframes, clientX, clientY, (iframe) => iframe.dataset.chapterHref ?? null),
    [ctxRef]
  );

  /**
   * 注の番号が指す注。注のポップアップが出す形で返す。見つからなければ null。ほかの
   * 章にある注 (本の後注) は、その章のマークアップをページとは別に解析して読む。
   * DOMParser はスクリプトを動かさず、何も読み込まない。
   */
  const readFootnote = useCallback(
    async (link: NoteLink): Promise<Footnote | null> => {
      const shown = (el: Element | null): Footnote | null => {
        const note = el && noteElement(el);
        const paragraphs = note ? noteParagraphs(note) : [];
        return paragraphs.length > 0 ? { paragraphs, href: link.href } : null;
      };
      if (link.target) return shown(link.target);
      const ctx = ctxRef.current;
      const { bookInfo, bookPath } = ctx.book;
      if (!bookInfo || !bookPath) return null;
      const index = spineIndexOfHref(bookInfo.spine, link.href);
      if (index === -1) return null;
      try {
        const chapter = await ctx.loadChapter(bookPath, index);
        const doc = new DOMParser().parseFromString(chapter.content, "text/html");
        return shown(doc.getElementById(fragmentId(link.href)));
      } catch (err) {
        console.error("Failed to read a footnote:", err);
        return null;
      }
    },
    [ctxRef]
  );

  /**
   * 読んでいるページの、画面のある点にあるホバー対象 (注の番号 → 画像 → 普通のリンク)。
   * 1 回の当たり判定で決める。
   */
  const hoverAt = useCallback(
    (clientX: number, clientY: number) =>
      hoverTargetAt(ctxRef.current.iframes, clientX, clientY, {
        allowImage: !ctxRef.current.fixedPage,
        chapterHrefOf: (iframe) => iframe.dataset.chapterHref ?? null,
      }),
    [ctxRef]
  );

  /** 見えているビューの iframe (読む順。キーボードでリンクを選ぶため) */
  const pageIframes = useCallback(() => ctxRef.current.iframes, [ctxRef]);

  return { imageAt, noteAt, linkAt, hoverAt, pageIframes, readFootnote };
}
