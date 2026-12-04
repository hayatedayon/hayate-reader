// 印と読書位置に記録する日時と、それらが共有するただ 1 つの決まり。
//
// 違う端末で持っていた記録は、どちらが後で変わったかで合わせる (src-tauri/src/sync.rs)。
// 時計はずれていくもので、時計が進んだ端末は変更に未来の日時を付ける。そうなると、そこが
// 書いたものをここで変えても、置き換えたものより古く見えて負けてしまう。そこで変更には、
// 変える対象の日時の直後より前の日時は付けない。時計が何と言おうと、その後に
// 起きたことなので。

/**
 * 許す先の時間 (ミリ秒)。今より 24 時間先までは、時計のずれとして受け入れる。それより先の日時は、
 * 同期の合わせ方 (src-tauri/src/clock.rs) が無いものとして扱う。`shared-format/vectors/constants.json`
 * の `limits.futureSeconds` と、Hayate Library の同じ決まりと同じ値 (`timestamps.test.ts` が確かめる)。
 */
export const FUTURE_LIMIT_MS = 24 * 60 * 60 * 1000;

/**
 * `now`。それが `previous` より前でなければ、`previous` の 1 ミリ秒後 (どちらも UTC の RFC
 * 3339)。ただし `previous` が「`now` + 24 時間」より後なら、先すぎる日時として無いものと扱い、
 * `now`。そうしないと、時計の大きく狂った端末の記録 (`9999-12-31T…` など) に、その後の
 * 変更がいつまでも負け続ける。
 */
export function stampAfter(now: string, previous: string | undefined): string {
  if (!previous || previous < now) return now;
  const time = Date.parse(previous);
  const nowTime = Date.parse(now);
  if (!Number.isFinite(time)) return now;
  if (Number.isFinite(nowTime) && time > nowTime + FUTURE_LIMIT_MS) return now;
  return new Date(time + 1).toISOString();
}
