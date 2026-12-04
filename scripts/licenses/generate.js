#!/usr/bin/env node
// THIRD_PARTY_LICENSES.txt を作る。インストーラに入るサードパーティのコードの著作権表示と
// ライセンス条文をまとめる。MIT・BSD・Apache のライセンスは、バイナリで配るときにもこれらを
// 添えることを求める。
//
//   npm run licenses                 ファイルを作り直す
//   npm run licenses -- --check      ファイルが依存と合っていなければ失敗する (CI)
//
// 載せるもの:
// - リリースでビルドするどれかの OS で実行ファイルに入る Rust のクレート。src-tauri の
//   通常の依存を、TARGETS の各ターゲットについて `cargo metadata` から集め、実際にビルドする
//   もの (`cargo tree --edges normal --target`) だけに絞る。
//   ビルドスクリプトの依存と dev-dependencies はバイナリに入らないので載せない
// - 画面に入る npm のパッケージ。package.json の `dependencies` と、その依存のすべて。
//   Vite がバンドルに足す自分の数行 (BUNDLED_TOOLING) も
// - クレートやインストーラに入っているが、クレート自身のライセンスではまかなえないコード
//   (COMPONENTS)
//
// ライセンスのファイルはパッケージそのもの (Cargo のレジストリと node_modules) から読むので、
// 結果は Cargo.lock と package-lock.json だけで決まる。版は載せないので、ふだんの更新で
// ファイルが変わるのは、パッケージが増えた・減った・ライセンスを変えたときだけ。
//
// Linux の AppImage に入るシステムのライブラリは、リリースのワークフローが別に書き出す
// (scripts/licenses/appimage.sh)。
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLED_TOOLING } from "./bundled-tooling.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const VENDORED = path.join(ROOT, "scripts/licenses/vendored");
const OUTPUT = path.join(ROOT, "THIRD_PARTY_LICENSES.txt");
const APP_NAME = "Hayate Reader";

/** release.yml がビルドするターゲット。その matrix と揃える */
const TARGETS = [
  "x86_64-unknown-linux-gnu",
  "x86_64-pc-windows-msvc",
  "i686-pc-windows-msvc",
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
];

/** パッケージの一番上の LICENSE・LICENSE-MIT・COPYING・NOTICE・UNLICENSE など */
const LICENSE_FILE = /^(licen[cs]es?|copying|copyright|notice|unlicense)([-_.].*)?$/i;

// ライセンスのファイルを含めずに公開されているクレート。vendored/ の条文は、それぞれの
// クレートのリポジトリ (コメントに記す) から取ってきたもの
const VENDORED_CRATE_LICENSES = [
  // github.com/dropbox/rust-alloc-no-stdlib (LICENSE。alloc-no-stdlib には含まれている)
  { crates: ["alloc-stdlib"], file: "alloc-no-stdlib-BSD-3-Clause.txt" },
  // github.com/akhilles/crc-catalog (LICENSES/MIT.txt)
  { crates: ["crc-catalog"], file: "crc-catalog-MIT.txt" },
  // github.com/knurling-rs/defmt (LICENSE-MIT)
  { crates: ["defmt-parser"], file: "defmt-MIT.txt" },
  // github.com/OpenByteDev/dlopen2 (LICENSE)
  { crates: ["dlopen2", "dlopen2_derive"], file: "dlopen2-MIT.txt" },
  // github.com/tauri-apps/libappindicator-rs (LICENSE-MIT)
  { crates: ["libappindicator-sys"], file: "libappindicator-rs-MIT.txt" },
  // github.com/madsmtm/objc2 (LICENSE-MIT.txt)。objc2・block2・objc2-encode・
  // objc2-foundation は MIT、ほかのクレートは MIT を含む複数から選べる
  { crates: ["block2", "dispatch2", "objc2", /^objc2-/], file: "objc2-MIT.txt" },
  // Mozilla Public License 2.0 の条文そのもの (mozilla.org/MPL/2.0/index.txt)
  { crates: ["selectors"], file: "MPL-2.0.txt" },
  // github.com/open-i18n/rust-unic (COPYRIGHT.md と LICENSE-MIT)
  { crates: [/^unic-/], file: "unic-MIT.txt" },
  // github.com/wravery/webview2-rs (LICENSE)
  { crates: ["webview2-com", "webview2-com-macros", "webview2-com-sys"], file: "webview2-rs-MIT.txt" },
];

// クレートやインストーラと一緒に入る、別のライセンスのコードとフォント。`files` はクレートの
// 中から読む (同梱した版がディレクトリの名前に入るので、`*` がパスの 1 段に合う)。
// `vendored` は vendored/ から、`repo` はこのリポジトリから読む。`crate` の無いものは常に入る
const COMPONENTS = [
  {
    // 画面に同梱するフォント (src/theme/bundledFonts.ts)。それぞれの OFL.txt に著作権表示と条文がある
    name: "RinMincho (倫明朝), the font bundled with the app (public/fonts/RinMincho/)",
    url: "https://rinmincho.pages.dev/",
    repo: ["public/fonts/RinMincho/OFL.txt"],
  },
  {
    name: "Dokusho UD Mincho and Dokusho UD Gothic (読書 UD明朝・読書 UDゴシック), the fonts bundled with the app (public/fonts/DokushoUD/)",
    url: "https://github.com/hayatedayon/dokusho-ud-fonts",
    repo: ["public/fonts/DokushoUD/OFL.txt"],
  },
  {
    crate: "bzip2-sys",
    name: "bzip2 (libbzip2), built from source into the executable",
    url: "https://sourceware.org/bzip2/",
    files: ["bzip2-*/LICENSE"],
  },
  {
    crate: "lzma-sys",
    name: "XZ Utils (liblzma), built from source into the executable",
    url: "https://tukaani.org/xz/",
    files: ["xz-*/COPYING"],
  },
  {
    crate: "libsqlite3-sys",
    feature: "bundled",
    name: "SQLite, built from source into the executable",
    url: "https://sqlite.org/",
    vendored: "sqlite.txt",
  },
  {
    crate: "webview2-com-sys",
    name: "Microsoft Edge WebView2 SDK (WebView2LoaderStatic.lib, linked into the Windows executable)",
    url: "https://www.nuget.org/packages/Microsoft.Web.WebView2",
    vendored: "webview2-sdk.txt",
  },
  {
    // Tauri の Linux パッケージに入る、asset プロトコル用の GStreamer プラグイン。
    crate: "tauri",
    name: "gst-plugin-tauri 0.0.2 (Tauri GStreamer plugin bundled with the Linux installers)",
    url: "https://github.com/tauri-apps/tauri-gstreamer-plugin/tree/gst-plugin-tauri-v0.0.2",
    vendored: "tauri-gstreamer-plugin-MIT.txt",
  },
  {
    // Tauri の NSIS で作る Windows のインストーラが、このプラグインを使う
    crate: "tauri",
    name: "nsis-tauri-utils (the plugin inside the Windows .exe installer)",
    url: "https://github.com/tauri-apps/nsis-tauri-utils",
    vendored: "nsis-tauri-utils-MIT.txt",
  },
];

const RULE = "=".repeat(80);
const THIN_RULE = "-".repeat(80);

function main() {
  const check = process.argv.includes("--check");
  const text = render({
    crates: collectCrates(),
    npmPackages: collectNpmPackages(),
  });
  if (!check) {
    writeFileSync(OUTPUT, text);
    console.log(`Wrote ${path.relative(ROOT, OUTPUT)}`);
    return;
  }
  const current = existsSync(OUTPUT) ? readFileSync(OUTPUT, "utf8") : "";
  if (current !== text) {
    console.error(
      `${path.relative(ROOT, OUTPUT)} does not match the dependencies. ` +
        "Run `npm run licenses` and commit the result.",
    );
    process.exit(1);
  }
  console.log(`${path.relative(ROOT, OUTPUT)} is up to date`);
}

// ---------------------------------------------------------------- Rust のクレート

/** `target` 向けに実際にビルドする通常の依存 ("名前 版" の集まり) */
function builtPackages(manifest, target) {
  const tree = execFileSync(
    "cargo",
    ["tree", "--locked", "--edges", "normal", "--target", target, "--prefix", "none", "--format", "{p}", "--manifest-path", manifest],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] },
  );
  const built = new Set();
  for (const line of tree.split("\n")) {
    const match = /^(\S+) v(\S+)/.exec(line);
    if (match) built.add(`${match[1]} ${match[2]}`);
  }
  return built;
}

/** どれかのターゲットで実行ファイルに入るクレートと、それぞれで有効な feature */
function collectCrates() {
  const manifest = path.join(ROOT, "src-tauri/Cargo.toml");
  const packages = new Map();
  const features = new Map();
  for (const target of TARGETS) {
    const metadata = JSON.parse(
      execFileSync(
        "cargo",
        ["metadata", "--format-version", "1", "--locked", "--filter-platform", target, "--manifest-path", manifest],
        { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] },
      ),
    );
    const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
    const pending = [metadata.resolve.root];
    const seen = new Set();
    while (pending.length > 0) {
      const id = pending.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      const node = nodes.get(id);
      features.set(id, new Set([...(features.get(id) ?? []), ...node.features]));
      for (const dep of node.deps) {
        // kind が null なら通常の依存。"build" と "dev" はバイナリに入らない
        if (dep.dep_kinds.some((kind) => kind.kind === null)) pending.push(dep.pkg);
      }
    }
    // cargo metadata は、ほかの OS 向けの依存の宣言や、無効な feature のための宣言で有効になった
    // 任意の依存まで、このターゲットの依存として並べることがある (bs58・chrono・jiff など 18 件が、
    // どのターゲットでもビルドされないのに載っていた)。実際にビルドするものは cargo tree で確かめる
    const built = builtPackages(manifest, target);
    for (const pkg of metadata.packages) {
      // アプリ自身は source を持たない。サードパーティではない
      if (seen.has(pkg.id) && pkg.source !== null && built.has(`${pkg.name} ${pkg.version}`)) packages.set(pkg.id, pkg);
    }
  }
  return [...packages.values()].map((pkg) => ({ ...pkg, activeFeatures: features.get(pkg.id) }));
}

function vendoredCrateLicense(name) {
  const entry = VENDORED_CRATE_LICENSES.find(({ crates }) =>
    crates.some((pattern) => (typeof pattern === "string" ? pattern === name : pattern.test(name))),
  );
  return entry && readText(path.join(VENDORED, entry.file));
}

// ------------------------------------------------------------- npm のパッケージ

/** 画面のバンドルに入るパッケージ。`dependencies` をたどったものと BUNDLED_TOOLING */
function collectNpmPackages() {
  const root = readJson(path.join(ROOT, "package.json"));
  const packages = new Map();
  const pending = Object.keys(root.dependencies ?? {}).map((name) => ({ name, from: ROOT }));
  while (pending.length > 0) {
    const { name, from, optional } = pending.pop();
    const dir = resolveNpmPackage(name, from);
    if (!dir) {
      if (optional) continue;
      throw new Error(`${name} is not installed; run \`npm ci\` first`);
    }
    if (packages.has(dir)) continue;
    const manifest = readJson(path.join(dir, "package.json"));
    packages.set(dir, { dir, manifest });
    for (const dep of Object.keys(manifest.dependencies ?? {})) pending.push({ name: dep, from: dir });
    for (const dep of Object.keys(manifest.optionalDependencies ?? {})) {
      pending.push({ name: dep, from: dir, optional: true });
    }
  }
  const devDependencies = { ...root.devDependencies };
  for (const tool of BUNDLED_TOOLING) {
    if (!(tool.name in devDependencies)) continue;
    const dir = resolveNpmPackage(tool.name, ROOT);
    if (!dir) throw new Error(`${tool.name} is not installed; run \`npm ci\` first`);
    packages.set(dir, { dir, manifest: readJson(path.join(dir, "package.json")), until: tool.until });
  }
  return [...packages.values()];
}

/**
 * Node と同じ探し方。パッケージのディレクトリの node_modules/<name>、次に ROOT までの親を
 * 順に
 */
function resolveNpmPackage(name, from) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json"))) return candidate;
    if (dir === ROOT || dir === path.dirname(dir)) return null;
  }
}

// ------------------------------------------------------------------ 条文

/** パッケージのディレクトリの一番上にあるライセンスのファイルの中身 */
function licenseFiles(dir) {
  const found = [];
  for (const entry of readdirSync(dir).sort()) {
    if (!LICENSE_FILE.test(entry)) continue;
    const file = path.join(dir, entry);
    if (statSync(file).isFile()) {
      found.push(readText(file));
    } else {
      // REUSE の形の LICENSES/ ディレクトリ
      for (const inner of readdirSync(file).sort()) {
        if (statSync(path.join(file, inner)).isFile()) found.push(readText(path.join(file, inner)));
      }
    }
  }
  return found.filter((text) => text.length > 0);
}

/** クレートの中で、パターン (`*` はパスの 1 段) に合うファイル */
function globInCrate(dir, pattern) {
  let matches = [dir];
  for (const segment of pattern.split("/")) {
    const regex = new RegExp(`^${segment.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`);
    matches = matches.flatMap((base) =>
      existsSync(base) && statSync(base).isDirectory()
        ? readdirSync(base)
            .filter((entry) => regex.test(entry))
            .sort()
            .map((entry) => path.join(base, entry))
        : [],
    );
  }
  return matches;
}

/** ライセンスのファイルの中身。改行を揃え、行末の空白と共通の字下げを除く */
function readText(file) {
  const lines = readFileSync(file, "utf8")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""));
  while (lines.length > 0 && lines[0] === "") lines.shift();
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  const indents = lines.filter((line) => line !== "").map((line) => line.match(/^ */)[0].length);
  const indent = indents.length > 0 ? Math.min(...indents) : 0;
  return lines.map((line) => line.slice(indent)).join("\n");
}

/** 空白だけが違う条文は同じ表示として扱う */
function textKey(text) {
  return text.replace(/\s+/g, " ").trim();
}

// ----------------------------------------------------------------- 書き出し

function render({ crates, npmPackages }) {
  const missing = [];

  const crateGroups = new Groups();
  for (const pkg of crates) {
    const dir = path.dirname(pkg.manifest_path);
    let texts = licenseFiles(dir);
    if (texts.length === 0 && pkg.license_file) texts = [readText(path.join(dir, pkg.license_file))];
    if (texts.length === 0) {
      const vendored = vendoredCrateLicense(pkg.name);
      if (vendored) texts = [vendored];
    }
    if (texts.length === 0) {
      missing.push(
        `crate ${pkg.name} ${pkg.version} (${pkg.license ?? "no license field"}, ${pkg.repository ?? "no repository"})`,
      );
      continue;
    }
    const line = describe(pkg.name, pkg.license, `https://crates.io/crates/${pkg.name}`);
    for (const text of texts) crateGroups.add(text, line);
  }

  const npmGroups = new Groups();
  for (const { dir, manifest, until } of npmPackages) {
    let texts = licenseFiles(dir);
    if (until) texts = texts.map((text) => text.split(until)[0].trimEnd());
    if (texts.length === 0) {
      missing.push(`npm package ${manifest.name} ${manifest.version} (${manifest.license ?? "no license field"})`);
      continue;
    }
    const line = describe(manifest.name, manifest.license, `https://www.npmjs.com/package/${manifest.name}`);
    for (const text of texts) npmGroups.add(text, line);
  }

  const components = [];
  for (const component of COMPONENTS) {
    if (component.repo) {
      const files = component.repo.map((file) => path.join(ROOT, file));
      const absent = files.filter((file) => !existsSync(file));
      if (absent.length > 0) {
        missing.push(`${component.name}: no ${absent.map((file) => path.relative(ROOT, file)).join(", ")}`);
        continue;
      }
      components.push({ ...component, texts: files.map(readText) });
      continue;
    }
    const pkg = crates.find(
      ({ name, activeFeatures }) =>
        name === component.crate && (!component.feature || activeFeatures.has(component.feature)),
    );
    if (!pkg) continue;
    const files = component.vendored
      ? [path.join(VENDORED, component.vendored)]
      : component.files.flatMap((pattern) => globInCrate(path.dirname(pkg.manifest_path), pattern));
    if (files.length === 0) {
      missing.push(`${component.name}: no ${component.files.join(", ")} in crate ${pkg.name} ${pkg.version}`);
      continue;
    }
    components.push({ ...component, texts: files.map(readText) });
  }

  if (missing.length > 0) {
    throw new Error(
      "No license text found for:\n" +
        missing.map((item) => `  - ${item}`).join("\n") +
        "\nAdd the text from the package repository to scripts/licenses/vendored/ and list it in generate.js.",
    );
  }

  const sections = [
    { title: "Rust crates compiled into the executable", body: crateGroups.render() },
    npmGroups.size > 0 && { title: "JavaScript packages bundled into the user interface", body: npmGroups.render() },
    components.length > 0 && {
      title: "Other components",
      body: components
        .map(({ name, url, texts }) =>
          [THIN_RULE, `${name}`, `  ${url}`, THIN_RULE, "", ...texts.map((text) => `${text}\n`)].join("\n"),
        )
        .join("\n"),
    },
  ].filter(Boolean);

  return [
    header(sections.map(({ title }) => title)),
    ...sections.map(({ title }, index) => [RULE, `${index + 1}. ${title}`, RULE, "", sections[index].body].join("\n")),
  ].join("\n");
}

function header(titles) {
  return [
    `${APP_NAME} - Third-party software notices`,
    `${APP_NAME} - サードパーティのソフトウェアの表示`,
    "",
    `${APP_NAME} is distributed under the MIT License (LICENSE.txt, or LICENSE in`,
    "the source code). It includes the software listed below, which is distributed",
    "under its own license. The copyright notices and license texts of each",
    "follow, together with where its source code can be obtained.",
    "",
    `${APP_NAME} は MIT ライセンス (LICENSE.txt。ソースコードでは LICENSE) で配布して`,
    "います。アプリには以下のソフトウェアが含まれており、それぞれのライセンスに従って",
    "配布しています。",
    "各ソフトウェアの著作権表示とライセンス条文、ソースコードの入手先を以下に記します。",
    "",
    "The Linux AppImage also contains system libraries; their notices are in",
    "BUNDLED_LIBRARIES.txt inside the AppImage and next to it on the release page.",
    "Linux の AppImage には、システムのライブラリも含まれています。その表示は",
    "AppImage の中と、リリースのページにある BUNDLED_LIBRARIES.txt に記しています。",
    "",
    "This file is generated by `npm run licenses` (scripts/licenses/generate.js).",
    "",
    "Contents",
    ...titles.map((title, index) => `  ${index + 1}. ${title}`),
    "",
  ].join("\n");
}

/** 条文の上に並べる「名前 (ライセンス)  URL」の行 */
function describe(name, license, url) {
  return `  ${name} (${license ?? "see the license text"})  ${url}`;
}

/** 条文と、それが当てはまるパッケージの組 */
class Groups {
  #groups = new Map();

  get size() {
    return this.#groups.size;
  }

  add(text, line) {
    const key = textKey(text);
    if (!this.#groups.has(key)) this.#groups.set(key, { text, lines: new Set() });
    this.#groups.get(key).lines.add(line);
  }

  render() {
    return [...this.#groups.values()]
      .map(({ text, lines }) => ({ text, lines: [...lines].sort() }))
      .sort((a, b) => compare(a.lines.join("\n"), b.lines.join("\n")) || compare(a.text, b.text))
      .map(({ text, lines }) => [THIN_RULE, "Applies to:", ...lines, THIN_RULE, "", text, ""].join("\n"))
      .join("\n");
  }
}

/** 実行する環境のロケールに左右されない比較 */
function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

main();
