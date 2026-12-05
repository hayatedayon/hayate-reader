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
  const transitionRef = useRef<Promise<boolean | undefined> | null>(null);
  const revisionRef = useRef(0);

  const changeFullscreen = useCallback((next?: boolean) => {
    const revision = ++revisionRef.current;
    const previous = transitionRef.current ?? Promise.resolve(undefined);
    const transition = previous.then(async (last) => {
      try {
        const appWindow = windowRef.current;
        const fullscreen = next ?? !(last ?? (await appWindow.isFullscreen()));
        await appWindow.setFullscreen(fullscreen);
        if (revision === revisionRef.current) setIsFullscreen(fullscreen);
        return fullscreen;
      } catch (e) {
        console.error("Failed to change fullscreen:", e);
        return undefined;
      } finally {
        if (revision === revisionRef.current) transitionRef.current = null;
      }
    });
    transitionRef.current = transition;
    return transition;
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
    let checking = false;

    const check = async () => {
      if (cancelled || checking || transitionRef.current) return;
      const revision = revisionRef.current;
      checking = true;
      try {
        const fullscreen = await appWindow.isFullscreen();
        if (!cancelled && revision === revisionRef.current) setIsFullscreen(fullscreen);
      } catch {
        // 問い合わせの失敗は何も言わない。次に見に行くときにまた試す
      } finally {
        checking = false;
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
