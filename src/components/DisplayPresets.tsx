// 「表示」のパネルの、名前を付けて保存した表示の設定 (hooks/displayPresets.ts)。
// 一覧から 1 操作で切り替え、名前の変更・上書き・削除 (確認つき) ができる。ボタンと入力欄だけで
// できているので、キーボードで Tab と Enter・Space・Esc で操作できる (欄の中の Esc は、パネルを閉じず
// 入力をやめるだけ)。

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { MAX_PRESETS, MAX_PRESET_NAME_LENGTH, type DisplayPreset } from "../hooks/displayPresets";
import { useI18n } from "../i18n/useI18n";
import { RadioGroup } from "./RadioGroup";

interface DisplayPresetsProps {
  presets: readonly DisplayPreset[];
  /** 今の表示と同じ値のもの (使用中) */
  activeId: string | null;
  onUse: (id: string) => void;
  /** 今の表示に名前を付けて足す。足せたら true */
  onSave: (name: string) => boolean;
  onOverwrite: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
}

/** 名前を入れる欄が開いているもの: 新しく保存するか、名前を変える 1 件 */
type Editing = { kind: "new" } | { kind: "rename"; id: string };

export function DisplayPresets({ presets, activeId, onUse, onSave, onOverwrite, onRename, onDelete }: DisplayPresetsProps) {
  const { m } = useI18n();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [name, setName] = useState("");
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  /** 直前の操作の結果。読み上げのために出す */
  const [status, setStatus] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  // 欄を開いたら、すぐ名前を打てるように、フォーカスを移す (autoFocus は Preact では効かない)
  useEffect(() => {
    if (editing) nameRef.current?.focus();
  }, [editing]);

  const startNew = () => {
    setPendingDelete(null);
    setStatus("");
    setName(m.presets.defaultName(presets.length + 1));
    setEditing({ kind: "new" });
  };
  const startRename = (preset: DisplayPreset) => {
    setPendingDelete(null);
    setStatus("");
    setName(preset.name);
    setEditing({ kind: "rename", id: preset.id });
  };
  const stopEditing = () => setEditing(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || !editing) return;
    if (editing.kind === "new") {
      if (onSave(trimmed)) setStatus(m.presets.saved(trimmed));
    } else {
      onRename(editing.id, trimmed);
      setStatus(m.presets.renamed(trimmed));
    }
    setEditing(null);
  };

  // 欄の中の Esc は、入力をやめるだけ。パネルまで閉じない (useEscape は止められた Esc を無視する)
  const onNameKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    stopEditing();
  };

  const form = (
    <form className="preset-form" onSubmit={submit}>
      <label className="preset-name-label">
        <span>{m.presets.name}</span>
        <input
          type="text"
          className="theme-name-input"
          value={name}
          maxLength={MAX_PRESET_NAME_LENGTH}
          ref={nameRef}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={onNameKeyDown}
        />
      </label>
      <div className="preset-form-actions">
        <button type="button" className="text-button" onClick={stopEditing}>
          {m.presets.cancel}
        </button>
        <button type="submit" className="primary-button" disabled={!name.trim()}>
          {m.presets.saveName}
        </button>
      </div>
    </form>
  );

  return (
    <div className="setting-group display-presets">
      <div className="setting-label">
        <span>{m.presets.title}</span>
      </div>
      {presets.length === 0 && editing?.kind !== "new" && <p className="setting-description">{m.presets.description}</p>}
      {presets.length > 0 && (
        <RadioGroup className="preset-list" aria-label={m.presets.title}>
          {presets.map((preset) => {
            const active = preset.id === activeId;
            if (editing?.kind === "rename" && editing.id === preset.id) return <div key={preset.id}>{form}</div>;
            return (
              <div key={preset.id} className="preset-row">
                <button
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`preset-option${active ? " active" : ""}`}
                  onClick={() => {
                    setPendingDelete(null);
                    onUse(preset.id);
                    setStatus(m.presets.applied(preset.name));
                  }}
                >
                  <span className="preset-option-name">{preset.name}</span>
                </button>
                <div className="preset-actions">
                  {!active && (
                    <button
                      type="button"
                      className="text-button"
                      aria-label={m.presets.overwriteFor(preset.name)}
                      title={m.presets.overwriteFor(preset.name)}
                      onClick={() => {
                        onOverwrite(preset.id);
                        setStatus(m.presets.overwritten(preset.name));
                      }}
                    >
                      {m.presets.overwrite}
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-button"
                    aria-label={m.presets.renameFor(preset.name)}
                    title={m.presets.renameFor(preset.name)}
                    onClick={() => startRename(preset)}
                  >
                    {m.presets.rename}
                  </button>
                  {pendingDelete === preset.id ? (
                    <button
                      type="button"
                      className="text-button danger"
                      aria-label={m.presets.confirmDeleteFor(preset.name)}
                      onClick={() => {
                        onDelete(preset.id);
                        setPendingDelete(null);
                        setStatus(m.presets.deleted(preset.name));
                      }}
                    >
                      {m.presets.confirmDelete}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="text-button"
                      aria-label={m.presets.deleteFor(preset.name)}
                      title={m.presets.deleteFor(preset.name)}
                      onClick={() => {
                        setEditing(null);
                        setPendingDelete(preset.id);
                      }}
                    >
                      {m.presets.delete}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </RadioGroup>
      )}
      {editing?.kind === "new" ? (
        form
      ) : presets.length < MAX_PRESETS ? (
        <button type="button" className="create-theme-button" onClick={startNew}>
          + {m.presets.save}
        </button>
      ) : (
        <p className="setting-description">{m.presets.limitReached(MAX_PRESETS)}</p>
      )}
      {status && (
        <p className="setting-description preset-status" role="status">
          {status}
        </p>
      )}
    </div>
  );
}
