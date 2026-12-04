// 選択のメニューの置き場所 (SelectionMenu.tsx)。

/** メニューと言葉の間、メニューとウィンドウの端の間にあける間隔 */
export const GAP = 8;

/**
 * メニューの左上の場所。言葉の上に置き (左右は言葉の真ん中)、上に入らなければ下に置く。
 * どちらもウィンドウの端から GAP 以上あける。
 */
export function menuPlace(
  anchor: { left: number; top: number; bottom: number; width: number },
  menu: { width: number; height: number },
  window: { width: number; height: number }
): { left: number; top: number } {
  const above = anchor.top - menu.height - GAP;
  const top = above >= GAP ? above : Math.max(GAP, Math.min(anchor.bottom + GAP, window.height - menu.height - GAP));
  const left = Math.max(GAP, Math.min(anchor.left + anchor.width / 2 - menu.width / 2, window.width - menu.width - GAP));
  return { left, top };
}
