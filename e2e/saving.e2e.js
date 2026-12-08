// 保存先が使えないときにも、読む操作と、保存できたかの表示が食い違わないこと。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { annotationsFile, connectApp, FIXTURE_DIR, READING_STATE_FILE, RUN_DIR, setLanguage, startApp, stopApp } from "../scripts/agent/app.js";
import { logE2e } from "../scripts/agent/e2e-log.js";
import { FIXTURE_BOOKS } from "../scripts/agent/fixtures.js";
import { CHAPTER_LOADED, READING_FRAMES, REMEMBER_BOOK_FRAMES, click, isPageAlive, press, waitFor, waitForBookView, watchConsole } from "../scripts/agent/page.js";

let page;
let consoleWatch;
const DRAG_OVER_TEXT = (length) => `(() => {
  const frame = ${READING_FRAMES}.find(${CHAPTER_LOADED});
  if (!frame) return null;
  const doc = frame.contentDocument;
  const box = frame.getBoundingClientRect();
  const { clientWidth: width, clientHeight: height } = doc.documentElement;
  const rectOf = (node, i) => {
    const range = doc.createRange();
    range.setStart(node, i);
    range.setEnd(node, i + 1);
    return range.getBoundingClientRect();
  };
  const onScreen = (r) => r.width > 0 && r.left >= 0 && r.right <= width && r.top >= 0 && r.bottom <= height;
  const walker = doc.createTreeWalker(doc.getElementById('epub-content-wrapper'), NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest('rt, h2')) continue;
    for (let start = 0; start + ${length} <= node.length; start++) {
      if (!node.data.slice(start, start + ${length}).trim()) continue;
      const first = rectOf(node, start);
      const last = rectOf(node, start + ${length} - 1);
      if (!onScreen(first) || !onScreen(last)) continue;
      const point = (r) => ({ x: box.left + r.left + r.width / 2, y: box.top + r.top + 1 });
      const from = point(first);
      const to = point(last);
      const mouse = (p) => ({ bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 0, buttons: 1, view: window });
      document.elementFromPoint(from.x, from.y).dispatchEvent(new MouseEvent('mousedown', mouse(from)));
      window.dispatchEvent(new MouseEvent('mousemove', mouse({ x: from.x + 3, y: from.y + 20 })));
      window.dispatchEvent(new MouseEvent('mousemove', mouse(to)));
      window.dispatchEvent(new MouseEvent('mouseup', mouse(to)));
      return node.data.slice(start, start + ${length});
    }
  }
  return null;
})()`;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const turn = (key = "ArrowRight") => press(page, key, { selector: "body" });
const file = () => annotationsFile(path.join(FIXTURE_DIR, FIXTURE_BOOKS.horizontal.file));
async function diskWait(file, predicate) {
  const deadline = Date.now() + 5000;
  do {
    try { if (predicate(JSON.parse(readFileSync(file, "utf8")))) return; } catch { /* まだ書かれていない */ }
    await pause(50);
  } while (Date.now() < deadline);
  throw new Error(`Record not written: ${file}`);
}
/** 条件が成り立つまで待つ (時間は上限だけ。決まった長さを待つのではない) */
async function until(condition, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() >= deadline) throw new Error(`Not true after ${timeoutMs}ms: ${what}`);
    await pause(50);
  }
}
/** アプリがコンソールに残す、書けなかった知らせの数 (src/hooks/useReadingState.ts、useAnnotations.ts) */
const POSITION_FAILED = "Failed to save the reading position";
const ANNOTATIONS_FAILED = "Failed to save bookmarks and highlights";
const logged = (text) => consoleWatch.messages.filter((m) => m.text.includes(text)).length;
/** action の結果、text の知らせが 1 つ増えるのを待つ (書こうとして、書けなかった) */
async function failedSaveAfter(text, action) {
  const count = logged(text);
  await action();
  await until(() => logged(text) > count, text);
  await rendered();
}
/** 同期フォルダへの書き出しの結果の知らせ (Rust の records-sync-result) を、ページの中で数える */
const SYNC_RESULTS = "window.__syncResults.length";
const listenToSyncResults = () =>
  page.evaluate(`(async () => {
    const tauri = window.__TAURI_INTERNALS__;
    window.__syncResults = [];
    await tauri.invoke('plugin:event|listen', {
      event: 'records-sync-result',
      target: { kind: 'Any' },
      handler: tauri.transformCallback((e) => window.__syncResults.push(e.payload)),
    });
    return true;
  })()`);
/** いま出ている知らせの描き直しが終わるのを待つ (「出ていない」を確かめる前に) */
const rendered = () =>
  page.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
/** 1 ページ送り、その位置を書こうとした結果 (失敗) が出るのを待つ */
const turnAndWaitForFailedSave = (key) => failedSaveAfter(POSITION_FAILED, () => turn(key));
/** 1 ページ送り、読書位置のファイルが書き換わるのを待つ (書けなかった印をアプリが忘れるのは、書けたとき) */
async function turnAndWaitForSavedPosition(key, previous) {
  await turn(key);
  await diskWait(READING_STATE_FILE, () => readFileSync(READING_STATE_FILE, "utf8") !== previous);
  await rendered();
}
const dismiss = () => click(page, ".notice-banner .chapter-error-close");
const alert = `document.querySelector('.notice-banner[role="alert"]')`;
const UPDATE_NOTICE = "Update Hayate Reader or Hayate Library";
const SAVE_VIEW = `({
  pages: [...document.querySelectorAll('.position-label')].map((label) => label.textContent),
  focusedTag: document.activeElement?.tagName ?? null,
  alertVisible: ${alert} !== null,
  updateNoticeVisible: ${alert}?.textContent.includes(${JSON.stringify(UPDATE_NOTICE)}) ?? false,
})`;

async function expectNewerFileNotice(stage, newer) {
  const failuresBefore = logged(POSITION_FAILED);
  const before = await page.evaluate(SAVE_VIEW);
  logE2e("newer-reading-state-turn", { stage, before });
  let noticeSeen = false;
  try {
    await turn();
    await waitFor(page, `${alert}?.textContent.includes(${JSON.stringify(UPDATE_NOTICE)})`);
    noticeSeen = true;
  } finally {
    const after = await page.evaluate(SAVE_VIEW, 1_000).catch(() => null);
    const file = diskSnapshot();
    logE2e("newer-reading-state-result", {
      stage, noticeSeen, after, saveFailures: logged(POSITION_FAILED) - failuresBefore,
      fileVersion: file?.version ?? null, newerFileIntact: file?.body === newer,
    });
  }
}

function diskSnapshot() {
  try {
    const body = readFileSync(READING_STATE_FILE, "utf8");
    return { body, version: JSON.parse(body).version };
  } catch {
    return null;
  }
}

async function launch(options) {
  await startApp({ book: "horizontal", ...options });
  page = await connectApp();
  consoleWatch = await watchConsole(page);
  // 表示言語を英語に決めて読み込み直す (設定のファイル。再読み込みの終わりを待つのは setLanguage)
  await setLanguage(page, "en");
  const { openBook } = await import("../scripts/agent/app.js");
  await page.evaluate(REMEMBER_BOOK_FRAMES);
  await openBook("horizontal");
  await waitForBookView(page, { title: FIXTURE_BOOKS.horizontal.title, afterOpen: true, minTextLength: 51 });
  await listenToSyncResults();
}

beforeAll(() => launch({ fixture: true }), 20 * 60000);
// 前の試験が落ちてアプリや page が無いとき、続く試験が「The debugging connection is closing」でまとめて
// 落ちるのを止める。最初と同じ手順で、前のデータを残して起動し直す (このファイルに再起動する試験は無い)
beforeEach(async () => {
  if (await isPageAlive(page)) return;
  consoleWatch?.stop();
  await stopApp();
  await launch({ keepData: true, timeoutMs: 80_000 });
}, 180_000);
afterAll(async () => { consoleWatch?.stop(); await page?.close(); await stopApp(); });

test("a newer reading-state file is left unchanged and its failure is shown once until saving succeeds", async () => {
  await turn();
  await diskWait(READING_STATE_FILE, (data) => Object.keys(data.books).length > 0);
  const before = readFileSync(READING_STATE_FILE, "utf8");
  const newer = JSON.stringify({ ...JSON.parse(before), version: 99 });
  writeFileSync(READING_STATE_FILE, newer);
  try {
    await expectNewerFileNotice("first-rejection", newer);
    await dismiss();
    await turnAndWaitForFailedSave();
    await turnAndWaitForFailedSave();
    expect(await page.evaluate(`${alert} === null`)).toBe(true);
    expect(readFileSync(READING_STATE_FILE, "utf8")).toBe(newer);
    // 読書位置の版は、別ファイルのしおりの保存を断る理由にはならない
    await press(page, "b", { selector: "body" });
    await diskWait(file(), (data) => data.bookmarks.length > 0);
    expect(await page.evaluate("document.querySelector('.annotations-unsaved') === null")).toBe(true);
    expect(readFileSync(READING_STATE_FILE, "utf8")).toBe(newer);
    writeFileSync(READING_STATE_FILE, before);
    await turnAndWaitForSavedPosition(undefined, before);
    writeFileSync(READING_STATE_FILE, newer);
    await expectNewerFileNotice("after-successful-write", newer);
  } finally {
    writeFileSync(READING_STATE_FILE, before);
    if (await page.evaluate(`${alert} !== null`)) await dismiss();
    await turnAndWaitForSavedPosition("ArrowLeft", before);
  }
});

test("unsaved bookmarks and highlights stay visibly unsaved until their latest changes can be retried", async () => {
  const before = readFileSync(file(), "utf8");
  const newer = JSON.stringify({ ...JSON.parse(before), version: 99 });
  writeFileSync(file(), newer);
  try {
    await press(page, "b", { selector: "body" });
    await waitFor(page, `${alert}?.textContent.includes('Update Hayate Reader or Hayate Library')`);
    await waitFor(page, "document.querySelector('.annotations-unsaved')?.textContent.includes('will be lost')");
    await dismiss();
    await turn();
    await failedSaveAfter(ANNOTATIONS_FAILED, () => press(page, "b", { selector: "body" }));
    expect(await page.evaluate(`${alert} === null`)).toBe(true);
    await waitFor(page, DRAG_OVER_TEXT(8));
    await failedSaveAfter(ANNOTATIONS_FAILED, () => click(page, ".selection-menu .selection-color:nth-child(2)"));
    expect(await page.evaluate(`${alert} === null`)).toBe(true);
    expect(readFileSync(file(), "utf8")).toBe(newer);
    mkdirSync(path.join(RUN_DIR, "screenshots"), { recursive: true });
    writeFileSync(path.join(RUN_DIR, "screenshots", "unsaved-annotations-en.png"), await page.screenshot());
    writeFileSync(file(), before);
    await click(page, ".annotations-unsaved button");
    await waitFor(page, "document.querySelector('.annotations-unsaved') === null");
    await diskWait(file(), (data) => data.bookmarks.length >= JSON.parse(before).bookmarks.length + 2 && data.highlights.length === 1);
  } finally { writeFileSync(file(), before); }
});

test("an unavailable sync folder reports a separate failure while the local record is saved", async () => {
  const folder = path.join(RUN_DIR, "unavailable-sync");
  // 通常のファイルなのでフォルダとしては使えない。利用者の場所には触れない
  writeFileSync(folder, "not a folder");
  const settingsFile = path.join(path.dirname(READING_STATE_FILE), "sync.json");
  writeFileSync(settingsFile, JSON.stringify({ version: 1, folder, deviceId: "0123456789abcdef" }));
  try {
    await turn();
    await waitFor(page, `${alert}?.textContent.includes('Saved on this computer, but cannot write to the sync folder')`);
    await dismiss();
    const results = await page.evaluate(SYNC_RESULTS);
    await turn();
    await waitFor(page, `${SYNC_RESULTS} > ${results}`);
    await rendered();
    expect(await page.evaluate(`${alert} === null`)).toBe(true);
  } finally {
    writeFileSync(settingsFile, JSON.stringify({ version: 1, folder: "", deviceId: "0123456789abcdef" }));
  }
});

test("the sidebar tabs follow a width change after they were first measured", async () => {
  // フォントがあとから読み込まれると、タブの幅が変わって折り返しが変わる。最初に測った結果のままにしない
  await click(page, "header.toolbar .toolbar-left > button[aria-controls='sidebar-panel']");
  await waitFor(page, "document.querySelector('.sidebar.open') !== null");
  const tabs = ".sidebar.open .sidebar-tabs";
  try {
    await page.evaluate(`(() => {
      const style = document.createElement("style");
      style.id = "e2e-narrow-tabs";
      style.textContent = ".sidebar-tab { font-size: 8px !important; padding: 2px !important; }";
      document.head.append(style);
    })()`);
    await waitFor(page, `!document.querySelector('${tabs}').classList.contains('stacked')`);
    await page.evaluate(`document.getElementById("e2e-narrow-tabs").remove()`);
    await waitFor(page, `document.querySelector('${tabs}').classList.contains('stacked')`);
  } finally {
    await page.evaluate(`document.getElementById("e2e-narrow-tabs")?.remove()`);
    await press(page, "Escape", { selector: "body" });
    await waitFor(page, "document.querySelector('.sidebar.open') === null");
  }
});

test("the sidebar tabs in English sit in a 2x2 grid instead of leaving Search alone on a second row", async () => {
  // beforeAll が表示言語を英語にしている。英語の 4 つのタブは 1 行に入らない
  await click(page, "header.toolbar .toolbar-left > button[aria-controls='sidebar-panel']");
  await waitFor(page, "document.querySelector('.sidebar.open') !== null");
  try {
    await page.evaluate("document.fonts.ready.then(() => true)");
    await waitFor(page, "document.querySelector('.sidebar.open .sidebar-tabs.stacked') !== null");
    const rows = JSON.parse(
      await page.evaluate(`JSON.stringify([...document.querySelectorAll('.sidebar.open .sidebar-tab')].map((tab) => {
        const rect = tab.getBoundingClientRect();
        return [Math.round(rect.left), Math.round(rect.top)];
      }))`),
    );
    expect(new Set(rows.map(([, top]) => top)).size).toBe(2);
    expect(new Set(rows.map(([left]) => left)).size).toBe(2);
    expect(rows[0][1]).toBe(rows[1][1]);
    expect(rows[2][1]).toBe(rows[3][1]);
    expect(await page.evaluate(`document.querySelector('.sidebar.open .sidebar-tabs').classList.contains('stacked')`)).toBe(true);
  } finally {
    await press(page, "Escape", { selector: "body" });
    await waitFor(page, "document.querySelector('.sidebar.open') === null");
  }
});
