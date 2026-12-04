// 端末間の同期。設定パネルが出し、変える形で。
//
// フォルダは Rust 側が開くダイアログで選ぶ (`choose_sync_folder`) ので、書き込むフォルダを
// ページが指定することはない。何をどう同期するかは src-tauri/src/sync.rs。

import { useCallback, useEffect, useState } from "react";
import { chooseSyncFolder, getSyncSettings, stopSync, type SyncStatus } from "../api";
import { toReaderError, type ReaderError } from "../i18n/errors";

export function useSyncSettings(enabled: boolean, dialogTitle: string) {
  const [folder, setFolder] = useState("");
  const [error, setError] = useState<ReaderError | null>(null);
  const [busy, setBusy] = useState(false);

  // パネルを開くたびに聞く。Hayate Library が変えているかもしれない
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    getSyncSettings()
      .then((status) => {
        if (!cancelled) setFolder(status.folder);
      })
      .catch((err) => {
        console.error("Failed to read the sync setting:", err);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const run = useCallback(async (change: () => Promise<SyncStatus | null>) => {
    setBusy(true);
    setError(null);
    try {
      const status = await change();
      if (status) setFolder(status.folder);
    } catch (err) {
      setError(toReaderError(err));
    } finally {
      setBusy(false);
    }
  }, []);

  /** 同期に使うフォルダを選ぶ (Rust 側から null が返ったら、ダイアログを取り消した) */
  const choose = useCallback(
    () => run(() => chooseSyncFolder(dialogTitle)),
    [run, dialogTitle]
  );

  const stop = useCallback(() => run(() => stopSync()), [run]);

  return { folder, error, busy, choose, stop };
}
