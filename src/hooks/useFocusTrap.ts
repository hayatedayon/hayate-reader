// 開いている間、Tab をその枠の中で巡らせる (モーダルの窓・サイドパネル用)。
//
// 窓やパネルの後ろのページ・ツールバーには、Tab で出ていけてしまう。閉じる Esc はあっても、
// 画面の外 (見えない後ろ) にフォーカスが移ると、キーボードと読み上げの利用者は今どこにいるかを
// 見失う。枠の中の最後で Tab を押したら最初へ、最初で Shift+Tab を押したら最後へ戻す。
//
// 窓の上に窓が開く (設定のパネルからキーの一覧など) ので、動くのは最後に開いた (いちばん上の)
// 枠だけにする。キーの受け手は useLayoutEffect で付ける (Preact は useEffect を描いた後まで
// 遅らせるので、開いた直後の Tab が受け手の付く前に届いて落ちる。他の Esc の受け手と同じ)。

import { useLayoutEffect, type RefObject } from "react";

/** 開いている順の、枠の入れ物。最後がいちばん上 */
const stack: object[] = [];

const FOCUSABLE =
  'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/** 枠の中の、いま Tab で止まれるもの (見えていて、使えて、inert の中でないもの) */
export function tabbableIn(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => {
    if ((el as HTMLButtonElement).disabled || el.tabIndex < 0 || el.closest("[inert]")) return false;
    // 閉じた <details> の中身 (summary 以外) は、描かれないので止まれない (下の display の判定で外れる)
    const style = getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none";
  });
}

/**
 * `active` の間、`containerRef` の枠の中で Tab を巡らせる。枠の外にフォーカスがあるときに Tab を押すと、
 * 枠の最初 (Shift+Tab は最後) へ入れる。枠に止まれるものが無ければ、枠そのものに止める
 */
export function useFocusTrap(active: boolean, containerRef: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!active || !container) return;
    const token = {};
    stack.push(token);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.defaultPrevented || stack[stack.length - 1] !== token) return;
      const items = tabbableIn(container);
      const current = document.activeElement;
      // 枠そのもの (tabIndex = -1 で受けたフォーカス) は、先頭の手前にあるものとして扱う
      const first = items[0];
      const last = items[items.length - 1];
      if (items.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }
      const inside = current instanceof Node && container.contains(current);
      if (!inside) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && (current === first || current === container)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && current === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      const at = stack.indexOf(token);
      if (at >= 0) stack.splice(at, 1);
    };
  }, [active, containerRef]);
}

/**
 * 窓・メニューが開いている間 (`active`)、フォーカスを窓へ移し、閉じたら元の部品へ戻す。
 * フォーカスを動かさないと、キーボードと読み上げの利用者は窓が開いたことに気づけない (窓の名前が
 * 読まれず、Tab も後ろのページから始まる)。`target` は窓そのもの (tabIndex = -1) か、中の最初の部品を
 * 返す。窓を閉じたときに、すでに別の部品にフォーカスが移っていたら (閉じるボタンのクリックでページへ
 * 戻ったときなど) 戻さない。`trap` なら Tab も窓の中を巡らせる (useFocusTrap)。
 */
export function useDialogFocus(
  active: boolean,
  containerRef: RefObject<HTMLElement | null>,
  { trap = false, target }: { trap?: boolean; target?: (container: HTMLElement) => HTMLElement | null } = {},
) {
  useFocusTrap(active && trap, containerRef);
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!active || !container) return;
    const returnTo = document.activeElement instanceof HTMLElement && !container.contains(document.activeElement) ? document.activeElement : null;
    (target?.(container) ?? container).focus({ preventScroll: true });
    return () => {
      const current = document.activeElement;
      const lost = !current || current === document.body || container.contains(current);
      if (lost && returnTo?.isConnected) returnTo.focus({ preventScroll: true });
    };
    // target は呼び出しのたびに作り直されてよい (開いたときにだけ使う)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, containerRef]);
}
