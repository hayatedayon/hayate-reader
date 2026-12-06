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

interface SpineIndex {
  /** 全区切りを "\0" でつないだ完全一致の索引 (最初の項目を優先) */
  exact: Map<string, number>;
  /** 各スパイン項目の分解済みパス区切り */
  segments: string[][];
}

/** スパインの配列ごとに解析済みのパス区切りと完全一致索引を覚える (配列が捨てられれば解放される) */
const spineIndexCache = new WeakMap<SpineItem[], SpineIndex>();

function indexOfSpine(spine: SpineItem[]): SpineIndex {
  const cached = spineIndexCache.get(spine);
  if (cached) return cached;
  const exact = new Map<string, number>();
  const segments: string[][] = new Array<string[]>(spine.length);
  for (let i = 0; i < spine.length; i++) {
    const own = pathSegments(spine[i].href);
    segments[i] = own;
    if (own.length > 0) {
      const key = own.join("\0");
      if (!exact.has(key)) exact.set(key, i);
    }
  }
  const built: SpineIndex = { exact, segments };
  spineIndexCache.set(spine, built);
  return built;
}

/**
 * `href` が指すスパインの項目の番号。無ければ -1。ぴったり合うものが勝つ。無ければ、後ろの
 * 区切りをいちばん多く共有する項目で、並んだら読む順で早い方。
 */
export function spineIndexOfHref(spine: SpineItem[], href: string): number {
  const target = pathSegments(href);
  if (target.length === 0) return -1;

  const { exact, segments } = indexOfSpine(spine);
  const exactHit = exact.get(target.join("\0"));
  if (exactHit !== undefined && segments[exactHit].length === target.length && endsWithSegments(segments[exactHit], target)) {
    return exactHit;
  }

  let best = -1;
  let bestShared = 0;
  for (let index = 0; index < segments.length; index++) {
    const own = segments[index];
    if (own.length === 0) continue;
    const matches = endsWithSegments(own, target) || endsWithSegments(target, own);
    if (!matches) continue;
    const shared = Math.min(own.length, target.length);
    const exactMatch = own.length === target.length;
    // ぴったり合うものは、どの部分的なものにも勝つ
    const score = exactMatch ? Number.MAX_SAFE_INTEGER : shared;
    if (score > bestShared) {
      best = index;
      bestShared = score;
    }
  }
  return best;
}
