// 同期フォルダへの書き出しは、端末への保存の後に裏で行う。その失敗も利用者へ知らせる。
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { SYNC_SAVE_RESULT_EVENT } from "../api";
import type { ReaderError } from "../i18n/errors";
import { useSaveFeedback } from "./useSaveFeedback";

export function useSyncSaveNotice(onFailed: (error: ReaderError) => void) {
  const { failed, saved } = useSaveFeedback(onFailed);
  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    void listen<ReaderError | null>(SYNC_SAVE_RESULT_EVENT, ({ payload }) => {
      if (payload) failed(payload);
      else saved();
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else stop = unlisten;
    }).catch((err) => console.error("Could not listen for sync saving:", err));
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [failed, saved]);
}
