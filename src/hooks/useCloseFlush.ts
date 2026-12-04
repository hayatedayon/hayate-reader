// ウィンドウを閉じる前に、貯めている記録を書き切る。
//
// 読書位置は最大 0.5 秒ぶん貯めてから書く (./useReadingState.ts)。ウィンドウを閉じるとき、`pagehide`
// から送った保存はプロセスの終了に間に合わない。Rust 側は閉じる要求をいったん止めてこの画面に
// 知らせ (src-tauri/src/closing.rs)、ここが書き終えて `finishClose` を呼ぶと閉じる。応えがなく
// ても、Rust 側の時間切れで閉じるので、書き込みの失敗でアプリが閉じられなくなることはない。

import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { CLOSE_REQUESTED_EVENT, armCloseGuard, finishClose } from "../api";

/** `flush` は、貯めたものを書き出し、書き込みが終わるまで待つ */
export function useCloseFlush(flush: () => Promise<void>) {
  const flushRef = useRef(flush);
  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);

  useEffect(() => {
    let cancelled = false;
    let armed = false;
    let unlisten: (() => void) | undefined;

    listen(CLOSE_REQUESTED_EVENT, async () => {
      try {
        await flushRef.current();
      } catch (err) {
        console.error("Failed to save before closing:", err);
      } finally {
        // 失敗しても閉じる。閉じられなくなるより、位置を 1 つ失う方がよい
        await finishClose().catch((err) => console.error("Failed to close the window:", err));
      }
    })
      .then(async (stop) => {
        if (cancelled) {
          stop();
          return;
        }
        unlisten = stop;
        // 受け取れるようになってから伝える。それまでの閉じる要求は待たずに通る
        await armCloseGuard(true);
        armed = true;
      })
      .catch((err) => console.error("Could not listen for the window closing:", err));

    return () => {
      cancelled = true;
      unlisten?.();
      if (armed) void armCloseGuard(false).catch(() => {});
    };
  }, []);
}
