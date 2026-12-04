import { useSyncSettings } from "../hooks/useSyncSettings";
import { errorMessage } from "../i18n/errors";
import { useI18n } from "../i18n/useI18n";

/** 設定パネルの、端末間の同期の部分 */
export function SyncSettings({ isOpen }: { isOpen: boolean }) {
  const { m } = useI18n();
  const sync = useSyncSettings(isOpen, m.sync.dialogTitle);

  return (
    <div className="setting-group">
      <div className="setting-label">
        <span>{m.sync.title}</span>
      </div>
      {sync.folder ? (
        <p className="sync-folder" title={sync.folder}>
          {sync.folder}
        </p>
      ) : (
        <p className="sync-folder sync-off">{m.sync.off}</p>
      )}
      <div className="sync-buttons">
        <button type="button" className="secondary-button" onClick={() => void sync.choose()} disabled={sync.busy}>
          {sync.folder ? m.sync.change : m.sync.choose}
        </button>
        {sync.folder && (
          <button type="button" className="secondary-button" onClick={() => void sync.stop()} disabled={sync.busy}>
            {m.sync.stop}
          </button>
        )}
      </div>
      {sync.error && (
        <p className="setting-description sync-error" role="alert">
          {errorMessage(sync.error, m)}
        </p>
      )}
      <p className="setting-description">{m.sync.description}</p>
    </div>
  );
}
