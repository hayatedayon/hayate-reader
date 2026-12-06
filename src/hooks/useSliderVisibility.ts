// 読書位置のスライダーを画面に出すとき。
//
// ポインタがウィンドウの下に近づくまでは邪魔にならないようにし、ポインタが離れると
// 少ししてまた消える。スライダーそのものの上にいる間は出したままにするので、スライダーには
// 印だけでなく処理も渡す。

import { useCallback, useEffect, useRef, useState } from "react";

/** ポインタがウィンドウの下にどれだけ近づけばよいか (ピクセル)。 */
const TRIGGER_HEIGHT = 120;
/** ポインタが下から離れてから、スライダーが残る時間。 */
const HIDE_DELAY_MS = 2000;
/** ポインタがスライダーそのものから離れたときの、短い待ち時間。 */
const LEAVE_DELAY_MS = 1500;

/**
 * ポインタがウィンドウの下の近くにある間はスライダーを出し、離れたら少しして隠す。今の
 * 見え方と、スライダー自身の要素に要る処理を返し、スライダーの上にいる間は
 * 出したままにできるようにする。
 */
export function useSliderVisibility(enabled: boolean) {
  const [isVisible, setIsVisible] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelHide = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  const show = useCallback(() => {
    setIsVisible(true);
    cancelHide();
  }, [cancelHide]);

  const hideAfter = useCallback(
    (delay: number) => {
      cancelHide();
      timeoutRef.current = setTimeout(() => {
        setIsVisible(false);
        timeoutRef.current = null;
      }, delay);
    },
    [cancelHide]
  );

  // mousemove の処理は本が変わったときだけ登録し直すので、state を閉じ込めずに ref から今の
  // 見え方を読む。
  const isVisibleRef = useRef(isVisible);
  useEffect(() => {
    isVisibleRef.current = isVisible;
  }, [isVisible]);

  useEffect(() => {
    if (!enabled) return;

    const handleMouseMove = (e: MouseEvent) => {
      const isNearBottom = window.innerHeight - e.clientY < TRIGGER_HEIGHT;
      if (isNearBottom) {
        show();
      } else if (isVisibleRef.current && !timeoutRef.current) {
        hideAfter(HIDE_DELAY_MS);
      }
    };

    window.addEventListener("mousemove", handleMouseMove);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      cancelHide();
    };
  }, [enabled, show, hideAfter, cancelHide]);

  /** ポインタがスライダーそのものから離れたら、隠し始める。 */
  const hideAfterLeave = useCallback(() => hideAfter(LEAVE_DELAY_MS), [hideAfter]);
  const hide = useCallback(() => {
    cancelHide();
    setIsVisible(false);
  }, [cancelHide]);

  return { isVisible: enabled && isVisible, show, hide, hideAfterLeave };
}
