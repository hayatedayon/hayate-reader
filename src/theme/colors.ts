// 利用者が作るテーマの色の小道具。
//
// テーマの色は本のページに差し込む CSS の中に入るので、保存したものから色を
// 読み戻すところでは、どこでも厳密な #rrggbb の値だけを受け付ける。

export interface ThemeColors {
  background: string;
  text: string;
  link: string;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX_COLOR.test(value);
}

function toRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function toHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}

/** `from` を `to` の方へ混ぜる。重み 0 は `from` のまま、1 は `to`。 */
export function mixColors(from: string, to: string, weight: number): string {
  const a = toRgb(from);
  const b = toRgb(to);
  return toHex([0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * weight) as [number, number, number]);
}

/** WCAG の相対輝度。0 (黒) から 1 (白)。 */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 2 つの色の WCAG のコントラスト比。1 から 21。 */
export function contrastRatio(a: string, b: string): number {
  const [light, dark] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** 明るい文字と暗いネイティブの部品がこの背景に合うか。 */
export function isDarkBackground(hex: string): boolean {
  return relativeLuminance(hex) < 0.4;
}

/** 本文の文字の WCAG AA の基準に届かない */
export const MIN_READABLE_CONTRAST = 4.5;

/** 入力欄の枠・アイコンなど、UI の部品の WCAG AA (1.4.11) の基準 */
export const MIN_COMPONENT_CONTRAST = 3;

/**
 * 高コントラストの設定 (`prefers-contrast: more`) での基準。文字は WCAG AAA の 7:1、枠は文字の AA の
 * 4.5:1
 */
export const MORE_READABLE_CONTRAST = 7;
export const MORE_COMPONENT_CONTRAST = 4.5;

/** アプリの外枠の面。背景・パネルや入力欄の地 (5%)・ホバーなどの地 (11%) */
export function surfaces(background: string, text: string): [string, string, string] {
  return [background, mixColors(background, text, 0.05), mixColors(background, text, 0.11)];
}

/**
 * `from` を `to` へ少しずつ混ぜ、`against` のすべての色に対して `minimum` 以上になる最初の色を返す。
 * `from` がもう足りていればそのまま。最後まで足りなければ `to` に最も近づけた色。
 */
function nudge(from: string, to: string, minimum: number, against: readonly string[]): string {
  const enough = (color: string) => against.every((surface) => contrastRatio(color, surface) >= minimum);
  if (enough(from)) return from;
  for (let weight = 0.02; weight < 1; weight += 0.02) {
    const color = mixColors(from, to, weight);
    if (enough(color)) return color;
  }
  return to;
}

/** 黒か白のうち、`from` から寄せて足りる方 (背景が中間の明るさだと、暗い・明るいの見立てだけでは足りない) */
function nudgeToEnd(from: string, background: string, minimum: number, against: readonly string[]): string {
  const [first, second] = isDarkBackground(background) ? ["#ffffff", "#000000"] : ["#000000", "#ffffff"];
  const a = nudge(from, first, minimum, against);
  if (against.every((surface) => contrastRatio(a, surface) >= minimum)) return a;
  const b = nudge(from, second, minimum, against);
  return against.every((surface) => contrastRatio(b, surface) >= minimum) ? b : a;
}

/**
 * アクセントの色で書く文字 (ボタンの文字・選んだフォントの名前など) の色。アプリの面の上で読める
 * (4.5:1 以上) 色まで、アクセントを文字の側へ寄せる。足りていればアクセントのまま。
 * 塗り・枠・輪には寄せていない `--accent-color` を使う
 */
export function accentInk(accent: string, background: string, text: string, minimum = MIN_READABLE_CONTRAST): string {
  return nudgeToEnd(accent, background, minimum, surfaces(background, text));
}

/**
 * 入力欄・選択の枠の色。背景とパネルの地の両方に対して 3:1 以上になるまで、背景から文字の色へ
 * 混ぜる。`--border-color` は区切り線の薄い色のままにする (枠で部品を見つけてもらうものだけ使う)
 */
export function strongBorder(background: string, text: string, minimum = MIN_COMPONENT_CONTRAST): string {
  const [primary, secondary] = surfaces(background, text);
  const enough = (color: string) => contrastRatio(color, primary) >= minimum && contrastRatio(color, secondary) >= minimum;
  const extreme = isDarkBackground(background) ? "#ffffff" : "#000000";
  // 文字の色が背景に近いテーマ (文字そのものが読みにくい) では、文字の色まででは足りない。その先、
  // 黒か白まで混ぜる
  for (const end of [text, extreme]) {
    for (let weight = 0.3; weight <= 1; weight += 0.02) {
      const color = mixColors(background, end, weight);
      if (enough(color)) return color;
    }
  }
  return extreme;
}

/** エラーの文字の元の色 */
const DANGER_BASE = "#d93a2b";

/** エラー・失敗・削除の文字の色。アプリの面の上で読める (4.5:1 以上) まで赤を濃く (暗い背景では明るく) する */
export function dangerColor(background: string, text: string, minimum = MIN_READABLE_CONTRAST): string {
  return nudgeToEnd(DANGER_BASE, background, minimum, surfaces(background, text));
}

/**
 * ページで選んだ文字の背景。リンクの色をページの背景に、その上で文字が読める強さまで混ぜる。
 * webview の選択の色は、ページにフォーカスが無いと薄い灰色になり (ページ送りの領域が
 * クリックを受けるので常にそうなる)、暗いページではその灰色はほとんど消える。
 */
export function selectionColor({ background, text, link }: ThemeColors): string {
  for (const weight of [0.55, 0.5, 0.45, 0.4, 0.35, 0.3]) {
    const color = mixColors(background, link, weight);
    if (contrastRatio(text, color) >= MIN_READABLE_CONTRAST) return color;
  }
  // 文字に近いリンクの色。薄く混ぜて文字を読めるままにする
  return mixColors(background, link, 0.25);
}

/**
 * アクセントの地に置く文字の色。白が読める (4.5:1 以上) なら白、読めなければ暗い色。
 * 明るいリンクの色 (暗いテーマ) の上に白を置くと読めない
 */
export function accentText(accent: string): string {
  return contrastRatio("#ffffff", accent) >= MIN_READABLE_CONTRAST ? "#ffffff" : "#111111";
}

/** アプリの外枠が読む CSS のカスタムプロパティ (styles/base.css の :root を参照)。 */
export const PALETTE_VARIABLES = [
  "--bg-primary",
  "--bg-secondary",
  "--bg-tertiary",
  "--text-primary",
  "--text-secondary",
  "--border-color",
  "--accent-color",
  "--accent-hover",
  "--accent-text",
  "--accent-ink",
  "--border-strong",
  "--danger-color",
  "--shadow-color",
  "--overlay-color",
] as const;

export type Palette = Record<(typeof PALETTE_VARIABLES)[number], string>;

/**
 * 利用者が選ぶ 3 つの色から、ツールバーとパネルの色をすべて求める。自作のテーマも、
 * 用意したテーマと同じようにアプリの見た目を変える。
 */
export function derivePalette({ background, text, link }: ThemeColors, { moreContrast = false } = {}): Palette {
  const dark = isDarkBackground(background);
  const readable = moreContrast ? MORE_READABLE_CONTRAST : MIN_READABLE_CONTRAST;
  const component = moreContrast ? MORE_COMPONENT_CONTRAST : MIN_COMPONENT_CONTRAST;
  const border = strongBorder(background, text, component);
  return {
    "--bg-primary": background,
    "--bg-secondary": mixColors(background, text, 0.05),
    "--bg-tertiary": mixColors(background, text, 0.11),
    "--text-primary": text,
    // 控えめな文字も、アプリの面の上で読める濃さを下回らせない (足りなければ文字の色に近づける)
    "--text-secondary": nudge(mixColors(text, background, 0.35), text, readable, surfaces(background, text)),
    // 高コントラストの設定では、区切り線も部品の枠と同じ濃さにする
    "--border-color": moreContrast ? border : mixColors(background, text, 0.16),
    "--accent-color": link,
    "--accent-hover": mixColors(link, dark ? "#ffffff" : "#000000", 0.15),
    "--accent-text": accentText(link),
    "--accent-ink": accentInk(link, background, text, readable),
    "--border-strong": border,
    "--danger-color": dangerColor(background, text, readable),
    "--shadow-color": dark ? "rgba(0, 0, 0, 0.3)" : "rgba(0, 0, 0, 0.1)",
    "--overlay-color": dark ? "rgba(0, 0, 0, 0.7)" : "rgba(0, 0, 0, 0.5)",
  };
}
