import { useCallback } from "react";
import type { PageLink } from "../reader/links";
import type { ReaderNotice } from "./useNotice";

/**
 * 本文の中の普通のリンクをたどる。本の中なら、その場所へ移る (移る前の場所は「戻る」の履歴に
 * 入る)。本の外は、このアプリは開かない (通信も外部のアプリの起動もしない設計) ので、アドレス
 * だけを知らせる。本の中に先が見つからないときも知らせる。
 *
 * リンクを直接押したときと、マーカーを引いたリンクのメニューの「リンクへ移動」が、同じ
 * この処理を通る。
 */
export function useOpenLink(goToHref: (href: string) => boolean, showNotice: (notice: ReaderNotice) => void) {
  return useCallback(
    (link: PageLink) => {
      if (link.kind === "outside") {
        showNotice({ kind: "externalLink", address: link.address });
      } else if (!goToHref(link.href)) {
        showNotice({ kind: "linkNotFound" });
      }
    },
    [goToHref, showNotice]
  );
}
