// 本文の iframe に名前 (title) を付ける。
//
// iframe に名前が無いと、読み上げは「フレーム」とだけ言う。章の名前 (無ければ「本文」) を付ける。
// iframe は章を変える・組み直すたびに作り直される (reader/views.ts) ので、入れ物の中の変化を見て、
// 名前の無いものに付ける。付けるのは iframe 要素の属性だけで、中の文書 (本の中身) には触らない。

import { useEffect, type RefObject } from "react";

export function useIframeTitles(containerRef: RefObject<HTMLElement | null>, title: string) {
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const apply = () => {
      for (const iframe of container.querySelectorAll("iframe")) {
        if (iframe.title !== title) iframe.title = title;
      }
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(container, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [containerRef, title]);
}
