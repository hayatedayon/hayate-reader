#!/usr/bin/env node
// リリースの各プラットフォームの SBOM (部品表。CycloneDX 1.6 の JSON) を作る。
//
//   npm run sbom                                  すべてのプラットフォームを sbom/ に作る
//   npm run sbom -- --platform linux-x64          1 つだけ (release.yml の build ジョブはこれ)
//   npm run sbom -- --out /出力先                  出力先を変える (既定は sbom/。Git には入れない)
//
// 言語ごとに作って、cyclonedx-cli の merge で 1 つにまとめる:
//   1. Rust: cargo-cyclonedx (src-tauri/Cargo.toml、そのプラットフォームの target)。cargo に依存の
//      解決を聞くので、配る実行ファイルに入る依存 (通常の依存。ビルドスクリプトの依存と
//      dev-dependencies は入れない) だけが、そのプラットフォームの分だけ入り、ライセンスがつく
//   2. 画面: npm sbom --sbom-format cyclonedx --omit dev。リポジトリの中で動かすと、dev の依存からも
//      要求されるパッケージ (preact) まで落とす (npm の `:not(.dev)` が、dev の辺を 1 本でも
//      持つノードを dev と数えるため) ので、dev の無い木 (npm ci --omit=dev) の中で動かし、
//      package-lock.json の dev でない一覧と突き合わせる
//   3. 同梱のフォント (scripts/sbom/fonts.js): Cargo にも npm にも載らない
// 主の部品はアプリ (名前・版・ライセンス)。Rust と npm の「ルートの部品」は 1 つのアプリに置き換える。
//
// 作ったものは、cyclonedx validate にかけ、独立に求めた依存の集合と突き合わせ、開発用の依存・
// ほかの OS だけの依存が入っていないことを確かめる。THIRD_PARTY_LICENSES.txt との食い違いは
// 知らせるだけ (止めない)。名前は <アプリ>-<版>-<platform>.cdx.json (release.yml の matrix の name)。
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { requireTool, ROOT, toolEnv } from "../tools/tools.js";
import { BUNDLED_TOOLING } from "../licenses/bundled-tooling.js";
import { bundledFontComponents } from "./fonts.js";

const PACKAGE = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
const APP_NAME = PACKAGE.name;
const VERSION = PACKAGE.version;
const MANIFEST = "src-tauri/Cargo.toml";
const SPEC_VERSION = "1.6";

/** release.yml の build ジョブの matrix と揃える (下で突き合わせる) */
const PLATFORMS = [
  { name: "linux-x64", target: "x86_64-unknown-linux-gnu", os: "linux" },
  { name: "windows-x64", target: "x86_64-pc-windows-msvc", os: "windows" },
  { name: "windows-x86", target: "i686-pc-windows-msvc", os: "windows" },
  { name: "macos-arm64", target: "aarch64-apple-darwin", os: "macos" },
  { name: "macos-x64", target: "x86_64-apple-darwin", os: "macos" },
];

/** ほかの OS だけのクレート。その OS の SBOM に入っていたら、解決が間違っている */
const OS_ONLY_CRATES = {
  windows: /^(windows([-_].*)?|winapi.*|webview2-com.*|winreg|embed-resource)$/,
  linux: /^(gtk.*|gdk.*|gdkx11.*|gdkwayland.*|webkit2gtk.*|javascriptcore-rs.*|soup3.*|libappindicator.*|atk.*|pango.*|cairo-rs|cairo-sys-rs)$/,
  macos: /^(objc2.*|cocoa.*|core-foundation.*|core-graphics.*|dispatch2?)$/,
};

function parseArguments(argv) {
  const options = { out: path.join(ROOT, "sbom"), platforms: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") options.out = path.resolve(argv[++i] ?? "");
    else if (argv[i] === "--platform") options.platforms.push(argv[++i]);
    else fail(`知らない引数です: ${argv[i]}`);
  }
  if (options.platforms.length === 0) options.platforms = PLATFORMS.map((platform) => platform.name);
  return options;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function exec(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env: toolEnv(),
    cwd: ROOT,
    maxBuffer: 1 << 30,
    shell: process.platform === "win32" && ["npm", "npx"].includes(command),
    ...options,
  });
  if (result.error || result.status !== 0) {
    fail(`${command} ${args.join(" ")} が失敗しました:\n${result.error?.message ?? ""}${result.stderr ?? ""}${result.stdout ?? ""}`);
  }
  return result.stdout;
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** release.yml の matrix (target と name) が PLATFORMS と同じか */
function checkReleaseMatrix() {
  const text = readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");
  const found = [...text.matchAll(/target: (\S+)\r?\n\s+name: (\S+)/g)].map((m) => `${m[2]} ${m[1]}`).sort();
  const mine = PLATFORMS.map((platform) => `${platform.name} ${platform.target}`).sort();
  if (found.join("\n") !== mine.join("\n")) {
    fail(`scripts/sbom/build.js の PLATFORMS が release.yml の matrix と違います:\n  release.yml: ${found.join(", ")}\n  PLATFORMS:   ${mine.join(", ")}`);
  }
}

/** Rust: cargo-cyclonedx。出力はマニフェストの隣に書かれるので、名前を決めて、読んだら消す */
function rustSbom(work, platform, cargoCyclonedx) {
  const stem = `.sbom-${process.pid}-${platform.target}`;
  const produced = path.join(ROOT, path.dirname(MANIFEST), `${stem}.json`);
  if (existsSync(produced)) fail(`${produced} がすでにあります。消してから動かしてください`);
  try {
    exec(cargoCyclonedx, [
      "cyclonedx", "--manifest-path", MANIFEST, "--format", "json", "--spec-version", SPEC_VERSION,
      "--target", platform.target, "--no-build-deps", "--override-filename", stem,
    ]);
    const output = path.join(work, `rust-${platform.name}.json`);
    cpSync(produced, output);
    return output;
  } finally {
    rmSync(produced, { force: true });
  }
}

/** 画面: dev の無い木の中で npm sbom (理由はファイルの先頭) */
function npmSbom(work) {
  const dir = path.join(work, "npm");
  mkdirSync(dir);
  cpSync(path.join(ROOT, "package.json"), path.join(dir, "package.json"));
  cpSync(path.join(ROOT, "package-lock.json"), path.join(dir, "package-lock.json"));
  exec("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: dir });
  // dev の依存を入れていない木では、package.json の devDependencies が「足りない」と数えられるので外す
  const trimmed = readJson(path.join(dir, "package.json"));
  delete trimmed.devDependencies;
  writeFileSync(path.join(dir, "package.json"), JSON.stringify(trimmed, null, 2));
  const output = path.join(work, "npm.json");
  writeFileSync(output, exec("npm", ["sbom", "--sbom-format", "cyclonedx", "--omit", "dev"], { cwd: dir }));

  // package-lock.json の dev でないパッケージ (ルートとリンクを除く) と同じか
  const lock = readJson(path.join(ROOT, "package-lock.json"));
  const expected = Object.entries(lock.packages)
    .filter(([key, entry]) => key !== "" && !entry.dev && !entry.link)
    .map(([key, entry]) => `${entry.name ?? key.replace(/^.*node_modules\//, "")}@${entry.version}`)
    .sort();
  const actual = readJson(output).components.map((component) => `${component.name}@${component.version}`).sort();
  if (expected.join("\n") !== actual.join("\n")) {
    fail(`npm の SBOM が package-lock.json の dev でないパッケージと違います:\n  lock: ${expected.join(", ")}\n  sbom: ${actual.join(", ")}`);
  }
  addBundledTooling(output, lock);
  return output;
}

/**
 * 画面のバンドルに道具のコードが入るもの (BUNDLED_TOOLING。dev の依存だが配るバンドルに入る) を、npm の
 * SBOM の部品に足す。`npm sbom --omit dev` は dev の依存を出さないので、package-lock.json から作る。
 * THIRD_PARTY_LICENSES.txt が同じ一覧で載せているので、足さないと 2 つが食い違う
 */
function addBundledTooling(file, lock) {
  const sbom = readJson(file);
  const rootRef = sbom.metadata.component["bom-ref"];
  for (const tool of BUNDLED_TOOLING) {
    const entry = lock.packages[`node_modules/${tool.name}`] ?? fail(`package-lock.json に ${tool.name} がありません (BUNDLED_TOOLING)`);
    const [, algorithm, base64] = /^sha(\d+)-(.+)$/.exec(entry.integrity ?? "") ?? fail(`${tool.name} の integrity を読めません`);
    const ref = `${tool.name}@${entry.version}`;
    sbom.components.push({
      type: "library",
      "bom-ref": ref,
      name: tool.name,
      version: entry.version,
      description: `Build tool whose code is part of the bundle: ${tool.part}`,
      scope: "required",
      hashes: [{ alg: `SHA-${algorithm}`, content: Buffer.from(base64, "base64").toString("hex") }],
      licenses: [{ license: { id: entry.license } }],
      purl: `pkg:npm/${tool.name.replace("@", "%40")}@${entry.version}`,
      externalReferences: [{ url: entry.resolved, type: "distribution" }],
      properties: [{ name: "hayate:bundled-part", value: tool.part }],
    });
    sbom.dependencies.push({ ref, dependsOn: [] });
    const root = sbom.dependencies.find((dependency) => dependency.ref === rootRef);
    if (root) root.dependsOn = [...root.dependsOn, ref];
  }
  writeFileSync(file, JSON.stringify(sbom));
}

/** 同梱のフォントだけの SBOM (merge の入力にする) */
function fontsSbom(work) {
  const output = path.join(work, "fonts.json");
  writeFileSync(
    output,
    JSON.stringify({
      bomFormat: "CycloneDX",
      specVersion: SPEC_VERSION,
      version: 1,
      metadata: { component: { type: "application", name: "bundled-fonts", version: VERSION, "bom-ref": "bundled-fonts" } },
      components: bundledFontComponents(),
      dependencies: [],
    }),
  );
  return output;
}

/** 主の部品 (アプリ)。名前・版・ライセンスは package.json から */
function appComponent(platform) {
  const repository = PACKAGE.repository.url.replace(/^git\+/, "").replace(/\.git$/, "");
  return {
    type: "application",
    "bom-ref": `pkg:github/${repository.replace("https://github.com/", "")}@${VERSION}`,
    name: APP_NAME,
    version: VERSION,
    description: PACKAGE.description,
    licenses: [{ license: { id: PACKAGE.license } }],
    purl: `pkg:github/${repository.replace("https://github.com/", "")}@${VERSION}`,
    externalReferences: [
      { type: "website", url: repository },
      { type: "vcs", url: repository },
    ],
    properties: [
      { name: "hayate:platform", value: platform.name },
      { name: "hayate:rust-target", value: platform.target },
    ],
  };
}

/** merge の結果を整える: 2 つのルートの部品を 1 つのアプリに置き換え、手元のパスを消す */
function normalize(bom, platform, built, roots, fontRefs = []) {
  const app = appComponent(platform);
  // ビルドしないクレートと、ルートの部品を外す
  const keep = (component) =>
    !roots.has(component["bom-ref"]) && (!component.purl?.startsWith("pkg:cargo/") || built.has(`${component.name} ${component.version}`));
  bom.components = bom.components.filter(keep);
  const present = new Set(bom.components.map((component) => component["bom-ref"]));
  const dependsOn = new Set(fontRefs);
  const dependencies = [];
  for (const dependency of bom.dependencies ?? []) {
    const targets = (dependency.dependsOn ?? []).filter((ref) => present.has(ref));
    if (roots.has(dependency.ref)) for (const ref of targets) dependsOn.add(ref);
    else if (present.has(dependency.ref)) dependencies.push({ ...dependency, dependsOn: targets });
  }
  dependencies.unshift({ ref: app["bom-ref"], dependsOn: [...dependsOn].sort() });
  bom.dependencies = dependencies;
  bom.metadata.component = app;
  if (process.env.SOURCE_DATE_EPOCH) {
    bom.metadata.timestamp = new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString();
  }
  return bom;
}

/**
 * そのプラットフォーム向けに実際にビルドする通常の依存 ("名前 版" の集まり)。cargo tree の出力。
 * ビルドスクリプトの依存・dev-dependencies・ほかの OS だけの依存は入らない。cargo-cyclonedx (と
 * cargo metadata) は、ほかのターゲットのための宣言で有効になった任意の依存まで並べることがある
 * (Slint の winit のバックエンドが iOS 向けにだけ入れる Skia など) ので、SBOM の部品は、
 * この集合に入るものだけにする (THIRD_PARTY_LICENSES.txt の作り方 scripts/licenses/generate.js と同じ)
 */
function builtPackages(platform) {
  const tree = exec("cargo", [
    "tree", "--locked", "--edges", "normal", "--target", platform.target,
    "--prefix", "none", "--format", "{p}", "--manifest-path", MANIFEST,
  ]);
  const built = new Set();
  for (const line of tree.split("\n")) {
    const match = /^(\S+) v(\S+)/.exec(line);
    if (match) built.add(`${match[1]} ${match[2]}`);
  }
  return built;
}

const COMPONENT_KEY = (component) => `${component.name}@${component.version}`;

/** 作った SBOM の中身を確かめる。問題の一覧を返す */
function verify(bom, platform, built) {
  const problems = [];
  const notes = [];
  const crates = bom.components.filter((component) => component.purl?.startsWith("pkg:cargo/"));
  const npm = bom.components.filter((component) => component.purl?.startsWith("pkg:npm/"));
  const fonts = bom.components.filter((component) => component["bom-ref"].startsWith("bundled-font:"));
  if (crates.length + npm.length + fonts.length !== bom.components.length) problems.push("Rust・npm・フォントのどれでもない部品があります");

  // 依存の集合が、cargo tree で求めた (cargo-cyclonedx とは別の道の) ものと同じか
  const expected = [...built].filter((key) => !key.startsWith(`${APP_NAME} `)).map((key) => key.replace(" ", "@")).sort();
  const actual = crates.map(COMPONENT_KEY).sort();
  // cargo tree は、プロシージャルマクロ (ビルドする機械の上で動く) の依存も、そのターゲットの依存として
  // 並べる。cargo-cyclonedx はそれを入れない (ターゲットの実行ファイルには入らない) ので、cargo tree にだけ
  // あるものは、問題にせず知らせるだけにする (中身は、`cargo tree -i <名前>` でプロシージャルマクロ
  // 経由だけなことを確かめられる)
  notes.push(...expected.filter((key) => !actual.includes(key)));
  for (const key of actual.filter((key) => !expected.includes(key))) problems.push(`SBOM にあって cargo tree に無い (開発用・ビルド用・ほかの OS の依存か): ${key}`);

  // ほかの OS だけのクレート
  for (const [os, pattern] of Object.entries(OS_ONLY_CRATES)) {
    if (os === platform.os) continue;
    for (const crate of crates) if (pattern.test(crate.name)) problems.push(`${platform.name} の SBOM に ${os} 用のクレートがあります: ${crate.name}`);
  }

  // 開発用: package.json の devDependencies (npm) と、Cargo.toml の [dev-dependencies] の名前
  const prodNames = new Set(Object.keys(PACKAGE.dependencies ?? {}));
  // 道具のコードが配るバンドルに入るもの (BUNDLED_TOOLING) は、dev の依存でも載せる。ほかの dev の依存は載せない
  const bundledTooling = new Set(BUNDLED_TOOLING.map((tool) => tool.name));
  for (const name of Object.keys(PACKAGE.devDependencies ?? {})) {
    if (!prodNames.has(name) && !bundledTooling.has(name) && npm.some((component) => component.name === name)) problems.push(`npm の SBOM に開発用の ${name} があります`);
  }
  for (const name of ["vitest", "eslint", "typescript", "vite", "jsdom", "typescript-eslint"]) {
    if (!bundledTooling.has(name) && npm.some((component) => component.name === name)) problems.push(`npm の SBOM に開発用の ${name} があります`);
  }
  for (const name of bundledTooling) {
    if (!npm.some((component) => component.name === name)) problems.push(`npm の SBOM に、バンドルに入る道具の ${name} がありません`);
  }
  const cargoToml = readFileSync(path.join(ROOT, MANIFEST), "utf8");
  const devSection = cargoToml.match(/\[dev-dependencies\]\n((?:[^[\n].*\n|\n)*)/)?.[1] ?? "";
  const normalSection = cargoToml.match(/\[dependencies\]\n((?:[^[\n].*\n|\n)*)/)?.[1] ?? "";
  for (const line of devSection.split("\n")) {
    const name = line.match(/^([A-Za-z0-9_-]+)\s*=/)?.[1];
    if (name && !new RegExp(`^${name}\\s*=`, "m").test(normalSection) && crates.some((crate) => crate.name === name)) {
      problems.push(`Rust の SBOM に dev-dependencies の ${name} があります (ほかの依存の依存でもないなら間違い)`);
    }
  }

  // ライセンスの無い部品
  for (const component of bom.components) {
    if (!component.licenses || component.licenses.length === 0) problems.push(`ライセンスが無い部品: ${component.name}@${component.version}`);
  }
  // 手元のパスが残っていない
  const text = JSON.stringify(bom);
  if (text.includes(ROOT) || /path\+file:/.test(text)) problems.push("手元のパス (path+file: か、このリポジトリの絶対パス) が残っています");
  return { problems, notes, counts: { crates: crates.length, npm: npm.length, fonts: fonts.length, total: bom.components.length } };
}

/** THIRD_PARTY_LICENSES.txt に載っている名前 (節ごと)。「  名前 (ライセンス)  URL」の行 */
function listedNames() {
  const text = readFileSync(path.join(ROOT, "THIRD_PARTY_LICENSES.txt"), "utf8").replace(/\r\n/g, "\n");
  const sections = text.split(/^={80}\n(?=\d\. )/m).slice(1);
  const byKind = { crates: new Set(), npm: new Set(), other: new Set() };
  for (const section of sections) {
    const kind = section.startsWith("1.") ? "crates" : section.startsWith("2.") ? "npm" : "other";
    for (const match of section.matchAll(/^ {2}(\S+) \(.*\) {2}https?:\/\/\S+$/gm)) byKind[kind].add(match[1]);
    // 「その他」は、条文の上の「名前 / URL」の 2 行
    if (kind === "other") for (const match of section.matchAll(/^-{80}\n(.+)\n {2}https?:\/\/\S+\n-{80}$/gm)) byKind.other.add(match[1]);
  }
  return byKind;
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  checkReleaseMatrix();
  const platforms = options.platforms.map((name) => PLATFORMS.find((platform) => platform.name === name) ?? fail(`知らないプラットフォームです: ${name}`));
  const cargoCyclonedx = requireTool("cargo-cyclonedx");
  const cyclonedx = requireTool("cyclonedx");

  mkdirSync(options.out, { recursive: true });
  const work = mkdtempSync(path.join(tmpdir(), "hayate-sbom-"));
  const failures = [];
  const seenCrates = new Set();
  const seenNpm = new Set();
  const seenFonts = new Set();
  try {
    const npmFile = npmSbom(work);
    const fontsFile = fontsSbom(work);
    const npmRoot = readJson(npmFile).metadata.component["bom-ref"];
    const fontsRoot = readJson(fontsFile).metadata.component["bom-ref"];
    const fontRefs = readJson(fontsFile).components.map((component) => component["bom-ref"]);
    for (const platform of platforms) {
      const rustFile = rustSbom(work, platform, cargoCyclonedx);
      const rustRoot = readJson(rustFile).metadata.component["bom-ref"];
      const merged = path.join(work, `merged-${platform.name}.json`);
      exec(cyclonedx, [
        "merge", "--input-files", rustFile, npmFile, fontsFile, "--output-file", merged,
        "--output-version", "v1_6", "--name", APP_NAME, "--version", VERSION,
      ]);
      const built = builtPackages(platform);
      const bom = normalize(readJson(merged), platform, built, new Set([rustRoot, npmRoot, fontsRoot]), fontRefs);
      const output = path.join(options.out, `${APP_NAME}-${VERSION}-${platform.name}.cdx.json`);
      writeFileSync(output, `${JSON.stringify(bom, null, 2)}\n`);

      exec(cyclonedx, ["validate", "--input-file", output, "--input-format", "json", "--input-version", "v1_6", "--fail-on-errors"]);
      const { problems, notes, counts } = verify(bom, platform, built);
      console.log(`${path.relative(ROOT, output)}: 部品 ${counts.total} (Rust ${counts.crates}・npm ${counts.npm}・フォント ${counts.fonts})、validate 通過`);
      if (notes.length > 0) console.log(`  cargo tree にだけある (プロシージャルマクロ経由のビルド用の依存): ${notes.join(", ")}`);
      for (const problem of problems) {
        console.error(`  問題: ${problem}`);
        failures.push(`${platform.name}: ${problem}`);
      }
      for (const component of bom.components) {
        if (component.purl?.startsWith("pkg:cargo/")) seenCrates.add(component.name);
        else if (component.purl?.startsWith("pkg:npm/")) seenNpm.add(component.name);
        else seenFonts.add(component.name);
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  // THIRD_PARTY_LICENSES.txt との食い違い (全プラットフォームを作ったときだけ意味がある)
  if (platforms.length === PLATFORMS.length) {
    const listed = listedNames();
    const report = (label, sbom, notice) => {
      const onlySbom = [...sbom].filter((name) => !notice.has(name)).sort();
      const onlyNotice = [...notice].filter((name) => !sbom.has(name)).sort();
      console.log(`THIRD_PARTY_LICENSES.txt との食い違い (${label}): SBOM だけ ${onlySbom.length} 件${onlySbom.length ? ` [${onlySbom.join(", ")}]` : ""}、THIRD_PARTY_LICENSES.txt だけ ${onlyNotice.length} 件${onlyNotice.length ? ` [${onlyNotice.join(", ")}]` : ""}`);
    };
    // アプリ自身は部品の一覧に入れない (SBOM でも、主の部品に置き換えている)
    report("Rust", seenCrates, listed.crates);
    report("npm", seenNpm, listed.npm);
    console.log(`THIRD_PARTY_LICENSES.txt の「その他」(${listed.other.size} 件): ${[...listed.other].join(" / ")}。SBOM のフォントのファイル (${seenFonts.size}): ${[...seenFonts].sort().join(", ")}`);
  }
  if (failures.length > 0) fail(`SBOM に問題があります (${failures.length} 件)`);
}

main();
