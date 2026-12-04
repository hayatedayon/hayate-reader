// サイドパネル・表示・設定のパネルのフォーカス。
//
// パネルは閉じても画面の外に置いてあるだけなので、そのままでは Tab が見えないボタンに入る。
// 閉じている間は inert にし (各パネル)、開いたらフォーカスをパネルの中へ、閉じたら開いた
// ボタンへ戻す。キーボードで使う人が、今どこにいるかを見失わないように。

import { useLayoutEffect, useRef, type RefObject } from "react";
import { useFocusTrap } from "./useFocusTrap";

/**
 * 開いたら、パネルそのもの (tabIndex -1) にフォーカスを移す。中の部品に移すと、マウスで
 * 開いたときにもフォーカスの枠が出てうるさい。パネルから Tab で最初の部品に進め、読み上げは
 * パネルの名前を読む。中にもうフォーカスがあれば (たとえば検索欄なら) そのまま。開くたびに
 * 中身を先頭までスクロールする。閉じたら、フォーカスがパネルの中に残っているかどこにも無い
 * とき、開く前にフォーカスのあった部品へ戻す。useLayoutEffect で付ける (パネルを閉じた直後の
 * キーが、戻す前のフォーカスに届かないように)
 */
export function usePanelFocus(isOpen: boolean, panelRef: RefObject<HTMLElement | null>) {
  const returnTo = useRef<HTMLElement | null>(null);
  // 開いている間、Tab はパネルの中を巡る (後ろのツールバー・ページに出ていかない)
  useFocusTrap(isOpen, panelRef);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    if (isOpen) {
      const active = document.activeElement;
      returnTo.current = active instanceof HTMLElement && !panel.contains(active) ? active : null;
      panel.querySelector(".settings-content")?.scrollTo({ top: 0 });
      // 中身を描き終えてから移す (検索を開いたときは、検索欄が先にフォーカスを取る)
      const frame = requestAnimationFrame(() => {
        if (panel.contains(document.activeElement)) return;
        panel.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(frame);
    }
    const active = document.activeElement;
    const lost = !active || active === document.body || panel.contains(active);
    if (lost && returnTo.current?.isConnected) returnTo.current.focus({ preventScroll: true });
    returnTo.current = null;
  }, [isOpen, panelRef]);
}
