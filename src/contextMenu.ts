// 右クリック (とメニューキー・Shift+F10) の、webview 既定のコンテキストメニューを出さない。
//
// WebKitGTK の既定のメニューは「戻る・進む・停止・再読み込み」で、リリースビルドでも出る。
// 「再読み込み」を選ぶと画面が読み直され、開いていた本が閉じて最初の画面に戻る。Windows
// (WebView2) と macOS (WKWebView) にも、それぞれ「戻る」「再読み込み」「名前を付けて保存」
// 「印刷」などのメニューがある。読んでいる本を意図せず閉じる操作なので、アプリの画面では
// 出さない。文字を入力する欄 (メモ・検索・設定の入力欄) では、コピーや貼り付けのために既定の
// メニューを残す。章の文書 (iframe) にはマウスのイベントが届かない (透明な .nav-zone が覆う)。

/** 文字を入力する <input> の type。範囲・チェックなどでは、メニューに貼り付けるものが無い */
const TEXT_INPUT_TYPES = new Set(["", "text", "search", "url", "tel", "email", "password", "number"]);

/** 文字を入力する欄か (input・textarea・contenteditable)。既定のメニューを残す */
export function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const field = target.closest("input, textarea, [contenteditable]");
  if (!field) return false;
  if (field instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(field.type);
  if (field instanceof HTMLTextAreaElement) return true;
  // contenteditable は、いちばん近い指定の値で決まる ("false" を入れ子にすれば編集できない)
  return ["", "true", "plaintext-only"].includes(field.getAttribute("contenteditable")?.toLowerCase() ?? "false");
}

/**
 * 既定のメニューを止めるか。文字を入力する欄では止めない。開発版では Shift を押した右クリックも
 * 止めない (WebKit のインスペクタを開く「要素を検証」のため。scripts/agent/ はインスペクタの
 * プロトコルを使い、コンテキストメニューは使わない)。
 */
export function blocksContextMenu(event: Pick<MouseEvent, "target" | "shiftKey">, dev: boolean): boolean {
  if (isTextEntry(event.target)) return false;
  if (dev && event.shiftKey) return false;
  return true;
}

/** window に付ける。外すための関数を返す */
export function installContextMenuGuard(target: Window = window, dev: boolean = import.meta.env.DEV): () => void {
  const onContextMenu = (event: MouseEvent) => {
    if (blocksContextMenu(event, dev)) event.preventDefault();
  };
  target.addEventListener("contextmenu", onContextMenu, true);
  return () => target.removeEventListener("contextmenu", onContextMenu, true);
}
