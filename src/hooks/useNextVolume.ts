// シリーズの次の巻。最後のページで勧める。
//
// リーダーは次にどの本が来るかを知らない。Hayate Library が知っていて、巻を開くときに
// 共有フォルダに書いておく (src-tauri/src/next_volume.rs)。本ごとに、最後のページにはじめて
// 着いたときに 1 回だけ聞き、勧めは本を開いている間しまっておける。

import { useCallback, useEffect, useState } from "react";
import { getNextVolume, type NextVolume } from "../api";

export function useNextVolume(bookPath: string | null, isAtEnd: boolean) {
  /** この本について Library が答えたこと (聞いた後)。巻か、無ければ null */
  const [answer, setAnswer] = useState<{ bookPath: string; next: NextVolume | null } | null>(null);
  /** 勧めをしまった本 */
  const [dismissed, setDismissed] = useState<string | null>(null);

  const asked = answer?.bookPath === bookPath;
  useEffect(() => {
    if (!bookPath || !isAtEnd || asked) return;
    let cancelled = false;
    getNextVolume(bookPath)
      .catch(() => null)
      .then((next) => {
        if (!cancelled) setAnswer({ bookPath, next });
      });
    return () => {
      cancelled = true;
    };
  }, [bookPath, isAtEnd, asked]);

  const dismiss = useCallback(() => setDismissed(bookPath), [bookPath]);

  const next = asked && isAtEnd && dismissed !== bookPath ? (answer?.next ?? null) : null;
  return { next, dismiss };
}
