/**
 * アプリに同梱したフォント (public/fonts/)。端末に無くても選べる。
 *
 * ファイルは Vite がそのまま dist/ に入れ、アプリのオリジンから配る (CSP の font-src 'self')。
 * 条文と著作権表示は同じフォルダの OFL.txt で、THIRD_PARTY_LICENSES.txt にも入る
 * (scripts/licenses/generate.js)。
 */

interface BundledFace {
  weight: number;
  file: string;
}

interface BundledFont {
  /** CSS のファミリー名。フォントの中のファミリー名と同じにする */
  family: string;
  /** public/ からのフォルダ */
  dir: string;
  faces: BundledFace[];
}

/**
 * 倫明朝 (SIL Open Font License 1.1、https://rinmincho.pages.dev/)。漢字は夜永オールド明朝、
 * 仮名はさらら明朝。縦書きの字形 (vert・vrt2) を持つ。Bold が無いと、見出しの太字を
 * webview が Regular から作ってにじむので、両方入れる
 */
export const RIN_MINCHO: BundledFont = {
  family: "RinMincho",
  dir: "fonts/RinMincho",
  faces: [
    { weight: 400, file: "RinMincho-Regular.ttf" },
    { weight: 700, file: "RinMincho-Bold.ttf" },
  ],
};

/**
 * 読書 UD明朝・読書 UDゴシック (SIL Open Font License 1.1、https://github.com/hayatedayon/dokusho-ud-fonts)。
 * モリサワの BIZ UD明朝・BIZ UDゴシックを元に、欧字だけを同じデザインのプロポーショナルな
 * BIZ UDP の字にした、本を読むためのフォント。和文の本の組み方 (JLReq のベタ組と、
 * プロポーショナルな欧字) になる。表示パネルの「読書 UD明朝」「読書 UDゴシック」は、どの端末でも
 * これで出す。ファイルはリリースのもの (scripts/fonts/dokusho-ud.js と dokusho-ud.json)
 */
export const DOKUSHO_UD_MINCHO: BundledFont = {
  family: "Dokusho UD Mincho",
  dir: "fonts/DokushoUD",
  faces: [
    { weight: 400, file: "DokushoUDMincho-Regular.woff2" },
    { weight: 700, file: "DokushoUDMincho-Bold.woff2" },
  ],
};

export const DOKUSHO_UD_GOTHIC: BundledFont = {
  family: "Dokusho UD Gothic",
  dir: "fonts/DokushoUD",
  faces: [
    { weight: 400, file: "DokushoUDGothic-Regular.woff2" },
    { weight: 700, file: "DokushoUDGothic-Bold.woff2" },
  ],
};

export const BUNDLED_FONTS: BundledFont[] = [RIN_MINCHO, DOKUSHO_UD_MINCHO, DOKUSHO_UD_GOTHIC];

/**
 * アプリのファイルの置き場所 (末尾は /)。章は blob: の文書に流し込むので、相対の URL は
 * そこからはたどれない。アプリの文書から絶対の URL にして渡す
 */
export function appBaseUrl(): string {
  return new URL(import.meta.env.BASE_URL, window.location.href).href;
}

/** 読み終えた同梱のフォントの blob: URL。鍵はアプリのファイルの URL */
const blobUrls = new Map<string, string>();
/** 読んでいる途中のもの。同じファイルを 2 度読まない */
const pending = new Map<string, Promise<void>>();

/**
 * 同梱したフォントを 1 度だけ読み、blob: URL にしておく (bundledFontFaces が使う)。
 *
 * 章は文書ごとに @font-face のフォントを読み直す。アプリのファイル (本番は tauri://) には
 * HTTP のキャッシュが効かないので、読書 UD明朝 (6 MB) で文書ごとに 150 ms ほどかかり、章の
 * ビューとページを数える文書を作るたびに払っていた。blob: なら 20 ms ほど。読めなかったときは
 * アプリの URL のままにする (遅いだけで、表示は同じ)。
 */
export function preloadBundledFonts(families: readonly BundledFont[], base: string = appBaseUrl()): Promise<void> {
  const loads = families.flatMap(({ dir, faces }) =>
    faces.map(({ file }) => {
      const url = new URL(`${dir}/${file}`, base).href;
      if (blobUrls.has(url)) return Promise.resolve();
      let load = pending.get(url);
      if (!load) {
        load = fetch(url)
          .then((response) => {
            if (!response.ok) throw new Error(`${response.status} ${url}`);
            return response.blob();
          })
          .then((data) => {
            blobUrls.set(url, URL.createObjectURL(new Blob([data], { type: "font/ttf" })));
          })
          .catch(() => {
            // アプリの URL のまま読む
          })
          .finally(() => pending.delete(url));
        pending.set(url, load);
      }
      return load;
    })
  );
  return Promise.all(loads).then(() => undefined);
}

/** CSS のフォントの並びに名前が出てくる、同梱したフォント */
export function bundledFontsIn(stack: string): BundledFont[] {
  return BUNDLED_FONTS.filter(({ family }) => stack.includes(`"${family}"`));
}

/**
 * 同梱したフォントの @font-face。`base` はアプリのファイルの置き場所 (appBaseUrl)。読み終えた
 * フォント (preloadBundledFonts) は blob: URL で指す。どれも使うまで読み込まれないので、選んで
 * いないものも入れておいてよい。font-display: block は、代わりのフォントでページを数えてから
 * 組み替わると、ページの区切りがずれるため
 */
export function bundledFontFaces(base: string): string {
  return BUNDLED_FONTS.flatMap(({ family, dir, faces }) =>
    faces.map(({ weight, file }) => {
      const url = new URL(`${dir}/${file}`, base).href;
      return `@font-face {
  font-family: "${family}";
  src: url("${blobUrls.get(url) ?? url}") format("${file.endsWith(".woff2") ? "woff2" : "truetype"}");
  font-weight: ${weight};
  font-style: normal;
  font-display: block;
}`;
    })
  ).join("\n");
}
