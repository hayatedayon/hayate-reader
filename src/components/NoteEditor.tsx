// ページかマーカーを引いた箇所にメモを書く。メモとはメモの付いたしおり
// (reader/bookmarks.ts を参照) で、マーカーもメモを持てる。
//
// 読んでいるページでは m かツールバーのメモのボタンで、離れた印ではしおりの一覧から、
// マーカーではそのメニューか一覧から開く。まだ印の無いページのメモは、保存したときに印を
// 作り、その前には作らない。開いてまた閉じるだけなら何も残らない。

import { useState } from "react";
import { MAX_NOTE_LENGTH, tidyNote } from "../reader/bookmarks";
import { useI18n } from "../i18n/useI18n";
import { Dialog } from "./Dialog";

/** メモの対象。編集に出す形で */
export interface NoteSubject {
  heading: string;
  /** ページか箇所の言葉 */
  excerpt: string;
  note: string;
}

interface NoteEditorProps {
  /** このメモの印かマーカー。印の無いページなら undefined */
  subject: NoteSubject | undefined;
  onSave: (note: string) => void;
  /** 印かマーカーを、メモごとまるごと外す */
  onRemove?: () => void;
  /** 外すボタンの文言 */
  removeLabel?: string;
  onClose: () => void;
}

export function NoteEditor({ subject, onSave, onRemove, removeLabel, onClose }: NoteEditorProps) {
  const { m } = useI18n();
  const [draft, setDraft] = useState(subject?.note ?? "");
  // 上限で切る前の長さ。超えた分は保存するときに切られるので、そうと分かるように印を付ける
  const length = Array.from(tidyNote(draft)).length;
  const hadNote = !!subject?.note;

  const save = () => {
    onSave(draft);
    onClose();
  };

  return (
    <Dialog title={m.note.title} onClose={onClose} className="note-dialog">
      {subject ? (
        <div className="note-context">
          <span className="bookmark-label">{subject.heading}</span>
          {subject.excerpt && <span className="bookmark-excerpt">{subject.excerpt}</span>}
        </div>
      ) : (
        <p className="setting-description note-context">{m.note.newContext}</p>
      )}
      <textarea
        className="note-input"
        value={draft}
        maxLength={MAX_NOTE_LENGTH * 2}
        placeholder={m.note.placeholder}
        aria-label={m.note.title}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            save();
          }
        }}
      />
      <div className="note-footer">
        <span className="setting-description">{m.note.saveHint}</span>
        <span className={`setting-description${length > MAX_NOTE_LENGTH ? " note-too-long" : ""}`}>
          {m.note.length(Math.min(length, MAX_NOTE_LENGTH), MAX_NOTE_LENGTH)}
        </span>
      </div>
      <div className="note-actions">
        {subject && onRemove && removeLabel && (
          <button
            type="button"
            className="text-button danger"
            onClick={() => {
              onRemove();
              onClose();
            }}
          >
            {removeLabel}
          </button>
        )}
        {hadNote && (
          <button
            type="button"
            className="text-button"
            onClick={() => {
              onSave("");
              onClose();
            }}
          >
            {m.note.delete}
          </button>
        )}
        <span className="note-actions-spacer" />
        <button type="button" className="text-button" onClick={onClose}>
          {m.note.cancel}
        </button>
        <button type="button" className="primary-button" onClick={save}>
          {m.note.save}
        </button>
      </div>
    </Dialog>
  );
}
