// キーボードで選んでいるリンク・注の番号 (hooks/useLinkSelection.ts) を示す。
//
// 本の DOM は変えず、親の文書に枠を重ねて描く (章の iframe の外。マウスもフォーカスも受けない)。
// あわせて、選んだものの種類・順番・文字を 1 行で出す。この行は `role="status"` (aria-live) で、
// スクリーンリーダーが、選んだものが変わるたびに読み上げる。リンクの文字は信頼できない本から
// 来るので、文字としてだけ出す。

import { useI18n } from "../i18n/useI18n";
import type { LinkSelection } from "../hooks/useLinkSelection";

export function LinkFocus({ selection }: { selection: LinkSelection }) {
  const { m } = useI18n();
  const { targets, index } = selection;
  const current = targets[index];

  let status: string;
  if (!current) {
    status = m.linkSelect.none;
  } else {
    const kind = m.linkSelect.kinds[current.kind];
    status = m.linkSelect.status(kind, index + 1, targets.length, current.text, current.address);
  }

  return (
    <>
      {current && (
        <div className="link-focus" aria-hidden="true">
          {current.rects.map((rect, i) => (
            <div
              key={i}
              className="link-focus-box"
              style={{ left: rect.left - 2, top: rect.top - 2, width: rect.width + 4, height: rect.height + 4 }}
            />
          ))}
        </div>
      )}
      <div className="link-focus-status" role="status" aria-live="polite">
        <span className="link-focus-text">{status}</span>
        {current && <span className="link-focus-hint">{m.linkSelect.hint}</span>}
      </div>
    </>
  );
}
