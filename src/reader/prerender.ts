// 画面のビューの先に、どのビューを用意するか。
//
// 利用者は、先に用意しておくページ送りの回数を求める (設定の「先読みページ数」)。
// 固定レイアウトのビューは 1 回のページ送りだが、リフローのビューは章全体を組んだもので
// (見開きなら 2 回)、小説の章は何十回ものページ送りになる。どのビューも 1 回と数えると、
// その数の章を先に組むことになる。ほとんどはたどり着くずっと前で、どれも文書全体をメモリに
// 持つ。そこでビューは、読み通すのにかかるページ送りの回数で数える。次の章はいつも用意し
// (この章の最後のページからそこへめくる)、その後の章は、求める回数がまだまかなえていないと
// きだけ用意する。1 ページの章が続いても (扉、挿絵)、これまでと同じ数のビューを用意する。

/** 1 つのビューとして出すスパインの項目の範囲。 */
export interface ViewRange {
  start: number;
  count: number;
  fixed: boolean;
}

/**
 * ビューを読み通すのにかかるページ送りの回数。固定レイアウトのビューは 1 回、章は
 * 測ったページの半分 (見開きは 2 枚ずつめくる。少なく数えても多く用意するだけ)。
 * まだ測っていない章は 1 回と数える。
 */
export const turnsThrough = (range: ViewRange, pageCount: number | undefined): number =>
  range.fixed || pageCount === undefined ? 1 : Math.max(1, Math.ceil(pageCount / 2));

/**
 * `from` のビューの後ろに `travel` の向きへ用意するビュー。近いものから、`turnsAhead` 回の
 * ページ送りをまかなうか、本が終わるまで。`rangeAt` はスパインの項目がどのビューに
 * 属するかを、`turns` はビューを読み通すのに何回のページ送りがかかるかを答える。
 */
export const rangesAhead = (
  from: { start: number; count: number },
  total: number,
  travel: 1 | -1,
  turnsAhead: number,
  rangeAt: (index: number) => ViewRange,
  turns: (range: ViewRange) => number
): ViewRange[] => {
  const out: ViewRange[] = [];
  let current = from;
  let covered = 0;
  while (covered < turnsAhead) {
    const index = travel > 0 ? current.start + current.count : current.start - 1;
    if (index < 0 || index >= total) break;
    const range = rangeAt(index);
    out.push(range);
    covered += Math.max(1, turns(range));
    current = range;
  }
  return out;
};
