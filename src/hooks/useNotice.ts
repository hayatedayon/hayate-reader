// ページの上の短い知らせ。印の一覧がいっぱい、印を保存できなかった、メモを書き出した、
// 言葉をコピーした。
//
// 1 度に 1 つで、新しいものが画面のものを置き換える。よい知らせは少しすると自分で消え、
// 失敗は閉じるまで残るので見逃さない。

import { useCallback, useEffect, useRef, useState } from "react";
import type { ReaderError } from "../i18n/errors";

export type ReaderNotice =
  | { kind: "bookmarksFull" }
  | { kind: "highlightsFull" }
  | { kind: "copied" }
  | { kind: "exported" }
  /** 本の外へのリンクを押した。開かず、アドレスを示す (`address` は文字として出せるように整えてある) */
  | { kind: "externalLink"; address: string }
  /** リンクの先が本の中に見つからない */
  | { kind: "linkNotFound" }
  | { kind: "error"; error: ReaderError };

/** 失敗でない知らせが画面に残る時間 */
const NOTICE_MS = 4000;
/** アドレスは読む・写すのに時間が要るので、少し長く残す */
const ADDRESS_NOTICE_MS = 10000;

export function useNotice() {
  const [notice, setNotice] = useState<ReaderNotice | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dismiss = useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    setNotice(null);
  }, []);

  const show = useCallback(
    (next: ReaderNotice) => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current =
        next.kind === "error" ? null : setTimeout(dismiss, next.kind === "externalLink" ? ADDRESS_NOTICE_MS : NOTICE_MS);
      setNotice(next);
    },
    [dismiss]
  );

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    []
  );

  return { notice, show, dismiss };
}
