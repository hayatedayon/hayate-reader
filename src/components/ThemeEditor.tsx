import { useState, type ChangeEvent, type FormEvent } from "react";
import { MAX_THEME_NAME_LENGTH, type CustomThemeDraft } from "../hooks/useTheme";
import { useI18n } from "../i18n/useI18n";
import { contrastRatio, isHexColor, MIN_READABLE_CONTRAST, type ThemeColors } from "../theme/colors";

const COLOR_FIELDS = ["background", "text", "link"] as const;

interface ThemeOptionProps {
  name: string;
  colors: ThemeColors;
  /** 見本を斜めに分けて、右下に塗るもう 1 つの色 (システムの設定に従うテーマ) */
  alternate?: ThemeColors;
  /** ポインタを乗せたときと読み上げの説明 */
  title?: string;
  active: boolean;
  onSelect: () => void;
}

/** 選べるテーマと、その色の小さな見本。 */
export function ThemeOption({ name, colors, alternate, title, active, onSelect }: ThemeOptionProps) {
  const background = alternate
    ? `linear-gradient(135deg, ${colors.background} 50%, ${alternate.background} 50%)`
    : colors.background;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      className={`theme-option ${active ? "active" : ""}`}
      onClick={onSelect}
      title={title}
      aria-description={title}
    >
      <span className="theme-swatch" style={{ background, color: colors.text }} aria-hidden="true">
        {/* 斜めに分けた見本では、それぞれの字をその側の文字の色で書く */}
        {alternate ? (
          <>
            A<span style={{ color: alternate.text }}>a</span>
          </>
        ) : (
          "Aa"
        )}
        <span className="theme-swatch-link" style={{ background: (alternate ?? colors).link }} />
      </span>
      <span className="theme-option-name">{name}</span>
    </button>
  );
}

interface ThemeEditorProps {
  draft: CustomThemeDraft;
  onSave: (theme: CustomThemeDraft) => void;
  onCancel: () => void;
}

/** 自作のテーマの名前と色。その場の見本とコントラストの確かめ付き。 */
export function ThemeEditor({ draft, onSave, onCancel }: ThemeEditorProps) {
  const { m } = useI18n();
  const [name, setName] = useState(draft.name);
  const [colors, setColors] = useState<ThemeColors>({
    background: draft.background,
    text: draft.text,
    link: draft.link,
  });
  const ratio = contrastRatio(colors.background, colors.text);
  const linkRatio = contrastRatio(colors.background, colors.link);

  const handleColor = (field: keyof ThemeColors) => (e: ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    if (isHexColor(value)) setColors((prev) => ({ ...prev, [field]: value.toLowerCase() }));
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    onSave({ id: draft.id, name: name.trim() || draft.name, ...colors });
  };

  return (
    <form className="theme-editor" onSubmit={handleSubmit}>
      <h3 className="theme-editor-title">{draft.id ? m.themes.editTitle : m.themes.newTitle}</h3>

      <label className="theme-field">
        <span>{m.themes.name}</span>
        <input
          type="text"
          className="theme-name-input"
          value={name}
          maxLength={MAX_THEME_NAME_LENGTH}
          onChange={(e) => setName(e.target.value)}
        />
      </label>

      {COLOR_FIELDS.map((field) => (
        <label key={field} className="theme-field">
          <span>{m.themes[field]}</span>
          <span className="theme-color-control">
            <input type="color" value={colors[field]} onChange={handleColor(field)} />
            <code>{colors[field]}</code>
          </span>
        </label>
      ))}

      <div
        className="theme-preview"
        style={{ background: colors.background, color: colors.text }}
        role="img"
        aria-label={m.themes.preview}
      >
        <p>{m.themes.previewText}</p>
        <p className="theme-preview-link" style={{ color: colors.link }}>
          {m.themes.previewLink}
        </p>
      </div>

      {/* 選んだ色は変えず、読みにくいときに知らせるだけ。アプリの外枠の控えめな文字・枠・エラーの色は、
          選んだ色に合わせて読める濃さに寄せる (theme/colors.ts の derivePalette) */}
      {ratio < MIN_READABLE_CONTRAST && (
        <p className="theme-warning" role="status">
          {m.themes.lowContrast(ratio.toFixed(1))}
        </p>
      )}
      {linkRatio < MIN_READABLE_CONTRAST && (
        <p className="theme-warning" role="status">
          {m.themes.lowLinkContrast(linkRatio.toFixed(1))}
        </p>
      )}

      <div className="theme-editor-actions">
        <button type="button" className="text-button" onClick={onCancel}>
          {m.themes.cancel}
        </button>
        <button type="submit" className="primary-button">
          {m.themes.save}
        </button>
      </div>
    </form>
  );
}
