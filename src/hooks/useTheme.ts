import { useCallback, useEffect, useMemo, useState } from "react";
import { savedSection, saveSection } from "../settingsFile";
import { derivePalette, isDarkBackground, isHexColor, PALETTE_VARIABLES, type ThemeColors } from "../theme/colors";
import { DOKUSHO_UD_GOTHIC, DOKUSHO_UD_MINCHO, RIN_MINCHO } from "../theme/bundledFonts";

export type { ThemeColors };

export type BuiltinTheme = "light" | "dark" | "sepia";
/** 用意したテーマの名前か、自作のテーマの id か、システムの設定に従う (AUTO_THEME) */
export type Theme = string;
/** システムの設定 (明るい・暗い) に従って、ライトかダークにするテーマ。既定 */
export const AUTO_THEME = "auto";
export type SpreadMode = "none" | "auto";
export type PageWidth = "book" | "window";
/** リーダーが用意しているフォントの 1 つ。どれもアプリに同梱したもの (theme/bundledFonts.ts) */
export type PresetFontId = "ud-mincho" | "ud-gothic" | "rin-mincho";
/** 用意したフォントか、リーダーがこの端末で見つけたフォント (`customFont` を参照) */
export type FontId = PresetFontId | "custom";

export interface FontOption {
  id: PresetFontId;
  /**
   * CSS のフォントの並び。ファミリー名は OS ごとに違う (Linux は "Noto Sans/Serif CJK JP"、
   * macOS はヒラギノ、Windows は游・MS) ので、どの選択肢も、知っている名前をすべて
   * 並べてから総称のキーワードを置く。各フォントに出す名前は i18n の文言にある。
   */
  stack: string;
  /** アプリに同梱したフォント (theme/bundledFonts.ts)。ページに @font-face を入れて使う */
  bundled?: boolean;
}

const MINCHO_STACK =
  '"Noto Serif CJK JP", "Noto Serif JP", "Source Han Serif JP", "Hiragino Mincho ProN", "Yu Mincho", YuMincho, "IPAexMincho", "MS Mincho", serif';

const GOTHIC_STACK =
  '"Noto Sans CJK JP", "Noto Sans JP", "Source Han Sans JP", "Hiragino Kaku Gothic ProN", "Yu Gothic", YuGothic, "IPAexGothic", "MS Gothic", sans-serif';

// 選択肢は、同梱したフォントの 3 つと、この端末のフォント (custom)。端末にある明朝体・ゴシック体は
// 端末ごとに字形が違うので選択肢にせず、同梱したフォントに無い字を出すためだけに並べる
export const FONT_OPTIONS: FontOption[] = [
  {
    // アプリに同梱した読書 UD明朝 (theme/bundledFonts.ts)。どの端末でも同じ字形になる。id は、
    // 端末の BIZ UD明朝を使っていた「UD明朝体」のときのまま (保存した設定を引き継ぐ)
    id: "ud-mincho",
    stack: `"${DOKUSHO_UD_MINCHO.family}", ${MINCHO_STACK}`,
    bundled: true,
  },
  {
    // アプリに同梱した読書 UDゴシック
    id: "ud-gothic",
    stack: `"${DOKUSHO_UD_GOTHIC.family}", ${GOTHIC_STACK}`,
    bundled: true,
  },
  {
    // アプリに同梱した倫明朝 (theme/bundledFonts.ts)。どの端末でも同じ字形になる。収めた字は
    // JIS 第 2 水準ほどまでで、鷗・剝・頰 などは無い。無い字は、同じく同梱した読書 UD明朝で出す
    // (端末の明朝体は端末ごとに字形が違う)。読書 UD明朝にも無い字だけを、明朝体の並びで出す
    id: "rin-mincho",
    stack: `"${RIN_MINCHO.family}", "${DOKUSHO_UD_MINCHO.family}", ${MINCHO_STACK}`,
    bundled: true,
  },
];

/** コードは、どの本文のフォントを選んでも等幅の書体のまま。 */
export const MONOSPACE_STACK =
  '"Noto Sans Mono CJK JP", "HackGen", "DejaVu Sans Mono", "Menlo", "Consolas", "Courier New", monospace';

/** 実在するどのファミリー名よりも長い */
export const MAX_FONT_NAME_LENGTH = 100;

/**
 * 本のページの CSS に書いても安全なファミリー名。
 *
 * 名前は端末のフォントファイルから設定を通って来るので、使う時点ではこちらのものでも
 * 確かめたものでもない。引用符で囲んだ宣言を閉じてしまうもの (引用符・バックスラッシュ・セ
 * ミコロン・波かっこ) があれば、それはフォント名ではないので、エスケープせずに名前ごと
 * 捨てる。Rust 側も同じ名前を捨てる (`src-tauri/src/fonts.rs`)。
 */
export function sanitizeFontName(value: unknown): string {
  if (typeof value !== "string") return "";
  const name = value.trim();
  if (!name || name.length > MAX_FONT_NAME_LENGTH) return "";
  // eslint-disable-next-line no-control-regex
  return /["'\\;{}<>\u0000-\u001f]/.test(name) ? "" : name;
}

export type FontSettings = Pick<ThemeSettings, "fontFamily" | "customFont">;

/**
 * 選んだフォントの CSS のフォントの並び。この端末から選んだフォントは、後ろに
 * 用意したフォントの並びを残す。そのフォントに無い文字でも、本が代わりに
 * 使えるものがあるように。
 */
export function resolveFontStack(settings: FontSettings): string {
  if (settings.fontFamily === "custom") {
    const name = sanitizeFontName(settings.customFont);
    // この端末のフォントに無い字は、端末の明朝体で出す (同梱したフォントの @font-face は入れない)
    if (name) return `"${name}", ${MINCHO_STACK}`;
  }
  return presetFont(settings).stack;
}

/** 選んだ用意したフォント。この端末のフォントを選んでいて、その名前が無ければ既定のもの */
function presetFont(settings: FontSettings): FontOption {
  return FONT_OPTIONS.find((f) => f.id === settings.fontFamily) ?? FONT_OPTIONS[0];
}

/** 選んだフォントがアプリに同梱したものか (ページに @font-face を入れる) */
export function usesBundledFont(settings: FontSettings): boolean {
  if (settings.fontFamily === "custom" && sanitizeFontName(settings.customFont)) return false;
  return presetFont(settings).bundled === true;
}

/** 既定のフォント */
export const DEFAULT_FONT_FAMILY: PresetFontId = "ud-mincho";

/**
 * 端末の明朝体・ゴシック体を選べたときの id。同梱した読書 UD の明朝体・ゴシック体に読み替える
 * (保存した設定を引き継ぐ)
 */
const RETIRED_FONT_IDS: Record<string, PresetFontId> = { mincho: "ud-mincho", gothic: "ud-gothic" };

/** 保存したフォントの id。そうでなければ既定のもの。 */
export function normalizeFontFamily(value: unknown): FontId {
  if (value === "custom" || FONT_OPTIONS.some((f) => f.id === value)) return value as FontId;
  if (typeof value === "string" && Object.hasOwn(RETIRED_FONT_IDS, value)) return RETIRED_FONT_IDS[value];
  return DEFAULT_FONT_FAMILY;
}

// --------------------------------------------------
// テーマ
// --------------------------------------------------

/** ツールバーと設定パネルでの、用意したテーマの順 */
export const BUILTIN_THEMES: readonly BuiltinTheme[] = ["light", "sepia", "dark"];

export const BUILTIN_THEME_COLORS: Record<BuiltinTheme, ThemeColors> = {
  // アクセント (リンク) は Hayate Library と同じ色。styles/base.css の --accent-color と揃える
  light: { background: "#ffffff", text: "#1a1a1a", link: "#2b6cd4" },
  dark: { background: "#1a1a1a", text: "#e0e0e0", link: "#5aa9ff" },
  sepia: { background: "#f4ecd8", text: "#5b4636", link: "#765811" },
};

export interface CustomTheme extends ThemeColors {
  id: string;
  name: string;
}

/** 作っている (まだ id の無い) テーマか、編集しているテーマ */
export type CustomThemeDraft = Omit<CustomTheme, "id"> & { id?: string };

export const MAX_CUSTOM_THEMES = 20;
export const MAX_THEME_NAME_LENGTH = 40;
const CUSTOM_THEME_ID = /^custom-[a-z0-9-]{1,40}$/;

export function isBuiltinTheme(value: unknown): value is BuiltinTheme {
  return typeof value === "string" && (BUILTIN_THEMES as readonly string[]).includes(value);
}

export function normalizeThemeName(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, MAX_THEME_NAME_LENGTH) : "";
}

/**
 * 保存したものから、形の正しい自作のテーマだけを残す。色はすべての本のページの CSS に
 * 差し込むので、厳密な #rrggbb 以外は捨てる。
 */
export function normalizeCustomThemes(value: unknown): CustomTheme[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const themes: CustomTheme[] = [];
  for (const item of value) {
    if (themes.length >= MAX_CUSTOM_THEMES) break;
    if (typeof item !== "object" || item === null) continue;
    const { id, name, background, text, link } = item as Record<string, unknown>;
    if (typeof id !== "string" || !CUSTOM_THEME_ID.test(id) || seen.has(id)) continue;
    if (!isHexColor(background) || !isHexColor(text) || !isHexColor(link)) continue;
    seen.add(id);
    themes.push({
      id,
      name: normalizeThemeName(name),
      background: background.toLowerCase(),
      text: text.toLowerCase(),
      link: link.toLowerCase(),
    });
  }
  return themes;
}

/** まだあるテーマ。無ければシステムの設定に従う。 */
export function normalizeTheme(value: unknown, customThemes: readonly CustomTheme[]): Theme {
  if (value === AUTO_THEME || isBuiltinTheme(value)) return value;
  if (typeof value === "string" && customThemes.some((theme) => theme.id === value)) return value;
  return AUTO_THEME;
}

/** 実際に塗るテーマ。システムの設定に従うときは、システムが暗ければダーク、そうでなければライト */
export function effectiveTheme(theme: Theme, systemDark: boolean): Theme {
  if (theme !== AUTO_THEME) return theme;
  return systemDark ? "dark" : "light";
}

/** 選んだテーマで塗る色。 */
export function resolveThemeColors(settings: Pick<ThemeSettings, "theme" | "customThemes">): ThemeColors {
  if (isBuiltinTheme(settings.theme)) return BUILTIN_THEME_COLORS[settings.theme];
  return settings.customThemes.find((theme) => theme.id === settings.theme) ?? BUILTIN_THEME_COLORS.light;
}

/** 自作のテーマや名前付きの表示の設定の id の、ランダムな部分 */
export function newId(): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return random.toLowerCase();
}

export function newCustomThemeId(): string {
  return `custom-${newId()}`;
}

// --------------------------------------------------
// 設定
// --------------------------------------------------

export interface ThemeSettings {
  theme: Theme;
  customThemes: CustomTheme[];
  fontSize: number;
  lineHeight: number;
  fontFamily: FontId;
  /**
   * `fontFamily: 'custom'` の元のファミリー名。この端末にインストールされたフォントの 1 つ
   * (`list_system_fonts` を参照)。
   */
  customFont: string;
  spreadMode: SpreadMode;
  /**
   * 読んでいる位置の先に用意するページ送りの回数 (1 回ごとに、組んで展開したビューを
   * 1 つメモリに持つ。多いほど押しっぱなしのページ送りが速い)。
   */
  prerenderAhead: number;
  /**
   * リフローのページの本文の周りの余白 (CSS ピクセル)。本文の上下と外側
   * (../reader/chapterHtml.ts の pageInsets を参照)。そのまま使うので、スライダーの
   * 値がそのままページの余白になる。
   */
  margin: number;
  /** 見開きの 2 ページの本文の間の余白 (CSS ピクセル)。半分ずつ各ページの内側にとる。 */
  gutter: number;
  /**
   * ページの幅。本の形か、ウィンドウの幅 (../reader/pagination.ts の getReflowPaneWidth を
   * 参照)。
   */
  pageWidth: PageWidth;
  /** 文字の間に足す間隔 (em)。0 なら本のまま。 */
  letterSpacing: number;
  /** ルビ (ふりがな) を親文字の上に出すか。 */
  showRuby: boolean;
}

/**
 * 名前を付けて保存する表示の設定 (./displayPresets.ts)。テーマ (昼夜で変える)・先読みの数
 * (性能の設定) は含めない。
 */
export const DISPLAY_VALUE_KEYS = [
  "fontFamily",
  "customFont",
  "fontSize",
  "lineHeight",
  "letterSpacing",
  "margin",
  "gutter",
  "pageWidth",
  "spreadMode",
  "showRuby",
] as const satisfies readonly (keyof ThemeSettings)[];
export type DisplayValues = Pick<ThemeSettings, (typeof DISPLAY_VALUE_KEYS)[number]>;

export function displayValuesOf(settings: ThemeSettings): DisplayValues {
  return {
    fontFamily: settings.fontFamily,
    customFont: settings.customFont,
    fontSize: settings.fontSize,
    lineHeight: settings.lineHeight,
    letterSpacing: settings.letterSpacing,
    margin: settings.margin,
    gutter: settings.gutter,
    pageWidth: settings.pageWidth,
    spreadMode: settings.spreadMode,
    showRuby: settings.showRuby,
  };
}

/** 文字の大きさ (px) の範囲と、標準の大きさ。「表示」のパネルは標準に対する割合で出す */
export const FONT_SIZE_MIN = 12;
export const FONT_SIZE_MAX = 32;
export const DEFAULT_FONT_SIZE = 18;
export const PRERENDER_AHEAD_MIN = 1;
export const PRERENDER_AHEAD_MAX = 8;
export const MARGIN_MIN = 0;
export const MARGIN_MAX = 96;
export const MARGIN_STEP = 4;
export const GUTTER_MIN = 0;
export const GUTTER_MAX = 160;
export const GUTTER_STEP = 4;
export const LETTER_SPACING_MIN = 0;
export const LETTER_SPACING_MAX = 0.2;
export const LETTER_SPACING_STEP = 0.01;

const defaultSettings: ThemeSettings = {
  theme: AUTO_THEME,
  customThemes: [],
  fontSize: DEFAULT_FONT_SIZE,
  lineHeight: 1.8,
  fontFamily: DEFAULT_FONT_FAMILY,
  customFont: "",
  // 見開きは、ウィンドウが横長で十分に広いときだけ 2 ページを並べる (reader/rendition.ts の
  // shouldShowSpread)。狭いウィンドウでは 1 ページのままなので、既定は見開きにしておく
  spreadMode: "auto",
  prerenderAhead: 4,
  margin: 32,
  gutter: 64,
  pageWidth: "book",
  letterSpacing: 0,
  showRuby: true,
};

/** 設定のファイルの、表示の設定を持つ欄 (../settingsFile.ts) */
const SECTION = "display";

export function clampPrerenderAhead(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : defaultSettings.prerenderAhead;
  return Math.max(PRERENDER_AHEAD_MIN, Math.min(PRERENDER_AHEAD_MAX, n));
}

/**
 * スライダーの刻みに乗り、範囲に収まる数。そうでなければ `fallback`。余白はすべてのページの
 * CSS に書くので、数でないものは通さずに `fallback` にする。
 */
function clampToSteps(value: unknown, min: number, max: number, step: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value / step) * step));
}

/** レイアウトが使える、スライダーの刻みに乗った余白 */
export function clampMargin(value: unknown): number {
  return clampToSteps(value, MARGIN_MIN, MARGIN_MAX, MARGIN_STEP, defaultSettings.margin);
}

/** レイアウトが使える、見開きのページの間の余白 (clampMargin を参照) */
export function clampGutter(value: unknown): number {
  return clampToSteps(value, GUTTER_MIN, GUTTER_MAX, GUTTER_STEP, defaultSettings.gutter);
}

/**
 * そのまま使うようになる前に保存した設定の余白。`pageMargin` は行の横の余白で、
 * ページのほかの辺にはその 4 分の 3 か半分をとっていた。40 なら本文の周りに 20〜40 ピクセル、
 * 平均 32 になり、その値にする。
 */
function marginFromPageMargin(value: unknown): number {
  return typeof value === "number" ? clampMargin(value * 0.8) : defaultSettings.margin;
}

/** スライダーの刻みに乗った字間 (clampMargin を参照)。 */
export function clampLetterSpacing(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return defaultSettings.letterSpacing;
  // 刻みに丸め、0.07 が 0.07000000000000001 で戻らないようにする
  const stepped = Math.round(value / LETTER_SPACING_STEP) / Math.round(1 / LETTER_SPACING_STEP);
  return Math.max(LETTER_SPACING_MIN, Math.min(LETTER_SPACING_MAX, stepped));
}

/** 文字の大きさの範囲に収まる整数。そうでなければ標準の大きさ */
export function clampFontSize(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_FONT_SIZE;
  return Math.max(FONT_SIZE_MIN, Math.min(FONT_SIZE_MAX, Math.round(value)));
}

export const LINE_HEIGHT_MIN = 1.2;
export const LINE_HEIGHT_MAX = 3;

/** 行間の範囲に収まる、0.1 刻みの数。そうでなければ既定の値 */
export function clampLineHeight(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return defaultSettings.lineHeight;
  return Math.max(LINE_HEIGHT_MIN, Math.min(LINE_HEIGHT_MAX, Math.round(value * 10) / 10));
}

/** 保存した設定。必要なら直す。ファイルには何が入っていてもおかしくない (手で編集したもの・古い版) */
export function parseStoredSettings(saved: unknown): ThemeSettings {
  if (typeof saved !== "object" || saved === null || Array.isArray(saved)) return defaultSettings;
  try {
    const { pageMargin, ...parsed } = saved as Record<string, unknown>;
    const customThemes = normalizeCustomThemes(parsed?.customThemes);
    const customFont = sanitizeFontName(parsed?.customFont);
    const fontFamily = normalizeFontFamily(parsed?.fontFamily);
    return {
      ...defaultSettings,
      ...parsed,
      customThemes,
      theme: normalizeTheme(parsed?.theme, customThemes),
      // 名前が残らなかった自作のフォントは、選べるものが無い
      fontFamily: fontFamily === "custom" && !customFont ? DEFAULT_FONT_FAMILY : fontFamily,
      customFont,
      fontSize: clampFontSize(parsed?.fontSize),
      lineHeight: clampLineHeight(parsed?.lineHeight),
      spreadMode: parsed?.spreadMode === "none" ? "none" : "auto",
      prerenderAhead: clampPrerenderAhead(parsed?.prerenderAhead),
      margin: "margin" in parsed ? clampMargin(parsed.margin) : marginFromPageMargin(pageMargin),
      gutter: clampGutter(parsed?.gutter),
      pageWidth: parsed?.pageWidth === "window" ? "window" : "book",
      letterSpacing: clampLetterSpacing(parsed?.letterSpacing),
      showRuby: typeof parsed?.showRuby === "boolean" ? parsed.showRuby : defaultSettings.showRuby,
    };
  } catch {
    return defaultSettings;
  }
}

/** メディアクエリが合っているか。システムの設定が変われば追いかける */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

/** システムの設定が暗いか */
const DARK_QUERY = "(prefers-color-scheme: dark)";
/** システムが高いコントラストを求めているか (Windows のコントラストを高く、macOS の「コントラストを上げる」など) */
const MORE_CONTRAST_QUERY = "(prefers-contrast: more)";

/** 保存した設定。読めなければ既定のもの。設定のファイルを読み終えてから呼ぶ (../settingsFile.ts) */
export function loadStoredSettings(): ThemeSettings {
  return parseStoredSettings(savedSection(SECTION));
}

export function useTheme() {
  const [stored, setSettings] = useState<ThemeSettings>(loadStoredSettings);

  // 変えたらすぐ設定のファイルへ (短くまとめて。同じ値は書かない。../settingsFile.ts)
  useEffect(() => {
    saveSection(SECTION, stored);
  }, [stored]);

  // 残すのは選んだテーマ (システムの設定に従う、を含む)。画面と本のページには、実際に塗る
  // テーマに置き換えたものを渡す (どこでも resolveThemeColors がそのまま使える)
  const systemDark = useMediaQuery(DARK_QUERY);
  const moreContrast = useMediaQuery(MORE_CONTRAST_QUERY);
  const settings = useMemo(() => {
    const theme = effectiveTheme(stored.theme, systemDark);
    return theme === stored.theme ? stored : { ...stored, theme };
  }, [stored, systemDark]);

  // 用意したテーマは styles/base.css の [data-theme] の規則で見た目を決める。自作のテーマは、
  // 色から求めた同じカスタムプロパティを style に直接指定する。
  const activeCustomTheme = settings.customThemes.find((theme) => theme.id === settings.theme);
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-theme", activeCustomTheme ? "custom" : settings.theme);
    const palette = activeCustomTheme ? derivePalette(activeCustomTheme, { moreContrast }) : null;
    for (const name of PALETTE_VARIABLES) {
      if (palette) root.style.setProperty(name, palette[name]);
      else root.style.removeProperty(name);
    }
    // ネイティブの部品は color-scheme に従う。用意したテーマは styles/base.css で指定する
    root.style.colorScheme = activeCustomTheme
      ? isDarkBackground(activeCustomTheme.background)
        ? "dark"
        : "light"
      : "";
  }, [settings.theme, activeCustomTheme, moreContrast]);

  const setTheme = useCallback((theme: Theme) => {
    setSettings((prev) => ({ ...prev, theme: normalizeTheme(theme, prev.customThemes) }));
  }, []);

  /** 自作のテーマを作る (id が無いとき) か更新し、それに切り替える。 */
  const saveCustomTheme = useCallback((draft: CustomThemeDraft) => {
    const id = draft.id ?? newCustomThemeId();
    setSettings((prev) => {
      const [theme] = normalizeCustomThemes([{ ...draft, id }]);
      if (!theme) return prev;
      const exists = prev.customThemes.some((t) => t.id === id);
      if (!exists && prev.customThemes.length >= MAX_CUSTOM_THEMES) return prev;
      const customThemes = exists
        ? prev.customThemes.map((t) => (t.id === id ? theme : t))
        : [...prev.customThemes, theme];
      return { ...prev, customThemes, theme: id };
    });
  }, []);

  const deleteCustomTheme = useCallback((id: string) => {
    setSettings((prev) => ({
      ...prev,
      customThemes: prev.customThemes.filter((theme) => theme.id !== id),
      theme: prev.theme === id ? AUTO_THEME : prev.theme,
    }));
  }, []);

  const setFontSize = useCallback((fontSize: number) => {
    setSettings((prev) => ({ ...prev, fontSize: Math.max(FONT_SIZE_MIN, Math.min(FONT_SIZE_MAX, fontSize)) }));
  }, []);

  const setLineHeight = useCallback((lineHeight: number) => {
    setSettings((prev) => ({ ...prev, lineHeight: Math.max(LINE_HEIGHT_MIN, Math.min(LINE_HEIGHT_MAX, lineHeight)) }));
  }, []);

  const setFontFamily = useCallback((fontFamily: FontId) => {
    setSettings((prev) => ({ ...prev, fontFamily }));
  }, []);

  /** この端末にインストールされたフォントを選ぶ。または選択を外す。 */
  const setCustomFont = useCallback((name: string) => {
    const customFont = sanitizeFontName(name);
    setSettings((prev) => ({
      ...prev,
      customFont,
      fontFamily: customFont ? "custom" : prev.fontFamily === "custom" ? DEFAULT_FONT_FAMILY : prev.fontFamily,
    }));
  }, []);

  const setSpreadMode = useCallback((spreadMode: SpreadMode) => {
    setSettings((prev) => ({ ...prev, spreadMode }));
  }, []);

  const setPrerenderAhead = useCallback((prerenderAhead: number) => {
    setSettings((prev) => ({ ...prev, prerenderAhead: clampPrerenderAhead(prerenderAhead) }));
  }, []);

  const setMargin = useCallback((margin: number) => {
    setSettings((prev) => ({ ...prev, margin: clampMargin(margin) }));
  }, []);

  const setGutter = useCallback((gutter: number) => {
    setSettings((prev) => ({ ...prev, gutter: clampGutter(gutter) }));
  }, []);

  const setPageWidth = useCallback((pageWidth: PageWidth) => {
    setSettings((prev) => ({ ...prev, pageWidth }));
  }, []);

  const setLetterSpacing = useCallback((letterSpacing: number) => {
    setSettings((prev) => ({ ...prev, letterSpacing: clampLetterSpacing(letterSpacing) }));
  }, []);

  const setShowRuby = useCallback((showRuby: boolean) => {
    setSettings((prev) => ({ ...prev, showRuby }));
  }, []);

  /** 名前を付けて保存した表示の設定を、まとめて使う (値は表示の設定と同じ決まりで整える) */
  const applyDisplayValues = useCallback((values: DisplayValues) => {
    setSettings((prev) => ({ ...prev, ...displayValuesOf(parseStoredSettings({ ...values })) }));
  }, []);

  return {
    settings,
    applyDisplayValues,
    /** 選んだテーマ (システムの設定に従う、なら AUTO_THEME)。settings.theme は実際に塗るもの */
    themeChoice: stored.theme,
    setTheme,
    saveCustomTheme,
    deleteCustomTheme,
    setFontSize,
    setLineHeight,
    setFontFamily,
    setCustomFont,
    setSpreadMode,
    setPrerenderAhead,
    setMargin,
    setGutter,
    setPageWidth,
    setLetterSpacing,
    setShowRuby,
  };
}
