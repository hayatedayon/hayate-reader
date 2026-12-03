// 利用者が逆の向きにした本ごとの、選んだ書字方向と、コミックの見開きのずれ。
//
// 選択は利用者ではなく本 1 冊のもの。細いウィンドウで日本語の小説を横書きで読んでも、次の
// 英語の本については何も言わない。本は指紋 (移動したり名前を変えたりしたファイルにもついて
// いく) で、無ければパスで見分ける。
//
// 覚えるのは本自身のレイアウトと違う選択だけで、冊数の上限は置かない (数万冊でも古い本から
// 消えない)。持つのは Rust 側 (src-tauri/src/settings.rs) で、読み書きは ../bookSettings.ts。
// 一覧はリーダーのもので、Hayate Library とは共有しない。

/** 一覧での本の見分け方 */
export const choiceKey = (fingerprint: string, path: string): string =>
  fingerprint ? fingerprint : `path:${path}`;
