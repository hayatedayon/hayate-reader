// 同じ保存先の同じ失敗は 1 度だけ知らせる。保存に成功すれば、次の失敗をまた知らせる。
// 詳細のパスや OS の説明が変わっても、理由 (翻訳キー) が同じなら繰り返さない。
import { useCallback, useRef } from "react";
import { toReaderError, type ReaderError } from "../i18n/errors";

export function useSaveFeedback(onFailed: (error: ReaderError) => void) {
  const reasonRef = useRef<string | null>(null);
  const failed = useCallback((err: unknown) => {
    const error = toReaderError(err);
    if (reasonRef.current === error.code) return;
    reasonRef.current = error.code;
    onFailed(error);
  }, [onFailed]);
  const saved = useCallback(() => { reasonRef.current = null; }, []);
  return { failed, saved };
}
