// 本がアプリの外から届く 3 つの道。
//
// OS はファイル関連付け、コマンドライン、または単一インスタンスが転送した 2 つ目の起動で
// 本を渡す。Rust 側がパスを置いておき、こちらが取りに行く (src-tauri/src/lib.rs の
// take_pending_file を参照)。押し込まれるのではなく取りに行くので、webview ができる前に
// 開いた本も届く。
//
// ほかの 2 つは利用者自身がすること。ファイルのダイアログと、ウィンドウへのドロップ。

import { useCallback, useEffect, useRef, useState } from "react";
import { takePendingFile } from "../api";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

/**
 * リーダーが開く形式。src-tauri/src/book.rs の `book::is_supported` と揃える。そちらは
 * 起動時に OS が渡すパスについて同じことを決める。
 */
const isSupported = (path: string) => /\.(epub|cbz|txt|zip)$/i.test(path);

export type LoadBook = (path: string, options?: { bookmarkId?: string }) => Promise<void>;

export function useOpenedBook(loadBook: LoadBook) {
  const [isDragging, setIsDragging] = useState(false);

  /** OS のファイルのダイアログで本を選んでもらう。 */
  const openFile = useCallback(async () => {
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "EPUB / Comic (CBZ) / Aozora Bunko (txt, zip)", extensions: ["epub", "cbz", "txt", "zip"] }],
      });

      if (selected) {
        await loadBook(selected as string);
      }
    } catch (err) {
      console.error("Failed to open file:", err);
    }
  }, [loadBook]);

  // OS が渡した本。起動時か、すでに動いているとき。
  //
  // take_pending_file はパスを 1 回しか渡さないので、この effect がとったパスは、呼び出しが
  // 返る前に effect が壊されても開かなければならない。開発では起動のたびにそうなる。
  // StrictMode がすぐにマウント・アンマウント・再マウントし、最初のマウントがパスをとり、
  // 再マウントでは何も残っていない。呼び出しの間に loadBook が変われば、リリースビルドでも
  // 起こりうる。そこで effect は 1 回だけ待ち受け、そのときの loadBook で開き、
  // コンポーネントが本当に無くなったときだけパスを落とす。
  const loadBookRef = useRef(loadBook);
  useEffect(() => {
    loadBookRef.current = loadBook;
  }, [loadBook]);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    const openPending = async () => {
      try {
        const file = await takePendingFile();
        if (file && mountedRef.current) {
          await loadBookRef.current(file.path, { bookmarkId: file.bookmarkId });
        }
      } catch (err) {
        console.error("Failed to open the file passed by the OS:", err);
      }
    };

    void openPending();
    listen("open-file", openPending).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });

    return () => {
      mountedRef.current = false;
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // ウィンドウへのドラッグ＆ドロップ
  useEffect(() => {
    let cancelled = false;

    const unlistenPromise = getCurrentWebviewWindow()
      .onDragDropEvent((event) => {
        if (event.payload.type === "enter") {
          setIsDragging(true);
        } else if (event.payload.type === "drop") {
          setIsDragging(false);
          const path = event.payload.paths.find((p: string) => isSupported(p));
          if (path) void loadBook(path);
        } else if (event.payload.type === "leave") {
          setIsDragging(false);
        }
      })
      .catch((err) => {
        console.error("Failed to setup file handler:", err);
        return undefined;
      });

    return () => {
      cancelled = true;
      void unlistenPromise.then((unlisten) => {
        if (cancelled) unlisten?.();
      });
    };
  }, [loadBook]);

  return { openFile, isDragging };
}
