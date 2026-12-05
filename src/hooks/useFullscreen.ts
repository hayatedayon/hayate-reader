// ウィンドウが全画面か、とその切り替え。
//
// Tauri には「全画面が変わった」イベントが無く、ウィンドウはこちらが頼まなくても
// 全画面をやめることがある (コンポジタ自身のキー操作や Escape)。そこで状態は追いかけずに
// 見に行き、ツールバーのボタンが違う表示のまま止まらないようにする。

import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

const POLL_INTERVAL_MS = 500;

export function useFullscreen() {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const windowRef = useRef(getCurrentWebviewWindow());

  const changeFullscreen = useCallback(async (next?: boolean) => {
    try {
      const appWindow = windowRef.current;
      const fullscreen = next ?? !(await appWindow.isFullscreen());
      await appWindow.setFullscreen(fullscreen);
      setIsFullscreen(fullscreen);
    } catch (e) {
      console.error("Failed to change fullscreen:", e);
    }
  }, []);

  const toggleFullscreen = useCallback(() => changeFullscreen(), [changeFullscreen]);
  const exitFullscreen = useCallback(() => changeFullscreen(false), [changeFullscreen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "F11" || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      if (!e.repeat) void toggleFullscreen();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleFullscreen]);

  useEffect(() => {
    const appWindow = windowRef.current;
    let cancelled = false;

    const check = async () => {
      if (cancelled) return;
      try {
        const fullscreen = await appWindow.isFullscreen();
        if (!cancelled) setIsFullscreen(fullscreen);
      } catch {
        // 問い合わせの失敗は何も言わない。次に見に行くときにまた試す
      }
    };

    const interval = setInterval(check, POLL_INTERVAL_MS);
    void check();

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  return { isFullscreen, toggleFullscreen, exitFullscreen };
}
