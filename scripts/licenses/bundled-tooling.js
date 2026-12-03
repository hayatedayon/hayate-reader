// 画面のバンドルに自分のコードを足すビルドの道具。`devDependencies` にあっても、配るバンドルに道具の
// コードが入るので、THIRD_PARTY_LICENSES.txt (scripts/licenses/generate.js) にも、SBOM
// (scripts/sbom/build.js) にも載せる。2 つが食い違わないよう、一覧はここに 1 つだけ置く。
//
// - `part`: バンドルに入る部分 (SBOM の部品の説明)
// - `until`: 道具のライセンスの表示のうち、ここまでが道具自身のもの。道具が自分の中に同梱した
//   パッケージの表示はそれより後ろにあり、アプリには入らないので切り落とす
//
// 入っているかは、`npm run build` の出力 (dist/assets/*.js の先頭) で確かめられる。道具を替えたり、
// 設定 (`build.modulePreload.polyfill`) で入らなくなったりしたら、ここからも外す。
export const BUNDLED_TOOLING = [
  {
    name: "vite",
    part: "module preload polyfill (the first lines of the entry chunk)",
    until: /^#+ Licenses of bundled dependencies/m,
  },
];
