// 読んでいる間は、ツールバーのボタンを隠す。
//
// ポインタを動かすとすぐ出し、止まって少しすると隠す。キーでページを送ったときはポインタが
// ツールバーの上に残っていても隠す (読み進めている)。ポインタがツールバーの上にある間は
// タイマーでは隠さず、パネルが開いている間は隠さない。キーボードでツールバーに移ったときは、
// CSS の :focus-within が出したままにする (styles/toolbar.css)。

import { useCallback, useEffect, useRef, useState } from "react";

/** ポインタが止まってから隠すまで */
export const IDLE_DELAY_MS = 2500;
/**
 * 本を開いた直後・パネルを閉じた直後に隠すまで。初めて使う人がツールバーを見つけられるよう、
 * ふだんより長く出しておく
 */
export const FIRST_IDLE_DELAY_MS = 6000;

/** 隠す理由になるキー。Tab などでフォーカスを動かすときには隠さない */
const READING_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  " ",
  "h",
  "j",
  "k",
  "l",
  "Home",
  "End",
]);

/** キーが読み進める操作か (ツールバーを隠すか)。純関数 */
export function isReadingKey(key: string): boolean {
  return READING_KEYS.has(key);
}

/**
 * `enabled` (本を開いていて、パネルが開いていない) の間、ポインタが止まっていれば true。
 * `setHovering` はツールバーの上にポインタがあるかを知らせる。
 */
export function useChromeIdle(enabled: boolean, fullscreen = false) {
  const [idle, setIdle] = useState(false);
  const hoveringRef = useRef(false);
  const wasFullscreenRef = useRef(fullscreen);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 最後にポインタが動いた時刻。mousemove ごとにタイマーを張り直さず、満了時に残りだけ延ばす */
  const lastMoveRef = useRef(0);

  const cancel = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  /** 少ししたら隠す。途中でポインタが動いていれば、その時点から `IDLE_DELAY_MS` まで延ばす */
  const schedule = useCallback(
    (delay: number = IDLE_DELAY_MS) => {
      cancel();
      if (hoveringRef.current) return;
      const arm = (wait: number) => {
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          if (hoveringRef.current) return;
          const remaining = lastMoveRef.current > 0 ? lastMoveRef.current + IDLE_DELAY_MS - Date.now() : 0;
          if (remaining > 0) {
            arm(remaining);
            return;
          }
          setIdle(true);
        }, wait);
      };
      arm(delay);
    },
    [cancel]
  );

  /** 出して、少ししたら隠す */
  const wake = useCallback(() => {
    lastMoveRef.current = Date.now();
    setIdle(false);
    // すでにタイマーが動いていれば張り直さず、満了時に lastMoveRef から残り時間を延ばす
    if (timerRef.current === null) schedule();
  }, [schedule]);

  useEffect(() => {
    // 止めている間は、返す値の方で隠さない (enabled && idle)
    if (!enabled) {
      cancel();
      return;
    }
    lastMoveRef.current = 0;
    schedule(FIRST_IDLE_DELAY_MS);
    const onMove = () => wake();
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || !isReadingKey(e.key)) return;
      const target = e.target as HTMLElement | null;
      // フォーカスのあるボタンの Space はボタンを押す操作、入力欄は文字や値の操作
      if (e.key === " " && target?.closest?.("button")) return;
      if (target?.closest?.("input, select, textarea") && !target.closest?.(".position-slider")) return;
      // 読み進め始めたら、ポインタがツールバーの上に残っていても隠す
      hoveringRef.current = false;
      cancel();
      lastMoveRef.current = 0;
      setIdle(true);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mousedown", onMove);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mousedown", onMove);
      window.removeEventListener("keydown", onKey);
      cancel();
    };
  }, [enabled, wake, schedule, cancel]);

  // 全画面ボタンから入った直後はポインタがツールバーの上に残ったり、ウィンドウが広がって
  // mouseleave が届かずにホバー状態が残ることがある。入ったタイミングでホバーを解除し、
  // ポインタを動かさなければ時間経過で隠れるようにする
  useEffect(() => {
    const enteredFullscreen = fullscreen && !wasFullscreenRef.current;
    wasFullscreenRef.current = fullscreen;
    if (!enteredFullscreen || !enabled) return;
    hoveringRef.current = false;
    lastMoveRef.current = 0;
    schedule(IDLE_DELAY_MS);
  }, [enabled, fullscreen, schedule]);

  const setHovering = useCallback(
    (hovering: boolean) => {
      hoveringRef.current = hovering;
      if (hovering) {
        cancel();
        lastMoveRef.current = 0;
        setIdle(false);
      } else if (enabled) {
        lastMoveRef.current = Date.now();
        setIdle(false);
        schedule();
      }
    },
    [cancel, enabled, schedule]
  );

  return { idle: enabled && idle, setHovering };
}
