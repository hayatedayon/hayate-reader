// 移動を始めた場所へ戻る。
//
// 移動 (目次、位置スライダー、しおり、検索の一致、gg・G) は、読んでいたページを後に残す。
// その位置をここに持ち (新しいものが最後)、Backspace (またはツールバーの戻るボタン) で、
// ブラウザの戻るボタンがリンクを戻すようにそこへ戻れるようにする。1 ページずつめくるのは
// 移動ではなく、何も残さない。

import { useCallback, useRef, useState } from "react";
import type { BookmarkPosition } from "../reader/bookmarks";
import { chapterFraction } from "../reader/chapterPosition";
import type { TextRange } from "../reader/textPosition";

/** 移動を始めた場所へ戻るために持つ位置 */
const MAX_HISTORY = 50;
/** これより間の短いシークは、1 つずつの移動ではなく 1 回の操作 */
const JUMP_GESTURE_MS = 1200;

/**
 * 移動のきっかけ。シーク (位置スライダー、gg・G、Home・End) は 1 回の操作で何度も起こりうる。
 * ほかの移動はいつも 1 回で 1 つ。
 */
export type JumpKind = "seek" | "jump";

/**
 * 履歴がリーダーについて知っておく必要のあること。useEpub がこの ref を新しく保つ。
 * ChapterLoaderContext の説明を参照。
 */
export interface JumpHistoryContext {
  hasBook: boolean;
  /** 利用者がいる場所。章、その中のページ、ページの数、画面にある本文の文字 */
  position: {
    chapterIndex: number;
    page: number;
    totalPages: number;
    textRange?: TextRange | null;
    /** 利用者がいる文字 (../reader/types.ts の NavState を参照) */
    textAnchor?: number | null;
  };
  /** 前に後にした位置へ行く */
  goTo: (position: BookmarkPosition) => void;
}

export function useJumpHistory(ctxRef: React.RefObject<JumpHistoryContext>) {
  const historyRef = useRef<BookmarkPosition[]>([]);
  const [canGoBack, setCanGoBack] = useState(false);
  /** 最後のシークを積んだ時刻。スライダーのドラッグを 1 回の移動として扱うため */
  const lastSeekRef = useRef(0);

  /**
   * 移動で後にする前に、今の位置を覚える。
   *
   * 位置スライダーをドラッグすると刻みごとにシークが起きるので、間の短いシークは 1 回の
   * 操作とみなし、その始まりだけを覚える。シークだけをそうする。ほかの移動の直後に
   * 開いた目次のリンクや検索の結果はそれだけで 1 つの移動で、戻るときはそこで
   * 止まらなければならない。同じ位置が続けて 2 回あっても覚える価値は無い。すでにいる場所へ
   * 戻っても、何も起きなかったように見える。
   */
  const push = useCallback((kind: JumpKind = "jump") => {
    if (!ctxRef.current.hasBook) return;
    const now = Date.now();
    const continuing = kind === "seek" && now - lastSeekRef.current < JUMP_GESTURE_MS;
    lastSeekRef.current = kind === "seek" ? now : 0;
    if (continuing) return;

    const { chapterIndex, page, totalPages, textRange, textAnchor } = ctxRef.current.position;
    const at = textAnchor ?? textRange?.start;
    const top = historyRef.current[historyRef.current.length - 1];
    if (top && top.chapterIndex === chapterIndex && top.pageInChapter === page) return;

    // 画面の文字 (と割合) と一緒に。フォントやウィンドウが変わった後も、戻ると場所を
    // 見つけられるように
    historyRef.current.push({
      chapterIndex,
      pageInChapter: page,
      chapterProgress: chapterFraction(page, totalPages),
      ...(at != null ? { chapterTextOffset: at } : {}),
    });
    if (historyRef.current.length > MAX_HISTORY) historyRef.current.shift();
    setCanGoBack(true);
  }, [ctxRef]);

  /** 最後の移動を戻し、始めた場所へ戻る。 */
  const goBack = useCallback(() => {
    const previous = historyRef.current.pop();
    setCanGoBack(historyRef.current.length > 0);
    if (!previous) return;
    // それ自体は移動ではない。戻ることが、次に戻す対象になってはいけない
    lastSeekRef.current = 0;
    ctxRef.current.goTo(previous);
  }, [ctxRef]);

  /** 本を開いたか閉じたので、すべての移動を忘れる。 */
  const reset = useCallback(() => {
    historyRef.current = [];
    setCanGoBack(false);
  }, []);

  return { canGoBack, push, goBack, reset };
}
