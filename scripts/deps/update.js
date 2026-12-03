#!/usr/bin/env node
// 依存を、手元で 1 回のコマンドで更新する。月に 1 度の更新の道具で、Dependabot の
// プルリクエストを取り込めない月や、まだ公開していなくて Dependabot が今の依存を見られない間に使う。
//
//   npm run deps:update                 semver の範囲内の更新 → THIRD_PARTY_LICENSES.txt → npm run check
//   npm run deps:update -- --no-check   最後の `npm run check` を飛ばす (先に確かめたいとき)
//
// やること:
// 1. `npm update --save` (package.json の範囲の中で最新にし、下限も上げる) と `cargo update`
//    (Cargo.lock のみ)。`--ignore-scripts` でパッケージのインストールスクリプトは動かさない
//    (このリポジトリで持つのは macOS 専用の fsevents だけ)
// 2. `npm run licenses` (THIRD_PARTY_LICENSES.txt の作り直し)
// 3. `npm run check`
// 4. 参考の表示 (失敗しても止まらず、確かめられなかったものは確かめられなかったと書く)
//    - メジャー更新などで範囲の外にある新しい版 (`npm outdated`、`cargo update --dry-run`)
//    - `npm audit`、`cargo deny check`
//    - 同梱の読書 UD (scripts/fonts/dokusho-ud.json) より新しいリリースが出ていないか
//
// メジャー更新と、読書 UD の更新は自動では行わない。進め方は CONTRIBUTING.md (依存の更新)。
// 新しい依存は使わず、Node の標準と、すでにある npm・cargo・cargo-deny だけで動く。
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MANIFEST = "src-tauri/Cargo.toml";
const FONTS_JSON = path.join(ROOT, "scripts/fonts/dokusho-ud.json");
const FONTS_API = "https://api.github.com/repos/hayatedayon/dokusho-ud-fonts/releases/latest";
const IS_WINDOWS = process.platform === "win32";

/** コマンドを動かし、出力はそのまま見せる。`capture` なら出力を返す。失敗しても投げず、状態を返す */
function run(command, args, { capture = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    // Windows の npm は npm.cmd で、shell を通さないと起動できない
    shell: IS_WINDOWS,
  });
  return {
    ok: result.status === 0,
    missing: result.error?.code === "ENOENT",
    out: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function step(title) {
  console.log(`\n==> ${title}`);
}

/** 必ず通らなければならない段。失敗したら、そこで終わる */
function must(title, command, args) {
  step(title);
  if (!run(command, args).ok) {
    console.error(`\n失敗: ${title}。ここで止めます (変更は残っています。\`git status\` と \`git diff\` で確かめてください)。`);
    process.exit(1);
  }
}

/** タグ ("v1.0.9") を数の並びにする。読めなければ null */
export function parseTag(tag) {
  const match = /^v?(\d+(?:\.\d+)*)$/.exec(String(tag).trim());
  return match ? match[1].split(".").map(Number) : null;
}

/** a が b より新しければ正、古ければ負、同じなら 0。どちらかが読めなければ null */
export function compareTags(a, b) {
  const x = parseTag(a);
  const y = parseTag(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** 同梱の読書 UD より新しいリリースが出ていないかを表示する。更新はしない */
async function checkFonts() {
  step("同梱フォント (読書 UD) の新しいリリース");
  const pinned = JSON.parse(readFileSync(FONTS_JSON, "utf8")).tag;
  let latest;
  try {
    const response = await fetch(FONTS_API, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "hayate-reader-deps-update" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    latest = (await response.json()).tag_name;
  } catch (error) {
    console.log(`確かめられませんでした (${error.cause?.code ?? error.message})。同梱は ${pinned} です。`);
    console.log(`ネットワークに繋がるときに、${FONTS_API.replace("api.github.com/repos", "github.com").replace("/releases/latest", "/releases")} を見てください。`);
    return;
  }
  const order = compareTags(latest, pinned);
  if (order === null) {
    console.log(`最新のタグ ${latest} と同梱の ${pinned} を比べられませんでした。手で確かめてください。`);
  } else if (order > 0) {
    console.log(`新しい版があります: 同梱 ${pinned} → 最新 ${latest}`);
    console.log(`更新するには: node scripts/fonts/dokusho-ud.js ${latest}  (ファイルと dokusho-ud.json を書き換えます。字形を確かめてからコミットする)`);
  } else if (order === 0) {
    console.log(`最新です (${pinned})。`);
  } else {
    console.log(`同梱の ${pinned} は、最新のリリース ${latest} より新しい版です (確かめてください)。`);
  }
}

/** Cargo.toml が直接頼るクレートの名前 */
function directCrates() {
  const result = run("cargo", ["metadata", "--manifest-path", MANIFEST, "--no-deps", "--format-version", "1"], { capture: true });
  if (!result.ok) return new Set();
  const metadata = JSON.parse(result.out.slice(result.out.indexOf("{")));
  return new Set(metadata.packages.flatMap((pkg) => pkg.dependencies.map((dep) => dep.name)));
}

function reportOutdated() {
  step("範囲の外にある新しい版 (自動では上げません)");
  console.log("-- npm (npm outdated。Latest が Wanted より新しいものがメジャー更新)");
  const npm = run("npm", ["outdated"], { capture: true });
  // npm outdated は、古いものがあると 1 で終わる
  console.log(npm.out.trim() === "" ? "なし" : npm.out.trim());

  console.log("\n-- Rust (cargo update の `available`。* は Cargo.toml が直接頼るもの。`requires Rust` は rust-version を上げると入る)");
  const cargo = run("cargo", ["update", "--manifest-path", MANIFEST, "--dry-run", "--verbose"], { capture: true });
  if (!cargo.ok) {
    console.log("確かめられませんでした:", cargo.out.trim().split("\n").at(-1));
    return;
  }
  const direct = directCrates();
  const lines = cargo.out
    .split("\n")
    .map((line) => /^\s*Unchanged (\S+) v(\S+) \(available: (.+)\)/.exec(line))
    .filter(Boolean)
    .map(([, name, version, available]) => `${direct.has(name) ? "*" : " "} ${name} ${version} (available: ${available})`);
  console.log(lines.length === 0 ? "なし" : lines.join("\n"));
  console.log("(Cargo.toml の範囲を超える新しい版は、これに出る。プレリリースは出ない: `cargo search tauri` などで見る)");
}

function reportSecurity() {
  step("脆弱性とライセンス");
  const audit = run("npm", ["audit"], { capture: true });
  console.log(`-- npm audit: ${audit.ok ? "指摘なし" : audit.out.trim().split("\n").slice(-6).join("\n")}`);
  const deny = run("cargo", ["deny", "--manifest-path", MANIFEST, "check"], { capture: true });
  if (deny.missing || /no such command|not found/i.test(deny.out)) {
    console.log("-- cargo deny: 入っていないので確かめられませんでした (`cargo install cargo-deny --locked`)");
    return null;
  }
  console.log(`-- cargo deny check: ${deny.ok ? "通りました" : `失敗\n${deny.out.trim()}`}`);
  return deny.ok;
}

async function main() {
  const skipCheck = process.argv.includes("--no-check");

  must("npm update (範囲の中で最新にする)", "npm", ["update", "--save", "--ignore-scripts"]);
  must("cargo update (Cargo.lock)", "cargo", ["update", "--manifest-path", MANIFEST]);
  must("THIRD_PARTY_LICENSES.txt を作り直す", "npm", ["run", "licenses"]);
  if (skipCheck) {
    step("npm run check は飛ばしました (--no-check)");
  } else {
    must("npm run check", "npm", ["run", "check"]);
  }

  step("変えたファイル");
  run("git", ["diff", "--stat", "--", "package.json", "package-lock.json", "src-tauri/Cargo.lock", "THIRD_PARTY_LICENSES.txt"]);

  reportOutdated();
  const denyOk = reportSecurity();
  await checkFonts();

  console.log("\n完了。差分を見て、1 つのコミットにしてください (CONTRIBUTING.md の「依存の更新」)。");
  console.log("上に出たメジャー更新と読書 UD の更新は、1 つずつ別のコミットで進めます。");
  if (denyOk === false) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
