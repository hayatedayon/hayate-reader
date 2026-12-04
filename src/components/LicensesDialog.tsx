// このアプリと、アプリに含まれるソフトウェアのライセンス。設定パネルのボタンから開く。
// 条文は Rust 側が実行ファイルに埋め込んだもの (src-tauri/src/licenses.rs)。
// 数百 KB あるので、開いたときに 1 回だけ取りに行く。

import { getLicenses, type Licenses } from "../api";
import { useEffect, useState } from "react";
import { useI18n } from "../i18n/useI18n";
import { Dialog } from "./Dialog";

interface LicensesDialogProps {
  onClose: () => void;
}

export function LicensesDialog({ onClose }: LicensesDialogProps) {
  const { m } = useI18n();
  const [licenses, setLicenses] = useState<Licenses | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getLicenses()
      .then((loaded) => {
        if (!cancelled) setLicenses(loaded);
      })
      .catch((err) => {
        console.error("Failed to load the licenses:", err);
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const sections: [title: string, text: string | null][] = licenses
    ? [
        [m.licenses.app, licenses.app],
        [m.licenses.thirdParty, licenses.thirdParty],
        [m.licenses.bundledLibraries, licenses.bundledLibraries],
      ]
    : [];

  return (
    <Dialog title={m.licenses.title} onClose={onClose} className="licenses-dialog">
      {failed ? (
        <p role="alert">{m.licenses.failed}</p>
      ) : !licenses ? (
        <p>{m.licenses.loading}</p>
      ) : (
        sections
          .filter((section): section is [string, string] => section[1] !== null)
          .map(([title, text]) => (
            <section key={title} className="licenses-section">
              <h3>{title}</h3>
              {/* 条文はそのまま文字として出す (HTML として解釈しない) */}
              <pre className="licenses-text">{text}</pre>
            </section>
          ))
      )}
    </Dialog>
  );
}
