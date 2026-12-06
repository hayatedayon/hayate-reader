// キーボード操作の一覧。調べられる場所に並べる。? で開き、設定パネルのボタンでも開く。
// キーそのものは hooks/useReaderInput.ts で扱い、そこに足したキーはこの一覧にも足す。

import { useI18n } from "../i18n/useI18n";
import { Dialog } from "./Dialog";

interface KeyboardHelpProps {
  onClose: () => void;
}

/** 1 つの操作。キー (どれか 1 つで効く) と、すること */
type Row = [keys: string[][], action: string];

function Keys({ keys }: { keys: string[][] }) {
  return (
    <span className="help-keys">
      {keys.map((combo, index) => (
        <span key={combo.join("+")} className="help-combo">
          {index > 0 && <span className="help-or">/</span>}
          {combo.map((key, at) => (
            <span key={key}>
              {at > 0 && "+"}
              <kbd>{key}</kbd>
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}

export function KeyboardHelp({ onClose }: KeyboardHelpProps) {
  const { m } = useI18n();
  const groups: [title: string, rows: Row[], hint?: string][] = [
    [
      m.help.paging,
      [
        [[["→"], ["↓"], ["l"], ["j"], ["Space"], ["PageDown"]], m.help.nextPage],
        [[["←"], ["↑"], ["h"], ["k"], ["Shift", "Space"], ["PageUp"]], m.help.prevPage],
      ],
      m.help.arrowsHint,
    ],
    [
      m.help.moving,
      [
        [[["gg"], ["Home"]], m.help.firstPage],
        [[["G"], ["End"]], m.help.lastPage],
        [[["Ctrl", "G"]], m.help.jumpPage],
        [[["Backspace"]], m.help.back],
        [[["Ctrl", "F"], ["/"]], m.help.search],
        [[["n"], ["F3"]], m.help.nextSearchHit],
        [[["N"], ["Shift", "F3"]], m.help.prevSearchHit],
      ],
    ],
    [
      m.help.zoom,
      [
        [[["+"], ["="]], m.pageZoom.zoomIn],
        [[["-"]], m.pageZoom.zoomOut],
        [[["0"]], m.help.zoomReset],
      ],
      m.help.panHint,
    ],
    [
      m.help.links,
      [
        [[["f"]], m.help.selectLinks],
        [[["Tab"]], m.help.nextLink],
        [[["Shift", "Tab"]], m.help.prevLink],
        [[["Enter"]], m.help.openLink],
        [[["Esc"], ["f"]], m.help.exitLinks],
      ],
    ],
    [
      m.help.marks,
      [
        [[["b"]], m.help.bookmark],
        [[["m"]], m.help.note],
      ],
    ],
    [
      m.help.other,
      [
        [[["v"]], m.help.writingMode],
        [[["p"]], m.help.spreadMode],
        [[["d"]], m.help.pageDirection],
        [[["s"]], m.help.fixedSpreadShift],
        [[["w"]], m.help.fixedView],
        [[["?"]], m.help.help],
        [[["F11"]], m.help.fullscreen],
        [[["Esc"]], m.help.close],
      ],
      `${m.help.fullscreenHint} ${m.help.selectHint}`,
    ],
  ];

  return (
    <Dialog title={m.help.title} onClose={onClose} className="help-dialog">
      {groups.map(([title, rows, hint]) => (
        <section key={title} className="help-group">
          <h3>{title}</h3>
          <dl>
            {rows.map(([keys, action]) => (
              <div key={action} className="help-row">
                <dt>
                  <Keys keys={keys} />
                </dt>
                <dd>{action}</dd>
              </div>
            ))}
          </dl>
          {hint && <p className="setting-description">{hint}</p>}
        </section>
      ))}
    </Dialog>
  );
}
