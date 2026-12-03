// アプリに同梱するフォント (public/fonts/) を、SBOM の部品 (CycloneDX の component) にする。
// Cargo にも npm にも載らないので、cargo-cyclonedx と npm sbom では出ない。
//
// - 読書 UD明朝・読書 UDゴシック (public/fonts/DokushoUD/): 版と SHA-256 は scripts/fonts/dokusho-ud.json
//   (`npm run fonts:check` が見るもの)。ここでも、ファイルの SHA-256 がそれと同じか確かめる
// - 倫明朝 (public/fonts/RinMincho/): ファイルの名前表 (name テーブル) の版 (ID 5) と、ファイルの SHA-256
//
// どれも SIL Open Font License 1.1。著作権表示は同じフォルダの OFL.txt の冒頭 (空行まで)。
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../tools/tools.js";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const rel = (file) => path.relative(ROOT, file).split(path.sep).join("/");

/** OFL.txt の冒頭の著作権表示 (最初の空行まで) */
function copyrightNotice(dir) {
  const text = readFileSync(path.join(dir, "OFL.txt"), "utf8").replace(/\r\n/g, "\n");
  return text.split("\n\n")[0].trim().split("\n").join(" / ");
}

/** TrueType の name テーブルの、Windows (プラットフォーム 3) の英語の名前 ID の文字列 */
function ttfName(data, nameId) {
  const tables = data.readUInt16BE(4);
  for (let i = 0; i < tables; i++) {
    const entry = 12 + 16 * i;
    if (data.toString("latin1", entry, entry + 4) !== "name") continue;
    const table = data.readUInt32BE(entry + 8);
    const count = data.readUInt16BE(table + 2);
    const strings = table + data.readUInt16BE(table + 4);
    for (let j = 0; j < count; j++) {
      const record = table + 6 + 12 * j;
      if (data.readUInt16BE(record) !== 3 || data.readUInt16BE(record + 6) !== nameId) continue;
      if (data.readUInt16BE(record + 4) !== 0x409) continue;
      const length = data.readUInt16BE(record + 8);
      const offset = data.readUInt16BE(record + 10);
      return data.subarray(strings + offset, strings + offset + length).swap16().toString("utf16le");
    }
  }
  throw new Error("name テーブルに版 (ID 5) がありません");
}

/** 読書 UD のタグ vX.Y.Z をフォントの版 X.YYZ にする (v1.0.9 は 1.009、v1.1.0 は 1.010。読書 UD の AGENTS.md の規則) */
export function fontVersionOf(tag) {
  const match = /^v(\d+)\.(\d{1,2})\.(\d)$/.exec(tag);
  if (!match) throw new Error(`読書 UD のタグ ${tag} から版を求められません (vX.Y.Z の形ではない)`);
  return `${Number(match[1])}.${match[2].padStart(2, "0")}${match[3]}`;
}

function component({ file, data, version, notice, description, website, release }) {
  const name = path.basename(file);
  const references = [{ type: "website", url: website }];
  if (release) references.push({ type: "distribution", url: release });
  return {
    type: "file",
    "bom-ref": `bundled-font:${rel(file)}`,
    name,
    version,
    description,
    scope: "required",
    hashes: [{ alg: "SHA-256", content: sha256(data) }],
    licenses: [{ license: { id: "OFL-1.1" } }],
    copyright: notice,
    externalReferences: references,
    properties: [{ name: "hayate:bundled-path", value: rel(file) }],
  };
}

/** 同梱のフォントの部品 */
export function bundledFontComponents() {
  const components = [];

  // 読書 UD: リリースのタグと SHA-256 は dokusho-ud.json。同梱のファイルがそれと同じなことを確かめる
  const dokushoDir = path.join(ROOT, "public/fonts/DokushoUD");
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "scripts/fonts/dokusho-ud.json"), "utf8"));
  const dokushoNotice = copyrightNotice(dokushoDir);
  for (const [name, expected] of Object.entries(manifest.files)) {
    if (!name.endsWith(".woff2")) continue;
    const file = path.join(dokushoDir, name);
    const data = readFileSync(file);
    if (sha256(data) !== expected) {
      throw new Error(`${rel(file)} の SHA-256 が dokusho-ud.json と違います (npm run fonts:check)`);
    }
    components.push(
      component({
        file,
        data,
        version: fontVersionOf(manifest.tag),
        notice: dokushoNotice,
        description: "読書 UD (Dokusho UD) font bundled with the app",
        website: `https://github.com/${manifest.repository.replace(/^.*github\.com\//, "")}`,
        release: manifest.release,
      }),
    );
  }

  const rinDir = path.join(ROOT, "public/fonts/RinMincho");
  const rinNotice = copyrightNotice(rinDir);
  for (const name of ["RinMincho-Regular.ttf", "RinMincho-Bold.ttf"]) {
    const file = path.join(rinDir, name);
    const data = readFileSync(file);
    components.push(
      component({
        file,
        data,
        version: ttfName(data, 5).replace(/^Version\s+/, ""),
        notice: rinNotice,
        description: "倫明朝 (RinMincho) font bundled with the app",
        website: "https://rinmincho.pages.dev/",
      }),
    );
  }
  return components;
}
