// 読んでいる間は、ツールバーのボタンを隠す。
//
// ポインタを動かすとすぐ出し、止まって少しすると隠す。キーでページを送ったときも隠す (読み
// 進めている)。ポインタがツールバーの上にある間と、パネルが開いている間は隠さない。キーボードで
// ツールバーに移ったときは、CSS の :focus-within が出したままにする (styles/toolbar.css)。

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
export function useChromeIdle(enabled: boolean) {
  const [idle, setIdle] = useState(false);
  const hoveringRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancel = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  /** 少ししたら隠す */
  const schedule = useCallback(
    (delay: number = IDLE_DELAY_MS) => {
      cancel();
      if (hoveringRef.current) return;
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setIdle(true);
      }, delay);
    },
    [cancel]
  );

  /** 出して、少ししたら隠す */
  const wake = useCallback(() => {
    setIdle(false);
    schedule();
  }, [schedule]);

  useEffect(() => {
    // 止めている間は、返す値の方で隠さない (enabled && idle)
    if (!enabled) {
      cancel();
      return;
    }
    schedule(FIRST_IDLE_DELAY_MS);
    const onMove = () => wake();
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || !isReadingKey(e.key)) return;
      if (hoveringRef.current) return;
      cancel();
      setIdle(true);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("keydown", onKey);
      cancel();
    };
  }, [enabled, wake, schedule, cancel]);

  const setHovering = useCallback(
    (hovering: boolean) => {
      hoveringRef.current = hovering;
      if (hovering) {
        cancel();
        setIdle(false);
      } else if (enabled) {
        wake();
      }
    },
    [cancel, enabled, wake]
  );

  return { idle: enabled && idle, setHovering };
}
