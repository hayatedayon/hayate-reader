// Esc でパネルを閉じるか、フルスクリーンを解除する。
//
// 窓 (Dialog)・メニュー・注・拡大表示は、自分の Esc をキャプチャで受けて止めるので、ここへは
// 届かない。上に重なっているものから先に閉じるには、ここは後から (バブルで) 受ければよい。

import { useLayoutEffect, useRef } from "react";

/**
 * `active` の間、Esc で `onEscape` を呼ぶ。useLayoutEffect で付ける (Preact は useEffect を
 * 描いた後まで遅らせるので、パネルを開いた直後に押した Esc が、受け手の付く前に届いて落ちる)。
 * 受け手は 1 度だけ付け、今の値は ref から読む。
 */
export function useEscape(active: boolean, onEscape: () => void) {
  const state = useRef({ active, onEscape });
  useLayoutEffect(() => {
    state.current = { active, onEscape };
  });

  useLayoutEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !state.current.active) return;
      e.preventDefault();
      state.current.onEscape();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
