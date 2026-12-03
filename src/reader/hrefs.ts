// 目次のリンクがどのスパインの項目を指すか。
//
// ナビゲーションの href はナビゲーション文書からの相対で、スパインの href は
// パッケージ文書からの相対。2 つは別のディレクトリにあることが多い ("../text/ch1.xhtml" と
// "text/ch1.xhtml")。片方だけがパーセントエンコードされていることもある。そこでパスは
// 後ろから比べるが、パスの区切りごとのまるごとでだけ比べる。"chap1.xhtml" が
// "subchap1.xhtml" を見つけてはならない。ただの endsWith ではそうなってしまう。

import type { SpineItem } from "../types/epub";

/** href のパス。フラグメントを除き、デコードし、`./` と `../` の段を除く。 */
function pathSegments(href: string): string[] {
  const path = href.split("#")[0];
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // ファイル名にはぐれた % がある。書かれたまま比べる
  }
  return decoded.split("/").filter((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** `longer` が `shorter` のすべての区切りで終わるか。 */
function endsWithSegments(longer: string[], shorter: string[]): boolean {
  if (shorter.length === 0 || shorter.length > longer.length) return false;
  const offset = longer.length - shorter.length;
  return shorter.every((segment, i) => longer[offset + i] === segment);
}

/**
 * `href` が指すスパインの項目の番号。無ければ -1。ぴったり合うものが勝つ。無ければ、後ろの
 * 区切りをいちばん多く共有する項目で、並んだら読む順で早い方。
 */
export function spineIndexOfHref(spine: SpineItem[], href: string): number {
  const target = pathSegments(href);
  if (target.length === 0) return -1;

  let best = -1;
  let bestShared = 0;
  spine.forEach((item, index) => {
    const own = pathSegments(item.href);
    if (own.length === 0) return;
    const matches = endsWithSegments(own, target) || endsWithSegments(target, own);
    if (!matches) return;
    const shared = Math.min(own.length, target.length);
    const exact = own.length === target.length;
    // ぴったり合うものは、どの部分的なものにも勝つ
    const score = exact ? Number.MAX_SAFE_INTEGER : shared;
    if (score > bestShared) {
      best = index;
      bestShared = score;
    }
  });
  return best;
}
