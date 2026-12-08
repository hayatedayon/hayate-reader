// 通しのテスト: 本物のアプリを、外から操作する。
//
// scripts/agent/app.js が開発版を起動し、このテストは webview のデバッグ用の口 (Linux は
// WebKitGTK のインスペクタ、Windows は WebView2 の DevTools Protocol) を通して操作する。
// webview も Vite も Rust のコマンドも本物なので、src/ の単体テストでは確かめられないことを
// 確かめる。部品がつながっていることと、リーダーが扱う各レイアウト (AGENTS.md の 3) が今も
// 開いてページをめくれること。
//
// Linux か Windows のデスクトップが要る。CI では Linux の仮想ディスプレイ (Xvfb) と Windows (64 ビットと
// 32 ビット) で、.github/workflows/ci.yml の rust のジョブが単体テストの後に動かす。`npm run test:e2e` で動かす。初回は
// アプリをビルドするので数分かかる。app.js で起動したものがあれば先に止める。
//
// テストは 1 つのアプリを共有し、上から順に動く。1 つだけでは通らないことがある。
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";

import {
  BOOK_SETTINGS_FILE,
  DATA_HOME,
  FIXTURE_DIR,
  READING_STATE_FILE,
  RUN_DIR,
  SETTINGS_FILE,
  annotationsFile,
  closeWindow,
  connectApp,
  entryKey,
  openBook,
  startApp,
  stopApp,
  waitUntilExited,
} from "../scripts/agent/app.js";
import { FIXTURE_BOOKS, SHARED_DIR, sharedRecords } from "../scripts/agent/fixtures.js";
import { epub, png, zip } from "../scripts/agent/formats.js";
import { trace } from "../scripts/agent/inspector.js";
import {
  CHAPTER_LOADED, READING_FRAMES, REMEMBER_BOOK_FRAMES,
  click, clickAt, fill, isPageAlive, press, waitFor, waitForBookView, watchConsole,
} from "../scripts/agent/page.js";

/** @type {import('../scripts/agent/inspector.js').Session} */
let page;
let consoleWatch;

const js = JSON.stringify;
/** 外への読み込みの試験が立てた、手元のサーバーのオリジン。CSP が止めた知らせを、最後の試験が見分ける */
const ourServers = [];

// スライダーは「今 … 全体」を左から右に出す。右綴じの本では左右が入れ替わる
const PAGE_LABELS = `(() => {
  const labels = [...document.querySelectorAll('.position-label')].map((e) => e.textContent);
  const rtl = document.querySelector('.position-slider-container.rtl') !== null;
  return { current: Number(rtl ? labels[1] : labels[0]), total: rtl ? labels[0] : labels[1] };
})()`;
const currentPage = async () => (await page.evaluate(PAGE_LABELS)).current;
/** 全体のページ数。ページを数えている間に付く「約」は除く */
const totalPages = async () => Number((await page.evaluate(PAGE_LABELS)).total.replace(/\D/g, ""));
/** ページを数え終えた (全体のページ数に「約」が付いていない) */
const PAGES_COUNTED = `/^\\d+$/.test(${PAGE_LABELS}.total)`;

/** 画面の章の本文 (隠れていない iframe) */
const VISIBLE_TEXT = `${READING_FRAMES}
  .filter(${CHAPTER_LOADED})
  .map((f) => f.contentDocument?.body?.innerText ?? '')
  .join('\\n')`;

const TOC_BUTTON = "header.toolbar .toolbar-left > button[aria-controls='sidebar-panel']";
/** 画像はアプリの book-resource プロトコルから来る (resources.rs) */
const RESOURCE_URL = /^(book-resource:\/\/localhost|http:\/\/book-resource\.localhost)\//;
/** 画面の章の画像。それぞれの出どころと、読み込めたか */
const VISIBLE_IMAGES = `${READING_FRAMES}
  .filter(${CHAPTER_LOADED})
  .flatMap((f) => [...(f.contentDocument?.images ?? [])])
  .map((img) => ({ src: img.getAttribute('src'), loaded: img.complete && img.naturalWidth > 0 }))`;
const IMAGES_LOADED = `((images) => images.length > 0 && images.every((image) => image.loaded))(${VISIBLE_IMAGES})`;
const SPREAD_BUTTON = ".display-panel.open .spread-mode-switcher .mode-button:nth-child(2)";
const SETTINGS_BUTTON = "header.toolbar .settings-button";
/** 「表示」のパネル (テーマ・文字・縦書きと横書き・見開き) を開くボタン */
const DISPLAY_BUTTON = "header.toolbar .display-button";
/** 見えている章の文書について、そのウィンドウから求めたもの */
const inVisibleFrame = (expression) => `(() => {
  const frame = ${READING_FRAMES}.find(${CHAPTER_LOADED});
  if (!frame) return false;
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  return ${expression};
})()`;

/** 表示中のページで、実際に本文の要素に当たる点 (ウィンドウの座標)。 */
const pointInReadingPage = (selector, charIndex, fraction = 0.5) => `(() => {
  for (const frame of ${READING_FRAMES}.filter(${CHAPTER_LOADED})) {
    const doc = frame.contentDocument;
    const target = doc.querySelector(${js(selector)});
    if (!target) continue;
    const box = frame.getBoundingClientRect();
    const index = ${js(charIndex ?? null)};
    let rects = target.getClientRects();
    const vertical = frame.contentWindow.getComputedStyle(target).writingMode.startsWith('vertical');
    if (index !== null) {
      const range = doc.createRange();
      range.setStart(target.firstChild, index);
      range.setEnd(target.firstChild, index + 1);
      rects = range.getClientRects();
    }
    for (const rect of rects) {
      const left = Math.max(0, rect.left);
      const right = Math.min(frame.clientWidth, rect.right);
      const top = Math.max(0, rect.top);
      const bottom = Math.min(frame.clientHeight, rect.bottom);
      if (right <= left || bottom <= top) continue;
      // 段をまたぐリンクや画像は、箱の一部だけがページに出ることがある。
      const fractions = index === null ? [0.5, 0.2, 0.8] : [${fraction}];
      for (const along of fractions) {
        for (const across of index === null ? fractions : [0.5]) {
          const x = left + (right - left) * (vertical ? across : along);
          const y = top + (bottom - top) * (vertical ? along : across);
          if (!target.contains(doc.elementFromPoint(x, y))) continue;
          const point = { x: box.left + x, y: box.top + y };
          if (document.elementFromPoint(point.x, point.y)?.closest('.nav-zone')) return point;
        }
      }
    }
  }
  return null;
})()`;

async function clickReadingElement(selector) {
  const point = await waitFor(page, pointInReadingPage(selector));
  await clickAt(page, point.x, point.y);
}

/** 操作領域の真ん中から、指定した距離だけドラッグする。 */
function dragPage(dx, dy) {
  return page.evaluate(`(() => {
    const zone = document.querySelector('.nav-zone-right');
    const rect = zone.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const mouse = (type, fraction) => new MouseEvent(type, {
      button: 0, clientX: x + ${dx} * fraction, clientY: y + ${dy} * fraction, bubbles: true, cancelable: true,
    });
    zone.dispatchEvent(mouse('mousedown', 0));
    for (const fraction of [0.2, 1]) window.dispatchEvent(mouse('mousemove', fraction));
    window.dispatchEvent(mouse('mouseup', 1));
    zone.dispatchEvent(mouse('click', 1));
  })()`);
}

/** 挿絵のある章をめくり、挿絵を押せるページと点を探す。 */
async function findIllustrationPoint(selector, naturalWidth, nextKey) {
  const loaded = inVisibleFrame(`doc.querySelector(${js(selector)})?.naturalWidth === ${naturalWidth}`);
  const transform = inVisibleFrame(`doc.getElementById('epub-content-wrapper').style.transform`);
  const imagePoint = pointInReadingPage(selector);
  await waitFor(page, loaded);
  await waitFor(page, `[...document.querySelectorAll('.sidebar-overlay, .display-overlay')]
    .every((overlay) => getComputedStyle(overlay).visibility === 'hidden')`);

  let point = await page.evaluate(imagePoint);
  for (let turns = 0; !point && turns < 5; turns++) {
    // 本全体のページ番号はバックグラウンドで再計算される。章の実際のページが変わるまで待つ。
    const before = await page.evaluate(transform);
    await press(page, nextKey, { selector: "body" });
    await waitFor(page, `${loaded} && ${transform} !== ${js(before)}`);
    point = await page.evaluate(imagePoint);
  }
  expect(point, `No clickable ${selector} (${naturalWidth}px)`).not.toBeNull();
  return point;
}

/** 本の印のファイルにある、しおりかマーカー。`test` が通るまで待つ */
async function savedMarks(key, kind, test) {
  const file = path.join(FIXTURE_DIR, FIXTURE_BOOKS[key].file);
  const deadline = Date.now() + 10_000;
  for (;;) {
    let marks = [];
    try {
      marks = JSON.parse(readFileSync(annotationsFile(file), "utf8"))[kind] ?? [];
    } catch {
      // まだ書かれていない
    }
    if (test(marks)) return marks;
    if (Date.now() > deadline) throw new Error(`${kind} not saved for ${key}: ${JSON.stringify(marks)}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
const savedBookmarks = (key, test) => savedMarks(key, "bookmarks", test);
const savedHighlights = (key, test) => savedMarks(key, "highlights", test);

/** 画面にある、章の本文の文字の範囲。`midParagraph` は、最初の文字が段落の途中にあるか */
const WHERE = `import('/src/reader/textPosition.ts').then((m) => {
  const frames = ${READING_FRAMES}.filter(${CHAPTER_LOADED});
  const range = m.visibleTextRange(frames, 'horizontal');
  if (!range) return null;
  let before = 0;
  for (const node of m.readableTextNodes(frames[0].contentDocument)) {
    if (range.start < before + node.length) return { ...range, midParagraph: range.start > before, panes: frames.length };
    before += node.length;
  }
  return null;
})`;

/** 読書位置のファイルが、本のこの文字の位置を持つまで待つ */
async function savedOffset(key, offset) {
  const file = path.join(FIXTURE_DIR, FIXTURE_BOOKS[key].file);
  const deadline = Date.now() + 10_000;
  for (;;) {
    let entry;
    try {
      entry = JSON.parse(readFileSync(READING_STATE_FILE, "utf8")).books[entryKey(file)];
    } catch {
      // まだ書かれていない
    }
    if (entry?.chapterTextOffset === offset) return entry;
    if (Date.now() > deadline) throw new Error(`Offset ${offset} not saved for ${key}: ${JSON.stringify(entry)}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}


/**
 * 画面のページの `length` 文字の上を、その言葉を選ぶ人と同じようにマウスでドラッグし、
 * その言葉を返す。点は文字が組まれた場所から求める。
 */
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
  // 字の中の、流れの向き (縦書きは上から下、横書きは左から右) に \`fraction\` 進んだ点。キャレットは点に近い方の
  // 字の境に立つので、終わりの字を選ぶには、その字の半分より先まで引く (字の真ん中や上の端だと、その字は選ばれない)
  const pointAt = (r, fraction) => ({ x: box.left + r.left + r.width * fraction, y: box.top + r.top + r.height * fraction });
  const walker = doc.createTreeWalker(doc.getElementById('epub-content-wrapper'), NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest('rt, h2')) continue;
    for (let start = 0; start + ${length} <= node.length; start++) {
      if (!node.data.slice(start, start + ${length}).trim()) continue;
      const first = rectOf(node, start);
      const last = rectOf(node, start + ${length} - 1);
      if (!onScreen(first) || !onScreen(last)) continue;
      const from = pointAt(first, 0.2);
      const to = pointAt(last, 0.75);
      const mouse = (p) => ({ bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 0, buttons: 1, view: window });
      const target = document.elementFromPoint(from.x, from.y);
      // 閉じかけのパネルが覆っている間は本文までドラッグが届かない。
      if (!target?.closest('.nav-zone')) continue;
      target.dispatchEvent(new MouseEvent('mousedown', mouse(from)));
      window.dispatchEvent(new MouseEvent('mousemove', mouse({ x: from.x + 3, y: from.y + 20 })));
      window.dispatchEvent(new MouseEvent('mousemove', mouse(to)));
      window.dispatchEvent(new MouseEvent('mouseup', mouse(to)));
      return node.data.slice(start, start + ${length});
    }
  }
  return null;
})()`;
/**
 * 画面のページの `length` 文字を、段落をまたいでもよいので、マウスでドラッグして選び、選んだ
 * 文字を返す (`DRAG_OVER_TEXT` は 1 つの文字のかたまりの中だけ)。段落の間の改行も数える。
 * 文字は文書の順に並べ、始めと終わりが画面に収まるところを探す。
 */
const DRAG_OVER_CHARS = (length) => `(() => {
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
  // 字の中の、流れの向き (縦書きは上から下、横書きは左から右) に \`fraction\` 進んだ点。キャレットは点に近い方の
  // 字の境に立つので、終わりの字を選ぶには、その字の半分より先まで引く (字の真ん中や上の端だと、その字は選ばれない)
  const pointAt = (r, fraction) => ({ x: box.left + r.left + r.width * fraction, y: box.top + r.top + r.height * fraction });
  const chars = [];
  const walker = doc.createTreeWalker(doc.getElementById('epub-content-wrapper'), NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest('rt, rp, h2')) continue;
    for (let i = 0; i < node.length; i++) chars.push({ node, i });
  }
  for (let start = 0; start + ${length} <= chars.length; start++) {
    const a = chars[start];
    const b = chars[start + ${length} - 1];
    if (!a.node.data[a.i].trim() || !b.node.data[b.i].trim()) continue;
    const first = rectOf(a.node, a.i);
    const last = rectOf(b.node, b.i);
    if (!onScreen(first) || !onScreen(last)) continue;
    const from = pointAt(first, 0.2);
    const to = pointAt(last, 0.75);
    const mouse = (p) => ({ bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 0, buttons: 1, view: window });
    const target = document.elementFromPoint(from.x, from.y);
    // 閉じかけのパネルが覆っている間は本文までドラッグが届かない。
    if (!target?.closest('.nav-zone')) continue;
    target.dispatchEvent(new MouseEvent('mousedown', mouse(from)));
    window.dispatchEvent(new MouseEvent('mousemove', mouse({ x: from.x + 3, y: from.y + 20 })));
    window.dispatchEvent(new MouseEvent('mousemove', mouse(to)));
    window.dispatchEvent(new MouseEvent('mouseup', mouse(to)));
    return frame.contentWindow.getSelection().toString();
  }
  return null;
})()`;
/**
 * 画面のページの、段落の切れ目の前の `before` 文字から後の `after` 文字までを、マウスでドラッグして
 * 選び、選んだ文字を返す。切れ目は、2 つの段落の間の空白だけの文字のかたまり。始めと終わりが画面に
 * 収まる切れ目を探す。
 */
const DRAG_ACROSS_PARAGRAPHS = (before, after) => `(() => {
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
  // 字の中の、流れの向き (縦書きは上から下、横書きは左から右) に \`fraction\` 進んだ点。キャレットは点に近い方の
  // 字の境に立つので、終わりの字を選ぶには、その字の半分より先まで引く (字の真ん中や上の端だと、その字は選ばれない)
  const pointAt = (r, fraction) => ({ x: box.left + r.left + r.width * fraction, y: box.top + r.top + r.height * fraction });
  const chars = [];
  const walker = doc.createTreeWalker(doc.getElementById('epub-content-wrapper'), NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest('rt, rp, h2')) continue;
    for (let i = 0; i < node.length; i++) chars.push({ node, i });
  }
  for (let at = 1; at + 1 < chars.length; at++) {
    const gap = chars[at];
    if (gap.node.data[gap.i].trim() || gap.node.parentElement.closest('p')) continue;
    const a = chars[at - ${before}];
    const b = chars[at + ${after}];
    if (!a || !b || !a.node.data[a.i].trim() || !b.node.data[b.i].trim()) continue;
    const first = rectOf(a.node, a.i);
    const last = rectOf(b.node, b.i);
    if (!onScreen(first) || !onScreen(last)) continue;
    const from = pointAt(first, 0.2);
    const to = pointAt(last, 0.75);
    const mouse = (p) => ({ bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 0, buttons: 1, view: window });
    const target = document.elementFromPoint(from.x, from.y);
    // 閉じかけのパネルが覆っている間は本文までドラッグが届かない。
    if (!target?.closest('.nav-zone')) continue;
    target.dispatchEvent(new MouseEvent('mousedown', mouse(from)));
    window.dispatchEvent(new MouseEvent('mousemove', mouse({ x: from.x + 3, y: from.y + 20 })));
    window.dispatchEvent(new MouseEvent('mousemove', mouse(to)));
    window.dispatchEvent(new MouseEvent('mouseup', mouse(to)));
    return frame.contentWindow.getSelection().toString();
  }
  return null;
})()`;
/** 画面のページで選んでいる文字 */
const SELECTED_TEXT = `${READING_FRAMES}.filter(${CHAPTER_LOADED})
  .map((f) => f.contentWindow.getSelection().toString())
  .find((text) => text) ?? ''`;
const SINGLE_BUTTON = ".display-panel.open .spread-mode-switcher .mode-button:nth-child(1)";

/** 「表示」のパネルを開く */
async function openDisplay() {
  await click(page, DISPLAY_BUTTON);
  await waitFor(page, `document.querySelector('.display-panel.open') !== null`);
}

/** 開いているパネルを Esc で閉じる */
async function closePanels() {
  await press(page, "Escape", { selector: "body" });
  await waitFor(page, `document.querySelector('.display-panel.open, .settings-panel.open, .sidebar.open') === null`);
}

/** 「表示」のパネルで、1 ページか見開きを選び、組み直した文書が出るまで待つ */
async function choosePages(button) {
  await openDisplay();
  const shouldWait = await page.evaluate(`(() => {
    const el = document.querySelector(${js(button)});
    return !!el && el.getAttribute('aria-pressed') !== 'true' && !document.querySelector('.epub-content .scroll-view');
  })()`);
  if (shouldWait) await page.evaluate(REMEMBER_BOOK_FRAMES);
  await click(page, button);
  if (shouldWait) await waitForBookView(page, { afterOpen: true });
  await closePanels();
}

/**
 * 今ある章の文書を覚えておく。本を開くと、アプリは同じ本でも開き直して文書を作り直すが、
 * それを始めるのは 2 つ目のインスタンスが本を渡し終えた少し後になる。覚えておかないと、
 * 開き直す前の画面 (同じ題名・読み込み済みの文書) で待ち終え、開き直しの途中で押したキーが
 * 捨てられる (読み込み中はページを送らない)
 */
async function waitForOpened(key) {
  await waitForBookView(page, { title: FIXTURE_BOOKS[key].title, afterOpen: true });
}

/** FIXTURE_BOOKS に無い、テストが書いた本を開き、その章の文書を出し終えるまで待つ */
async function openFile(file, title) {
  await page.evaluate(REMEMBER_BOOK_FRAMES);
  await openBook(file);
  await waitForBookView(page, { title, afterOpen: true });
}

/** 設定のファイル (settings.json) の欄。まだ書かれていなければ空 */
function readSettingsFile() {
  try {
    return JSON.parse(readFileSync(SETTINGS_FILE, "utf8")).sections ?? {};
  } catch {
    return {};
  }
}

/** 設定のファイルに、表示の設定が条件を満たして書かれるまで待つ (書くのは変えてから少し後) */
async function savedDisplay(condition) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const display = readSettingsFile().display;
    if (display && condition(display)) return display;
    if (Date.now() > deadline) throw new Error(`The display settings were not saved: ${JSON.stringify(display)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** 本ごとの設定のファイルの `books` が、条件を満たすまで待つ。ファイルが無ければ空 */
async function savedBookSettings(condition) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    let books = {};
    try {
      books = JSON.parse(readFileSync(BOOK_SETTINGS_FILE, "utf8")).books ?? {};
    } catch {
      // まだ書かれていない
    }
    if (condition(books)) return books;
    if (Date.now() > deadline) throw new Error(`The settings of the books were not as expected: ${JSON.stringify(books)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function open(key) {
  await page.evaluate(REMEMBER_BOOK_FRAMES);
  await openBook(key);
  await waitForOpened(key);
}

/**
 * 再起動の試験は通常の終了を待つ。SIGTERM では、WebKit の localStorage が画面上で
 * 変わっていてもファイルへ書かれる前に止まり、見開きの設定が前の値に戻ることがあった。
 * X11 と Windows では閉じる要求を送り、終了時の書き出しを待つ。
 */
async function closeForRestart() {
  // 途中の expect が落ちても stopApp まで進める。残ったアプリと page が、後の試験をまとめて落とすため。
  // 落ちたこと自体は、そのまま投げて見せる
  try {
    await page.close();
    if (!process.env.HYPRLAND_INSTANCE_SIGNATURE) {
      expect(closeWindow()).toBe(true);
      expect(await waitUntilExited()).toBe(true);
    }
  } finally {
    await stopApp();
  }
}

/**
 * 再起動の後の startApp に渡す時間の上限。再起動の試験の Vitest の時間切れ (120 秒) より短くする。
 * 閉じる側の待ちが最長で約 17 秒 (終了を待つ 10 秒 + stopApp の 5 + 2 秒)、起動の後に本を開く操作が
 * 数秒なので、80 秒なら 120 秒の前に startApp が `Last seen` とログの末尾つきで失敗する
 * (起動の通常は 10 秒ほど。既定の 15 分だと、Vitest の時間切れが先に来て手がかりが残らない)。
 */
const RESTART_START_TIMEOUT_MS = 80_000;

async function turn(key) {
  const before = await currentPage();
  await press(page, key, { selector: "body" });
  return waitFor(page, `${PAGE_LABELS}.current !== ${before} && ${PAGE_LABELS}.current`);
}

/**
 * 読書位置のファイルの、本の項目。最初のページから動いたことを記録するまで待つ。アプリは
 * 少し遅れて書くので、何度か見に行く。
 */
async function savedPosition(key, ready = (entry) => entry.chapterIndex > 0 || entry.pageInChapter > 0) {
  const file = path.join(FIXTURE_DIR, FIXTURE_BOOKS[key].file);
  const deadline = Date.now() + 10_000;
  for (;;) {
    let entry;
    try {
      entry = JSON.parse(readFileSync(READING_STATE_FILE, "utf8")).books[entryKey(file)];
    } catch {
      // まだ書かれていない
    }
    if (entry && ready(entry)) return entry;
    if (Date.now() > deadline) throw new Error(`No position saved for ${key}: ${JSON.stringify(entry)}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function goToTocEntry(index) {
  // サイドバーは滑って動く。開く前に、前のものが消えるのを待つ
  await waitFor(page, `document.querySelector('.sidebar.open, .sidebar-overlay.open') === null`);
  await click(page, TOC_BUTTON);
  await waitFor(page, `document.querySelector('.sidebar.open .toc-item:nth-child(${index}) > .toc-link') !== null`);
  await click(page, `.sidebar.open .toc-item:nth-child(${index}) > .toc-link`);
}

beforeAll(async () => {
  await stopApp();
  await startApp({ fixture: true });
  page = await connectApp();
  consoleWatch = await watchConsole(page);
}, 20 * 60_000);

// 前の試験が再起動の途中で落ちて、アプリや page が無いとき、続く試験が「The debugging connection is
// closing」でまとめて落ちるのを止める。普段と同じく前の設定を残して起動し直す (最初の失敗は、前の試験の
// 失敗として残る)
beforeEach(async () => {
  if (await isPageAlive(page)) return;
  await stopApp();
  await startApp({ keepData: true, timeoutMs: RESTART_START_TIMEOUT_MS });
  page = await connectApp();
}, 180_000);

// 失敗したテストの画面を残す (.agent-run/screenshots/e2e-failed-*.png。CI では log と一緒に上げる)
afterEach(async ({ task }) => {
  if (!page || task.result?.state !== "fail") return;
  const dir = path.join(RUN_DIR, "screenshots");
  mkdirSync(dir, { recursive: true });
  const name = task.name.replace(/[^\w]+/g, "-").slice(0, 60);
  const png = await page.screenshot().catch(() => null);
  if (png) writeFileSync(path.join(dir, `e2e-failed-${name}.png`), png);
});

afterAll(async () => {
  consoleWatch?.stop();
  await page?.close();
  await stopApp();
});

// WebKitGTK はインスペクタからの読み取りを拒むため、OS 側から読む。
// GTK の Python バインディングがない環境では、表示とコピー通知までを確かめる。
function readReportClipboard() {
  const options = { encoding: "utf8", timeout: 5000 };
  const result = process.platform === "win32"
    ? spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"], options)
    : spawnSync("python3", ["-c", [
      "import sys",
      "try:",
      "    import gi",
      "    gi.require_version('Gtk', '3.0')",
      "    from gi.repository import Gtk, Gdk",
      "except (ImportError, ValueError):",
      "    sys.exit(77)",
      "text = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD).wait_for_text()",
      "sys.stdout.write(text or '')",
    ].join("\n")], options);
  if (result.error?.code === "ENOENT" || result.status === 77) return null;
  if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr);
  // Get-Clipboard を実行した PowerShell 自身が付ける改行を一つ除く。
  return process.platform === "win32" ? result.stdout.replace(/\r?\n$/, "") : result.stdout;
}

describe("start", () => {
  test("shows the build version in settings and copies the report line", async () => {
    const { version } = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
    const label = `Hayate Reader ${version}`;
    await click(page, SETTINGS_BUTTON);
    try {
      await waitFor(page, `document.querySelector('.settings-panel.open .settings-version span')?.textContent === ${js(label)}`);
      await click(page, ".settings-version button");
      await waitFor(page, "document.querySelector('.notice-banner[role=status]') !== null");
      const clipboard = readReportClipboard();
      if (clipboard === null) {
        console.warn("Cannot read the OS clipboard here. The report format is covered by the Rust unit test.");
        return;
      }
      const [app, os, arch] = clipboard.split(" / ");
      const expectedArch = process.env.HAYATE_TARGET?.startsWith("i686-")
        ? "x86"
        : ({ x64: "x86_64", ia32: "x86", arm64: "aarch64" }[process.arch] ?? process.arch);
      expect(clipboard.split(" / ")).toHaveLength(3);
      expect(app).toBe(label);
      expect(os).toMatch(process.platform === "win32" ? /^Windows(?: [\d.]+)?$/ : /^Linux(?: \([^\r\n]+\))?$/);
      expect(arch).toBe(expectedArch);
    } finally {
      await page.evaluate("document.querySelector('.notice-banner button')?.click()");
      await click(page, ".settings-panel .close-button");
    }
  }, 30_000);

  test.skipIf(process.platform !== "linux")("restores the single WebKitGTK history item at startup", () => {
    const log = readFileSync(path.join(RUN_DIR, "app.log"), "utf8");
    expect(log.match(/Restored the single webview history item/g)).toEqual(["Restored the single webview history item"]);
  });

  test("shows the welcome screen with no recent books", async () => {
    expect(await page.evaluate(`document.querySelector('.welcome-screen') !== null`)).toBe(true);
    expect(await page.evaluate(`document.querySelectorAll('.recent-item').length`)).toBe(0);
  });

  test("shows two pages side by side by default, where the window is wide enough, and follows the system theme", async () => {
    await openDisplay();
    expect(await page.evaluate(`document.querySelector('${SPREAD_BUTTON}').getAttribute('aria-pressed')`)).toBe("true");
    // テーマはシステムの設定に従う (「自動」)。塗るのは、システムに合わせたライトかダーク
    expect(await page.evaluate(`document.querySelector('.display-panel.open .theme-tiles > .theme-option:nth-child(1)').getAttribute('aria-checked')`)).toBe("true");
    const systemDark = await page.evaluate(`matchMedia('(prefers-color-scheme: dark)').matches`);
    expect(await page.evaluate(`document.documentElement.dataset.theme`)).toBe(systemDark ? "dark" : "light");
    // ここからのテストは 1 ページずつ数える
    await click(page, SINGLE_BUTTON);
    await closePanels();
  });
});

describe("vertical, right to left", () => {
  test("opens vertical with its ruby", async () => {
    await open("vertical");
    expect(await page.evaluate(`document.querySelector('.viewer-container.vertical') !== null`)).toBe(true);
    expect(await page.evaluate(`document.querySelector('.position-slider-container.rtl') !== null`)).toBe(true);
    expect(await page.evaluate(VISIBLE_TEXT)).toContain("第一章");
    expect(
      await page.evaluate(
        `${READING_FRAMES}.filter(${CHAPTER_LOADED}).some((f) => f.contentDocument.querySelector('ruby rt')?.textContent === 'はやて')`,
      ),
    ).toBe(true);
    expect(await totalPages()).toBeGreaterThan(3);
  });

  test("ArrowLeft goes forward and ArrowRight back, since the pages turn right to left", async () => {
    expect(await currentPage()).toBe(1);
    expect(await turn("ArrowLeft")).toBe(2);
    expect(await turn("ArrowLeft")).toBe(3);
    expect(await turn("ArrowRight")).toBe(2);
  });

  test("writes the position to the file shared with Hayate Library", async () => {
    // 前の試験は 1→2→3→2 ページ目と動いた。途中の位置 (3 ページ目) ではなく、いまの 2 ページ目に
    // 書き変わるまで待つ
    const entry = await savedPosition("vertical", (e) => e.chapterIndex === 0 && e.pageInChapter === 1);
    expect(entry).toMatchObject({ title: FIXTURE_BOOKS.vertical.title, chapterIndex: 0, pageInChapter: 1 });
    expect(entry.progress).toBeGreaterThan(0);
    // 章の中の場所も。文字サイズを変えても残る
    expect(entry.chapterProgress).toBeGreaterThan(0);
  });

  test("the table of contents jumps to a chapter", async () => {
    await goToTocEntry(3);
    await waitFor(page, `${VISIBLE_TEXT}.includes('第三章')`);
    expect(await page.evaluate(`document.querySelector('.sidebar.open') === null`)).toBe(true);
  });

  test("clicking the illustration enlarges it, and Escape closes it", async () => {
    await goToTocEntry(2);
    const point = await findIllustrationPoint('img[alt="挿絵"]', 600, "ArrowLeft");
    // 画像は本から返し、ページの中に base64 で持たない
    const images = await page.evaluate(VISIBLE_IMAGES);
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) {
      expect(image.src).toMatch(RESOURCE_URL);
      expect(image.loaded).toBe(true);
    }

    await clickAt(page, point.x, point.y);
    await waitFor(page, `document.querySelector('.image-viewer .image-viewer-picture') !== null`);

    await press(page, "Escape", { selector: "body" });
    await waitFor(page, `document.querySelector('.image-viewer') === null`);
  });

  test("Ctrl+F searches the text and a result opens its page with the words selected", async () => {
    await press(page, "f", { selector: "body", ctrl: true });
    await waitFor(page, `document.querySelector('.sidebar.open .search-input') === document.activeElement`);
    await fill(page, ".search-input", "稜線");
    await click(page, ".search-button");
    await waitFor(page, `document.querySelectorAll('.search-hit').length > 1`, { timeoutMs: 20_000 });

    // 最後の章の最初の一致。移動の先 (本の最後のページにはしない。
    // 読み終えたことになってしまう)
    const before = await currentPage();
    await page.evaluate(`[...document.querySelectorAll('.search-hit')]
      .find((hit) => hit.querySelector('.search-hit-section')?.textContent.startsWith('第三章'))
      .click()`);
    await waitFor(
      page,
      `${READING_FRAMES}.filter(${CHAPTER_LOADED})
        .some((f) => f.contentWindow.getSelection()?.toString() === '稜線')`,
    );
    expect(await currentPage()).not.toBe(before);
    expect(await page.evaluate(VISIBLE_TEXT)).toContain("第三章");

    await click(page, ".sidebar-overlay.open", { force: true });
    await waitFor(page, `document.querySelector('.sidebar.open') === null`);
    // Backspace で検索を始めた場所に戻る
    await press(page, "Backspace", { selector: "body" });
    await waitFor(page, `${PAGE_LABELS}.current === ${before}`);
  });

  test("a search that finds nothing says so, and leaves the page where it was", async () => {
    const before = await currentPage();
    await press(page, "f", { selector: "body", ctrl: true });
    await waitFor(page, `document.querySelector('.sidebar.open .search-input') === document.activeElement`);
    await fill(page, ".search-input", "本にない言葉");
    await click(page, ".search-button");
    await waitFor(
      page,
      `document.querySelectorAll('.search-hit').length === 0 && document.querySelector('.sidebar.open .toc-empty') !== null`,
      { timeoutMs: 20_000 },
    );
    expect(await page.evaluate(`document.querySelector('.search-summary')`)).toBeNull();
    await closePanels();
    expect(await currentPage()).toBe(before);
  });
});

describe("notes, keys and settings", () => {
  /** 選んだ言葉の検索のテストが、検索の欄に最後に入れた言葉 */
  let searchedWords = "";

  test("m writes a note on the page, which the bookmark list and the shared file keep", async () => {
    await press(page, "m", { selector: "body" });
    await waitFor(page, `document.querySelector('.note-input') === document.activeElement`);
    await fill(page, ".note-input", "ここを読み返す\n二行目");
    await click(page, ".note-actions .primary-button");
    await waitFor(page, `document.querySelector('.note-dialog') === null`);

    // メモのボタンが、ページにメモがあると示す
    await waitFor(page, `document.querySelector('header.toolbar .toolbar-button.icon-only.active svg path[d="M12 20h9"]') !== null`);
    const bookmarks = await savedBookmarks("vertical", (marks) => marks.some((mark) => mark.note));
    expect(bookmarks.find((mark) => mark.note).note).toBe("ここを読み返す\n二行目");

    await click(page, TOC_BUTTON);
    await click(page, ".sidebar.open .sidebar-tab:nth-child(2)");
    await waitFor(page, `document.querySelector('.sidebar.open .bookmark-note')?.textContent === ${js("ここを読み返す\n二行目")}`);
    // 目次のボタンは最後に選んだタブで開く。目次のタブにしておく
    await click(page, ".sidebar.open .sidebar-tab:nth-child(1)");
    await click(page, ".sidebar-overlay.open", { force: true });
    await waitFor(page, `document.querySelector('.sidebar.open') === null`);
  });

  test("b on a page with a note opens the note rather than throwing it away", async () => {
    await press(page, "b", { selector: "body" });
    await waitFor(page, `document.querySelector('.note-dialog') !== null`);
    await press(page, "Escape", { selector: "body" });
    await waitFor(page, `document.querySelector('.note-dialog') === null`);
    await savedBookmarks("vertical", (marks) => marks.some((mark) => mark.note));
  });

  test("? lists the keyboard shortcuts", async () => {
    await press(page, "?", { selector: "body", shift: true });
    await waitFor(page, `document.querySelectorAll('.help-dialog .help-row').length > 5`);
    await press(page, "Escape", { selector: "body" });
    await waitFor(page, `document.querySelector('.help-dialog') === null`);
  });

  test("a right click gets no menu of the webview (its Reload closes the book), except over a field that takes text", async () => {
    // 既定のメニュー (戻る・進む・再読み込み) は、contextmenu の既定の動きを止めると出ない
    // (src/contextMenu.ts)。本物のメニューは出せないので、イベントが止められたかを見る
    const prevented = (selector) =>
      page.evaluate(`(() => {
        const el = document.querySelector(${js(selector)});
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 300, clientY: 300 });
        el.dispatchEvent(event);
        return event.defaultPrevented;
      })()`);
    expect(await prevented(".nav-zone")).toBe(true);
    expect(await prevented(".toolbar-button")).toBe(true);
    expect(await prevented("body")).toBe(true);
    // Shift を押した右クリックは、開発版だけ既定のメニューを残す (インスペクタを開くため)
    expect(
      await page.evaluate(`(() => {
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, shiftKey: true });
        document.body.dispatchEvent(event);
        return event.defaultPrevented;
      })()`),
    ).toBe(false);
    // 文字を入力する欄では、コピーや貼り付けのために残す
    await press(page, "f", { selector: "body", ctrl: true });
    await waitFor(page, `document.querySelector('.sidebar.open .search-input') === document.activeElement`);
    expect(await prevented(".search-input")).toBe(false);
    await press(page, "Escape", { selector: "body" });
    await waitFor(page, `document.querySelector('.sidebar.open') === null`);
  });

  test("the settings panel shows the licenses of the app and of what it includes", async () => {
    await click(page, SETTINGS_BUTTON);
    await waitFor(page, `document.querySelector('.settings-panel.open') !== null`);
    await click(page, ".settings-panel.open .settings-links .secondary-button:nth-child(2)");
    await waitFor(
      page,
      "[...document.querySelectorAll('.licenses-dialog .licenses-text')].some((text) => text.textContent.includes('Third-party software notices'))",
    );
    const first = await page.evaluate("document.querySelector('.licenses-dialog .licenses-text')?.textContent ?? ''");
    expect(first.startsWith("MIT License")).toBe(true);
    // Esc は上に重なったライセンスを先に閉じ、次の Esc で設定のパネルを閉じる
    await press(page, "Escape", { selector: "body" });
    await waitFor(page, "document.querySelector('.licenses-dialog') === null");
    expect(await page.evaluate("document.querySelector('.settings-panel.open') !== null")).toBe(true);
    await closePanels();
  });

  test("Escape closes the contents and the display panel", async () => {
    await click(page, TOC_BUTTON);
    await waitFor(page, `document.querySelector('.sidebar.open') !== null`);
    await closePanels();
    await openDisplay();
    await closePanels();
  });

  test("a theme chosen in the display panel colours the page, and is kept", async () => {
    const pageColour = inVisibleFrame(`win.getComputedStyle(doc.body).backgroundColor`);
    const before = await page.evaluate(pageColour);
    await openDisplay();
    // 自動・ライト・セピア・ダークの順
    await click(page, ".display-panel.open .theme-tiles > .theme-option:nth-child(3)");
    await waitFor(page, `document.documentElement.dataset.theme === 'sepia'`);
    await waitFor(page, `${pageColour} !== ${js(before)}`);
    expect((await savedDisplay((display) => display.theme === "sepia")).theme).toBe("sepia");

    await click(page, ".display-panel.open .theme-tiles > .theme-option:nth-child(1)");
    await waitFor(page, `document.documentElement.dataset.theme !== 'sepia'`);
    await waitFor(page, `${pageColour} === ${js(before)}`);
    expect((await savedDisplay((display) => display.theme === "auto")).theme).toBe("auto");
    await closePanels();
  });

  test("the fonts bundled with the app load in the page when chosen", async () => {
    // 章は blob: の文書なので、同梱したフォントはアプリの URL から読む (theme/bundledFonts.ts)。
    // webview の CSP (font-src 'self') と、blob: の文書からの読み込みが通るかを確かめる。
    // 読書 UD明朝・読書 UDゴシック・倫明朝の順 (useTheme.ts の FONT_OPTIONS)
    const bundled = [
      { nth: 1, id: "ud-mincho", family: "Dokusho UD Mincho" },
      { nth: 2, id: "ud-gothic", family: "Dokusho UD Gothic" },
      { nth: 3, id: "rin-mincho", family: "RinMincho" },
    ];
    // 終わりに既定のフォント (読書 UD明朝) に戻したら、組み直してページを数え終えるまで待つ。
    // 待たないと、次のテストが組み直しの途中のページを読む
    await waitFor(page, PAGES_COUNTED, { timeoutMs: 20_000 });
    const total = await totalPages();
    await openDisplay();
    // 落ちても表示パネルを閉じる (開いたままだと、後のテストがすべて落ちる)
    try {
      for (const { nth, id, family } of bundled) {
        await click(page, `.display-panel.open .font-options > .font-option:nth-child(${nth})`);
        // 名前の引用符は webview によって付かない (WebKitGTK は空白の無い名前を引用符なしで返す)
        await waitFor(
          page,
          inVisibleFrame(`win.getComputedStyle(doc.body).fontFamily.replace(/"/g, '').startsWith(${js(`${family},`)})`),
        );
        await waitFor(
          page,
          inVisibleFrame(`[...doc.fonts].some((f) => f.family.replace(/"/g, '') === ${js(family)} && f.status === 'loaded')`),
          { timeoutMs: 15_000 },
        );
        expect((await savedDisplay((display) => display.fontFamily === id)).fontFamily).toBe(id);
      }
      // 読書 UD明朝・読書 UDゴシックは、和文が全角で、欧字はプロポーショナル (BIZ UD の和文に
      // BIZ UDP の欧字を合わせたフォント)。webview でそのとおりに組まれるかを、字の幅で確かめる
      for (const { family } of bundled.slice(0, 2)) {
        const widths = await page.evaluate(
          inVisibleFrame(`(async () => {
            const font = '20px ' + ${js(JSON.stringify(family))};
            await doc.fonts.load(font, 'iWあ。');
            const ctx = doc.createElement('canvas').getContext('2d');
            ctx.font = font;
            const width = (text) => ctx.measureText(text).width;
            return { i: width('iiii'), W: width('WWWW'), kana: width('あ。') };
          })()`),
        );
        // 欧字が等幅なら同じ長さになる
        expect(widths.i, `${family} ${js(widths)}`).toBeLessThan(widths.W * 0.6);
        // 仮名と句点が全角 (字幅を詰める組み方なら、句点が詰まって 2 字分より狭い)
        expect(Math.abs(widths.kana - 40), `${family} ${js(widths)}`).toBeLessThan(0.5);
      }
    } finally {
      await click(page, ".display-panel.open .font-options > .font-option:nth-child(1)");
      await closePanels();
    }
    await waitFor(page, inVisibleFrame(`!win.getComputedStyle(doc.body).fontFamily.includes('RinMincho')`));
    await waitFor(page, `${PAGES_COUNTED} && Number(${PAGE_LABELS}.total) === ${total}`, { timeoutMs: 30_000 });
  });

  test("closed panels take no focus, and a panel hands the focus back when it closes", async () => {
    // 閉じたパネルの部品には Tab が入らない
    expect(await page.evaluate(`[...document.querySelectorAll('.sidebar, .display-panel, .settings-panel')].every((p) => p.inert)`)).toBe(
      true,
    );
    await page.evaluate(`document.querySelector('header.toolbar .display-button').focus()`);
    await openDisplay();
    await waitFor(page, `document.querySelector('.display-panel.open').contains(document.activeElement)`);
    await closePanels();
    await waitFor(page, `document.activeElement === document.querySelector('header.toolbar .display-button')`);
  });

  test("the wheel over the display panel scrolls the panel and leaves the page where it is", async () => {
    const before = await currentPage();
    await openDisplay();
    await page.evaluate(`(() => {
      const content = document.querySelector('.display-panel.open .settings-content');
      for (let i = 0; i < 3; i++) content.dispatchEvent(new WheelEvent('wheel', { deltaY: 300, bubbles: true }));
    })()`);
    // ホイールをまとめて数える時間 (WHEEL_SETTLE_MS) より長く待つ
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await currentPage()).toBe(before);
    await closePanels();
  });

  test("the contents mark the chapter being read", async () => {
    await click(page, TOC_BUTTON);
    await waitFor(page, `document.querySelectorAll('.sidebar.open .toc-link.current').length === 1`);
    expect(await page.evaluate(`document.querySelector('.sidebar.open .toc-link.current').getAttribute('aria-current')`)).toBe(
      "location",
    );
    await closePanels();
  });

  test("the strip under the page shows how far into the book the page is", async () => {
    await waitFor(page, `/^\\d+%$/.test(document.querySelector('.reading-status-percent')?.textContent ?? '')`);
  });

  test("dragging over the text selects it, and the menu highlights it", async () => {
    // 文字のあるページ (上のメモのテストで画像が画面に残っていることがある)
    await goToTocEntry(3);
    await waitFor(page, `${VISIBLE_TEXT}.includes('第三章')`);
    // 章を組み終えたら、ドラッグする言葉が画面にある
    const words = await waitFor(page, DRAG_OVER_TEXT(8));
    await waitFor(page, `document.querySelector('.selection-menu') !== null`);
    await click(page, ".selection-menu .selection-color:nth-child(2)");
    await waitFor(page, `document.querySelector('.selection-menu') === null`);

    const [highlight] = await savedHighlights("vertical", (marks) => marks.length === 1);
    expect(highlight.text.length).toBeGreaterThan(0);
    // ドラッグした言葉の全部 (終わりの字まで) が選ばれて、マーカーになる
    expect(highlight.text).toBe(words);
    expect(highlight.color).toBe("green");
    // 本のマークアップを変えずに、ページの上に描く
    await waitFor(
      page,
      inVisibleFrame(`win.CSS.highlights.get('hayate-green') && [...win.CSS.highlights.get('hayate-green')].length === 1`),
    );

    await click(page, TOC_BUTTON);
    await click(page, ".sidebar.open .sidebar-tab:nth-child(3)");
    await waitFor(page, `document.querySelector('.sidebar.open .highlight-text')?.textContent === ${js(highlight.text)}`);
    await click(page, ".sidebar.open .sidebar-tab:nth-child(1)");
    await click(page, ".sidebar-overlay.open", { force: true });
    await waitFor(page, `document.querySelector('.sidebar.open') === null`);
  });

  test("clicking a highlight gives it another colour and a note, and removes it", async () => {
    // 画面のマーカーの最初の行の真ん中 (ウィンドウの座標)。閉じていくパネルの覆いがまだ
    // 残っている間は、クリックがページに届かないので待つ
    const highlightAt = `(() => {
      const frame = ${READING_FRAMES}.filter(${CHAPTER_LOADED})
        .find((f) => f.contentWindow.CSS?.highlights?.size > 0);
      if (!frame) return null;
      const [range] = [...frame.contentWindow.CSS.highlights.values()].flatMap((h) => [...h]);
      const r = range.getClientRects()[0];
      const f = frame.getBoundingClientRect();
      const point = { x: Math.round(f.left + r.left + r.width / 2), y: Math.round(f.top + r.top + r.height / 2) };
      return document.elementFromPoint(point.x, point.y)?.closest('.nav-zone') ? point : null;
    })()`;
    // マーカーのメニューは、今の色を押した状態で出す。パネルを閉じて本文の幅が変わると、章を
    // 組み直している間はクリックが何もしない (ページも送らない)。組み終えるまで押し直す
    const menuShown = `document.querySelector('.selection-menu .selection-color[aria-pressed="true"]') !== null`;
    const openMenu = async () => {
      const deadline = Date.now() + 20_000;
      while (!(await page.evaluate(menuShown))) {
        if (Date.now() > deadline) throw new Error("The menu of the highlight did not open");
        const point = await waitFor(page, highlightAt);
        await clickAt(page, point.x, point.y);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    };

    await openMenu();
    await click(page, ".selection-menu .selection-color:nth-child(4)");
    await savedHighlights("vertical", (marks) => marks.length === 1 && marks[0].color === "pink");
    await waitFor(page, inVisibleFrame(`!!win.CSS.highlights.get('hayate-pink') && !win.CSS.highlights.get('hayate-green')`));

    await openMenu();
    await click(page, ".selection-menu .selection-action:not(.danger)");
    await waitFor(page, `document.querySelector('.note-input') === document.activeElement`);
    await fill(page, ".note-input", "マーカーに書いたメモ");
    await click(page, ".note-actions .primary-button");
    await savedHighlights("vertical", (marks) => marks[0]?.note === "マーカーに書いたメモ");

    await openMenu();
    await click(page, ".selection-menu .selection-action.danger");
    await savedHighlights("vertical", (marks) => marks.length === 0);
    await waitFor(page, inVisibleFrame(`win.CSS.highlights.size === 0`));
    // 消した印は、ほかの端末から戻ってこないよう覚えておく
    const file = path.join(FIXTURE_DIR, FIXTURE_BOOKS.vertical.file);
    expect(JSON.parse(readFileSync(annotationsFile(file), "utf8")).deleted.length).toBeGreaterThan(0);

    // 後のテストのために、マーカーを引き直す
    await waitFor(page, DRAG_OVER_TEXT(8));
    await click(page, ".selection-menu .selection-color:nth-child(2)");
    await savedHighlights("vertical", (marks) => marks.length === 1);
  });

  test("the menu of a selection searches the book for it, and Backspace goes back to where the search began", async () => {
    // 前のテストで開いた状態から。選んだ言葉は、ほかの章にも何度も出てくる
    await closePanels();
    const before = await currentPage();
    const chapter = await page.evaluate(inVisibleFrame("doc.title"));
    const dragged = await waitFor(page, DRAG_OVER_TEXT(8));
    const words = (await page.evaluate(SELECTED_TEXT)).trim();
    expect(words).toBe(dragged.trim());
    expect(words.length).toBeGreaterThan(3);
    await waitFor(page, `document.querySelector('.selection-menu .search-book') !== null`);
    await click(page, ".selection-menu .search-book");
    // 検索のタブが開き、選んだ言葉が欄に入って、探し始めている
    await waitFor(page, `document.querySelector('.sidebar.open .sidebar-tab[aria-selected="true"]')?.textContent === 'Search'`);
    await waitFor(page, `document.querySelector('.sidebar.open .search-input') === document.activeElement`);
    expect(await page.evaluate(`document.querySelector('.search-input').value`)).toBe(words);
    await waitFor(page, `document.querySelector('.selection-menu') === null`);
    await waitFor(page, `document.querySelectorAll('.search-hit').length > 1`, { timeoutMs: 20_000 });

    // ほかの章の一致を開き、検索を始めた場所に戻る
    await page.evaluate(`[...document.querySelectorAll('.search-hit')]
      .find((hit) => hit.querySelector('.search-hit-section')?.textContent.startsWith('第一章'))
      .click()`);
    await waitFor(page, `${VISIBLE_TEXT}.includes('第一章')`);
    await click(page, ".sidebar-overlay.open", { force: true });
    await waitFor(page, `document.querySelector('.sidebar.open') === null`);
    await press(page, "Backspace", { selector: "body" });
    await waitFor(page, `${PAGE_LABELS}.current === ${before}
      && ${inVisibleFrame("doc.title")} === ${js(chapter)}`);
  });

  test("Ctrl+F and / put the selected words in the search box, and leave it alone when nothing is selected", async () => {
    const dragged = await waitFor(page, DRAG_OVER_TEXT(6));
    const words = (await page.evaluate(SELECTED_TEXT)).trim();
    expect(words).toBe(dragged.trim());
    expect(words.length).toBeGreaterThan(3);
    await waitFor(page, `document.querySelector('.selection-menu') !== null`);
    await press(page, "f", { selector: "body", ctrl: true });
    await waitFor(page, `document.querySelector('.sidebar.open .search-input') === document.activeElement`);
    expect(await page.evaluate(`document.querySelector('.search-input').value`)).toBe(words);
    expect(await page.evaluate(`document.querySelector('.selection-menu')`)).toBeNull();
    await waitFor(page, `document.querySelectorAll('.search-hit').length > 1`, { timeoutMs: 20_000 });
    await closePanels();

    // 選んでいなければ、今までどおり (欄は前の言葉のまま)
    await press(page, "/", { selector: "body" });
    await waitFor(page, `document.querySelector('.sidebar.open .search-input') === document.activeElement`);
    expect(await page.evaluate(`document.querySelector('.search-input').value`)).toBe(words);
    await closePanels();

    // 別の言葉を選んで / を押すと、欄の言葉が替わる (閉じた検索のタブの欄が、まだ残っていても)
    const draggedAgain = await waitFor(page, DRAG_OVER_TEXT(5));
    searchedWords = (await page.evaluate(SELECTED_TEXT)).trim();
    expect(searchedWords).toBe(draggedAgain.trim());
    expect(searchedWords.length).toBeGreaterThan(2);
    await waitFor(page, `document.querySelector('.selection-menu') !== null`);
    await press(page, "/", { selector: "body" });
    await waitFor(page, `document.querySelector('.search-input')?.value === ${js(searchedWords)}`);
    await closePanels();
  });

  test("a selection too long to search for has no search button, and Ctrl+F opens the search as usual", async () => {
    const words = await waitFor(page, DRAG_OVER_CHARS(110));
    expect(Array.from(words.trim()).length).toBeGreaterThan(100);
    await waitFor(page, `document.querySelector('.selection-menu') !== null`);
    expect(await page.evaluate(`document.querySelector('.selection-menu .search-book')`)).toBeNull();
    await press(page, "f", { selector: "body", ctrl: true });
    await waitFor(page, `document.querySelector('.sidebar.open .search-input') === document.activeElement`);
    // 欄は前の言葉のまま (前のテストで入れたもの)
    expect(await page.evaluate(`document.querySelector('.search-input').value`)).toBe(searchedWords);
    await closePanels();
  });

  test("a selection across two paragraphs searches the book for the words with the break between them", async () => {
    // 段落の間の改行は、検索の言葉では空白 1 つになる。本文の側は改行そのままなので、
    // 空白を本文の空白の連なりに当てないと、自分の選んだ言葉が 0 件になる
    const words = await waitFor(page, DRAG_ACROSS_PARAGRAPHS(6, 6));
    expect(words.trim().length).toBeGreaterThan(8);
    expect(words).toMatch(/\s/);
    await waitFor(page, `document.querySelector('.selection-menu .search-book') !== null`);
    await click(page, ".selection-menu .search-book");
    await waitFor(page, `document.querySelector('.sidebar.open .search-input') === document.activeElement`);
    const query = await page.evaluate(`document.querySelector('.search-input').value`);
    expect(query).toMatch(/ /);
    expect(query).not.toMatch(/[\r\n]/);
    await waitFor(page, `document.querySelectorAll('.search-hit').length > 0`, { timeoutMs: 20_000 });
    await closePanels();
  });

  test("b marks a page without a note, and b again takes the mark off", async () => {
    await turn("ArrowLeft");
    const before = (await savedBookmarks("vertical", () => true)).length;
    await press(page, "b", { selector: "body" });
    const marks = await savedBookmarks("vertical", (saved) => saved.length === before + 1);
    const added = marks.find((mark) => !mark.note && mark.chapterIndex === 2);
    expect(added).toBeTruthy();
    expect(added.excerpt.length).toBeGreaterThan(0);
    await press(page, "b", { selector: "body" });
    await savedBookmarks("vertical", (saved) => saved.length === before);
    await turn("ArrowRight");
  });

  test("says how much of the chapter and the book is left", async () => {
    const pace = await page.evaluate(`document.querySelector('.position-pace')?.textContent ?? ''`);
    expect(pace).toMatch(/\d/);
  });

  test("hiding ruby takes the readings off the page, and showing it puts them back", async () => {
    const rubyShown = inVisibleFrame(`[...doc.querySelectorAll('rt')].some((rt) => win.getComputedStyle(rt).display !== 'none')`);
    await goToTocEntry(1);
    await waitFor(page, rubyShown);
    // 「表示」のパネルはページを暗くしないので、開いたまま本文の変わり方を見られる
    await openDisplay();
    const checkbox = ".display-panel.open #show-ruby-checkbox";
    await click(page, checkbox);
    await waitFor(page, `!${rubyShown}`);
    await click(page, checkbox);
    await waitFor(page, rubyShown);
    await closePanels();
    // 本を最初のページより先にしておく。次の起動はそこで本を見つける前提
    await turn("ArrowLeft");
  });
});

describe("horizontal, left to right", () => {
  test("opens horizontal and ArrowRight goes forward", async () => {
    await open("horizontal");
    expect(await page.evaluate(`document.querySelector('.viewer-container.horizontal') !== null`)).toBe(true);
    expect(await page.evaluate(`document.querySelector('.position-slider-container.rtl') === null`)).toBe(true);
    expect(await page.evaluate(VISIBLE_TEXT)).toContain("Chapter 1: Departure");
    expect(await currentPage()).toBe(1);
    expect(await turn("ArrowRight")).toBe(2);
  });

  test("a note reference shows its note beside it, from another chapter or the same one", async () => {
    await turn("ArrowLeft");
    const popupText = `(document.querySelector('.footnote-popup .footnote-body')?.innerText ?? '')`;

    // 後注。最後の章から読む。ページはめくらない
    await clickReadingElement('a[href="ch3.xhtml#note-1"]');
    await waitFor(page, `${popupText}.includes('The log is kept in the chart room.')`);
    expect(await currentPage()).toBe(1);
    await press(page, "Escape", { selector: "body" });
    await waitFor(page, `document.querySelector('.footnote-popup') === null`);

    // 同じ章を指す <sup> の番号。ルビの読みは除く
    await clickReadingElement('a[href="#fn-2"]');
    await waitFor(page, `${popupText}.includes('In pencil, always.')`);
    expect(await page.evaluate(`${popupText}.includes('ALWAYS')`)).toBe(false);

    // 「注へ移動」でそこへ行き、Backspace で戻る
    await click(page, ".footnote-popup .footnote-actions button:first-child");
    await waitFor(page, `document.querySelector('.footnote-popup') === null`);
    await press(page, "Backspace", { selector: "body" });
    await waitFor(page, `${PAGE_LABELS}.current === 1`);
    await turn("ArrowRight");
  });

  test("a two-page spread shows two pages side by side and turns two at a time", async () => {
    // ページは今も 1 枚ずつ数える。見開きはそのうちの 2 枚を出す
    const visibleFrames = `${READING_FRAMES}.filter(${CHAPTER_LOADED}).length`;
    expect(await page.evaluate(visibleFrames)).toBe(1);

    await choosePages(SPREAD_BUTTON);
    await waitFor(page, `${visibleFrames} === 2`);
    // 枠は、ページ番号が追いつく少し前に入れ替わる。左から右の見開きは奇数の
    // ページから始まる
    await waitFor(page, `${PAGE_LABELS}.current % 2 === 1`);
    const before = await currentPage();
    expect(await turn("ArrowRight")).toBe(before + 2);

    await choosePages(SINGLE_BUTTON);
    await waitFor(page, `${visibleFrames} === 1`);
  });

  test("stays with the words being read when the font size changes", async () => {
    // 画面にある、章の本文の文字 (src/reader/textPosition.ts)
    const onScreen = `import('/src/reader/textPosition.ts').then((m) => m.visibleTextRange(
      ${READING_FRAMES}.filter(${CHAPTER_LOADED})))`;
    const counted = PAGES_COUNTED;
    await waitFor(page, counted, { timeoutMs: 20_000 });
    while ((await currentPage()) < 6) await turn("ArrowRight");
    const before = { page: await currentPage(), total: await totalPages(), text: await page.evaluate(onScreen) };

    // スライダーをドラッグしたときのように、いくつかの大きさを経る。どの大きさでも、
    // ページの始まりの文字が画面に残り、少しずつ前へ戻っていかない
    for (const size of ["30", "14", "26"]) {
      const total = await totalPages();
      await fill(page, ".size-slider", size);
      await waitFor(page, `${counted} && Number(${PAGE_LABELS}.total) !== ${total}`, { timeoutMs: 30_000 });
      const text = await page.evaluate(onScreen);
      expect(text.start).toBeLessThanOrEqual(before.text.start);
      expect(text.end).toBeGreaterThanOrEqual(before.text.start);
    }

    // 始めの大きさに戻すと、また同じページになる
    await fill(page, ".size-slider", "18");
    await waitFor(page, `${counted} && Number(${PAGE_LABELS}.total) === ${before.total}`, { timeoutMs: 30_000 });
    expect(await currentPage()).toBe(before.page);
    expect(await page.evaluate(onScreen)).toEqual(before.text);
  });
});

describe("margins and letter spacing", () => {
  test("a wider margin moves the text in from the edges, and back", async () => {
    const padding = inVisibleFrame(`win.getComputedStyle(doc.getElementById('epub-content-wrapper')).paddingLeft`);
    expect(await page.evaluate(padding)).toBe("32px");
    await fill(page, "#margin-slider", "80");
    await waitFor(page, `${padding} === '80px'`, { timeoutMs: 20_000 });
    await fill(page, "#margin-slider", "32");
    await waitFor(page, `${padding} === '32px'`, { timeoutMs: 20_000 });
  });

  test("letter spacing spaces the text out, and none leaves the book as it was", async () => {
    const spacing = inVisibleFrame(`win.getComputedStyle(doc.querySelector('#epub-content-wrapper p')).letterSpacing`);
    await fill(page, "#letter-spacing-slider", "0.1");
    await waitFor(page, `${spacing} !== 'normal' && ${spacing} !== '0px'`, { timeoutMs: 20_000 });
    await fill(page, "#letter-spacing-slider", "0");
    await waitFor(page, `${spacing} === 'normal' || ${spacing} === '0px'`, { timeoutMs: 20_000 });
  });

  test("the middle margin closes up a spread, and pages can widen to the window", async () => {
    // 画面の枠 (左から右)。余白と幅
    const panes = `JSON.stringify(${READING_FRAMES}.filter(${CHAPTER_LOADED})
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
      .map((f) => {
        const style = f.contentWindow.getComputedStyle(f.contentDocument.getElementById('epub-content-wrapper'));
        return [style.paddingLeft, style.paddingRight, Math.round(f.getBoundingClientRect().width)];
      }))`;
    // 中央の余白は、見開きのときだけ見える
    expect(await page.evaluate(`document.querySelector('#gutter-slider')`)).toBeNull();
    await openDisplay();
    await click(page, SPREAD_BUTTON);
    await waitFor(page, `JSON.parse(${panes}).length === 2`);

    // 横書きのページは、0 でも間に 2 字 (36px) をあける。あけないと行が 1 行に読める
    await fill(page, "#gutter-slider", "0");
    await waitFor(page, `(([l, r]) => l[1] === '18px' && r[0] === '18px' && l[0] === '32px' && r[1] === '32px')(JSON.parse(${panes}))`, {
      timeoutMs: 20_000,
    });

    // ウィンドウの幅だが、横書きの 1 行は 18px の文字で 40 字まで。本文が 720px と、
    // その横の余白
    const width = await page.evaluate(`document.querySelector('.epub-content').clientWidth`);
    const widest = 40 * 18 + 32 + 18;
    await click(page, "#page-width-window");
    await waitFor(
      page,
      `JSON.parse(${panes}).every(([, , w]) => Math.abs(w - ${Math.min(width / 2, widest)}) <= 1)`,
      { timeoutMs: 20_000 },
    );

    await fill(page, "#gutter-slider", "64");
    await click(page, SINGLE_BUTTON);
    await closePanels();
    await waitFor(
      page,
      `(([p]) => p && Math.abs(p[2] - ${Math.min(width, widest - 18 + 32)}) <= 1 && p[0] === '32px')(JSON.parse(${panes}))`,
      { timeoutMs: 20_000 },
    );
    await click(page, "#page-width-book");
    await waitFor(page, `JSON.parse(${panes})[0][2] < ${Math.min(width, widest - 18 + 32) - 1}`, { timeoutMs: 20_000 });
  });
});

describe("links in the text", () => {
  /** 画面の章の文書の題名 */
  const TITLE = inVisibleFrame("doc.title");
  /** ページの上の知らせの文字 */
  const NOTICE = `(document.querySelector('.notice-banner')?.innerText ?? '')`;
  const BACK_BUTTON = `header.toolbar button[aria-label^="Back to where you jumped"]`;
  /** 章の文書がどこかへ移っていない (blob: の文書のまま) */
  const FRAMES_STAY = `[...document.querySelectorAll('.epub-content iframe')]
    .every((f) => f.contentWindow.location.protocol === 'blob:' && f.sandbox.value === 'allow-same-origin')`;

  /** 本を開いて 1 ページずつにし、目次のページから始める */
  async function openLinks(key) {
    await open(key);
    await choosePages(SINGLE_BUTTON);
    await goToTocEntry(1);
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[0])}`);
  }

  /**
   * 目次のページ、章をまたぐ相互参照、同じ章の中のリンク。移ったら戻るの履歴に入り、キーとボタンの
   * どちらでも元の場所に戻れる。注の番号は今までどおり注を出す。
   */
  async function followLinks(key, end, late) {
    await openLinks(key);

    // 本の中に置かれた目次のページから、第一章へ
    await clickReadingElement("#toc-first");
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[1])}`);
    const start = await currentPage();

    // 章をまたぐ相互参照は、ほかの章の途中 (終わりの段落) へ移る
    await clickReadingElement("#cross-ref");
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[2])} && ${VISIBLE_TEXT}.includes(${js(late)})`);
    // Backspace で元の場所 (リンクのあったページ) に戻る
    await press(page, "Backspace", { selector: "body" });
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[1])} && ${PAGE_LABELS}.current === ${start}`);

    // 同じ章の中のリンクは、ページだけを替える。戻るボタンで戻る
    await clickReadingElement("#to-end");
    await waitFor(page, `${VISIBLE_TEXT}.includes(${js(end)})`);
    expect(await currentPage()).toBeGreaterThan(start);
    await click(page, BACK_BUTTON);
    await waitFor(page, `${PAGE_LABELS}.current === ${start}`);

    // 目次へ戻るリンク → 戻る
    await clickReadingElement("#to-toc");
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[0])}`);
    await press(page, "Backspace", { selector: "body" });
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[1])} && ${PAGE_LABELS}.current === ${start}`);

    // 注の番号は、今までどおり注をその場に出す (移動しない)
    await clickReadingElement("#same-note");
    await waitFor(page, `document.querySelector('.footnote-popup .footnote-body') !== null`);
    expect(await currentPage()).toBe(start);
    await press(page, "Escape", { selector: "body" });
    await waitFor(page, `document.querySelector('.footnote-popup') === null`);
  }

  /** 本の外へのリンクは開かず、アドレスを示す。壊れたリンクは見つからないと知らせる。どちらもページは動かない */
  async function outsideAndBroken(key) {
    await open(key);
    await choosePages(SINGLE_BUTTON);
    await goToTocEntry(2);
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[1])}`);
    const start = await currentPage();
    await clickReadingElement("#outside");
    await waitFor(page, `${NOTICE}.includes('https://example.com/outside?q=1')`);
    // アドレスは文字として出る (要素にはならない)
    expect(await page.evaluate(`document.querySelector('.notice-banner .notice-address')?.textContent`)).toBe(
      "https://example.com/outside?q=1",
    );
    expect(await currentPage()).toBe(start);
    await clickReadingElement("#broken");
    await waitFor(page, `${NOTICE}.includes('not found in this book')`);
    expect(await currentPage()).toBe(start);
    // 文書も、どこへも移っていない (blob: のまま、sandbox もそのまま)
    expect(await page.evaluate(FRAMES_STAY)).toBe(true);
    await click(page, ".notice-banner .chapter-error-close");
    await waitFor(page, `document.querySelector('.notice-banner') === null`);
  }

  test("in a vertical book, a link in the contents or the text moves there, and Back returns", async () => {
    await followLinks("linksVertical", "章の終わりの段落", "第二章の終わりの段落");
  });

  test("in a vertical book, a link outside the book shows its address and a broken link says so", async () => {
    await outsideAndBroken("linksVertical");
  });

  test("in a horizontal book, a link in the contents or the text moves there, and Back returns", async () => {
    await followLinks("linksHorizontal", "The last paragraph of this chapter.", "The last paragraph of Chapter 2.");
  });

  test("in a horizontal book, a link outside the book shows its address and a broken link says so", async () => {
    await outsideAndBroken("linksHorizontal");
  });

  /**
   * キーだけで、ページのリンクと注の番号を選んで開く (f で入り、Tab・Shift+Tab で選び、Enter で開き、
   * Esc で抜ける)。クリックと同じ処理を通るので、移動・「戻る」の履歴・アドレスの知らせ・注の窓が同じ。
   * マーカーを引く試験より前に置く (マーカーのかかったリンクは、押しても開かずマーカーのメニューが開く)。
   */
  async function keyboardLinks(key) {
    const TEXTS = {
      linksVertical: { crossRef: "第二章の終わりを参照", broken: "壊れたリンク", toEnd: "この章の終わりへ" },
      linksHorizontal: { crossRef: "See the end of Chapter 2", broken: "A broken link", toEnd: "Go to the end of this chapter" },
    };
    const STATUS = `(document.querySelector('.link-focus-status .link-focus-text')?.innerText ?? '')`;
    const BOXES = `document.querySelectorAll('.link-focus-box').length`;
    const POPUP = `document.querySelector('.footnote-popup .footnote-body p:not(.footnote-loading)')?.textContent.length > 0`;
    const key_ = (name, opts) => press(page, name, { selector: "body", ...opts });
    /** Tab で、状態の行に text が出るまで選び進める (折り返しても高々 1 周) */
    const tabTo = async (text) => {
      for (let i = 0; i < 12; i++) {
        if ((await page.evaluate(STATUS)).includes(text)) return;
        await key_("Tab");
      }
      throw new Error(`could not select ${text}: ${await page.evaluate(STATUS)}`);
    };
    await openLinks(key);

    // 目次のページ。f で最初のリンクを選び、枠が出る。Tab・Shift+Tab で動き、Esc で抜ける
    const tocStart = await currentPage();
    await key_("f");
    await waitFor(page, `${STATUS}.includes(' 1/2')`);
    expect(await page.evaluate(BOXES)).toBeGreaterThan(0);
    // 状態の行は、本文の領域 (と、下のページの残り数の行) に重ならない場所 (ツールバーの帯) に出る
    expect(
      await page.evaluate(`(() => {
        const s = document.querySelector('.link-focus-status').getBoundingClientRect();
        const v = document.querySelector('.viewer-container').getBoundingClientRect();
        return s.bottom <= v.top && s.left >= 0 && s.right <= innerWidth;
      })()`),
    ).toBe(true);
    // 状態の行は aria-live の領域に出る (スクリーンリーダーが読む)
    expect(await page.evaluate(`document.querySelector('.link-focus-status').getAttribute('aria-live')`)).toBe("polite");
    await key_("Tab");
    await waitFor(page, `${STATUS}.includes(' 2/2')`);
    await key_("Tab");
    await waitFor(page, `${STATUS}.includes(' 1/2')`);
    await key_("Tab", { shift: true });
    await waitFor(page, `${STATUS}.includes(' 2/2')`);
    await key_("Escape");
    await waitFor(page, `document.querySelector('.link-focus-status') === null && ${BOXES} === 0`);
    expect(await currentPage()).toBe(tocStart);
    // 枠は親の文書の側で、本の DOM は変わっていない (フォーカスも文書に入っていない)
    expect(await page.evaluate(inVisibleFrame("doc.querySelectorAll('[tabindex], [style*=outline]').length"))).toBe(0);

    // 最初のリンク (第一章) を Enter で開く
    await key_("f");
    await waitFor(page, `${STATUS}.includes(' 1/2')`);
    await key_("Enter");
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[1])}`);
    await waitFor(page, `document.querySelector('.link-focus-status') === null`);
    const start = await currentPage();

    // 章の相互参照 → ほかの章の途中。Backspace で戻る
    await key_("f");
    await tabTo(TEXTS[key].crossRef);
    await key_("Enter");
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[2])}`);
    await key_("Backspace");
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[1])} && ${PAGE_LABELS}.current === ${start}`);

    // 本の外へのリンク: 状態の行にアドレスが出て、Enter でアドレスを知らせる。ページは動かない
    await key_("f");
    await tabTo("https://example.com/outside?q=1");
    expect(await page.evaluate(STATUS)).toContain("outside the book");
    await key_("Enter");
    await waitFor(page, `${NOTICE}.includes('https://example.com/outside?q=1')`);
    expect(await currentPage()).toBe(start);
    expect(await page.evaluate(FRAMES_STAY)).toBe(true);
    await click(page, ".notice-banner .chapter-error-close");
    await waitFor(page, `document.querySelector('.notice-banner') === null`);

    // 壊れたリンク
    await key_("f");
    await tabTo(TEXTS[key].broken);
    await key_("Enter");
    await waitFor(page, `${NOTICE}.includes('not found in this book')`);
    await click(page, ".notice-banner .chapter-error-close");
    await waitFor(page, `document.querySelector('.notice-banner') === null`);

    // 注の番号: 注の窓が出る。窓が開いている間、選ぶ状態は終わっている。Esc で窓を閉じると、
    // 同じ注の番号を選んだ状態に戻る (そこから Esc でもう一度抜けられる)
    await key_("f");
    await tabTo("Note mark");
    expect(await page.evaluate(STATUS)).toContain("*1");
    await key_("Enter");
    await waitFor(page, POPUP);
    expect(await page.evaluate(`document.querySelector('.link-focus-status') === null`)).toBe(true);
    await key_("Escape");
    await waitFor(page, `document.querySelector('.footnote-popup') === null`);
    await waitFor(page, `${STATUS}.includes('Note mark') && ${STATUS}.includes('*1')`);
    expect(await page.evaluate(BOXES)).toBeGreaterThan(0);
    expect(await currentPage()).toBe(start);
    // 閉じるボタンでも同じ。戻った選びから、もう一度 Enter で開ける
    await key_("Enter");
    await waitFor(page, POPUP);
    await click(page, ".footnote-popup .footnote-actions button:last-child");
    await waitFor(page, `document.querySelector('.footnote-popup') === null`);
    await waitFor(page, `${STATUS}.includes('Note mark') && ${STATUS}.includes('*1')`);
    await key_("Escape");
    await waitFor(page, `document.querySelector('.link-focus-status') === null && ${BOXES} === 0`);
    // 「注へ移動」でページが変わったときは戻らない。Backspace で戻っても、選びは出ない
    await key_("f");
    await tabTo("Note mark");
    await key_("Enter");
    await waitFor(page, POPUP);
    await click(page, ".footnote-popup .footnote-actions button:first-child");
    await waitFor(page, `document.querySelector('.footnote-popup') === null`);
    await key_("Backspace");
    await waitFor(page, `${PAGE_LABELS}.current === ${start}`);
    expect(await page.evaluate(`document.querySelector('.link-focus-status') === null`)).toBe(true);

    // 同じ章の中のリンクで、ページが変わる。選んでいる間にページをめくると、選びは終わる
    await key_("f");
    await tabTo(TEXTS[key].toEnd);
    await key_("Enter");
    await waitFor(page, `${PAGE_LABELS}.current > ${start}`);
    await key_("Backspace");
    await waitFor(page, `${PAGE_LABELS}.current === ${start}`);
    await key_("f");
    await waitFor(page, `${STATUS} !== ''`);
    await key_("ArrowRight");
    await waitFor(page, `document.querySelector('.link-focus-status') === null`);
  }

  test("in a vertical book, the keyboard alone can select a link or a note mark and open it", async () => {
    await keyboardLinks("linksVertical");
  });

  test("in a horizontal book, the keyboard alone can select a link or a note mark and open it", async () => {
    await keyboardLinks("linksHorizontal");
  });

  /**
   * 見えている章のリンクの、i 番目の文字の真ん中 (ウィンドウの座標)。リンクの文字は 1 つの文字ノード
   * にある前提
   */
  const charPoint = (selector, i) => waitFor(page, pointInReadingPage(selector, i));
  /** from から to までを、文字を選ぶドラッグでなぞる (終わったらメニューが出る) */
  const dragBetween = (from, to) =>
    page.evaluate(`(() => {
      const mouse = (p) => ({ bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 0, buttons: 1, view: window });
      const from = ${JSON.stringify(from)};
      const to = ${JSON.stringify(to)};
      document.elementFromPoint(from.x, from.y).dispatchEvent(new MouseEvent('mousedown', mouse(from)));
      window.dispatchEvent(new MouseEvent('mousemove', mouse({ x: from.x + 3, y: from.y + 3 })));
      window.dispatchEvent(new MouseEvent('mousemove', mouse(to)));
      window.dispatchEvent(new MouseEvent('mouseup', mouse(to)));
    })()`);
  const MENU = `document.querySelector('.selection-menu') !== null`;
  const NO_MENU = `document.querySelector('.selection-menu') === null`;
  const FOLLOW = ".selection-menu .follow-link";

  /**
   * マーカーを引いたリンクの文字を押すと、リンクをたどらずにマーカーのメニューが開き、そこの
   * 「リンクへ移動」でたどれる。1 つのマーカーが 2 つのリンクにまたがっても、押した位置のリンクへ移る。
   * リンクの一部だけのマーカーなら、かかっていない文字はそのままたどる。
   */
  async function markedLinks(key) {
    await openLinks(key);
    await clickReadingElement("#toc-first");
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[1])}`);
    const start = await currentPage();

    // #cross-ref の先頭から #to-end の 4 文字目まで (2 つのリンクにまたがる 1 つのマーカー)
    await dragBetween(await charPoint("#cross-ref", 0), await charPoint("#to-end", 3));
    await waitFor(page, MENU);
    await click(page, ".selection-menu .selection-color:nth-child(1)");
    await waitFor(page, NO_MENU);
    await waitFor(page, inVisibleFrame(`win.CSS.highlights.get('hayate-yellow') && [...win.CSS.highlights.get('hayate-yellow')].length === 1`));

    // ドラッグの終わりから 500ms 以内のクリックはドラッグの続きとして捨てられる (Viewer の selectedAtRef)
    await new Promise((resolve) => setTimeout(resolve, 700));

    // マーカーのかかった #cross-ref を押す: たどらずにメニューが開く。選ぶまで、文書も動かない
    await clickReadingElement("#cross-ref");
    await waitFor(page, MENU);
    expect(await page.evaluate(`${TITLE}`)).toBe(FIXTURE_BOOKS[key].chapters[1]);
    expect(await currentPage()).toBe(start);
    await click(page, FOLLOW);
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[2])}`);
    await waitFor(page, NO_MENU);
    // 移った先から「戻る」で、リンクのあったページに戻る
    await press(page, "Backspace", { selector: "body" });
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[1])} && ${PAGE_LABELS}.current === ${start}`);

    // 同じマーカーの #to-end の、マーカーのかかった文字 (1 字目): そのリンクのメニュー。選ぶと同じ章の終わりへ
    const head = await charPoint("#to-end", 0);
    await clickAt(page, head.x, head.y);
    await waitFor(page, MENU);
    await click(page, FOLLOW);
    await waitFor(page, `${PAGE_LABELS}.current > ${start}`);
    await waitFor(page, NO_MENU);
    await click(page, BACK_BUTTON);
    await waitFor(page, `${PAGE_LABELS}.current === ${start}`);

    // #to-end の、マーカーのかかっていない最後の文字: 1 回で、そのままたどる (メニューは出ない)
    const length = await page.evaluate(inVisibleFrame("doc.querySelector('#to-end').textContent.length"));
    const tail = await charPoint("#to-end", length - 1);
    await clickAt(page, tail.x, tail.y);
    await waitFor(page, `${PAGE_LABELS}.current > ${start}`);
    expect(await page.evaluate(NO_MENU)).toBe(true);
    await click(page, BACK_BUTTON);
    await waitFor(page, `${PAGE_LABELS}.current === ${start}`);

    // マーカーの無いリンク (#to-toc) は 1 回でたどる
    await clickReadingElement("#to-toc");
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[0])}`);
    expect(await page.evaluate(NO_MENU)).toBe(true);
    await press(page, "Backspace", { selector: "body" });
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[1])} && ${PAGE_LABELS}.current === ${start}`);

    // マーカーのメニューを閉じても、リンクはたどられない。メニューの外のマーカーの無い所は、ふつうに押せる
    await clickReadingElement("#cross-ref");
    await waitFor(page, MENU);
    await press(page, "Escape", { selector: "body" });
    await waitFor(page, NO_MENU);
    expect(await page.evaluate(TITLE)).toBe(FIXTURE_BOOKS[key].chapters[1]);
  }

  test("in a vertical book, a marked link opens the marker's menu, which can follow it", async () => {
    await markedLinks("linksVertical");
  });

  test("in a horizontal book, a marked link opens the marker's menu, which can follow it", async () => {
    await markedLinks("linksHorizontal");
  });

  /**
   * マーカーを引いた注の番号の文字を押すと、注の窓を出さずにマーカーのメニューが開き、そこの
   * 「注を開く」で窓が出る。Esc で閉じたときは窓を出さない。マーカーの無い注の番号は、1 回で窓が出る。
   */
  async function markedNotes(key) {
    const POPUP = `document.querySelector('.footnote-popup .footnote-body p:not(.footnote-loading)')?.textContent.length > 0`;
    const NO_POPUP = `document.querySelector('.footnote-popup') === null`;
    const OPEN_NOTE = ".selection-menu .open-note";
    const POPUP_RECT = `(() => { const r = document.querySelector('.footnote-popup').getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); })()`;
    await openLinks(key);
    await clickReadingElement("#toc-first");
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS[key].chapters[1])}`);
    const start = await currentPage();
    const noteBody = key === "linksVertical" ? "注の本文。" : "The note text.";

    // マーカーの無い注の番号は、1 回で注の窓が出る (メニューは出ない)
    await clickReadingElement("#same-note");
    await waitFor(page, POPUP);
    expect(await page.evaluate(NO_MENU)).toBe(true);
    await press(page, "Escape", { selector: "body" });
    await waitFor(page, NO_POPUP);

    // 注の番号の一部だけにマーカーを引く (前の試験が引いた、リンクのマーカーが残っていてもよい)
    await dragBetween(await charPoint("#same-note", 0), await charPoint("#same-note", 1));
    await waitFor(page, MENU);
    await click(page, ".selection-menu .selection-color:nth-child(1)");
    await waitFor(page, NO_MENU);
    const marked = await page.evaluate(inVisibleFrame(`[...win.CSS.highlights.get('hayate-yellow')].filter((r) => r.intersectsNode(doc.querySelector('#same-note'))).map((r) => r.toString())`));
    // 2 字のうちどちらか 1 字だけにかかる (どちらになるかは、ドラッグが文字のどちら側に落ちるかで
    // 書字方向によって違う)。かかった字を押す・かからなかった字を押す、の両方を確かめる
    expect(marked).toHaveLength(1);
    expect(["*", "1"]).toContain(marked[0]);
    const markedIndex = marked[0] === "*" ? 0 : 1;
    await new Promise((resolve) => setTimeout(resolve, 700));

    // かかっていない字: リンクのときと同じ規則で、メニューは出ずに 1 回で窓が出る
    // 押した位置の最寄りの文字の境目 (文字の前の位置) で判定するので、文字の真ん中ではなく、
    // かかっているかが確かな所を押す。かかった字は前側の 1/4 (その字の前の位置)、かかっていない字は、
    // かかった字と離れる側の 1/4 (縦書きは上、横書きは左が「前」)
    const near = (index, t) => waitFor(page, pointInReadingPage("#same-note", index, t));
    const bare = await near(1 - markedIndex, markedIndex === 1 ? 0.25 : 0.75);
    await clickAt(page, bare.x, bare.y);
    await waitFor(page, POPUP);
    expect(await page.evaluate(NO_MENU)).toBe(true);
    const direct = await page.evaluate(POPUP_RECT);
    await press(page, "Escape", { selector: "body" });
    await waitFor(page, NO_POPUP);

    // マーカーのかかった字を押す: 窓は出さずにメニューが開く。「注を開く」の項目がある
    const head = await near(markedIndex, 0.25);
    await clickAt(page, head.x, head.y);
    await waitFor(page, MENU);
    expect(await page.evaluate(NO_POPUP)).toBe(true);
    expect(await page.evaluate(`document.querySelector(${js(OPEN_NOTE)}) !== null`)).toBe(true);
    expect(await currentPage()).toBe(start);
    // Esc で閉じても、窓は出ない
    await press(page, "Escape", { selector: "body" });
    await waitFor(page, NO_MENU);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await page.evaluate(NO_POPUP)).toBe(true);

    // 項目で窓が出て、メニューは閉じる。窓の位置と中身は、番号を直接押したときと同じ
    await clickAt(page, head.x, head.y);
    await waitFor(page, MENU);
    await click(page, OPEN_NOTE);
    await waitFor(page, POPUP);
    expect(await page.evaluate(NO_MENU)).toBe(true);
    // 窓の大きさは同じ。位置は、押した文字が違うぶん (1 字の幅以内) しかずれない
    const viaMenu = await page.evaluate(POPUP_RECT);
    expect(viaMenu[2]).toBe(direct[2]);
    expect(viaMenu[3]).toBe(direct[3]);
    expect(Math.abs(viaMenu[0] - direct[0])).toBeLessThan(40);
    expect(Math.abs(viaMenu[1] - direct[1])).toBeLessThan(40);
    expect(await page.evaluate(`document.querySelector('.footnote-popup .footnote-body').textContent`)).toContain(
      noteBody,
    );
    // 窓の中の「注へ移動」も働く。Backspace で戻れる
    await click(page, ".footnote-popup .footnote-actions button:first-child");
    await waitFor(page, NO_POPUP);
    await press(page, "Backspace", { selector: "body" });
    await waitFor(page, `${PAGE_LABELS}.current === ${start}`);
  }

  test("in a vertical book, a marked note number opens the marker's menu, which can show the note", async () => {
    await markedNotes("linksVertical");
  });

  test("in a horizontal book, a marked note number opens the marker's menu, which can show the note", async () => {
    await markedNotes("linksHorizontal");
  });

  /** マーカーを引いたリンクは、キーで選んで Enter を押しても、クリックと同じにマーカーのメニューが開く */
  test("in a horizontal book, Enter on a marked link opens the marker's menu, like a click", async () => {
    await openLinks("linksHorizontal");
    await clickReadingElement("#toc-first");
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS.linksHorizontal.chapters[1])}`);
    const start = await currentPage();
    // 前の試験が、#cross-ref から #to-end にまたがるマーカーを引いている
    await press(page, "f", { selector: "body" });
    const focusedLink = `document.querySelector('.link-focus-status .link-focus-text')?.textContent ?? ''`;
    await waitFor(page, focusedLink);
    for (let i = 0; i < 12; i++) {
      const current = await page.evaluate(focusedLink);
      if (current.includes("See the end of Chapter 2")) break;
      await press(page, "Tab", { selector: "body" });
      await waitFor(page, `(${focusedLink}) !== ${js(current)}`);
    }
    expect(await page.evaluate(focusedLink)).toContain("See the end of Chapter 2");
    await press(page, "Enter", { selector: "body" });
    await waitFor(page, MENU);
    expect(await page.evaluate(TITLE)).toBe(FIXTURE_BOOKS.linksHorizontal.chapters[1]);
    expect(await currentPage()).toBe(start);
    // メニューを Esc で閉じると、同じリンクを選んだ状態に戻る
    expect(await page.evaluate(`document.querySelector('.link-focus-status') === null`)).toBe(true);
    await press(page, "Escape", { selector: "body" });
    await waitFor(page, NO_MENU);
    await waitFor(page, `(document.querySelector('.link-focus-status .link-focus-text')?.innerText ?? '').includes("See the end of Chapter 2")`);
    // もう一度 Enter でメニューを開き、リンクをたどる。ページが変わるので、選びには戻らない
    await press(page, "Enter", { selector: "body" });
    await waitFor(page, MENU);
    await click(page, FOLLOW);
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS.linksHorizontal.chapters[2])}`);
    expect(await page.evaluate(`document.querySelector('.link-focus-status') === null`)).toBe(true);
    await press(page, "Backspace", { selector: "body" });
    await waitFor(page, `${TITLE} === ${js(FIXTURE_BOOKS.linksHorizontal.chapters[1])} && ${PAGE_LABELS}.current === ${start}`);
    expect(await page.evaluate(`document.querySelector('.link-focus-status') === null`)).toBe(true);
  });

  test("the chapter's document takes no keyboard focus, so Enter on a link inside cannot move it", async () => {
    // Tab で文書の中のリンクに移って Enter を押すと、iframe が自分で移動する (#id でその文書の位置が
    // 変わる)。リンクの行き先は親が決めるので、文書にはフォーカスを入れない。Tab を 1 周させても
    // 入らない (実際のキー入力は X11 でしか作れないので、ここでは状態を見る。実機では Tab を 30 回
    // 押して確かめた)
    expect(
      await page.evaluate(`[...document.querySelectorAll('.epub-content iframe')].every((f) => f.tabIndex === -1)`),
    ).toBe(true);
    expect(await page.evaluate(FRAMES_STAY)).toBe(true);
    expect(await page.evaluate(inVisibleFrame("win.location.hash"))).toBe("");
  });
});

describe("fixed layout", () => {
  test("opens with one page per spine item and turns right to left", async () => {
    await open("fixedLayout");
    expect(await totalPages()).toBe(FIXTURE_BOOKS.fixedLayout.pages);
    expect(await currentPage()).toBe(1);
    const images = await page.evaluate(VISIBLE_IMAGES);
    expect(images.length).toBe(1);
    expect(images[0].src).toMatch(RESOURCE_URL);
    expect(images[0].loaded).toBe(true);
    expect(await turn("ArrowLeft")).toBe(2);
  });

  test("offers the next volume Hayate Library named at the last page, and opens it", async () => {
    // Hayate Library が巻を開くときに共有フォルダに残すもの (src-tauri/src/next_volume.rs)
    const book = path.join(FIXTURE_DIR, FIXTURE_BOOKS.fixedLayout.file);
    const next = path.join(FIXTURE_DIR, FIXTURE_BOOKS.aozora.file);
    writeFileSync(
      path.join(DATA_HOME, SHARED_DIR, "library-next.json"),
      js({ version: 1, books: { [book]: { nextPath: next, nextTitle: FIXTURE_BOOKS.aozora.title } } }),
    );
    expect(await page.evaluate(`document.querySelector('.next-volume')`)).toBeNull();
    await press(page, "End", { selector: "body" });
    await waitFor(page, `document.querySelector('.next-volume .primary-button')?.textContent.includes(${js(FIXTURE_BOOKS.aozora.title)})`);
    await page.evaluate(REMEMBER_BOOK_FRAMES);
    await click(page, ".next-volume .primary-button");
    // 読み込みの途中で次のテストに渡さない
    await waitForOpened("aozora");
  });
});

describe("Aozora Bunko text", () => {
  test("opens vertical, with its headings as the contents and its ruby converted, and turns right to left", async () => {
    await open("aozora");
    expect(await page.evaluate(`document.querySelector('.viewer-container.vertical') !== null`)).toBe(true);
    expect(await page.evaluate(`[...document.querySelectorAll('.toc-link')].map((e) => e.textContent)`)).toEqual([
      "一",
      "二",
    ]);
    // 前のテストがこの本を開いたままにしているので、開き直すと章を組み直す。すぐに読まずに、
    // 見えている文書のルビを待つ
    await waitFor(
      page,
      `${READING_FRAMES}.filter(${CHAPTER_LOADED})
        .some((f) => f.contentDocument.querySelector('ruby rt')?.textContent === 'はやて')`,
    );
    expect(await turn("ArrowLeft")).toBe(2);
  });

  test("v turns it horizontal, left to right, for this book only, and v turns it back", async () => {
    const shown = `${READING_FRAMES}.filter(${CHAPTER_LOADED})
      .map((f) => getComputedStyle(f.contentDocument.querySelector('#epub-content-wrapper')).writingMode)
      .join()`;
    const words = await page.evaluate(`(${VISIBLE_TEXT}).trim().slice(0, 5)`);
    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.horizontal') !== null && ${shown} === 'horizontal-tb'`);
    await waitFor(page, `document.querySelector('.display-panel .writing-mode-switcher .mode-button:nth-child(2)').classList.contains('active')`);
    // 読んでいた言葉のまま
    await waitFor(page, `(${VISIBLE_TEXT}).includes(${js(words)})`);
    expect(await turn("ArrowRight")).toBeGreaterThan(1);

    // 本はまた横書きで開く。ほかの本は自分のレイアウトのまま
    await open("vertical");
    expect(await page.evaluate(`document.querySelector('.viewer-container.vertical') !== null`)).toBe(true);
    await open("aozora");
    await waitFor(page, `${shown} === 'horizontal-tb'`);

    await openDisplay();
    await click(page, ".display-panel.open .writing-mode-switcher .mode-button:nth-child(1)");
    await closePanels();
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null && ${shown} === 'vertical-rl'`);
    // 本自身の向きに戻したので、この本の選択は設定のファイルから消える
    await savedBookSettings((books) => Object.keys(books).length === 0);
  });

  test("with no middle margin, a spread of vertical text is one page that runs across the middle", async () => {
    const panes = `${READING_FRAMES}.filter(${CHAPTER_LOADED})
      .map((f) => Math.round(f.getBoundingClientRect().width))`;
    await choosePages(SPREAD_BUTTON);
    await waitFor(page, `${panes}.length === 2`);
    const [pageWidth] = await page.evaluate(panes);
    const spreads = await totalPages();

    await openDisplay();
    await fill(page, "#gutter-slider", "0");
    await waitFor(page, `${panes}.length === 1 && Math.abs(${panes}[0] - ${pageWidth * 2}) <= 2`, { timeoutMs: 20_000 });
    await closePanels();
    // ページ送りで見開き 1 つ分まるごと進む
    const before = await currentPage();
    await press(page, "ArrowLeft", { selector: "body" });
    await waitFor(page, `${PAGE_LABELS}.current === ${before + 1}`);
    expect(await totalPages()).toBeLessThan(spreads);

    await openDisplay();
    await fill(page, "#gutter-slider", "64");
    await waitFor(page, `${panes}.length === 2`, { timeoutMs: 20_000 });
    await click(page, SINGLE_BUTTON);
    await closePanels();
    await waitFor(page, `${panes}.length === 1`);
  });
});

describe("Aozora Bunko zip", () => {
  test("opens the zip as it is: the one text in it, vertical, with its ruby, under the zip's own title", async () => {
    await open("aozoraZip");
    expect(await page.evaluate(`document.querySelector('.viewer-container.vertical') !== null`)).toBe(true);
    expect(await page.evaluate(`[...document.querySelectorAll('.toc-link')].map((e) => e.textContent)`)).toEqual([
      "一",
      "二",
    ]);
    await waitFor(
      page,
      `${READING_FRAMES}.filter(${CHAPTER_LOADED})
        .some((f) => f.contentDocument.querySelector('ruby rt')?.textContent === 'はやて')`,
    );
    expect(await turn("ArrowLeft")).toBe(2);
  });
});

/** 見えている章の、読書位置に数える文字 (src/reader/textPosition.ts と同じ。rt・rp の中を除く) */
const READABLE_TEXT = inVisibleFrame(`(() => {
  const walker = doc.createTreeWalker(doc.getElementById('epub-content-wrapper'), NodeFilter.SHOW_TEXT);
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement.closest('rt, rp')) text += node.data;
  }
  return text;
})()`);

describe("Aozora Bunko notation", () => {
  test("a JIS X 0213 code in a gaiji note becomes the character, and one the table lacks keeps its description", async () => {
    await open("aozoraNotation");
    await waitFor(page, inVisibleFrame(`doc.querySelector('ruby rt')?.textContent === 'れつ'`));
    const text = await page.evaluate(READABLE_TEXT);
    // 第3水準 (1 面)・第4水準 (2 面。BMP の外も)・二の字点・結合文字 (か + ゜ の 2 つの符号位置)
    expect(text).toContain("第三水準の\u6318、第四水準の\u666bと\u{2a6b2}、二の字点の\u303bが並ぶ。");
    expect(text).toContain("結合文字の\u304b\u309aは 1 字で");
    // 表に無い面区点は説明のまま。ルビは字に付く
    expect(await page.evaluate(inVisibleFrame(`doc.querySelector('span.gaiji')?.textContent`))).toBe("魚＋完");
    expect(await page.evaluate(inVisibleFrame(`doc.querySelector('ruby')?.firstChild?.textContent`))).toBe("\u6318");
  });

  test("kaeri and okurigana are drawn beside their characters without a text node, vertical and horizontal", async () => {
    await open("aozoraNotation");
    await goToTocEntry(2);
    await closePanels();
    const marks = inVisibleFrame(`[...doc.querySelectorAll('.aozora-kaeri, .aozora-okuri')].map((mark) => ({
      kind: mark.className,
      text: win.getComputedStyle(mark, '::after').content,
      children: mark.childNodes.length,
      // 進む向きの大きさ: 縦書きは高さ、横書きは幅。0 なら字の間隔を変えない
      advance: mark.getBoundingClientRect()[win.getComputedStyle(mark).writingMode === 'horizontal-tb' ? 'width' : 'height'],
      size: win.getComputedStyle(mark, '::after').fontSize,
    }))`);
    await waitFor(page, `(${marks}).length > 0`);
    const shown = await page.evaluate(marks);
    expect(shown.slice(0, 3).map((mark) => [mark.kind, mark.text])).toEqual([
      ["aozora-kaeri", '"レ"'],
      ["aozora-okuri", '"バ"'],
      ["aozora-kaeri", '"レ"'],
    ]);
    expect(shown.every((mark) => mark.children === 0 && mark.advance === 0)).toBe(true);
    // 読書位置に数える文字・選択・コピーには、訓点が混ざらない
    expect(await page.evaluate(READABLE_TEXT)).toContain("\u3000子曰、學而時習之、不亦説乎。\n\u3000不入虎穴、不得虎子。\n\u3000人不知而不慍、不亦君子乎。\n");
    const copied = inVisibleFrame(`(() => {
      const selection = win.getSelection();
      selection.selectAllChildren(doc.querySelector('.aozora-kaeri').closest('p'));
      const text = selection.toString();
      selection.removeAllRanges();
      return text;
    })()`);
    expect(await page.evaluate(copied)).toBe("\u3000子曰、學而時習之、不亦説乎。");
    // ::after は本の文字の半分の大きさで、字の左(返り点)・右(送り仮名)に寄る
    const place = inVisibleFrame(`(() => {
      const after = (selector) => { const style = win.getComputedStyle(doc.querySelector(selector), '::after'); return [style.left, style.top, style.direction]; };
      return { kaeri: after('.aozora-kaeri'), okuri: after('.aozora-okuri'), size: win.getComputedStyle(doc.querySelector('.aozora-kaeri'), '::after').fontSize, base: win.getComputedStyle(doc.body).fontSize };
    })()`);
    const vertical = await page.evaluate(place);
    expect(parseFloat(vertical.size)).toBeCloseTo(parseFloat(vertical.base) / 2, 1);
    expect(parseFloat(vertical.kaeri[0])).toBeLessThan(0);
    expect(parseFloat(vertical.okuri[0])).toBeGreaterThan(0);

    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.horizontal') !== null`);
    await waitFor(page, inVisibleFrame(`doc.querySelector('.aozora-kaeri') !== null && win.getComputedStyle(doc.querySelector('#epub-content-wrapper')).writingMode === 'horizontal-tb'`));
    const horizontal = await page.evaluate(place);
    // 横書きは、どちらも字の下 (top が正) で、送り仮名のほうが右
    expect(parseFloat(horizontal.kaeri[1])).toBeGreaterThan(0);
    expect(parseFloat(horizontal.okuri[1])).toBeGreaterThan(0);
    expect(parseFloat(horizontal.okuri[0])).toBeGreaterThan(parseFloat(horizontal.kaeri[0]));
    expect((await page.evaluate(marks)).every((mark) => mark.children === 0 && mark.advance === 0)).toBe(true);
    expect(await page.evaluate(READABLE_TEXT)).toContain("子曰、學而時習之、不亦説乎。");
    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null`);
  });

  test("a left ruby is set on the left (vertical) or below (horizontal) and is not counted, and a right ruby on the same characters stays", async () => {
    await open("aozoraNotation");
    await goToTocEntry(3);
    await closePanels();
    await waitFor(page, inVisibleFrame(`doc.querySelector('ruby.aozora-ruby-left') !== null`));
    const rubies = inVisibleFrame(`[...doc.querySelectorAll('ruby')].map((ruby) => {
      const rt = ruby.querySelector('rt').getBoundingClientRect();
      const range = doc.createRange();
      range.selectNodeContents(ruby.firstChild);
      const base = range.getBoundingClientRect();
      return {
        left: ruby.classList.contains('aozora-ruby-left'),
        base: ruby.firstChild.data,
        reading: ruby.querySelector('rt').textContent,
        position: win.getComputedStyle(ruby).rubyPosition,
        // 読みの中心と親文字の中心の差
        dx: Math.round((rt.left + rt.right) / 2 - (base.left + base.right) / 2),
        dy: Math.round((rt.top + rt.bottom) / 2 - (base.top + base.bottom) / 2),
      };
    })`);
    const vertical = await page.evaluate(rubies);
    // 右のルビのある字 (漢字) に左のルビは付かない。ほかの左ルビは 3 つ
    expect(vertical.filter((ruby) => ruby.left).map((ruby) => [ruby.base, ruby.reading])).toEqual([
      ["日本語", "にほんご"],
      ["青空", "あおぞら"],
      ["言葉", "ことば"],
    ]);
    expect(vertical.find((ruby) => ruby.base === "漢字")).toMatchObject({ left: false, reading: "かんじ" });
    expect(vertical.some((ruby) => ruby.reading === "ひだり")).toBe(false);
    for (const ruby of vertical.filter((ruby) => ruby.left)) {
      expect(ruby.position).toBe("under");
      expect(ruby.dx).toBeLessThan(0);
    }
    for (const ruby of vertical.filter((ruby) => !ruby.left)) expect(ruby.dx).toBeGreaterThan(0);
    // 読みは読書位置に数えない
    expect(await page.evaluate(READABLE_TEXT)).toContain("左だけの日本語と、右のルビがすでにある漢字（左は出さない）が、同じ行に並ぶ。");

    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.horizontal') !== null`);
    await waitFor(page, inVisibleFrame(`doc.querySelector('ruby.aozora-ruby-left') !== null && win.getComputedStyle(doc.querySelector('#epub-content-wrapper')).writingMode === 'horizontal-tb'`));
    const horizontal = await page.evaluate(rubies);
    for (const ruby of horizontal.filter((ruby) => ruby.left)) expect(ruby.dy).toBeGreaterThan(0);
    for (const ruby of horizontal.filter((ruby) => !ruby.left)) expect(ruby.dy).toBeLessThan(0);
    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null`);
  });

  test("a warichu is a half-size box of two lines inside the line, centred on it, and its characters are counted like any others", async () => {
    await open("aozoraNotation");
    await goToTocEntry(4);
    await closePanels();
    await waitFor(page, inVisibleFrame(`doc.querySelector('.aozora-warichu') !== null`));
    const boxes = inVisibleFrame(`(() => {
      const base = parseFloat(win.getComputedStyle(doc.body).fontSize);
      const horizontal = win.getComputedStyle(doc.body).writingMode === 'horizontal-tb';
      const box = doc.querySelector('.aozora-warichu');
      const rect = box.getBoundingClientRect();
      const range = doc.createRange();
      range.setStart(box.previousSibling, box.previousSibling.data.length - 1);
      range.setEnd(box.previousSibling, box.previousSibling.data.length);
      const before = range.getBoundingClientRect();
      const style = win.getComputedStyle(box);
      return {
        text: box.textContent,
        display: style.display,
        fontSize: parseFloat(style.fontSize) / base,
        // 進む向きの長さ (字数の半分 = 4 字 x 半分の大きさ) と、積む向きの厚み (2 行)
        along: Math.round((horizontal ? rect.width : rect.height) / base * 100) / 100,
        across: Math.round((horizontal ? rect.height : rect.width) / base * 100) / 100,
        // 前の字の中心との、積む向きの差 (base に対する比)
        off: Math.round(((horizontal ? (rect.top + rect.bottom) - (before.top + before.bottom) : (rect.left + rect.right) - (before.left + before.right)) / 2) / base * 100) / 100,
      };
    })()`);
    for (const horizontal of [false, true]) {
      if (horizontal) {
        await press(page, "v", { selector: "body" });
        await waitFor(page, `document.querySelector('.viewer-container.horizontal') !== null`);
        await waitFor(page, inVisibleFrame(`doc.querySelector('.aozora-warichu') !== null && win.getComputedStyle(doc.querySelector('#epub-content-wrapper')).writingMode === 'horizontal-tb'`));
      }
      const box = await page.evaluate(boxes);
      expect(box.text).toBe("甲乙丙丁戊己庚辛");
      expect(box.display).toBe("inline-block");
      expect(box.fontSize).toBeCloseTo(0.5, 2);
      expect(box.along).toBeCloseTo(2, 1);
      // 2 行ぶんの厚みで、本文の 1 行 (行送りの 1.8 倍) に収まる
      expect(box.across).toBeGreaterThan(0.9);
      expect(box.across).toBeLessThan(1.4);
      expect(Math.abs(box.off)).toBeLessThan(0.15);
      // 割り注の字も、読書位置には普通の字として数える
      expect(await page.evaluate(READABLE_TEXT)).toContain("\u3000本文甲乙丙丁戊己庚辛の続き。割り注の字は本文と同じく数える。");
    }
    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null`);
  });

  test("a frame block, a measure block and same-line and window headings are laid out in both directions without moving the line grid", async () => {
    await open("aozoraNotation");
    // 目次には、同行見出し・窓見出しの字だけが、行全体ではなく見出しとして並ぶ
    await waitFor(page, `document.querySelector('.sidebar.open, .sidebar-overlay.open') === null`);
    await click(page, TOC_BUTTON);
    await waitFor(page, `document.querySelectorAll('.sidebar.open .toc-link').length >= 7`);
    expect(await page.evaluate(`[...document.querySelectorAll('.sidebar.open .toc-link')].map((link) => link.textContent)`)).toEqual([
      "外字", "返り点", "左ルビ", "割り注", "囲みと字詰め", "一", "序",
    ]);
    await click(page, ".sidebar.open .toc-item:nth-child(5) > .toc-link");
    await closePanels();
    await waitFor(page, inVisibleFrame(`doc.querySelector('.aozora-frame') !== null`));
    const layout = inVisibleFrame(`(() => {
      const horizontal = win.getComputedStyle(doc.querySelector('#epub-content-wrapper')).writingMode === 'horizontal-tb';
      const base = parseFloat(win.getComputedStyle(doc.body).fontSize);
      const lines = [...doc.querySelectorAll('p.line')];
      const frame = lines.filter((p) => p.classList.contains('aozora-frame') && !p.style.maxInlineSize);
      const rect = (p) => p.getBoundingClientRect();
      // ブロックの向きの辺: 縦書きは右から左、横書きは上から下
      const startOf = (p) => (horizontal ? rect(p).top : rect(p).right);
      const endOf = (p) => (horizontal ? rect(p).bottom : rect(p).left);
      const before = lines.find((p) => p.textContent.startsWith('\u3000囲みの前'));
      const after = lines.find((p) => p.textContent.startsWith('\u3000囲みの後'));
      const thickness = (p) => Math.abs(endOf(p) - startOf(p));
      const border = (p, side) => win.getComputedStyle(p)['border' + side + 'Width'];
      const first = frame[0];
      const last = frame[frame.length - 1];
      const measured = lines.find((p) => p.style.maxInlineSize === '20em');
      const along = (p) => (horizontal ? rect(p).width : rect(p).height);
      const heading = doc.querySelector('.aozora-inline-heading');
      const windowHeading = doc.querySelector('.aozora-window-heading');
      return {
        frameCount: frame.length,
        flags: frame.map((p) => [p.classList.contains('aozora-frame-first'), p.classList.contains('aozora-frame-last')]),
        // 前の行の終わりから後の行の始まりまでの間 (罫が格子をずらさなければ、行送りの整数倍)
        gap: Math.round(Math.abs(startOf(after) - endOf(before)) * 10) / 10,
        pitch: Math.round(thickness(before) * 10) / 10,
        // 縦書きは、行の向きの両端が上と下 (横書きは左と右)、最初と最後の行の外側が右と左 (上と下)
        ends: horizontal ? [border(first, 'Left'), border(first, 'Right')] : [border(first, 'Top'), border(first, 'Bottom')],
        outer: horizontal ? [border(first, 'Top'), border(first, 'Bottom'), border(last, 'Top'), border(last, 'Bottom')] : [border(first, 'Right'), border(first, 'Left'), border(last, 'Right'), border(last, 'Left')],
        measureAlong: along(measured) / base,
        measureLine: measured.classList.contains('aozora-frame'),
        headingTag: heading.parentElement.localName,
        headingWeight: Number(win.getComputedStyle(heading).fontWeight),
        windowFloat: win.getComputedStyle(windowHeading).cssFloat,
        windowTag: windowHeading.parentElement.localName,
      };
    })()`);
    for (const horizontal of [false, true]) {
      if (horizontal) {
        await press(page, "v", { selector: "body" });
        await waitFor(page, `document.querySelector('.viewer-container.horizontal') !== null`);
        await waitFor(page, inVisibleFrame(`doc.querySelector('.aozora-frame') !== null && win.getComputedStyle(doc.querySelector('#epub-content-wrapper')).writingMode === 'horizontal-tb'`));
      }
      // 見出しの段落は 2 ページ目にあることがあるので、見出しの要素があるページまで進めて測る
      await waitFor(page, inVisibleFrame(`doc.querySelector('.aozora-inline-heading') !== null`));
      const found = await page.evaluate(layout);
      expect(found.frameCount).toBe(4);
      expect(found.flags).toEqual([[true, false], [false, false], [false, false], [false, true]]);
      // 前の行の終わりから後の行の始まりまでは、行送りの整数倍 (囲みの中で折り返した行を含む)
      expect(found.gap / found.pitch).toBeGreaterThanOrEqual(4);
      expect(Math.abs(found.gap / found.pitch - Math.round(found.gap / found.pitch))).toBeLessThan(0.02);
      expect(found.ends).toEqual(["1px", "1px"]);
      expect(found.outer).toEqual(["1px", "0px", "0px", "1px"]);
      // 字詰め 20 字 (罫囲みと重ねたので、囲みも同じ長さ)
      expect(found.measureAlong).toBeCloseTo(20, 0);
      expect(found.measureLine).toBe(true);
      expect(found.headingTag).toBe("p");
      expect(found.headingWeight).toBeGreaterThanOrEqual(700);
      expect(found.windowFloat).not.toBe("none");
      expect(found.windowTag).toBe("p");
    }
    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null`);
  });
});

describe("more Aozora Bunko typography", () => {
  test("tate-chu-yoko combines digits vertically and leaves horizontal text in order", async () => {
    await open("aozoraMoreNotation");
    const spans = inVisibleFrame(`[...doc.querySelectorAll('.aozora-tcy')].map((span) => {
      const range = doc.createRange();
      range.selectNodeContents(span);
      const rect = range.getBoundingClientRect();
      return { text: range.toString(), height: rect.height, width: rect.width,
        fontSize: parseFloat(win.getComputedStyle(span).fontSize) };
    })`);
    await waitFor(page, inVisibleFrame(`doc.querySelectorAll('.aozora-tcy').length === 2`));
    const vertical = await page.evaluate(spans);
    expect(vertical.map(({ text }) => text)).toEqual(["２０", "12"]);
    for (const span of vertical) expect(span.height).toBeLessThan(span.fontSize * 1.5);
    expect(await page.evaluate(READABLE_TEXT)).toContain("令和２０年。注記の無い２０と比べる。");

    await press(page, "v", { selector: "body" });
    await waitFor(page, inVisibleFrame(`doc.querySelector('.aozora-tcy') !== null && win.getComputedStyle(doc.querySelector('#epub-content-wrapper')).writingMode === 'horizontal-tb'`));
    const horizontal = await page.evaluate(spans);
    expect(horizontal.map(({ text }) => text)).toEqual(["２０", "12"]);
    expect(horizontal[0].width).toBeGreaterThan(horizontal[0].fontSize * 1.5);
    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null`);
  });
  test("Aozora emphasis preserves eight mark shapes and four rule patterns on their specified side", async () => {
    await open("aozoraMoreNotation");
    await goToTocEntry(2);
    const marks = inVisibleFrame(`(() => {
      const dots = [...doc.querySelectorAll('em.aozora-dots')].map((mark) => {
        const css = win.getComputedStyle(mark);
        return [css.textEmphasisStyle, css.textEmphasisPosition];
      });
      const rules = [...doc.querySelectorAll('.aozora-line')].map((mark) => {
        const css = win.getComputedStyle(mark);
        return [css.textDecorationStyle, css.textUnderlinePosition, css.backgroundImage];
      });
      return { dots, rules };
    })()`);
    for (const vertical of [true, false]) {
      if (!vertical) await press(page, "v", { selector: "body" });
      await waitFor(page, inVisibleFrame(`doc.querySelector('.aozora-line') !== null && win.getComputedStyle(doc.body).writingMode === '${vertical ? "vertical-rl" : "horizontal-tb"}'`));
      const { dots, rules } = await page.evaluate(marks);
      expect(dots.slice(0, 8).map(([style]) => style.replace(/^filled /, ""))).toEqual([
        "open sesame", "circle", "open circle", "triangle", "open triangle", '"◎"', '"◉"', '"×"',
      ]);
      expect(dots.slice(8).map(([, position]) => position)).toEqual(["under left", "under left"]);
      expect(rules.map(([style]) => style)).toEqual(["double", "solid", "dashed", "wavy", "solid"]);
      expect(rules[1][2]).toContain("repeating-linear-gradient");
      expect(rules[4][1]).toBe("under left");
      expect(await page.evaluate(READABLE_TEXT)).toContain("左の傍点、左の白丸。");
    }
    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null`);
  });

  test("Aozora scripts and small kana preserve the line grid and text in both modes", async () => {
    await open("aozoraMoreNotation");
    await goToTocEntry(3);
    const layout = inVisibleFrame(`(() => {
      const vertical = win.getComputedStyle(doc.body).writingMode === 'vertical-rl';
      const rect = (el) => el.getBoundingClientRect();
      const lines = [...doc.querySelectorAll('p.line')].map((p) => vertical ? rect(p).width : rect(p).height);
      const marks = [...doc.querySelectorAll('.aozora-script, .aozora-small-kana')].map((el) => {
        const css = win.getComputedStyle(el);
        return { size: parseFloat(css.fontSize) / parseFloat(win.getComputedStyle(el.parentElement).fontSize),
          offset: parseFloat(css.insetBlockStart), text: el.textContent };
      });
      return { vertical, lines, marks };
    })()`);
    for (const vertical of [true, false]) {
      if (!vertical) await press(page, "v", { selector: "body" });
      await waitFor(page, inVisibleFrame(`doc.querySelector('.aozora-script') !== null && win.getComputedStyle(doc.body).writingMode === '${vertical ? "vertical-rl" : "horizontal-tb"}'`));
      const { lines, marks } = await page.evaluate(layout);
      expect(lines).toHaveLength(3);
      expect(lines[1]).toBeCloseTo(lines[0], 0);
      expect(lines[2]).toBeCloseTo(lines[0], 0);
      expect(marks.map((mark) => mark.text)).toEqual(["2", "2", "ヶ"]);
      for (const mark of marks) expect(mark.size).toBeCloseTo(0.7);
      expect(marks[0].offset).toBeGreaterThan(0);
      expect(marks[1].offset).toBeLessThan(0);
      expect(await page.evaluate(READABLE_TEXT)).toContain("H2O、3m2、三ヶ月。");
    }
    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null`);
  });

  test("relative font sizes and size blocks keep Aozora paragraphs on the line grid", async () => {
    await open("aozoraMoreNotation");
    await goToTocEntry(4);
    const layout = inVisibleFrame(`(() => {
      const vertical = win.getComputedStyle(doc.body).writingMode === 'vertical-rl';
      const lines = [...doc.querySelectorAll('p.line')].map((line) => {
        const box = line.getBoundingClientRect();
        return vertical ? box.width : box.height;
      });
      const base = parseFloat(win.getComputedStyle(doc.body).fontSize);
      const sizes = [...doc.querySelectorAll('.aozora-size')].map((el) => parseFloat(win.getComputedStyle(el).fontSize) / base);
      return { lines, sizes };
    })()`);
    for (const vertical of [true, false]) {
      if (!vertical) await press(page, "v", { selector: "body" });
      await waitFor(page, inVisibleFrame(`doc.querySelector('.aozora-size') !== null && win.getComputedStyle(doc.body).writingMode === '${vertical ? "vertical-rl" : "horizontal-tb"}'`));
      const { lines, sizes } = await page.evaluate(layout);
      expect(sizes).toHaveLength(6);
      expect(sizes[0]).toBeGreaterThan(1);
      expect(sizes[1]).toBeCloseTo(0.72);
      expect(sizes[2]).toBeLessThan(1.43);
      expect(sizes[3]).toBeCloseTo(0.58);
      expect(sizes[4]).toBeCloseTo(sizes[5]);
      expect(lines).toHaveLength(5);
      for (const line of lines) expect(line).toBeCloseTo(lines[0], 0);
      expect(await page.evaluate(READABLE_TEXT)).toContain("春の夜、大と小。");
    }
    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null`);
  });

  test("Aozora hanging indents position wrapped lines and leave space at the end", async () => {
    await open("aozoraMoreNotation");
    await goToTocEntry(5);
    const offsets = inVisibleFrame(`(() => {
      const vertical = win.getComputedStyle(doc.body).writingMode === 'vertical-rl';
      const em = parseFloat(win.getComputedStyle(doc.body).fontSize);
      const starts = (p) => {
        const text = p.firstChild;
        const lines = new Map();
        for (let i = 0; i < text.length; i++) {
          const r = doc.createRange();
          r.setStart(text, i);
          r.setEnd(text, i + 1);
          const rect = [...r.getClientRects()].find((box) => box.width > 0 && box.height > 0);
          if (!rect) continue;
          const line = Math.round(vertical ? rect.left : rect.top);
          if (!lines.has(line)) lines.set(line, vertical ? rect.top : rect.left);
        }
        return [...lines.values()];
      };
      const lines = [...doc.querySelectorAll('p.line')].filter((line) => line.textContent);
      const [plain, flush, indent, end, raised] = lines.map(starts);
      return { flush: (flush[0] - plain[0]) / em, wrapFlush: (flush[1] - plain[0]) / em,
        indent: (indent[0] - plain[0]) / em, wrapIndent: (indent[1] - plain[0]) / em, raised: (end[0] - raised[0]) / em };
    })()`);
    for (const vertical of [true, false]) {
      if (!vertical) await press(page, "v", { selector: "body" });
      await waitFor(page, inVisibleFrame(`doc.querySelector('[style*="text-indent:-3em"]') !== null && win.getComputedStyle(doc.body).writingMode === '${vertical ? "vertical-rl" : "horizontal-tb"}'`));
      const actual = await page.evaluate(offsets);
      for (const [key, expected] of Object.entries({ flush: 0, wrapFlush: 3, indent: 3, wrapIndent: 5, raised: 3 })) {
        expect(actual[key], key).toBeCloseTo(expected, 0);
      }
      expect(await page.evaluate(READABLE_TEXT)).toContain("同じ末尾\n同じ末尾");
    }
    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null`);
  });

  test("an Aozora horizontal passage keeps its orientation and stacks its paragraphs", async () => {
    await open("aozoraMoreNotation");
    await goToTocEntry(6);
    const layout = inVisibleFrame(`(() => {
      const inline = doc.querySelector('span.aozora-horizontal');
      const block = doc.querySelector('.aozora-horizontal-block');
      const [first, second] = block.querySelectorAll('p');
      const text = inline.firstChild;
      const rect = (i) => {
        const range = doc.createRange();
        range.setStart(text, i);
        range.setEnd(text, i + 1);
        return range.getBoundingClientRect();
      };
      return {
        inlineMode: win.getComputedStyle(inline).writingMode,
        innerMode: win.getComputedStyle(second).writingMode,
        outerMode: win.getComputedStyle(block.nextElementSibling).writingMode,
        glyphsAcross: rect(2).left > rect(0).left,
        linesDown: second.getBoundingClientRect().top > first.getBoundingClientRect().top,
      };
    })()`);
    for (const mode of ["vertical-rl", "horizontal-tb"]) {
      if (mode === "horizontal-tb") await press(page, "v", { selector: "body" });
      await waitFor(page, inVisibleFrame(`doc.querySelector('.aozora-horizontal-block') !== null && win.getComputedStyle(doc.body).writingMode === '${mode}'`));
      expect(await page.evaluate(layout)).toEqual({
        inlineMode: "horizontal-tb", innerMode: "horizontal-tb", outerMode: mode, glyphsAcross: true, linesDown: true,
      });
      expect(await page.evaluate(READABLE_TEXT)).toContain("前ABC、横後。\n（横組み）の一行目。\n二行目の本文。\n元の向きに戻る。");
    }
    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null`);
  });

  test("a long Aozora horizontal block in vertical text can be read to the last row", async () => {
    const pathToBook = path.join(FIXTURE_DIR, "aozora-long-horizontal.txt");
    writeFileSync(pathToBook, [
      "長い横組みの試験", "疾風花子", "", "前の本文。", "［＃ここから横組み］",
      ...Array.from({ length: 43 }, (_, i) => `横組み${i + 1}。これは確認用の行です。`),
      "［＃ここで横組み終わり］", "続きの本文。", "", "底本：見本",
    ].join("\n"));
    await page.evaluate(REMEMBER_BOOK_FRAMES);
    await openBook(pathToBook);
    await waitFor(page, `${VISIBLE_TEXT}.includes('横組み43')`);
    await choosePages(SINGLE_BUTTON);
    await waitFor(page, PAGES_COUNTED);
    const onScreen = inVisibleFrame(`(() => {
      const block = doc.querySelector('.aozora-horizontal-block');
      const { clientWidth: width, clientHeight: height } = doc.documentElement;
      const visible = (line) => {
        const r = line.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.left >= -1 && r.right <= width + 1
          && r.top >= -1 && r.bottom <= height + 1;
      };
      return [...block.children, block.nextElementSibling].flatMap((line, i) => visible(line) ? [i] : []);
    })()`);
    const pages = await totalPages();
    expect(pages).toBeGreaterThan(1);
    // 行があるページはフォントや段組みで変わる。すべての行が順に読めることを確かめる。
    const seen = new Set(await page.evaluate(onScreen));
    for (let i = 1; i < pages; i++) {
      await turn("ArrowLeft");
      for (const line of await page.evaluate(onScreen)) seen.add(line);
    }
    expect([...seen]).toEqual(Array.from({ length: 44 }, (_, i) => i));
  });

  test("Aozora photos load from the text directory in the archive and standalone captions remain selectable", async () => {
    await open("aozoraMoreNotationZip");
    await goToTocEntry(7);
    const loaded = inVisibleFrame(`doc.querySelector('img.aozora-illustration')?.naturalWidth === 138`);
    for (const mode of ["vertical-rl", "horizontal-tb"]) {
      if (mode === "horizontal-tb") await press(page, "v", { selector: "body" });
      await waitFor(page, loaded);
      await waitFor(page, inVisibleFrame(`win.getComputedStyle(doc.body).writingMode === '${mode}'`));
      const content = await page.evaluate(inVisibleFrame(`(() => {
        const photo = doc.querySelector('img.aozora-illustration');
        const label = doc.querySelector('.aozora-image-label');
        const caption = doc.querySelector('.aozora-caption');
        const range = doc.createRange();
        range.selectNodeContents(caption);
        return { src: photo.getAttribute('src'), label: label.dataset.label,
          labelText: label.textContent, caption: range.toString(),
          images: doc.images.length, font: parseFloat(win.getComputedStyle(caption).fontSize) / parseFloat(win.getComputedStyle(doc.body).fontSize) };
      })()`));
      expect(content.src).toMatch(RESOURCE_URL);
      expect(content.label).toBe("［写真：../outside.png］");
      expect(content.labelText).toBe("");
      expect(content.images).toBe(1);
      expect(content.caption).toBe("青い写真の説明。");
      expect(content.font).toBeCloseTo(0.85);
      expect(await page.evaluate(READABLE_TEXT)).toContain("青い写真の前。\n\n\n青い写真の説明。\n写真の後に続く文章。");
    }
    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null`);
  });

  test("Aozora inline frames close at wraps and a named right ruby displays beside the base", async () => {
    await open("aozoraMoreNotation");
    await goToTocEntry(8);
    const layout = inVisibleFrame(`(() => {
      const vertical = win.getComputedStyle(doc.body).writingMode === 'vertical-rl';
      const frames = [...doc.querySelectorAll('.aozora-inline-frame')];
      const ruby = doc.querySelector('ruby');
      const rt = ruby.querySelector('rt');
      const base = doc.createRange();
      base.selectNode(ruby.firstChild);
      const ink = base.getBoundingClientRect();
      const reading = rt.getBoundingClientRect();
      return {
        width: win.getComputedStyle(frames[0]).borderBlockStartWidth,
        clone: win.getComputedStyle(frames[2]).getPropertyValue('box-decoration-break') ||
          win.getComputedStyle(frames[2]).getPropertyValue('-webkit-box-decoration-break'),
        fragments: frames[2].getClientRects().length,
        reading: rt.textContent,
        onExpectedSide: vertical ? reading.left > ink.left : reading.top < ink.top,
      };
    })()`);
    for (const mode of ["vertical-rl", "horizontal-tb"]) {
      if (mode === "horizontal-tb") await press(page, "v", { selector: "body" });
      await waitFor(page, inVisibleFrame(`doc.querySelectorAll('.aozora-inline-frame').length === 3 && win.getComputedStyle(doc.body).writingMode === '${mode}'`));
      const actual = await page.evaluate(layout);
      expect(actual).toMatchObject({ width: "1px", clone: "clone", reading: "にほんご", onExpectedSide: true });
      expect(actual.fragments).toBeGreaterThan(1);
      expect(await page.evaluate(READABLE_TEXT)).toContain("囲みの字と日本語の続き。");
      expect(await page.evaluate(READABLE_TEXT)).not.toContain("にほんご");
    }
    await press(page, "v", { selector: "body" });
    await waitFor(page, `document.querySelector('.viewer-container.vertical') !== null`);
  });

  test("all eight Aozora notation samples keep search, selection, copy and marker ranges aligned", async () => {
    await open("aozoraMoreNotationZip");
    const samples = [
      ["縦中横", "令和２０年", 0],
      ["傍点と傍線", "丸、白丸", 0],
      ["上付きと下付き", "H2O、3m2", 1],
      ["文字の大きさ", "春の夜、大と小", 0],
      ["折り返し", "天付きひとつ目の行", 0],
      ["横組み", "前ABC、横後", 0],
      ["写真とキャプション", "青い写真の説明", 0],
      ["罫囲みと右ルビ", "囲みの字と日本語の続き", 0],
    ];
    for (const [index, [heading, query, occurrence]] of samples.entries()) {
      await goToTocEntry(index + 1);
      const title = inVisibleFrame(`doc.querySelector('h2')?.textContent === ${js(heading)}`);
      await waitFor(page, title);
      await press(page, "f", { selector: "body", ctrl: true });
      await waitFor(page, `document.querySelector('.sidebar.open .search-input') === document.activeElement`);
      await fill(page, ".search-input", query);
      await click(page, ".search-button");
      await waitFor(page, `[...document.querySelectorAll('.search-hit-section')].some(el => el.textContent === ${js(heading)})`);
      await closePanels();
      await waitFor(page, title);
      const fullText = await page.evaluate(READABLE_TEXT);
      const expectedStart = occurrence > 0 ? fullText.lastIndexOf(query) : fullText.indexOf(query);
      expect(expectedStart, heading).toBeGreaterThanOrEqual(0);
      const result = await page.evaluate(inVisibleFrame(`(async () => {
        const [search, selection, positions] = await Promise.all([
          import('/src/reader/search.ts'), import('/src/reader/selection.ts'), import('/src/reader/textPosition.ts'),
        ]);
        const range = search.findInDocument(doc, ${js(query)}, ${occurrence});
        if (!range) throw new Error('No range for the search result');
        const frames = [frame];
        selection.selectBetween(frames,
          { pane: 0, node: range.startContainer, offset: range.startOffset },
          { pane: 0, node: range.endContainer, offset: range.endOffset });
        const { start, end } = selection.selectedText(frames);
        const text = positions.readableTextBetween(doc, start, end);
        const clipboard = navigator.clipboard;
        const descriptor = Object.getOwnPropertyDescriptor(clipboard, 'writeText');
        let copied;
        Object.defineProperty(clipboard, 'writeText', { configurable: true, value: async (value) => { copied = value; } });
        try {
          await selection.copySelection(frames, text);
          selection.paintHighlights(frames, [{ start, end, color: 'yellow' }]);
          const [mark] = win.CSS.highlights.get('hayate-yellow');
          const marked = positions.textOffsetsOfRange(doc, mark);
          return { start, end, text, copied, marked };
        } finally {
          if (descriptor) Object.defineProperty(clipboard, 'writeText', descriptor);
          else delete clipboard.writeText;
          selection.clearSelection(frames);
          win.CSS.highlights.delete('hayate-yellow');
        }
      })()`));
      const offsets = { start: expectedStart, end: expectedStart + query.length };
      expect(result, heading).toEqual({ ...offsets, text: query, copied: query, marked: offsets });
    }
  });

});

describe("illustrations in an Aozora Bunko zip", () => {
  async function findPicture(key, naturalWidth) {
    const point = await findIllustrationPoint("img.aozora-illustration", naturalWidth, key);
    const picture = await page.evaluate(inVisibleFrame(`(() => {
      const img = doc.querySelector('img.aozora-illustration');
      const { width, height } = img.getBoundingClientRect();
      return { width, height, paneWidth: frame.clientWidth, paneHeight: frame.clientHeight, src: img.src };
    })()`));
    expect(picture.src).toMatch(RESOURCE_URL);
    expect(picture.width).toBeLessThanOrEqual(picture.paneWidth + 1);
    expect(picture.height).toBeLessThanOrEqual(picture.paneHeight + 1);
    return { ...point, ...picture };
  }

  for (const mode of ["vertical", "horizontal"]) {
    test(`shows its illustrations and captions, fits large pictures, and opens the image viewer in ${mode} text`, async () => {
      await open("aozoraImages");
      await choosePages(SINGLE_BUTTON);
      await openDisplay();
      await click(page, `.display-panel.open .writing-mode-switcher .mode-button:nth-child(${mode === "vertical" ? 1 : 2})`);
      await closePanels();
      await waitFor(page, `document.querySelector('.viewer-container.${mode}') !== null`);
      await goToTocEntry(1);
      await waitFor(page, `${VISIBLE_TEXT}.includes('絵の前の文章。')`);
      const image = await findPicture(mode === "vertical" ? "ArrowLeft" : "ArrowRight", 320);
      expect(await page.evaluate(inVisibleFrame(`win.getComputedStyle(doc.querySelector('.aozora-image-label'), '::after').content`))).toBe('"緑の挿絵"');
      expect(await page.evaluate(inVisibleFrame(`win.getComputedStyle(doc.querySelector('.aozora-image-label')).display`))).toBe("block");
      mkdirSync(path.join(RUN_DIR, "screenshots"), { recursive: true });
      writeFileSync(path.join(RUN_DIR, "screenshots", `aozora-images-${mode}.png`), await page.screenshot());
      await clickAt(page, image.x, image.y);
      await waitFor(page, `document.querySelector('.image-viewer-picture')?.naturalWidth === 320`);
      await press(page, "Escape", { selector: "body" });
      await waitFor(page, `document.querySelector('.image-viewer') === null`);
      await goToTocEntry(2);
      await waitFor(page, `${VISIBLE_TEXT}.includes('大きな絵の前。')`);
      const large = await findPicture(mode === "vertical" ? "ArrowLeft" : "ArrowRight", 1600);
      expect(large.width).toBeLessThan(1600);
    });
  }

  test("uses visible labels for unsafe, absent and non-image entries without shifting text offsets", async () => {
    await goToTocEntry(3);
    await waitFor(page, `${VISIBLE_TEXT}.includes('代わりの表示の前。')`);
    const { labels, positions } = await page.evaluate(inVisibleFrame(`(async () => {
      const { readableTextNodes } = await import('/src/reader/textPosition.ts');
      const labels = [...doc.querySelectorAll('.aozora-image-label')].map((label) => ({
        text: label.dataset.label, drawn: win.getComputedStyle(label, '::after').content, nodes: label.childNodes.length,
      }));
      const text = readableTextNodes(doc).map((node) => node.data).join('');
      const old = doc.cloneNode(true);
      for (const node of old.querySelectorAll('.aozora-image-label, .aozora-illustration')) node.remove();
      const without = readableTextNodes(old).map((node) => node.data).join('');
      return { labels, positions: { text, without, after: text.indexOf('代わりの表示の後。'), beforeAfter: without.indexOf('代わりの表示の後。') } };
    })()`));
    expect(labels.map((label) => label.text)).toEqual([
      "［挿絵：../escape.png］", "［挿絵：/absolute.png］", "［挿絵：C:drive.png］", "［挿絵：back\\slash.png］",
      "見つからない図", "［挿絵：fake.png］", "［挿絵：script.svg］",
    ]);
    expect(labels.every((label) => label.nodes === 0 && label.drawn !== "none")).toBe(true);
    expect(await page.evaluate(VISIBLE_IMAGES)).toEqual([]);
    expect(positions.text).toBe(positions.without);
    expect(positions.after).toBeGreaterThan(0);
    expect(positions.after).toBe(positions.beforeAfter);

    // キャプションだけを持つ章も、説明を置く余地を残し、文字ノードを増やさない。
    const file = path.join(FIXTURE_DIR, "aozora-caption-only.zip");
    writeFileSync(file, zip([
      { name: "book.txt", data: "説明だけの章\n著者\n\n［＃「山と川」のキャプション付きの図（fig.png）入る］\n底本：見本\n" },
      { name: "fig.png", data: png(320, 240, [78, 154, 6]) },
    ]));
    await openFile(file, "説明だけの章");
    await waitFor(page, `${VISIBLE_IMAGES}.length === 1 && ${IMAGES_LOADED}`);
    expect(await page.evaluate(inVisibleFrame(`({ fullPage: doc.querySelector('.epub-image-page') !== null, caption: win.getComputedStyle(doc.querySelector('.aozora-image-label'), '::after').content })`))).toEqual({ fullPage: false, caption: '"山と川"' });
  });

  test("a URL-shaped image name opens no network connection and causes no CSP violation", async () => {
    const connections = [];
    const server = net.createServer((socket) => {
      connections.push("connection");
      socket.on("error", () => {});
      socket.end();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const watch = await watchConsole(page);
    try {
      const file = path.join(FIXTURE_DIR, "aozora-external-image.zip");
      writeFileSync(file, zip([{ name: "book.txt", data: `接続しない図\n著者\n\n前［＃挿絵（${origin}/image.png）入る］後\n底本：見本\n` }]));
      await openFile(file, "接続しない図");
      await new Promise((resolve) => setTimeout(resolve, 2500));
      expect(connections).toEqual([]);
      expect(await page.evaluate(VISIBLE_IMAGES)).toEqual([]);
      expect(await page.evaluate(inVisibleFrame(`doc.querySelector('.aozora-image-label')?.dataset.label`))).toBe(`［挿絵：${origin}/image.png］`);
      expect(watch.messages.filter((message) => /Refused to|Content Security Policy/i.test(message.text))).toEqual([]);
    } finally {
      watch.stop();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("a single markerless text in a zip", () => {
  test("opens through the direct text path and keeps positions and bookmarks for the zip", async () => {
    await open("plainText");
    await choosePages(SINGLE_BUTTON);
    const directText = await page.evaluate(VISIBLE_TEXT);
    expect(directText).toContain("はやて");
    expect(directText).toContain("<script>");
    await turn("ArrowLeft");
    await savedPosition("plainText");

    await open("plainTextZip");
    expect(await page.evaluate(VISIBLE_TEXT)).toBe(directText);
    expect(await page.evaluate(`document.querySelector('.viewer-container.vertical') !== null`)).toBe(true);
    expect(await page.evaluate(inVisibleFrame("doc.querySelectorAll('script').length"))).toBe(0);
    await turn("ArrowLeft");
    const position = await savedPosition("plainTextZip");
    const file = path.join(FIXTURE_DIR, FIXTURE_BOOKS.plainTextZip.file);
    expect(position.fingerprint).toMatch(new RegExp(`^v1:${readFileSync(file).length.toString(16)}:`));
    await press(page, "b", { selector: "body" });
    await savedBookmarks("plainTextZip", (marks) => marks.length === 1);
    const marks = JSON.parse(readFileSync(annotationsFile(file), "utf8"));
    expect(entryKey(marks.path)).toBe(entryKey(file));
    expect(marks.fingerprint).toBe(position.fingerprint);
    const left = await currentPage();
    await open("horizontal");
    await open("plainTextZip");
    expect(await currentPage()).toBe(left);
  });
});

describe("comic archive", () => {
  test("opens a CBZ with its pages in order, named by its ComicInfo.xml, turning right to left", async () => {
    await open("comic");
    await choosePages(SINGLE_BUTTON);
    const title = `${READING_FRAMES}.filter(${CHAPTER_LOADED})
      .map((f) => f.contentDocument.title)`;
    expect(await page.evaluate(title)).toEqual(["1"]);
    const [first] = await page.evaluate(VISIBLE_IMAGES);
    expect(first.src).toMatch(RESOURCE_URL);
    await waitFor(page, `${IMAGES_LOADED}`);

    // p2 は p1 の後、p10 の前に来る。名前を数として並べる
    await press(page, "ArrowLeft", { selector: "body" });
    await waitFor(page, `${title}.join() === '2'`);
    expect(await totalPages()).toBe(FIXTURE_BOOKS.comic.pages);
    // 画像には、縦や横に変える文字が無い
    expect(await page.evaluate(`document.querySelector('.writing-mode-switcher') === null`)).toBe(true);
  });
});

describe("fixed-layout pages on whole pixels", () => {
  // ページの大きさが小数だと、iframe は丸められるのに中の body は小数の幅で縮小され、最後の 1 列が
  // 塗り切れずに背景が線に見える (端の暗い漫画の見開きの真ん中に明るい縦線が出た)
  const visibleGeometry = `[...document.querySelectorAll('.epub-content [data-active-chapter-view] iframe')]
    .map((f) => {
      const r = f.getBoundingClientRect();
      const b = f.contentDocument.body.getBoundingClientRect();
      return {
        left: r.left,
        right: r.right,
        width: r.width,
        height: r.height,
        top: r.top,
        bodyLeft: b.left,
        bodyRight: b.right,
        bodyWidth: b.width,
        bodyHeight: b.height,
      };
    })
    .sort((a, b) => a.left - b.left)`;

  // 実際の漫画の大きさ (1178x1667 など、窓にぴったりは収まらない) の、端が暗いページ
  const darkComic = () => {
    const file = path.join(RUN_DIR, "dark-comic.cbz");
    writeFileSync(file, zip([
      ...Array.from({ length: 4 }, (_, i) => ({ name: `p${i + 1}.png`, data: png(1177, 1669, [30, 25, 20]) })),
      { name: "ComicInfo.xml", data: '<?xml version="1.0" encoding="utf-8"?><ComicInfo><Title>Dark pages</Title><Manga>YesAndRightToLeft</Manga></ComicInfo>' },
    ]));
    return file;
  };

  test("a two-page spread of a comic is made of whole pixels that meet exactly in the middle", async () => {
    await openFile(darkComic(), "Dark pages");
    // 見開きにすると、アプリは見開きの文書を組み直す。組み終えるまで (前の 1 ページの画面が残る間)
    await choosePages(SPREAD_BUTTON);
    await press(page, "ArrowLeft", { selector: "body" });
    await waitFor(page, `${visibleGeometry}.length === 2 && ${IMAGES_LOADED}`);
    const [left, right] = await page.evaluate(visibleGeometry);
    for (const pane of [left, right]) {
      expect(Number.isInteger(pane.width)).toBe(true);
      expect(Number.isInteger(pane.height)).toBe(true);
      expect(Number.isInteger(pane.left)).toBe(true);
      expect(Number.isInteger(pane.top)).toBe(true);
      // body の縮小後の幅が、iframe の幅をちょうど覆う (float32 丸めで 1px 未満すら欠けない)
      expect(pane.bodyWidth).toBeGreaterThanOrEqual(pane.width - 1e-4);
      expect(Math.abs(pane.bodyWidth - pane.width)).toBeLessThan(0.01);
      expect(pane.bodyHeight).toBeGreaterThanOrEqual(pane.height - 0.01);
    }
    expect(left.width).toBe(right.width);
    expect(left.right).toBe(right.left);
    // 左ページは右端 (ノド側)、右ページは左端 (ノド側) にすき間なく接する
    expect(Math.abs(left.bodyRight - left.width)).toBeLessThan(1e-3);
    expect(Math.abs(right.bodyLeft)).toBeLessThan(1e-3);
  });

  test("a single page is whole pixels too, wherever it is centred", async () => {
    await openFile(darkComic(), "Dark pages");
    await choosePages(SINGLE_BUTTON);
    await waitFor(page, `${visibleGeometry}.length === 1 && ${IMAGES_LOADED}`);
    const [pane] = await page.evaluate(visibleGeometry);
    expect(Number.isInteger(pane.width) && Number.isInteger(pane.height)).toBe(true);
    expect(Number.isInteger(pane.left) && Number.isInteger(pane.top)).toBe(true);
    expect(Math.abs(pane.bodyWidth - pane.width)).toBeLessThan(0.01);
  });
});

describe("shifting fixed-layout spreads", () => {
  const shiftButton = '.display-panel.open [aria-keyshortcuts="S"]';
  const visibleTitles = `${READING_FRAMES}.filter(${CHAPTER_LOADED})
    .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
    .map((f) => f.contentDocument?.title)`;
  const seePages = async (titles) => {
    try {
      await waitFor(
        page,
        `JSON.stringify(${visibleTitles}) === ${js(js(titles))} && ${VISIBLE_IMAGES}.every((image) => image.loaded)`,
      );
    } catch (error) {
      const actual = await page.evaluate(`({ titles: ${visibleTitles}, images: ${VISIBLE_IMAGES}, labels: ${PAGE_LABELS} })`).catch(() => null);
      throw new Error(`${error.message} (actual: ${JSON.stringify(actual)})`, { cause: error });
    }
  };
  const pressKey = (key) => press(page, key, { selector: "body" });

  test("keeps the open page and its bookmark when shifting a right-to-left CBZ", async () => {
    await open("comic");
    await choosePages(SPREAD_BUTTON);
    await pressKey("Home");
    await seePages(["1"]);
    await pressKey("ArrowLeft");
    await seePages(["3", "2"]);
    await pressKey("b");
    await savedBookmarks("comic", (marks) => marks.some((mark) => mark.chapterIndex === 1));

    await openDisplay();
    expect(await page.evaluate(`document.querySelector(${js(shiftButton)})?.getAttribute('aria-pressed')`)).toBe("false");
    await click(page, shiftButton);
    await seePages(["2", "1"]);
    expect(await page.evaluate(`document.querySelector(${js(shiftButton)})?.getAttribute('aria-pressed')`)).toBe("true");
    await closePanels();
    expect(await page.evaluate(`!!document.querySelector('header.toolbar button[aria-pressed="true"]')`)).toBe(true);

    await pressKey("s");
    await seePages(["3", "2"]);
    await pressKey("s");
    await seePages(["2", "1"]);

    await choosePages(SINGLE_BUTTON);
    await seePages(["2"]);
    await openDisplay();
    expect(await page.evaluate(`!!document.querySelector(${js(shiftButton)})`)).toBe(false);
    await pressKey("s");
    await closePanels();
    await choosePages(SPREAD_BUTTON);
    await seePages(["2", "1"]);

    // 右綴じのスライダーは値 1 が 4 ページ目。見開きは 3 ページ目から始まる。
    await fill(page, ".position-slider", "1");
    await seePages(["4", "3"]);
    expect(await currentPage()).toBe(3);
    expect(await totalPages()).toBe(5);
    await savedPosition("comic", (position) => position.chapterIndex === 3);
    await closeForRestart();
    await startApp({ keepData: true, timeoutMs: RESTART_START_TIMEOUT_MS });
    page = await connectApp();
    await open("comic");
    await seePages(["4", "3"]);
    expect((await savedPosition("comic")).chapterIndex).toBe(3);
    await pressKey("ArrowLeft");
    await seePages(["5"]);
    expect(await currentPage()).toBe(5);
  }, 120_000);

  test("shifts a left-to-right ZIP and offers the next volume only when the last page is shown", async () => {
    const book = path.join(FIXTURE_DIR, FIXTURE_BOOKS.comicLeft.file);
    const next = path.join(FIXTURE_DIR, FIXTURE_BOOKS.aozora.file);
    const libraryNext = path.join(DATA_HOME, SHARED_DIR, "library-next.json");
    const { books = {} } = existsSync(libraryNext) ? JSON.parse(readFileSync(libraryNext, "utf8")) : {};
    books[book] = { nextPath: next, nextTitle: FIXTURE_BOOKS.aozora.title };
    mkdirSync(path.dirname(libraryNext), { recursive: true });
    writeFileSync(libraryNext, js({ version: 1, books }));

    await open("comicLeft");
    await choosePages(SPREAD_BUTTON);
    await seePages(["1"]);
    await pressKey("ArrowRight");
    await seePages(["2", "3"]);
    expect(await page.evaluate(`!!document.querySelector('.next-volume')`)).toBe(false);
    await pressKey("s");
    await seePages(["1", "2"]);
    await pressKey("ArrowRight");
    await seePages(["3", "4"]);
    await waitFor(page, `document.querySelector('.next-volume .primary-button')?.textContent.includes(${js(FIXTURE_BOOKS.aozora.title)})`);
    expect(await page.evaluate(`document.querySelectorAll('.position-pace span').length`)).toBe(1);

    await pressKey("s");
    await seePages(["2", "3"]);
    expect(await page.evaluate(`!!document.querySelector('.next-volume')`)).toBe(false);
    await pressKey("End");
    await seePages(["4"]);
    await waitFor(page, `!!document.querySelector('.next-volume')`);
  });

  test.each([false, true])("respects fixed EPUB spread declarations (declared: %s)", async (declared) => {
    const name = declared ? "Declared spreads" : "Automatic spreads";
    const file = path.join(RUN_DIR, declared ? "declared-spreads.epub" : "automatic-spreads.epub");
    const sides = ["rendition:page-spread-center", "page-spread-left", "page-spread-right"];
    writeFileSync(file, epub({
      identifier: `urn:hayate:spread:${declared}`,
      title: name,
      author: "",
      language: "en",
      direction: "ltr",
      fixedLayout: { width: 100, height: 150, spread: "both" },
      chapters: sides.map((side, i) => ({
        title: String(i + 1),
        body: `<p>${i + 1}</p>`,
        properties: declared ? side : undefined,
      })),
    }));
    await openFile(file, name);
    await choosePages(SPREAD_BUTTON);
    await seePages(["1"]);
    await openDisplay();
    expect(await page.evaluate(`!!document.querySelector(${js(shiftButton)})`)).toBe(!declared);
    await closePanels();
    await pressKey("s");
    if (declared) {
      await pressKey("ArrowRight");
      await seePages(["2", "3"]);
    } else {
      await seePages(["1", "2"]);
    }
  });
});

describe("comic in a zip", () => {
  const frames = "[...document.querySelectorAll('.epub-content [data-active-chapter-view] iframe')]";
  const titles = `${frames}.map((f) => f.contentDocument.title)`;
  const images = `${frames}.flatMap((f) => [...(f.contentDocument?.images ?? [])])
    .map((img) => ({ src: img.getAttribute('src'), loaded: img.complete && img.naturalWidth > 0 }))`;
  const loadedPage = (number) => `(() => {
    const frames = ${frames};
    if (frames.length !== 1 || frames[0].contentDocument?.title !== ${js(number)}) return false;
    const [image] = frames[0].contentDocument.images;
    return image?.complete && image.naturalWidth > 0;
  })()`;

  test("opens a zip of pictures only as a comic, in order, turning right to left, named by the zip", async () => {
    await open("comicZip");
    await choosePages(SINGLE_BUTTON);
    await waitFor(page, loadedPage("1"));
    const [first] = await page.evaluate(images);
    expect(first.src).toMatch(RESOURCE_URL);
    expect(await totalPages()).toBe(FIXTURE_BOOKS.comicZip.pages);
    // p7, p8, p9, p10 の順 (p10 は p7 の後ろ。名前を数として並べる)。右から左へ送る
    expect(await turn("ArrowLeft")).toBe(2);
    expect(await turn("ArrowLeft")).toBe(3);
    expect(await turn("ArrowLeft")).toBe(4);
    await waitFor(page, loadedPage("4"));
    // 戻れる
    expect(await turn("ArrowRight")).toBe(3);
    // 画像には、縦や横に変える文字が無い
    expect(await page.evaluate(`document.querySelector('.writing-mode-switcher') === null`)).toBe(true);
  });

  test("opens a zip of pictures with a plain description text as a comic too", async () => {
    await open("comicZipNote");
    await choosePages(SINGLE_BUTTON);
    await waitFor(page, loadedPage("1"));
    expect(await totalPages()).toBe(FIXTURE_BOOKS.comicZipNote.pages);
    expect(await page.evaluate(`document.querySelector('.error-message')`)).toBeNull();
  });

  test("opens ten pictures with two plain descriptions as a comic", async () => {
    await open("comicZipNotes");
    await choosePages(SINGLE_BUTTON);
    await waitFor(page, loadedPage("1"));
    expect(await totalPages()).toBe(FIXTURE_BOOKS.comicZipNotes.pages);
    expect(await turn("ArrowLeft")).toBe(2);
    expect(await page.evaluate(`document.querySelector('.error-message')`)).toBeNull();
  });

  test("reverses an image ZIP's page turns, keeps the page and remembers the direction per book", async () => {
    const rtl = ".display-panel.open .page-direction-switcher button:first-child";
    const ltr = ".display-panel.open .page-direction-switcher button:last-child";
    const spreadTitles = `${frames}
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
      .map((f) => f.contentDocument.title)`;
    await open("comicZip");
    await choosePages(SINGLE_BUTTON);
    await press(page, "Home", { selector: "body" });
    await waitFor(page, `${titles}.join() === '1'`);
    const before = await currentPage();
    await openDisplay();
    expect(await page.evaluate(`document.querySelector('${rtl}').getAttribute('aria-pressed')`)).toBe("true");
    await closePanels();
    await page.evaluate(REMEMBER_BOOK_FRAMES);
    await press(page, "d", { selector: "body" });
    await waitForBookView(page, { afterOpen: true });
    await waitFor(page, `${titles}.join() === '${before}'`);
    expect(await turn("ArrowRight")).toBe(before + 1);
    await savedBookSettings((books) => Object.values(books).some((book) => book.reversePageDirection));
    await savedPosition("comicZip", (entry) => entry.chapterIndex === before);

    await open("comicZipNotes");
    await openDisplay();
    expect(await page.evaluate(`document.querySelector('${rtl}').getAttribute('aria-pressed')`)).toBe("true");
    await closePanels();
    await open("comicZip");
    await choosePages(SPREAD_BUTTON);
    await press(page, "Home", { selector: "body" });
    await waitFor(page, `${spreadTitles}.join() === '1'`);
    await press(page, "ArrowRight", { selector: "body" });
    const leftToRight = await waitFor(page, `${spreadTitles}.length === 2 && ${spreadTitles}`);
    await openDisplay();
    expect(await page.evaluate(`document.querySelector('${ltr}').getAttribute('aria-pressed')`)).toBe("true");
    await click(page, rtl);
    await closePanels();
    await waitFor(page, `JSON.stringify(${spreadTitles}) === ${js(js(leftToRight.toReversed()))}`);
    await savedBookSettings((books) => Object.values(books).every((book) => !book.reversePageDirection));
  });

  test("a zip with several texts and too few pictures says why, and the next book opens", async () => {
    const few = path.join(RUN_DIR, "few-pictures.zip");
    writeFileSync(
      few,
      zip([
        { name: "readme.txt", data: "ただの説明\n" },
        { name: "license.txt", data: "配布の説明\n" },
        { name: "1.png", data: png(10, 10, [0, 0, 0]) },
      ]),
    );
    await openBook(few);
    await waitFor(page, `document.querySelector('.error-message[role="alert"]') !== null`, { timeoutMs: 30_000 });
    expect(await page.evaluate(`document.querySelector('.error-message')?.textContent ?? ''`)).toMatch(/10/);

    await open("aozoraZip");
    expect(await page.evaluate(`document.querySelector('.error-message')`)).toBeNull();
    rmSync(few);
  });
});

describe("a file that cannot be read", () => {
  test("says the book cannot be opened, and the next book opens as usual", async () => {
    const broken = path.join(RUN_DIR, "broken.epub");
    writeFileSync(broken, "This is not an EPUB, only text with the name of one.");
    await openBook(broken);
    await waitFor(page, `document.querySelector('.error-message[role="alert"]') !== null`, { timeoutMs: 30_000 });
    expect(await page.evaluate(`document.querySelector('.error-detail')?.textContent ?? ''`)).not.toBe("");

    await open("horizontal");
    expect(await page.evaluate(`document.querySelector('.error-message')`)).toBeNull();
    rmSync(broken);
  });
});

describe("reopening a Japanese horizontal book", () => {
  const settingsAndSize = `({ width: innerWidth, height: innerHeight })`;
  // WebKitGTK は、横書きの日本語で、ページの最初の文字に箱を 2 つ返す。前のページの最終行の
  // 末尾に置かれた幅 0 の箱と、本物の箱 (src/reader/rects.ts)。見本の横書きの本は英語で、
  // 縦書きの本は縦書きなので、どちらでも起きず、開き直した後の確認も章の題名だけを見ていた。
  // ここでは、ページの最初の文字が段落の途中にあるページで止め、同じページが開くことを確かめる
  for (const [name, button, panes] of [
    ["one page", SINGLE_BUTTON, 1],
    ["a spread", SPREAD_BUTTON, 2],
  ]) {
    test(`opens ${name} where it was left, on a page that starts in the middle of a paragraph`, async () => {
      await open("horizontalJa");
      await choosePages(button);
      // ページ数は組み直す前の値も残る。選んだ表示になってからページを送る。
      await waitFor(page, `(${WHERE}).then((where) => where?.panes === ${panes})`);
      await waitFor(page, `${PAGES_COUNTED}`, { timeoutMs: 20_000 });
      let where = null;
      for (let i = 0; i < 30 && !(where?.midParagraph && (await currentPage()) >= 3); i++) {
        await turn("ArrowRight");
        where = await page.evaluate(WHERE);
      }
      expect(where?.midParagraph).toBe(true);
      expect(where.panes).toBe(panes);
      const left = { page: await currentPage(), start: where.start };
      await savedOffset("horizontalJa", left.start);
      if (process.env.HAYATE_INSPECTOR_TRACE) trace("reopen-before", {
        name, panes: where.panes, state: await page.evaluate(settingsAndSize), spreadMode: readSettingsFile().display?.spreadMode,
      });

      await closeForRestart();
      await startApp({ keepData: true, timeoutMs: RESTART_START_TIMEOUT_MS });
      page = await connectApp();
      await open("horizontalJa");
      await waitFor(page, `${PAGES_COUNTED}`, { timeoutMs: 20_000 });
      const reopened = await page.evaluate(WHERE);
      if (process.env.HAYATE_INSPECTOR_TRACE) trace("reopen-after", {
        name, panes: reopened?.panes,
        state: await page.evaluate(settingsAndSize), spreadMode: readSettingsFile().display?.spreadMode,
      });
      expect(reopened.panes).toBe(panes);
      expect({ page: await currentPage(), start: reopened.start }).toEqual(left);
    }, 120_000);
  }
});

describe("closing the window", () => {
  // 読書位置は最大 0.5 秒ぶん貯めてから書く。ページを送ってすぐに閉じても、最後の位置は残る
  // (src-tauri/src/closing.rs)。閉じる操作はタイトルバーのボタンと同じ (道具の close)。
  // Windows と Hyprland では、閉じる操作をまだ確かめていないので動かさない
  const canClose = process.platform !== "win32" && !process.env.HYPRLAND_INSTANCE_SIGNATURE;
  test.skipIf(!canClose)("keeps the place of the pages just turned, and then exits", async () => {
    await open("horizontalJa");
    await waitFor(page, `${PAGES_COUNTED}`, { timeoutMs: 20_000 });
    const key = entryKey(path.join(FIXTURE_DIR, FIXTURE_BOOKS.horizontalJa.file));
    const written = () => {
      try {
        return JSON.parse(readFileSync(READING_STATE_FILE, "utf8")).books[key]?.chapterTextOffset;
      } catch {
        return undefined;
      }
    };
    const before = written();
    for (let i = 0; i < 5; i++) {
      await press(page, "ArrowRight", { selector: "body" });
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const { start } = await page.evaluate(WHERE);
    expect(start).not.toBe(before);

    try {
      await page.close();
      expect(closeWindow()).toBe(true);
      // アプリが終わってから読む。終わる前なら、貯める時間が明けて書いたのかもしれない
      expect(await waitUntilExited()).toBe(true);
      expect(written()).toBe(start);
    } finally {
      // 途中で落ちても止める (残ったアプリが後の試験を落とさないように)
      await stopApp();
    }
    await startApp({ keepData: true, timeoutMs: RESTART_START_TIMEOUT_MS });
    page = await connectApp();
  }, 120_000);
});

describe("the next start", () => {
  // 本は最初のページから位置が動くと覚えられ、上の本はどれもそうなった。アプリを止めても
  // 遅れて書く分は書き出されないので、先に最後の本の分が書かれるのを待つ。
  test("lists the books read as recent, and reopens one where it was left", async () => {
    await savedPosition("aozora");
    await savedPosition("comic");
    const left = await savedPosition("vertical");
    await closeForRestart();
    // 最初の画面の一覧は新しい順の最大 24 冊 (MAX_RECENT_BOOKS)。ここまでの試験が開いた本の数や順に
    // 頼らないよう、確かめる 3 冊を「いちばん新しく読んだ本」にしておく (アプリを止めている間に、
    // 読んだ日時だけを新しくする。ほかの記録は変えない)
    const reading = JSON.parse(readFileSync(READING_STATE_FILE, "utf8"));
    const recent = ["vertical", "comic", "aozora"];
    const newest = Math.max(Date.now(), ...Object.values(reading.books).map((entry) => Date.parse(entry.lastReadAt) || 0));
    recent.forEach((key, i) => {
      const entry = reading.books[entryKey(path.join(FIXTURE_DIR, FIXTURE_BOOKS[key].file))];
      entry.lastReadAt = new Date(newest + recent.length - i).toISOString();
    });
    writeFileSync(READING_STATE_FILE, JSON.stringify(reading, null, 2));
    await startApp({ keepData: true, timeoutMs: RESTART_START_TIMEOUT_MS });
    page = await connectApp();

    const titles = () => page.evaluate(`[...document.querySelectorAll('.recent-book-title')].map((e) => e.textContent)`);
    const wanted = recent.map((key) => FIXTURE_BOOKS[key].title);
    await waitFor(page, `${js(wanted)}.every((title) => [...document.querySelectorAll('.recent-book-title')].some((e) => e.textContent === title))`);
    // 新しいものから。ほかに何冊並んでいても、読んだ日時の順に先頭へ
    expect((await titles()).slice(0, 3)).toEqual(wanted);

    // 一覧から外した本は、次に開くまで出てこない (後のテストが使わないコミックで)。一覧は上限があり、
    // 外した分を古い本が埋めうるので、数ではなく、その本が消えたことを見る
    const comic = FIXTURE_BOOKS.comic.title;
    await page.evaluate(`[...document.querySelectorAll('.recent-item')]
      .find((item) => item.querySelector('.recent-book-title').textContent === ${js(comic)})
      .querySelector('.recent-forget').click()`);
    await waitFor(page, `![...document.querySelectorAll('.recent-book-title')].some((e) => e.textContent === ${js(comic)})`);
    expect(await titles()).toEqual(expect.arrayContaining([FIXTURE_BOOKS.vertical.title, FIXTURE_BOOKS.aozora.title]));
    const file = entryKey(path.join(FIXTURE_DIR, FIXTURE_BOOKS.comic.file));
    const state = () => JSON.parse(readFileSync(READING_STATE_FILE, "utf8"));
    const deadline = Date.now() + 10_000;
    while (state().books[file] && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
    expect(state().books[file]).toBeUndefined();

    await open("vertical");
    const chapter = FIXTURE_BOOKS.vertical.chapters[left.chapterIndex].split("　")[0];
    await waitFor(page, `${VISIBLE_TEXT}.includes(${js(chapter)})`);
  }, 120_000);

  test("opens a book at the bookmark Hayate Library asks for", async () => {
    const marks = await savedBookmarks("vertical", (marks) => marks.some((mark) => mark.note));
    const memo = marks.find((mark) => mark.note);
    await open("vertical");
    await goToTocEntry(3);
    await waitFor(page, `${VISIBLE_TEXT}.includes('第三章')`);
    await open("horizontal");
    await openBook("vertical", { bookmark: memo.id });
    await waitFor(page, `document.querySelector('header.toolbar .toolbar-button.icon-only.active svg path[d="M12 20h9"]') !== null`, {
      timeoutMs: 30_000,
    });
  }, 120_000);

  test("opens a book at a highlight Hayate Library asks for", async () => {
    const [highlight] = await savedHighlights("vertical", (marks) => marks.length > 0);
    await open("vertical");
    await goToTocEntry(3);
    await waitFor(page, `${VISIBLE_TEXT}.includes('第三章')`);
    await open("horizontal");
    await openBook("vertical", { bookmark: highlight.id });
    await waitFor(page, `${VISIBLE_TEXT}.includes(${js(highlight.text)})`, { timeoutMs: 30_000 });
  }, 120_000);

  // ダブルクリックしたファイルのパスは、ページができる前にコマンドラインで届く。ページは
  // マウントしたときにそれを取りに行かなければならない
  test("opens a book passed on the command line", async () => {
    await closeForRestart();
    await startApp({ keepData: true, book: "horizontal", timeoutMs: RESTART_START_TIMEOUT_MS });
    page = await connectApp();

    // 前回の位置で開くので章は決めず、実際に本文が読めるまで待つ。
    await waitForBookView(page, { title: FIXTURE_BOOKS.horizontal.title, minTextLength: 51 });
    expect(await page.evaluate(`document.querySelector('.error-message') === null`)).toBe(true);
  }, 120_000);

  // ウィンドウを最初に描くまで、アニメーションフレームは届かない (ソフトウェア描画の Xvfb では起動の
  // 直後に約 0.5 秒、CPU が混んでいると数秒)。フレームだけを待つと、文書は組み終えているのに、本を開いた
  // 直後の最初のビューが隠れたままで、本文が空の画面になった。フレームが 1 つも届かなくても、本の
  // 最初のページが出る
  test("shows the first page of a book even when no animation frame arrives", async () => {
    await page.evaluate(`window.e2eAnimationFrame = window.requestAnimationFrame; window.requestAnimationFrame = () => 0`);
    try {
      await open("vertical");
      await waitForBookView(page, { title: FIXTURE_BOOKS.vertical.title, minTextLength: 51 });
    } finally {
      await page.evaluate(`window.requestAnimationFrame = window.e2eAnimationFrame`);
    }
    // フレームが届く前の状態を、次の試験に持ち越さない
    await open("horizontal");
    await waitForBookView(page, { title: FIXTURE_BOOKS.horizontal.title, minTextLength: 51 });
  }, 120_000);
});

describe("sync between computers", () => {
  /** 16 進の FNV-1a 64。src-tauri/src/fingerprint.rs が同期のファイルに付ける名前と同じ */
  const hashHex = (text) => {
    let hash = 0xcbf29ce484222325n;
    for (const byte of Buffer.from(text, "utf8")) {
      hash ^= BigInt(byte);
      hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
    }
    return hash.toString(16).padStart(16, "0");
  };

  test("opens a book where another computer left it, with the marks made there", async () => {
    const file = path.join(FIXTURE_DIR, FIXTURE_BOOKS.horizontal.file);
    const here = JSON.parse(readFileSync(READING_STATE_FILE, "utf8")).books[entryKey(file)];
    expect(here.fingerprint).toMatch(/^v1:/);
    // この端末ではない、どこか
    const chapterIndex = here.chapterIndex === 0 ? 2 : 0;

    const folder = path.join(RUN_DIR, "sync-e2e");
    rmSync(folder, { recursive: true, force: true });
    const devices = path.join(folder, "hayate-sync", "devices");
    const books = path.join(devices, "00000000000000ab", "reader", "books");
    mkdirSync(books, { recursive: true });
    const at = new Date(Date.now() + 60_000).toISOString();
    writeFileSync(
      path.join(books, `${hashHex(here.fingerprint)}.json`),
      JSON.stringify({
        version: 1,
        fingerprint: here.fingerprint,
        title: FIXTURE_BOOKS.horizontal.title,
        state: { path: "/elsewhere/horizontal.epub", chapterIndex, pageInChapter: 0, chapterProgress: 0, progress: 0.5, finished: false, lastReadAt: at },
        annotations: {
          path: "",
          fingerprint: here.fingerprint,
          updatedAt: at,
          bookmarks: [
            { id: "bm-elsewhere", chapterIndex, pageInChapter: 0, chapterProgress: 0, label: "", excerpt: "", page: 0, progress: 0.5, createdAt: at, updatedAt: at, note: "a note from elsewhere" },
          ],
          highlights: [],
          deleted: [],
        },
      }),
    );
    const settings = path.join(DATA_HOME, SHARED_DIR, "sync.json");
    writeFileSync(settings, JSON.stringify({ version: 1, folder, deviceId: "00000000000000cd" }));

    await open("vertical");
    await open("horizontal");
    const chapter = FIXTURE_BOOKS.horizontal.chapters[chapterIndex].split(":")[0];
    await waitFor(page, `${VISIBLE_TEXT}.includes(${js(chapter)})`, { timeoutMs: 30_000 });
    const marks = await savedBookmarks("horizontal", (saved) => saved.some((m) => m.id === "bm-elsewhere"));
    expect(marks.find((m) => m.id === "bm-elsewhere").note).toBe("a note from elsewhere");

    // この端末は、本について知っていることを、パスを除いて自分のフォルダに書いた
    const own = path.join(devices, "00000000000000cd", "reader", "books", `${hashHex(here.fingerprint)}.json`);
    const deadline = Date.now() + 10_000;
    while (!existsSync(own) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
    const written = readFileSync(own, "utf8");
    expect(written).toContain("bm-elsewhere");
    expect(written).not.toContain(FIXTURE_DIR);
    expect(written).not.toContain("/elsewhere/");
    rmSync(settings);
  }, 120_000);
});

// この 2 つは FIXTURE_BOOKS に無い本を開くので、「最近読んだ本」の数を数える試験 (the next start) の
// 後ろに置く。
describe("a book that points at a server of ours", () => {
  // 外へのリンク・リンクの属性・先読みのヒントを、手元の接続を数えるサーバーに向けた本。何を押しても、
  // 何を置いてあっても、接続は 1 つも来ず (要求が無い接続も数える。preconnect は要求を送らずに
  // 繋ぐだけ)、章の文書は blob: のまま動かない。link は Rust 側の処理 (epub/chapters.rs) が外す。
  // 画像などの読み込みは、次の試験が確かめる (CSP が止める)。
  test("clicking its links, and its head hints, open no connection and move no document", async () => {
    const connections = [];
    const server = net.createServer((socket) => {
      connections.push("connection");
      socket.on("data", (chunk) => connections.push(chunk.toString("latin1").split("\r\n")[0]));
      socket.on("error", () => {});
      socket.end("HTTP/1.0 200 OK\r\nContent-Length: 0\r\n\r\n");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    try {
      const file = path.join(FIXTURE_DIR, "link-hints.epub");
      const hint = (rel) => `<link rel="${rel}" href="${origin}/probe-${rel}"/>`;
      writeFileSync(
        file,
        epub({
          identifier: "urn:uuid:link-hints",
          title: "Link hints",
          author: "Test",
          language: "en",
          chapters: [
            {
              title: "Hints",
              head: ["preconnect", "dns-prefetch", "prefetch", "prerender", "preload", "stylesheet"].map(hint).join(""),
              body: [
                `<p><a id="plain" href="${origin}/probe-plain">plain</a></p>`,
                `<p><a id="blank" href="${origin}/probe-blank" target="_blank">blank</a></p>`,
                `<p><a id="download" href="${origin}/probe-download" download="x.txt">download</a></p>`,
                `<p><a id="ping" href="${origin}/probe-link" ping="${origin}/probe-ping">ping</a></p>`,
                `<p><a id="mailto" href="mailto:someone@127.0.0.1">mail</a></p>`,
                `<p><a id="script" href="javascript:alert(1)">script</a></p>`,
                `<p><a id="data" href="data:text/html,x">data</a></p>`,
                `<p><a id="same" href="#top">same</a></p><p id="top">top</p>`,
              ].join(""),
            },
          ],
        }),
      );
      await openFile(file, "Link hints");
      const clickIn = async (id) => {
        const point = await page.evaluate(`(() => {
          const frame = [...document.querySelectorAll('.epub-content iframe')]
            .filter((f) => getComputedStyle(f).visibility !== 'hidden')
            .find((f) => f.contentDocument.getElementById(${js(id)}));
          const f = frame.getBoundingClientRect();
          const r = frame.contentDocument.getElementById(${js(id)}).getBoundingClientRect();
          return { x: Math.round(f.left + r.left + 10), y: Math.round(f.top + r.top + r.height / 2) };
        })()`);
        await clickAt(page, point.x, point.y);
        await new Promise((resolve) => setTimeout(resolve, 300));
      };
      for (const id of ["plain", "blank", "download", "ping", "same", "mailto", "script", "data"]) await clickIn(id);
      // 先読みや事前の接続は、読み込みの後に遅れて起きることがある
      await new Promise((resolve) => setTimeout(resolve, 2000));
      expect(connections).toEqual([]);
      expect(
        await page.evaluate(`[...document.querySelectorAll('.epub-content iframe')].every((f) =>
          f.contentWindow.location.protocol === 'blob:' && f.contentWindow.location.hash === ''
          && f.sandbox.value === 'allow-same-origin' && f.tabIndex === -1)`),
      ).toBe(true);
      // 外へのリンクは、開かずにアドレスだけを示す
      expect(await page.evaluate(`document.querySelector('.notice-banner')?.innerText ?? ''`)).toContain("data:text/html,x");
      // 残った <link> は章に入っていない
      expect(
        await page.evaluate(`[...document.querySelectorAll('.epub-content iframe')]
          .some((f) => f.contentDocument.querySelector('link') !== null)`),
      ).toBe(false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }, 90_000);

  // 画像・CSS・フォント・メディア・フレームなど、読み込みを起こすものすべてを、手元のサーバーに向けた本。
  // Rust 側の処理は <link> のほか外を指す URL を取り除かないので、止めるのは CSP だけになる。開発版にも
  // CSP が効く (vite.config.ts が Vite の応答に付け、章の文書にも自分の CSP がある。reader/chapterHtml.ts)。
  test("its images, styles, fonts, media and frames open no connection", async () => {
    const connections = [];
    const probes = new Map();
    const names = ["import", "font", "body-bg", "list", "cursor", "img", "srcset", "picture", "video",
      "poster", "audio", "object", "embed", "iframe", "srcdoc", "svg-image", "inline-bg", "input-image"];
    try {
      for (const name of names) {
        const server = net.createServer((socket) => {
          const connection = { name, request: null };
          connections.push(connection);
          socket.setTimeout(5000, () => socket.destroy());
          socket.once("data", (chunk) => {
            connection.request = chunk.toString("latin1").split("\r\n")[0];
            socket.end("HTTP/1.0 200 OK\r\nContent-Length: 0\r\n\r\n");
          });
          socket.on("error", () => {});
        });
        await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
        const origin = `http://127.0.0.1:${server.address().port}`;
        probes.set(name, { server, origin });
        ourServers.push(origin);
      }
      const url = (name) => `${probes.get(name).origin}/probe-${name}`;
      const file = path.join(FIXTURE_DIR, "external-loads.epub");
      writeFileSync(
        file,
        epub({
          identifier: "urn:uuid:external-loads",
          title: "External loads",
          author: "Test",
          language: "en",
          chapters: [
            {
              title: "Loads",
              head:
                `<style>@import url("${url("import")}.css");` +
                ` @font-face { font-family: "Probe"; src: url("${url("font")}.woff2"); }` +
                ` body { font-family: "Probe", serif; background-image: url("${url("body-bg")}.png"); }` +
                ` p.k { list-style-image: url("${url("list")}.png"); cursor: url("${url("cursor")}.png"), auto; }</style>`,
              body: [
                `<p class="k">External loads</p>`,
                `<img src="${url("img")}.png" alt="i"/>`,
                `<img srcset="${url("srcset")}.png 2x" alt="s"/>`,
                `<picture><source srcset="${url("picture")}.png"/><img alt="p"/></picture>`,
                `<video src="${url("video")}.mp4" poster="${url("poster")}.png" preload="auto"></video>`,
                `<audio src="${url("audio")}.mp3" preload="auto"></audio>`,
                `<object data="${url("object")}.png"></object><embed src="${url("embed")}.png"/>`,
                `<iframe src="${url("iframe")}"></iframe>`,
                `<iframe srcdoc="&lt;img src=${url("srcdoc")}.png&gt;"></iframe>`,
                `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><image href="${url("svg-image")}.png" width="40" height="40"/></svg>`,
                `<div style="background: url(${url("inline-bg")}.png)">b</div>`,
                `<input type="image" src="${url("input-image")}.png"/>`,
              ].join(""),
            },
          ],
        }),
      );
      await openFile(file, "External loads");
      // 読み込みは、文書ができた後に遅れて起きることがある
      await new Promise((resolve) => setTimeout(resolve, 2500));
      expect(connections).toEqual([]);
      expect(await page.evaluate(`(() => {
        const doc = document.querySelector(".epub-content iframe").contentDocument;
        return {
          active: doc.querySelectorAll("iframe, frame, fencedframe, object, embed, portal").length,
          disabled: doc.querySelectorAll("hayate-disabled-embed").length,
        };
      })()`)).toEqual({ active: 0, disabled: 4 });
      // 自分の CSP を章の文書の先頭に持つ (本の head より前)
      expect(
        await page.evaluate(`[...document.querySelectorAll('.epub-content iframe')].every((f) =>
          f.contentDocument.head.firstElementChild?.getAttribute('http-equiv') === 'Content-Security-Policy')`),
      ).toBe(true);
    } finally {
      await Promise.all([...probes.values()].map(({ server }) => new Promise((resolve) => server.close(resolve))));
    }
  }, 90_000);
});

describe("the last page of a chapter", () => {
  test("is not blank when the last paragraph fills the page exactly and only its margin spills over", async () => {
    // 最後の段落がページの下端にちょうど収まると、その後ろの余白が次の段にはみ出す。余白は見えない
    // ので、段の数 (scrollWidth) だけで数えると、空白だけのページが 1 枚増える
    await fill(page, "#margin-slider", "32");
    const file = path.join(FIXTURE_DIR, "exact-fit.epub");
    writeFileSync(
      file,
      epub({
        identifier: "urn:uuid:exact-fit",
        title: "Exact fit",
        author: "Test",
        language: "en",
        chapters: [
          {
            title: "Exact fit",
            body:
              "<p>The first page.</p>" +
              '<p id="fill" style="break-before:column;height:calc(100vh - 64px);margin:0 0 0.8em 0">Exactly one page tall.</p>',
          },
        ],
      }),
    );
    await openFile(file, "Exact fit");
    await choosePages(SINGLE_BUTTON);
    await waitFor(page, PAGES_COUNTED);
    expect(await totalPages()).toBe(2);
    await press(page, "End", { selector: "body" });
    await waitFor(page, `${VISIBLE_TEXT}.includes('Exactly one page tall.')`);
    // 数えた結果と、画面のページ送りが同じ: 2 ページ目より先へは進めない
    await press(page, "ArrowRight", { selector: "body" });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await currentPage()).toBe(2);
    expect(await page.evaluate(`${VISIBLE_TEXT}.includes('Exactly one page tall.')`)).toBe(true);
  }, 90_000);
});

describe("a heading at the foot of a page", () => {
  test("moves to the next page with the text after it, and the spacing around it stays", async () => {
    // WebKitGTK の段組みは break-after: avoid を無視するので、見出しの箱に後ろの 3 行ぶんを含めて
    // (chapterHtml.ts の h1::after)、段の残りに収まらなければ見出しごと次の段へ送る。見本の本には
    // 見出しが段の最後に来る章が無いので、上の空白の高さで、見出しの 1 行がちょうど段の最後に
    // 収まる (後ろの余白と本文は収まらない) 章を作る。18px・1.8 は行送り 32px、見出しは前 64px・
    // 行 32px・後 32px
    await fill(page, "#margin-slider", "32");
    const file = path.join(FIXTURE_DIR, "heading-at-foot.epub");
    writeFileSync(
      file,
      epub({
        identifier: "urn:uuid:heading-at-foot",
        title: "Heading at foot",
        author: "Test",
        language: "en",
        chapters: [
          {
            title: "Heading at foot",
            body:
              '<div style="height:calc(100vh - 64px - 100px)">Filler.</div>' +
              "<h2>Foot heading</h2><p>Text after the heading.</p><p>More text.</p>",
          },
        ],
      }),
    );
    await openFile(file, "Heading at foot");
    await choosePages(SINGLE_BUTTON);
    await waitFor(page, PAGES_COUNTED);
    const geometry = await page.evaluate(`(() => {
      const fr = ${READING_FRAMES}.find(${CHAPTER_LOADED});
      const d = fr.contentDocument;
      const pageOf = (el) => {
        const r = d.createRange(); r.selectNodeContents(el);
        return Math.floor((r.getClientRects()[0].left + 1) / fr.clientWidth);
      };
      const h = d.querySelector('h2'); const p = d.querySelector('h2 + p');
      const rh = h.getBoundingClientRect(); const rp = p.getBoundingClientRect();
      const after = getComputedStyle(h, '::after');
      return { heading: pageOf(h), text: pageOf(p), gap: rp.top - (rh.bottom - parseFloat(after.height)), afterHeight: after.height };
    })()`);
    // 見出しは 2 ページ目 (見出しだけが 1 ページ目の最後に残らない) で、後ろの本文と同じページ
    expect(geometry.heading).toBe(1);
    expect(geometry.text).toBe(1);
    // 見出しの行の下端と本文の間は、後ろの余白 32px のまま (::after の箱は見えない)
    expect(geometry.gap).toBeCloseTo(32, 0);
    expect(geometry.afterHeight).toBe("96px");
  }, 90_000);

  test("at the end of a chapter, with nothing after it, stays with the text before it, wrapped or not", async () => {
    // 後ろに何も続かない見出しには、後ろの 3 行ぶんの箱を足さない (足すと、文字は収まるのに箱が収まらず、
    // 前の本文と同じページに残るはずの見出しだけが次のページに送られる)。見出しの後ろに本文が続くとき
    // (見出しが section や header に包まれていても、本文が要素に包まれていなくても) は、見出しごと本文と
    // 一緒に次のページへ送る
    await fill(page, "#margin-slider", "32");
    const filler = '<div style="height:calc(100vh - 64px - 100px)">Filler.</div>';
    const cases = [
      ["plain end", filler + "<h2>Foot heading</h2>", 0],
      ["section end", "<section>" + filler + "<h2>Foot heading</h2></section>", 0],
      ["end with empty elements after", "<section>" + filler + "<h2>Foot heading</h2></section><div></div><p></p><br/>", 0],
      ["section, text follows", "<section>" + filler + "<h2>Foot heading</h2></section><p>Text after.</p><p>More text.</p>", 1],
      ["header, text follows", "<header>" + filler + "<h1>Foot heading</h1></header><p>Text after.</p><p>More text.</p>", 1],
      // 見出しの後ろが、要素に包まれていない文字だけのとき (CSS では見分けられないので、章の組み立てが見出しに印を付ける)
      ["bare text follows", filler + "<h2>Foot heading</h2>Text after the heading, which no element wraps, long enough for two lines.", 1],
      ["br and bare text follow", filler + "<h2>Foot heading</h2><br/>Text after the heading, which no element wraps.<br/>More text.", 1],
      ["div, bare text follows", "<div>" + filler + "<h2>Foot heading</h2>Text after the heading, which no element wraps.</div>", 1],
    ];
    for (const [name, body, page_] of cases) {
      const title = `Heading at the end ${name}`;
      const file = path.join(FIXTURE_DIR, "heading-at-end.epub");
      writeFileSync(file, epub({ identifier: `urn:uuid:heading-at-end-${name}`, title, author: "Test", language: "en", chapters: [{ title, body }] }));
      await openFile(file, title);
      await choosePages(SINGLE_BUTTON);
      await waitFor(page, PAGES_COUNTED);
      const heading = await page.evaluate(`(() => {
        const fr = ${READING_FRAMES}.find(${CHAPTER_LOADED});
        const h = fr.contentDocument.querySelector('h1, h2');
        const r = fr.contentDocument.createRange(); r.selectNodeContents(h);
        return Math.floor((r.getClientRects()[0].left + 1) / fr.clientWidth);
      })()`);
      expect(heading, name).toBe(page_);
    }
  }, 120_000);
});

describe("the people a book names", () => {
  /** 読書位置のファイルにある、この本の項目。書かれるまで待つ (書き出しは少し遅れる) */
  async function savedEntry(file) {
    const deadline = Date.now() + 10_000;
    for (;;) {
      try {
        const entry = JSON.parse(readFileSync(READING_STATE_FILE, "utf8")).books[entryKey(file)];
        if (entry) return entry;
      } catch {
        // まだ書かれていない
      }
      if (Date.now() > deadline) throw new Error(`no reading state for ${file}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  const BOOK_AUTHOR = `(document.querySelector('.book-author')?.textContent ?? '')`;

  test("an EPUB with several creators shows all of them, while the records keep the first one", async () => {
    const file = path.join(FIXTURE_DIR, "many-hands.epub");
    writeFileSync(
      file,
      epub({
        identifier: "urn:uuid:hayate-fixture-many-hands",
        title: "Many Hands",
        author: "John Doe",
        creators: [
          { name: "John Doe", role: "aut" },
          { name: "神西清", id: "tr", refinedRole: "trl" },
          { name: "Jane Roe", role: "ill" },
          { name: "Plain Name" },
        ],
        language: "en",
        direction: "ltr",
        chapters: [{ title: "One", body: "<h2>One</h2><p>Text.</p>" }],
      }),
    );
    await openFile(file, "Many Hands");
    const line = "/ John Doe, 神西清 (translator), Jane Roe (illustrator), Plain Name";
    await waitFor(page, `${BOOK_AUTHOR} === ${js(line)}`);
    // 全員を、ツールバーの題名の欄の title にも出す
    expect(await page.evaluate(`document.querySelector('.book-info').title`)).toBe(
      "Many Hands / John Doe, 神西清 (translator), Jane Roe (illustrator), Plain Name",
    );
    // 読書位置の記録の `author` は、これまでどおり最初の 1 人。全員は `authors` (名前と役割) に書く
    const entry = await savedEntry(file);
    expect(entry.author).toBe("John Doe");
    expect(entry.authors).toEqual([
      { name: "John Doe", role: "aut" },
      { name: "神西清", role: "trl" },
      { name: "Jane Roe", role: "ill" },
      { name: "Plain Name", role: "" },
    ]);
  }, 60_000);

  test("an Aozora Bunko translation shows the author and the translator, with the same identifier as before", async () => {
    const file = path.join(FIXTURE_DIR, "translated.txt");
    writeFileSync(file, "貧しき人々\nBEDNYE LYUDI\nフョードル・ドストエフスキー\n神西清訳\n\n　本文です。\n");
    await openFile(file, "貧しき人々");
    await waitFor(page, `${BOOK_AUTHOR} === '/ フョードル・ドストエフスキー, 神西清訳'`);
    const entry = await savedEntry(file);
    expect(entry.identifier).toBe("aozora:貧しき人々:フョードル・ドストエフスキー");
    expect(entry.author).toBe("フョードル・ドストエフスキー");
    expect(entry.authors).toEqual([
      { name: "フョードル・ドストエフスキー", role: "" },
      { name: "神西清訳", role: "" },
    ]);
  }, 60_000);

  test("the first screen lists them too for a book opened on this computer", async () => {
    // 最初の画面の一覧は新しい順の最大 24 冊。ここまでに開いた本の数で押し出されないよう、確かめる 3 冊を
    // 開き直して先頭側に置く。位置の記録 (lastReadAt) が新しくなるまで待つ (書くのは少し後)
    const records = () => JSON.parse(readFileSync(READING_STATE_FILE, "utf8")).books;
    const reopen = async (file, title) => {
      const before = records()[entryKey(file)]?.lastReadAt ?? "";
      await openFile(file, title);
      const deadline = Date.now() + 10_000;
      while ((records()[entryKey(file)]?.lastReadAt ?? "") <= before) {
        if (Date.now() > deadline) throw new Error(`${title} was not recorded as read again`);
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    };
    await reopen(path.join(FIXTURE_DIR, "many-hands.epub"), "Many Hands");
    await reopen(path.join(FIXTURE_DIR, "translated.txt"), "貧しき人々");
    await reopen(path.join(FIXTURE_DIR, FIXTURE_BOOKS.aozora.file), FIXTURE_BOOKS.aozora.title);
    // 再読み込みは遅れて起こる。印を付け、印のない新しい文書になってから待つ (再読み込みの前の文書で待ち終えない)
    await page.evaluate(`window.e2eBeforeReload = true; location.reload()`);
    await waitFor(page, `window.e2eBeforeReload === undefined && document.querySelectorAll('.recent-item').length > 0`, { timeoutMs: 30_000 });
    const authors = await page.evaluate(`Object.fromEntries([...document.querySelectorAll('.recent-item')]
      .map((item) => [item.querySelector('.recent-book-title').textContent, item.querySelector('.recent-author')?.textContent ?? '']))`);
    expect(authors["Many Hands"]).toBe("John Doe, 神西清 (translator), Jane Roe (illustrator), Plain Name");
    expect(authors["貧しき人々"]).toBe("フョードル・ドストエフスキー, 神西清訳");
    expect(authors[FIXTURE_BOOKS.aozora.title]).toBe(FIXTURE_BOOKS.aozora.author);
  }, 60_000);

  test("the first screen lists every author from the shared file alone, with nothing kept on this device", async () => {
    // ほかの端末が書いたつもりの記録だけを、共有フォルダに足す。1 つは `authors` を持ち、もう 1 つは
    // 持たない (相手の古い書き方) ので、最初の 1 人だけが出る
    await closeForRestart();
    const state = JSON.parse(readFileSync(READING_STATE_FILE, "utf8"));
    for (const entry of Object.values(sharedRecords(FIXTURE_DIR))) {
      // 本のファイルは中身を読まれないが、鍵 (実体のパス) を作るために、あるものにしておく
      writeFileSync(entry.path, "");
      state.books[entryKey(entry.path)] = { ...entry, path: entryKey(entry.path) };
    }
    // 一覧は新しい順の最大 24 冊。この端末で開いた本が、ほかの試験の本に押し出されないよう、読んだ日時を
    // 今に (ほかの端末の分は 2099 年なので先頭)
    state.books[entryKey(path.join(FIXTURE_DIR, "many-hands.epub"))].lastReadAt = new Date().toISOString();
    writeFileSync(READING_STATE_FILE, JSON.stringify(state, null, 2));

    await startApp({ keepData: true, timeoutMs: RESTART_START_TIMEOUT_MS });
    page = await connectApp();
    await waitFor(page, `document.querySelectorAll('.recent-item').length > 0`, { timeoutMs: 30_000 });
    // この端末には何も覚えていない (著者の一覧は共有ファイルだけから出る)
    expect(await page.evaluate(`localStorage.getItem('hayate-reader-recent-authors')`)).toBeNull();
    const authors = await page.evaluate(`Object.fromEntries([...document.querySelectorAll('.recent-item')]
      .map((item) => [item.querySelector('.recent-book-title').textContent, item.querySelector('.recent-author')?.textContent ?? '']))`);
    expect(authors["Read Elsewhere"]).toBe("Anna Kim, 神西清 (translator), Bob Lee (illustrator)");
    expect(authors["Read by an Old Build"]).toBe("Old Writer");
    // この端末で開いた本も、共有ファイルの一覧から出る
    expect(authors["Many Hands"]).toBe("John Doe, 神西清 (translator), Jane Roe (illustrator), Plain Name");
  }, 120_000);
});

describe("the reading log", () => {
  // 読んだ時間と読み終えた日は、読書位置とは別のファイルに、この端末の分だけを書く
  // (src-tauri/src/reading_log.rs)。窓が後ろへ回ったとき (blur) までを数えて、すぐ書く
  const READING_LOG_FILE = path.join(path.dirname(READING_STATE_FILE), "reading-log.json");
  const localDay = (now = new Date()) => {
    const pad = (n) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  /** この本の記録。`ready` が真になるまで待つ */
  async function loggedBook(fingerprint, ready) {
    const deadline = Date.now() + 10_000;
    for (;;) {
      let book;
      try {
        book = JSON.parse(readFileSync(READING_LOG_FILE, "utf8")).books[fingerprint];
      } catch {
        // まだ書かれていない
      }
      if (book && ready(book)) return book;
      if (Date.now() > deadline) throw new Error(`The reading log is not as expected: ${JSON.stringify(book)}`);
      await sleep(200);
    }
  }
  const secondsOf = (book) => Object.values(book.days ?? {}).reduce((sum, day) => sum + day.seconds, 0);

  test("counts the time between page turns, and the day the last page is reached once", async () => {
    const title = "Reading log";
    const file = path.join(FIXTURE_DIR, "reading-log.epub");
    writeFileSync(file, epub({
      identifier: "urn:uuid:reading-log",
      title,
      author: "Test",
      language: "en",
      chapters: Array.from({ length: 3 }, (_, i) => ({
        title: `Chapter ${i + 1}`,
        body: "<p>" + "One more page to read. ".repeat(800) + "</p>",
      })),
    }));
    // 本を開く前から時刻を固定する。ページ送りや IPC を待った実時間を読書に足さない。
    await page.evaluate(`(() => {
      window.e2eRealNow = Date.now;
      window.e2eReadingNow = Date.now();
      Date.now = () => window.e2eReadingNow;
    })()`);
    try {
      await openFile(file, title);
      await page.evaluate("document.fonts.ready.then(() => true)");
      await waitFor(page, `${PAGES_COUNTED} && ${inVisibleFrame("doc.fonts.status === 'loaded'")}`, { timeoutMs: 20_000 });
      await page.evaluate("window.dispatchEvent(new Event('blur'))");
      for (let i = 0; i < 5; i++) {
        if (i > 0) await page.evaluate("window.e2eReadingNow += 2500");
        await turn("PageDown");
      }
    } finally {
      await page.evaluate(`(() => {
        window.dispatchEvent(new Event('blur'));
        Date.now = window.e2eRealNow;
        delete window.e2eRealNow;
        delete window.e2eReadingNow;
      })()`);
    }
    const key = entryKey(file);
    const deadline = Date.now() + 10_000;
    let state;
    while (Date.now() < deadline) {
      state = JSON.parse(readFileSync(READING_STATE_FILE, "utf8")).books[key];
      if (state?.fingerprint) break;
      await sleep(100);
    }
    expect(state?.fingerprint).toMatch(/^v1:[0-9a-f]+:[0-9a-f]{16}$/);
    const book = await loggedBook(state.fingerprint, (b) => secondsOf(b) >= 10);
    expect(secondsOf(book)).toBe(10);
    expect(Object.keys(book.days)).toEqual([localDay()]);
    expect(book.title).toBe(title);
    expect(book.finishes ?? []).toEqual([]);
    expect(JSON.stringify(JSON.parse(readFileSync(READING_LOG_FILE, "utf8")))).not.toContain(FIXTURE_DIR);

    // 最後のページへ。読み終えた日が 1 つ付く。広い窓では見開きで、最後の見開きの左のページは最後の 1 つ手前
    // (本全体で 18 / 19 ページ目など) だが、最後のページが右に見えているので読み終えたと数える
    await press(page, "End", { selector: "body" });
    const finished = await loggedBook(state.fingerprint, (b) => (b.finishes ?? []).length === 1);
    expect(finished.finishes[0].day).toBe(localDay());
    expect(finished.finishes[0].at).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);

    // 最後のページの前後を行き来しても、同じ読み通しなので増えない
    for (let i = 0; i < 3; i++) {
      await turn("ArrowLeft");
      await sleep(300);
      await turn("ArrowRight");
      await sleep(300);
    }
    await page.evaluate(`window.dispatchEvent(new Event('blur'))`);
    await sleep(500);
    const again = await loggedBook(state.fingerprint, () => true);
    expect(again.finishes).toHaveLength(1);
    // 同じ日のうちに前半へ戻って末尾へ到達しても、1 日 1 回までなので増えない
    await press(page, "Home", { selector: "body" });
    await waitFor(page, `${PAGE_LABELS}.current === 1`);
    await press(page, "End", { selector: "body" });
    await waitFor(page, `${PAGE_LABELS}.current >= ${PAGE_LABELS}.total - 1`);
    await page.evaluate(`window.dispatchEvent(new Event('blur'))`);
    await sleep(500);
    const sameDay = await loggedBook(state.fingerprint, () => true);
    expect(sameDay.finishes).toHaveLength(1);

    // 翌日になって前半から読み直して末尾へ着けば、新しい 1 回として記録される
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(12, 0, 0, 0);
    const nextDay = localDay(tomorrow);
    const nextDayMs = tomorrow.getTime();
    await page.evaluate(`(() => {
      const RealDate = Date;
      const offset = ${nextDayMs} - RealDate.now();
      window.e2eRealDate = RealDate;
      class ShiftedDate extends RealDate {
        constructor(...args) {
          if (args.length === 0) super(RealDate.now() + offset);
          else super(...args);
        }
        static now() {
          return RealDate.now() + offset;
        }
      }
      window.Date = ShiftedDate;
    })()`);
    try {
      await press(page, "Home", { selector: "body" });
      await waitFor(page, `${PAGE_LABELS}.current === 1`);
      await press(page, "End", { selector: "body" });
      const reread = await loggedBook(state.fingerprint, (b) => (b.finishes ?? []).length === 2);
      expect(reread.finishes).toHaveLength(2);
      expect(reread.finishes[1].day).toBe(nextDay);
    } finally {
      await page.evaluate(`(() => {
        if (window.e2eRealDate) {
          window.Date = window.e2eRealDate;
          delete window.e2eRealDate;
        }
      })()`);
    }
    // 次の試験に最初のページから渡す
    await press(page, "Home", { selector: "body" });
    await waitFor(page, `${PAGE_LABELS}.current === 1`);
    await sleep(1000);
  }, 120_000);
});

describe("zooming a comic page", () => {
  const visibleRow = `document.querySelector('[data-active-chapter-view]')`;
  const transform = () => page.evaluate(`${visibleRow}?.style.transform ?? ''`);
  const scaleOf = async () => {
    const match = (await transform()).match(/scale\(([\d.]+)\)/);
    return match ? Number(match[1]) : 1;
  };
  const offsetOf = async () => {
    const match = (await transform()).match(/translate\((-?[\d.]+)px(?:, (-?[\d.]+)px)?\)/);
    return match ? { x: Number(match[1]), y: Number(match[2] ?? 0) } : { x: 0, y: 0 };
  };
  const titles = `[...((${visibleRow})?.querySelectorAll('iframe') ?? [])]
    .map((f) => f.contentDocument?.title)`;
  const pressKey = (key) => press(page, key, { selector: "body" });
  const wheel = (init) => page.evaluate(`window.dispatchEvent(new WheelEvent('wheel', {
    bubbles: true, cancelable: true, ${Object.entries(init).map(([k, v]) => `${k}: ${js(v)}`).join(", ")} })); true`);

  const openSingle = async (key) => {
    await open(key);
    await choosePages(SINGLE_BUTTON);
    await pressKey("Home");
    await waitFor(page, `${titles}.join() === '1' && ${IMAGES_LOADED}`);
  };

  test("zooms with + - 0, shows the zoom, and 0 puts the page back exactly", async () => {
    await openSingle("comic");
    expect(await page.evaluate(`document.querySelector('.page-zoom-controls') === null`)).toBe(true);
    await pressKey("+");
    await pressKey("+");
    await waitFor(page, `document.querySelector('.page-zoom-percent')?.textContent === '156%'`);
    expect(await scaleOf()).toBeCloseTo(1.5625);
    await pressKey("-");
    await waitFor(page, `document.querySelector('.page-zoom-percent')?.textContent === '125%'`);
    await pressKey("-");
    await waitFor(page, `document.querySelector('.page-zoom-controls') === null`);
    expect(await transform()).toBe("");
    await pressKey("=");
    await pressKey("0");
    await waitFor(page, `document.querySelector('.page-zoom-controls') === null`);
    expect(await transform()).toBe("");
    // 画像をクリックしても拡大表示は開かず、ページをめくる (右綴じの本は左が次)
    await click(page, ".nav-zone-left");
    await waitFor(page, `${titles}.join() === '2'`);
    expect(await page.evaluate(`document.querySelector('.image-viewer') === null`)).toBe(true);
  });

  test("zooms with Ctrl+wheel towards the pointer, and the plain wheel turns the page when not zoomed", async () => {
    await openSingle("comic");
    const center = await page.evaluate(`(() => {
      const { left, top, width, height } = document.querySelector('.epub-content').getBoundingClientRect();
      return { clientX: left + width / 2, clientY: top + height / 2 };
    })()`);
    await wheel({ deltaY: -400, ctrlKey: true, ...center });
    await waitFor(page, `document.querySelector('.page-zoom-percent')?.textContent === '200%'`);
    await wheel({ deltaY: 400, ctrlKey: true, ...center });
    await waitFor(page, `document.querySelector('.page-zoom-controls') === null`);
    await wheel({ deltaY: 300 });
    await waitFor(page, `${titles}.join() === '2'`);
  });

  test("moves a zoomed page before turning it, starting at the top right of a right-to-left page", async () => {
    await openSingle("comic");
    for (let i = 0; i < 6; i++) await pressKey("+");
    await waitFor(page, `document.querySelector('.page-zoom-percent')?.textContent === '381%'`);
    // 窓の中心に向かって拡大したので、まだ動かしていない
    expect(await offsetOf()).toEqual({ x: 0, y: 0 });
    // ← は右綴じの本の次のページ。ページの端まで見える部分が動いてから、めくる
    await pressKey("ArrowLeft");
    const left = await offsetOf();
    expect(left.x).toBeGreaterThan(0);
    expect(await page.evaluate(`${titles}.join()`)).toBe("1");
    await pressKey("ArrowLeft");
    await waitFor(page, `${titles}.join() === '2'`);
    // 倍率はそのまま、次のページの右上から
    expect(await scaleOf()).toBeCloseTo(3.8147, 3);
    const next = await offsetOf();
    expect(next.x).toBeCloseTo(-left.x, 1);
    expect(next.y).toBeGreaterThan(0);
    // 右の端なので、→ はすぐ前のページへ戻り、そのページの読み終わる角 (左下) に置く
    await pressKey("ArrowRight");
    await waitFor(page, `${titles}.join() === '1'`);
    const back = await offsetOf();
    expect(back.x).toBeCloseTo(left.x, 1);
    expect(back.y).toBeLessThan(0);
    await pressKey("0");
  });

  test("starts a left-to-right page at its top left, and moves right before it turns", async () => {
    await openSingle("comicLeft");
    for (let i = 0; i < 6; i++) await pressKey("+");
    await waitFor(page, `document.querySelector('.page-zoom-percent')?.textContent === '381%'`);
    // → は左から右の本の次のページ。まず右の端まで見える部分が動く
    await pressKey("ArrowRight");
    const right = await offsetOf();
    expect(right.x).toBeLessThan(0);
    expect(await page.evaluate(`${titles}.join()`)).toBe("1");
    await pressKey("ArrowRight");
    await waitFor(page, `${titles}.join() === '2'`);
    // 次のページは左上から (見える部分が左の端・上の端に寄る)
    const next = await offsetOf();
    expect(next.x).toBeCloseTo(-right.x, 1);
    expect(next.y).toBeGreaterThan(0);
    // ← は左の端なので、すぐ前のページへ戻り、そのページの右下から
    await pressKey("ArrowLeft");
    await waitFor(page, `${titles}.join() === '1'`);
    const back = await offsetOf();
    expect(back.x).toBeCloseTo(right.x, 1);
    expect(back.y).toBeLessThan(0);
    await pressKey("0");
  });

  test("Space reads a zoomed page in order and then turns it", async () => {
    await openSingle("comic");
    for (let i = 0; i < 4; i++) await pressKey("+");
    await waitFor(page, `document.querySelector('.page-zoom-percent')?.textContent === '244%'`);
    const seen = [await offsetOf()];
    for (let i = 0; i < 30 && (await page.evaluate(`${titles}.join()`)) === "1"; i++) {
      const before = await transform();
      await pressKey(" ");
      // ページをめくったときは、読み込みと差し替えが済むまで次の Space を送らない
      await waitFor(page, `${titles}.join() === '2' || (${titles}.join() === '1' && (${visibleRow}).style.transform !== ${js(before)})`);
      if ((await page.evaluate(`${titles}.join()`)) === "1") seen.push(await offsetOf());
    }
    await waitFor(page, `${titles}.join() === '2'`);
    // 右から左へ進み、行の端で次の行 (下) の右へ戻る
    expect(seen[1].x).toBeGreaterThan(seen[0].x);
    expect(seen.some((o, i) => i > 0 && o.y < seen[i - 1].y && o.x < seen[i - 1].x)).toBe(true);
    await pressKey("0");
  });

  test("drags a zoomed page, and a drag does not turn it", async () => {
    await openSingle("comic");
    for (let i = 0; i < 6; i++) await pressKey("+");
    await waitFor(page, `document.querySelector('.viewer-container.pannable') !== null`);
    const before = await offsetOf();
    await dragPage(-100, -100);
    const after = await offsetOf();
    expect(after.x).toBeCloseTo(before.x - 100, 0);
    expect(after.y).toBeCloseTo(before.y - 100, 0);
    expect(await page.evaluate(`${titles}.join()`)).toBe("1");
    await pressKey("0");
  });

  test("does nothing in a book of text, and turns pages in it as before", async () => {
    await open("vertical");
    await pressKey("+");
    await pressKey("0");
    expect(await page.evaluate(`document.querySelector('.page-zoom-controls') === null`)).toBe(true);
    expect(await page.evaluate(`[...document.querySelectorAll('[data-chapter-view]')].every((row) => row.style.transform === '')`)).toBe(true);
  });
});

describe("fitting a comic page to the width", () => {
  const visibleRow = `document.querySelector('[data-active-chapter-view]')`;
  const offsetY = async () => {
    const match = (await page.evaluate(`${visibleRow}?.style.transform ?? ''`)).match(/translate\((-?[\d.]+)px(?:, (-?[\d.]+)px)?\)/);
    return match ? Number(match[2] ?? 0) : 0;
  };
  const paneSize = () => page.evaluate(`(() => {
    const pane = ${visibleRow}?.querySelector('[data-fixed-pane]');
    return pane ? [pane.offsetWidth, pane.offsetHeight] : null;
  })()`);
  const titles = `[...((${visibleRow})?.querySelectorAll('iframe') ?? [])]
    .map((f) => f.contentDocument?.title)`;
  const pressKey = (key) => press(page, key, { selector: "body" });
  const viewButtons = ".display-panel.open .fixed-view-switcher .mode-button";
  const container = () => page.evaluate(`(() => {
    const c = document.querySelector('.epub-content');
    return [c.clientWidth, c.clientHeight];
  })()`);

  test("fits the width, scrolls a tall page, and turns the page at its bottom and back at its top", async () => {
    await open("comic");
    await choosePages(SPREAD_BUTTON);
    await pressKey("Home");
    // 見開きのずらしは、前の試験が残したままかもしれない (最初のページは 1 枚か、2 枚の組の片方)
    await waitFor(page, `${PAGE_LABELS}.current === 1 && ${IMAGES_LOADED}`);
    const [width, height] = await container();

    await openDisplay();
    expect(await page.evaluate(`[...document.querySelectorAll(${js(viewButtons)})].map((b) => b.getAttribute('aria-pressed'))`)).toEqual(["true", "false", "false"]);
    await click(page, `${viewButtons}:nth-child(2)`);
    await closePanels();
    await waitFor(page, `(${visibleRow})?.querySelector('[data-fixed-pane]')?.offsetWidth === ${width}`);
    // 500x750 のページは幅 = 窓の幅、高さは 1.5 倍で窓からはみ出し、上から読み始める
    const [paneWidth, paneHeight] = await paneSize();
    expect(paneWidth).toBe(width);
    expect(paneHeight).toBe(Math.round(width * 1.5));
    const top = await offsetY();
    expect(Math.abs(top - (paneHeight - height) / 2)).toBeLessThan(1);

    // ↓ は下へ動かし、下の端まで来て初めて次のページへ。次のページも上から (見開きではなく 1 ページずつ)
    await pressKey("ArrowDown");
    expect(await offsetY()).toBeLessThan(top);
    expect(await page.evaluate(`${titles}.join()`)).toBe("1");
    for (let i = 0; i < 8 && (await page.evaluate(`${titles}.join()`)) === "1"; i++) {
      const before = await page.evaluate(`${visibleRow}?.style.transform`);
      await pressKey("ArrowDown");
      await waitFor(page, `${titles}.join() === '2' || (${titles}.join() === '1' && (${visibleRow}).style.transform !== ${js(before)})`);
    }
    await waitFor(page, `${titles}.join() === '2'`);
    expect(Math.abs((await offsetY()) - top)).toBeLessThan(1);
    // 前のページへ戻ると、その読み終わる下の端から
    await pressKey("ArrowUp");
    await waitFor(page, `${titles}.join() === '1'`);
    expect(Math.abs((await offsetY()) + top)).toBeLessThanOrEqual(1);
    // 左右の矢印は、動かす所が無いのですぐめくる (右綴じは ← が次)
    await pressKey("ArrowLeft");
    await waitFor(page, `${titles}.join() === '2'`);
    expect(Math.abs((await offsetY()) - top)).toBeLessThan(1);
    // 見開きの設定でも、幅に合わせた表示は 1 ページずつ
    await pressKey("ArrowLeft");
    await waitFor(page, `${titles}.join() === '3'`);

    // ホイールも見える部分を動かし、下の端でめくる
    const before = await offsetY();
    const beforeTransform = await page.evaluate(`${visibleRow}?.style.transform`);
    await page.evaluate(`window.dispatchEvent(new WheelEvent('wheel', { deltaY: 200, bubbles: true, cancelable: true })); true`);
    await waitFor(page, `${visibleRow}?.style.transform !== ${js(beforeTransform)} && ${titles}.join() === '3'`);
    expect(await offsetY()).toBeLessThan(before);
    expect(await page.evaluate(`${titles}.join()`)).toBe("3");

    // 窓に収める表示へ戻す。見開きに戻る
    await openDisplay();
    await click(page, `${viewButtons}:nth-child(1)`);
    await closePanels();
    await waitFor(page, `(${visibleRow})?.style.transform === '' && ${titles}.length >= 1`);
    expect(await page.evaluate(`(${visibleRow}).querySelector('[data-fixed-pane]').offsetHeight`)).toBeLessThanOrEqual(height);
    await openDisplay();
    expect(await page.evaluate(`[...document.querySelectorAll(${js(viewButtons)})].map((b) => b.getAttribute('aria-pressed'))`)).toEqual(["true", "false", "false"]);
    await closePanels();
  });

  test("remembers the page size for this book only, across a restart", async () => {
    await open("comic");
    // 前の試験が途中で終わっても、w は「窓に収める」から 1 段進める。
    await openDisplay();
    await click(page, `${viewButtons}:nth-child(1)`);
    await closePanels();
    await waitFor(page, `document.querySelector('.scroll-view') === null && ${titles}.length >= 1`);
    await pressKey("Home");
    await waitFor(page, `${PAGE_LABELS}.current === 1`);
    await pressKey("w");
    await savedBookSettings((books) => Object.values(books).some((entry) => entry.fixedView === "width"));
    await closeForRestart();
    await startApp({ keepData: true, timeoutMs: RESTART_START_TIMEOUT_MS });
    page = await connectApp();
    await open("comic");
    await waitFor(page, `(${visibleRow})?.querySelector('[data-fixed-pane]')?.offsetHeight > (${await container().then((c) => c[1])})`);

    // もう 1 冊の固定レイアウトの本は、窓に収めたまま (本ごとに覚える)
    await open("comicLeft");
    await waitFor(page, `(${visibleRow})?.querySelector('[data-fixed-pane]')?.offsetHeight <= ${(await container())[1]}`);
    // 文章の本には、この選択も w のキーも無い
    await open("vertical");
    await openDisplay();
    expect(await page.evaluate(`document.querySelector('.fixed-view-switcher') === null`)).toBe(true);
    await closePanels();
    await pressKey("w");
    expect(await page.evaluate(`document.querySelector('.fixed-view-switcher') === null`)).toBe(true);

    // 元に戻す。w は 窓に収める → 幅に合わせる → 縦に続ける の順なので、2 回で窓に収める (3 つ目の表示は
    // 次の describe)。窓に収める表示は、覚えている値を消す
    await open("comic");
    await pressKey("w");
    await waitFor(page, `document.querySelector('.scroll-view') !== null`);
    await pressKey("w");
    await waitFor(page, `document.querySelector('.scroll-view') === null`);
    await savedBookSettings((books) => Object.values(books).every((entry) => entry.fixedView === undefined));
  }, 120_000);
});

describe("reading a comic as one column", () => {
  const COLUMN_PAGES = 5;
  /** FIXTURE_BOOKS に無い本の印・読書位置を、ファイルから読む (savedMarks・savedPosition と同じ待ち方) */
  const savedMarksAt = async (file, kind, test) => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      let marks = [];
      try {
        marks = JSON.parse(readFileSync(annotationsFile(file), "utf8"))[kind] ?? [];
      } catch {
        // まだ書かれていない
      }
      if (test(marks)) return marks;
      if (Date.now() > deadline) throw new Error(`${kind} not saved: ${JSON.stringify(marks)}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };
  const savedPositionAt = async (file) => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      let entry;
      try {
        entry = JSON.parse(readFileSync(READING_STATE_FILE, "utf8")).books[entryKey(file)];
      } catch {
        // まだ書かれていない
      }
      if (entry && (entry.chapterIndex > 0 || entry.pageInChapter > 0)) return entry;
      if (Date.now() > deadline) throw new Error(`No position saved: ${JSON.stringify(entry)}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };
  const host = `document.querySelector('.scroll-view')`;
  const mountedPages = () => page.evaluate(`[...document.querySelectorAll('.scroll-page')].map((el) => Number(el.dataset.page))`);
  const scrollTop = () => page.evaluate(`${host}?.scrollTop ?? -1`);
  // scrollTop は整数に丸められるので、1 画素ほどの誤差は見る。
  const waitForScrollTop = (top) => waitFor(page, `Math.abs(${host}.scrollTop - ${top}) <= 1.5`);
  const pressKey = (key) => press(page, key, { selector: "body" });
  const scrollButton = ".display-panel.open .fixed-view-switcher .mode-button:nth-child(3)";
  const fitButton = ".display-panel.open .fixed-view-switcher .mode-button:nth-child(1)";
  const columnReady = `${host} !== null && document.querySelectorAll('[data-chapter-view]').length === 0`;
  const columnPageReady = (index) =>
    `(${CHAPTER_LOADED})(document.querySelector('.scroll-page[data-page="${index}"] iframe'))`;
  const wheel = (init) => page.evaluate(`window.dispatchEvent(new WheelEvent('wheel', {
    bubbles: true, cancelable: true, ${Object.entries(init).map(([k, v]) => `${k}: ${js(v)}`).join(", ")} })); true`);

  const chooseScroll = async () => {
    await openDisplay();
    await click(page, scrollButton);
    await closePanels();
    await waitFor(page, columnReady);
    await waitForBookView(page);
  };
  const backToFit = async () => {
    await openDisplay();
    await click(page, fitButton);
    await closePanels();
    await waitFor(page, `${host} === null`);
    await waitForBookView(page);
  };

  test("puts the pages one under another, reads them by scrolling, and follows the page you are on", async () => {
    // この試験だけの本。読み終えた印や、ほかの試験が挟んだしおりに左右されない
    const file = path.join(RUN_DIR, "scroll-column.cbz");
    writeFileSync(file, zip([
      ...Array.from({ length: COLUMN_PAGES }, (_, i) => ({ name: `p${i + 1}.png`, data: png(500, 750, [40 * i, 120, 200 - 30 * i]) })),
      { name: "ComicInfo.xml", data: "<ComicInfo><Series>Column</Series><Number>1</Number><Manga>YesAndRightToLeft</Manga></ComicInfo>" },
    ]));
    await openFile(file, "Column 1");
    await pressKey("Home");
    await chooseScroll();
    // 500x750 のページは窓の幅いっぱいで 1.5 倍の高さ。5 ページが 1 本につながる
    const [width, height] = await page.evaluate(`(() => { const c = document.querySelector('.epub-content'); return [c.clientWidth, c.clientHeight]; })()`);
    const pageHeight = width * 1.5;
    expect(await page.evaluate(`parseFloat(document.querySelector('.scroll-track').style.height)`)).toBeCloseTo(pageHeight * COLUMN_PAGES, 0);
    expect(await currentPage()).toBe(1);
    expect(await totalPages()).toBe(COLUMN_PAGES);

    // ↓ と、右綴じの本の ← はどちらも窓の 0.9 倍ぶん下へ動く。
    await pressKey("ArrowDown");
    await waitForScrollTop(height * 0.9);
    await pressKey("ArrowLeft");
    await waitForScrollTop(height * 1.8);
    await pressKey("ArrowUp");
    await waitForScrollTop(height * 0.9);

    // 窓の真ん中がページ境界を越えたら番号が変わる。境界までのページ送り回数は窓の寸法で変わる。
    const boundary = pageHeight - height / 2;
    await page.evaluate(`${host}.scrollTop = ${boundary - 8}`);
    await waitForScrollTop(boundary - 8);
    await waitFor(page, `${PAGE_LABELS}.current === 1`);
    await page.evaluate(`${host}.scrollTop = ${boundary + 8}`);
    await waitForScrollTop(boundary + 8);
    await waitFor(page, `${PAGE_LABELS}.current === 2`);

    // しおりは今のページに挟む。
    await pressKey("b");
    await savedMarksAt(file, "bookmarks", (marks) => marks.some((mark) => mark.chapterIndex === 1));

    // 位置スライダー。右綴じのスライダーは値が小さいほど後ろのページ (値 v はページ 総数 - v)
    await fill(page, ".position-slider", "1");
    await waitFor(page, `${PAGE_LABELS}.current === ${COLUMN_PAGES - 1}`);
    await waitFor(page, columnPageReady(COLUMN_PAGES - 2));

    // 読書位置は今のページ。開き直すと、そのページが出る (最後のページに着くと読み終えた印が付き、
    // 次は最初から開くので、ここでは最後に着く前に試す)
    for (let i = 0; i < 50 && (await savedPositionAt(file)).chapterIndex !== COLUMN_PAGES - 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const position = await savedPositionAt(file);
    expect(position.chapterIndex).toBe(COLUMN_PAGES - 2);
    await closeForRestart();
    await startApp({ keepData: true, timeoutMs: RESTART_START_TIMEOUT_MS });
    page = await connectApp();
    await openFile(file, "Column 1");
    await waitFor(page, columnReady);
    await waitForBookView(page);
    await waitFor(page, `${PAGE_LABELS}.current === ${COLUMN_PAGES - 1}`);
    expect(await mountedPages()).toContain(COLUMN_PAGES - 2);

    // しおりへ移る (サイドバーのしおり)
    await click(page, TOC_BUTTON);
    await click(page, ".sidebar.open .sidebar-tab:nth-child(2)");
    await click(page, ".sidebar.open .bookmark-link");
    await waitFor(page, `${PAGE_LABELS}.current === 2`);
    await waitFor(page, `document.querySelector('.sidebar.open') === null`);
    // 挟んだしおりは、あとの試験 (b で挟む・外す) に残さないよう、ここで外す
    await pressKey("b");
    await savedMarksAt(file, "bookmarks", (marks) => marks.length === 0);
    // 目次のボタンは最後に選んだタブで開く。ほかの試験のために、目次のタブに戻しておく
    await click(page, TOC_BUTTON);
    await click(page, ".sidebar.open .sidebar-tab:nth-child(1)");
    await click(page, ".sidebar-overlay.open", { force: true });
    await waitFor(page, `document.querySelector('.sidebar.open') === null`);

    // 窓に収める表示へ戻すと、そのページのまま。覚えていた選択は消える
    await backToFit();
    // 見開きの 2・3 ページ目 (見開きのページ番号は先頭の 2)
    await waitFor(page, `${PAGE_LABELS}.current === 2`);
    await savedBookSettings((books) => books[position.fingerprint]?.fixedView === undefined);
  }, 180_000);

  test("zooms the column by its width with Ctrl+wheel and the keys, and moves sideways", async () => {
    await open("comic");
    await pressKey("Home");
    await chooseScroll();
    const width = await page.evaluate(`${host}.clientWidth`);
    const event = await page.evaluate(`(() => {
      const r = ${host}.getBoundingClientRect();
      const clientX = Math.round(r.left + r.width / 2);
      const clientY = Math.round(r.top + r.height / 2);
      const target = document.elementFromPoint(clientX, clientY);
      const wheel = new WheelEvent('wheel', {
        view: window, bubbles: true, cancelable: true, deltaY: -400, ctrlKey: true, clientX, clientY,
      });
      return { prevented: !target.dispatchEvent(wheel), focusX: wheel.clientX - r.left };
    })()`);
    expect(event).toEqual({ prevented: true, focusX: expect.closeTo(width / 2, -1) });
    await waitFor(page, `document.querySelector('.page-zoom-percent')?.textContent === '200%'`);
    expect(await page.evaluate(`parseFloat(document.querySelector('.scroll-track').style.width)`)).toBeCloseTo(width * 2, 0);
    // 倍率の表示が更新されても、WebView2 ではスクロール幅と横位置が次の描画で確定する。
    const { left } = await waitFor(page, `(() => {
      const { scrollLeft, clientWidth, scrollWidth } = ${host};
      return clientWidth === ${width} && scrollWidth === ${width * 2}
        && Math.abs(scrollLeft - ${width / 2}) < 5 && { left: scrollLeft };
    })()`);
    // ← → は横にはみ出している間は横へ動かす
    await pressKey("ArrowRight");
    await waitFor(page, `${host}.scrollLeft > ${left}`);
    await pressKey("+");
    await waitFor(page, `document.querySelector('.page-zoom-percent')?.textContent === '250%'`);
    await pressKey("0");
    await waitFor(page, `document.querySelector('.page-zoom-controls') === null`);
    expect(await page.evaluate(`parseFloat(document.querySelector('.scroll-track').style.width)`)).toBeCloseTo(width, 0);
    // 操作部が消えた後も、WebView2 ではトラックの幅と横スクロールが次の描画で確定する。
    await waitFor(page, `${host}.scrollLeft === 0 && ${host}.scrollWidth === ${width}`);
    // ホイールはスクロール (ページ送りにはしない)
    await wheel({ deltaY: 300 });
    await waitForScrollTop(300);
    // ドラッグでも動く
    await dragPage(0, -100);
    await waitForScrollTop(400);
    await backToFit();
  });

  test("offers the next volume when the last page is reached, and reads a left-to-right book downwards too", async () => {
    const book = path.join(FIXTURE_DIR, FIXTURE_BOOKS.comicLeft.file);
    const next = path.join(FIXTURE_DIR, FIXTURE_BOOKS.aozora.file);
    const libraryNext = path.join(DATA_HOME, SHARED_DIR, "library-next.json");
    const { books = {} } = existsSync(libraryNext) ? JSON.parse(readFileSync(libraryNext, "utf8")) : {};
    books[book] = { nextPath: next, nextTitle: FIXTURE_BOOKS.aozora.title };
    mkdirSync(path.dirname(libraryNext), { recursive: true });
    writeFileSync(libraryNext, js({ version: 1, books }));

    await open("comicLeft");
    await pressKey("Home");
    await chooseScroll();
    expect(await page.evaluate(`!!document.querySelector('.next-volume')`)).toBe(false);
    // → は左から右の本の次 (下へ)
    await pressKey("ArrowRight");
    await waitFor(page, `${host}.scrollTop > 0`);
    await pressKey("End");
    await waitFor(page, `${PAGE_LABELS}.current === ${FIXTURE_BOOKS.comicLeft.pages}`);
    await waitFor(page, `document.querySelector('.next-volume .primary-button')?.textContent.includes(${js(FIXTURE_BOOKS.aozora.title)})`);
    // End は最後のページの上端。下へ送っていくと、本の終わり (トラックの下の端) で止まる
    const [width, height] = await page.evaluate(`(() => { const c = document.querySelector('.epub-content'); return [c.clientWidth, c.clientHeight]; })()`);
    for (let i = 0; i < 6; i++) await pressKey("ArrowDown");
    const end = await scrollTop();
    expect(Math.abs(end - (width * 1.5 * FIXTURE_BOOKS.comicLeft.pages - height))).toBeLessThanOrEqual(1.5);
    await pressKey("ArrowDown");
    expect(await scrollTop()).toBe(end);
    expect(await currentPage()).toBe(FIXTURE_BOOKS.comicLeft.pages);
    await pressKey("Home");
    await waitFor(page, `!document.querySelector('.next-volume')`);
    await backToFit();
  });

  test("reads a fixed-layout EPUB the same way, and its pages keep their own sizes", async () => {
    await open("fixedLayout");
    await pressKey("Home");
    await chooseScroll();
    const pages = FIXTURE_BOOKS.fixedLayout.pages;
    expect(await totalPages()).toBe(pages);
    await pressKey("End");
    await waitFor(page, `${PAGE_LABELS}.current === ${pages}`);
    await waitFor(page, columnPageReady(pages - 1));
    // どのページも幅いっぱいで、ページの宣言した大きさの縦横比のまま
    const ratios = await page.evaluate(`[...document.querySelectorAll('.scroll-page')].map((el) => el.offsetHeight / el.offsetWidth)`);
    expect(ratios.length).toBeGreaterThan(0);
    for (const ratio of ratios) expect(ratio).toBeGreaterThan(0.5);
    await pressKey("Home");
    await waitFor(page, `${PAGE_LABELS}.current === 1`);
    await backToFit();
  });

  test("keeps only the pages near the window in a long book, whichever way it is read", async () => {
    const pages = 240;
    const file = path.join(RUN_DIR, "long-comic.cbz");
    writeFileSync(file, zip([
      ...Array.from({ length: pages }, (_, i) => ({ name: `p${String(i + 1).padStart(4, "0")}.png`, data: png(100 + (i % 5) * 10, 150, [(i * 7) % 255, 120, 200]) })),
      { name: "ComicInfo.xml", data: "<ComicInfo><Series>Long</Series><Number>1</Number><Manga>YesAndRightToLeft</Manga></ComicInfo>" },
    ]));
    await openFile(file, "Long 1");
    await pressKey("Home");
    await chooseScroll();
    const near = async (center) => {
      const list = await mountedPages();
      expect(list.length).toBeGreaterThan(0);
      expect(list.length).toBeLessThanOrEqual(10);
      expect(list).toContain(center);
      for (const index of list) expect(Math.abs(index - center)).toBeLessThanOrEqual(7);
    };
    await near(0);
    // 真ん中・最後・先頭と飛んでも、持っているのは窓の近くだけ。画像が読み込まれているのはその中
    // 右綴じのスライダーは値が小さいほど後ろのページ (値 v はページ 240 - v)
    for (const [value, expected] of [[120, 119], [0, 239], [239, 0]]) {
      await fill(page, ".position-slider", String(value));
      await waitFor(page, `${PAGE_LABELS}.current === ${expected + 1}`);
      await waitFor(page, columnPageReady(expected));
      await near(expected);
    }
    // 1 画面ずつ送っていっても、持つ数は増えない
    let max = 0;
    for (let i = 0; i < 40; i++) {
      await pressKey("ArrowDown");
      max = Math.max(max, (await mountedPages()).length);
    }
    expect(max).toBeLessThanOrEqual(10);
    expect(await page.evaluate(`document.querySelectorAll('.scroll-page iframe').length`)).toBeLessThanOrEqual(10);
    await backToFit();
  }, 180_000);
});

describe("accessibility: the keyboard alone and what a screen reader is told", () => {
  /** いまフォーカスのある要素の、短い説明 */
  const ACTIVE = `(() => {
    const a = document.activeElement;
    return a.getAttribute('aria-label') || a.id || a.className.toString().split(' ')[0] || a.localName;
  })()`;
  const key = (k, options = {}) => press(page, k, { selector: "body", ...options });
  /** 窓・パネルの中でフォーカスのある所に、Tab を押す。受け手は keydown (本物の Tab も同じ受け手) */
  const tab = (shift = false) => press(page, "Tab", { selector: null, shift });

  test("a book's frames, the slider and the toolbar buttons are named, and the panel buttons tell whether they are open", async () => {
    await open("vertical");
    await waitFor(page, `document.querySelector('.position-slider') !== null`);
    // 本文の枠に名前 (章の名前) が付く
    const titles = await page.evaluate(`[...document.querySelectorAll('.epub-content iframe')].map((f) => f.title)`);
    expect(titles.length).toBeGreaterThan(0);
    expect(titles.every((t) => t.length > 0 && t === titles[0])).toBe(true);
    // 位置スライダー: 名前と「何ページ中何ページ目」(右綴じの逆向きの値ではなく)
    const slider = await page.evaluate(`(() => {
      const el = document.querySelector('.position-slider');
      return { label: el.getAttribute('aria-label'), text: el.getAttribute('aria-valuetext') };
    })()`);
    expect(slider.label).toBeTruthy();
    // 前の試験から続く位置を開き直すので、ページを数え終えるまでは番号が動きうる (13 → 14)。
    // 2 回に分けて読まず、スライダーの文言がいまのページの番号を含むのを待つ
    await waitFor(
      page,
      `document.querySelector('.position-slider').getAttribute('aria-valuetext').includes(String(${PAGE_LABELS}.current))`,
    );
    // ページを数え終えたら、合計も入る
    await waitFor(page, PAGES_COUNTED, { timeoutMs: 30_000 });
    expect(await page.evaluate(`document.querySelector('.position-slider').getAttribute('aria-valuetext')`)).toContain(
      String(await totalPages()),
    );
    // しおりのボタンの名前は変わらず、押した状態は aria-pressed
    const bookmark = `document.querySelector('header.toolbar button[aria-pressed]')`;
    const name = await page.evaluate(`${bookmark}.getAttribute('aria-label')`);
    const before = await page.evaluate(`${bookmark}.getAttribute('aria-pressed')`);
    await key("b");
    await waitFor(page, `${bookmark}.getAttribute('aria-pressed') !== ${js(before)}`);
    expect(await page.evaluate(`${bookmark}.getAttribute('aria-label')`)).toBe(name);
    await key("b");
    await waitFor(page, `${bookmark}.getAttribute('aria-pressed') === ${js(before)}`);
    // パネルを開くボタンは、開いているかを aria-expanded で言う
    expect(await page.evaluate(`document.querySelector(${js(TOC_BUTTON)}).getAttribute('aria-expanded')`)).toBe("false");
  }, 60_000);

  test("the contents panel: keyboard only opens it, keeps Tab inside, moves between the tabs with the arrow keys and gives the focus back", async () => {
    await open("vertical");
    // Enter の既定の動き (ボタンの click) は、合成のキーでは起こらないので、click で同じことを起こす
    await page.evaluate(`document.querySelector(${js(TOC_BUTTON)}).focus(); true`);
    await click(page, TOC_BUTTON);
    await waitFor(page, `document.querySelector('.sidebar.open') !== null`);
    expect(await page.evaluate(`document.querySelector(${js(TOC_BUTTON)}).getAttribute('aria-expanded')`)).toBe("true");
    // パネルの名前・タブ・タブの中身
    const roles = await page.evaluate(`(() => {
      const tabs = [...document.querySelectorAll('.sidebar [role=tab]')];
      const panel = document.querySelector('.sidebar [role=tabpanel]');
      return {
        selected: tabs.map((t) => t.getAttribute('aria-selected')),
        tabIndex: tabs.map((t) => t.tabIndex),
        controls: tabs.every((t) => t.getAttribute('aria-controls') === panel.id),
        labelledby: panel.getAttribute('aria-labelledby') === tabs.find((t) => t.getAttribute('aria-selected') === 'true').id,
        current: document.querySelector('.sidebar .toc-link[aria-current]')?.textContent ?? null,
      };
    })()`);
    expect(roles.selected).toEqual(["true", "false", "false", "false"]);
    expect(roles.tabIndex).toEqual([0, -1, -1, -1]);
    expect(roles.controls && roles.labelledby).toBe(true);
    expect(roles.current).toBeTruthy();

    // 最後の部品で Tab → 最初の部品へ。最初で Shift+Tab → 最後の部品へ。後ろのツールバーには出ない
    const items = `[...document.querySelectorAll('.sidebar button, .sidebar input')].filter((e) => e.tabIndex >= 0)`;
    await page.evaluate(`${items}.at(-1).focus(); true`);
    await tab();
    expect(await page.evaluate(`document.activeElement === ${items}[0]`)).toBe(true);
    await tab(true);
    expect(await page.evaluate(`document.activeElement === ${items}.at(-1)`)).toBe(true);
    // パネルの外にフォーカスがあっても、Tab でパネルの中に戻る
    await page.evaluate(`document.querySelector(${js(TOC_BUTTON)}).focus(); true`);
    await tab();
    expect(await page.evaluate(`document.activeElement.closest('.sidebar') !== null`)).toBe(true);

    // 矢印でタブを動かし、動いた先を選ぶ
    await page.evaluate(`document.querySelector('.sidebar [role=tab][aria-selected=true]').focus(); true`);
    await press(page, "ArrowRight", { selector: null });
    await waitFor(page, `document.querySelector('.sidebar [role=tab][aria-selected=true]').id.endsWith('bookmarks')`);
    expect(await page.evaluate(`document.activeElement.id.endsWith('bookmarks')`)).toBe(true);
    await press(page, "End", { selector: null });
    await waitFor(page, `document.querySelector('.sidebar [role=tab][aria-selected=true]').id.endsWith('search')`);
    await press(page, "Home", { selector: null });
    await waitFor(page, `document.querySelector('.sidebar [role=tab][aria-selected=true]').id.endsWith('toc')`);

    // Esc で閉じると、フォーカスは開いたボタンへ戻る
    await key("Escape");
    await waitFor(page, `document.querySelector('.sidebar.open') === null`);
    await waitFor(page, `document.activeElement === document.querySelector(${js(TOC_BUTTON)})`);
    expect(await page.evaluate(`document.querySelector(${js(TOC_BUTTON)}).getAttribute('aria-expanded')`)).toBe("false");
  }, 60_000);

  test("a dialog keeps Tab inside, and Esc gives the focus back to what opened it", async () => {
    await open("vertical");
    await click(page, ".settings-button");
    await waitFor(page, `document.querySelector('.settings-panel.open') !== null`);
    expect(await page.evaluate(`document.querySelector('.settings-button').getAttribute('aria-expanded')`)).toBe("true");
    // 設定のパネルから、キーの一覧の窓 (窓の上に窓: 動くのは窓の方だけ)
    await page.evaluate(`[...document.querySelectorAll('.settings-panel .secondary-button')].find((b) => b.textContent.includes('(?)')).focus(); true`);
    const opener = await page.evaluate(ACTIVE);
    await page.evaluate(`document.activeElement.click(); true`);
    await waitFor(page, `document.querySelector('.dialog') !== null`);
    // 窓がフォーカスを受けるのは、開いた次の描画 (効果)
    await waitFor(page, `document.querySelector('.dialog').contains(document.activeElement)`);
    const dialog = await page.evaluate(`(() => {
      const d = document.querySelector('.dialog');
      return { role: d.getAttribute('role'), modal: d.getAttribute('aria-modal'), name: d.getAttribute('aria-label'), inside: d.contains(document.activeElement) };
    })()`);
    expect(dialog.role).toBe("dialog");
    expect(dialog.modal).toBe("true");
    expect(dialog.name).toBeTruthy();
    expect(dialog.inside).toBe(true);
    const inside = `document.querySelector('.dialog').contains(document.activeElement)`;
    const buttons = `[...document.querySelectorAll('.dialog button')]`;
    await page.evaluate(`${buttons}.at(-1).focus(); true`);
    await tab();
    expect(await page.evaluate(`document.activeElement === ${buttons}[0]`)).toBe(true);
    await tab(true);
    expect(await page.evaluate(`document.activeElement === ${buttons}.at(-1)`)).toBe(true);
    // 窓の外 (後ろの設定のパネル) にフォーカスがあっても、窓の中へ戻る
    await page.evaluate(`document.querySelector('.settings-panel .close-button').focus(); true`);
    await tab();
    expect(await page.evaluate(inside)).toBe(true);
    // Esc は窓だけを閉じ、フォーカスは設定のパネルの中の、開いたボタンへ
    await key("Escape");
    await waitFor(page, `document.querySelector('.dialog') === null`);
    expect(await page.evaluate(`document.querySelector('.settings-panel.open') !== null`)).toBe(true);
    // フォーカスを戻すのは窓が消えた次の描画 (効果の後始末)
    await waitFor(page, `(${ACTIVE}) === ${js(opener)}`);
    await key("Escape");
    await waitFor(page, `document.querySelector('.settings-panel.open') === null`);
    await waitFor(page, `document.activeElement === document.querySelector('.settings-button')`);
  }, 60_000);

  test("the theme tiles are one radio group: the checked one takes Tab and the arrow keys move and choose", async () => {
    await open("vertical");
    await openDisplay();
    const radios = `[...document.querySelectorAll('.display-panel .theme-tiles [role=radio]')]`;
    expect(await page.evaluate(`${radios}.filter((r) => r.tabIndex === 0).length`)).toBe(1);
    expect(await page.evaluate(`${radios}.find((r) => r.tabIndex === 0).getAttribute('aria-checked')`)).toBe("true");
    const before = await page.evaluate(`${radios}.findIndex((r) => r.getAttribute('aria-checked') === 'true')`);
    await page.evaluate(`${radios}[${before}].focus(); true`);
    await press(page, "ArrowRight", { selector: null });
    const next = (before + 1) % 4;
    await waitFor(page, `${radios}[${next}].getAttribute('aria-checked') === 'true'`);
    expect(await page.evaluate(`document.activeElement === ${radios}[${next}]`)).toBe(true);
    // 元の自動に戻す
    await page.evaluate(`${radios}[${before}].focus(); ${radios}[${before}].click(); true`);
    await waitFor(page, `${radios}[${before}].getAttribute('aria-checked') === 'true'`);
    await key("Escape");
    await waitFor(page, `document.querySelector('.side-panel.open') === null`);
  }, 60_000);

  test("after the reader stops turning pages, the chapter and page are announced once in a polite live region", async () => {
    await open("vertical");
    await press(page, "Home", { selector: "body" });
    await waitFor(page, `${PAGE_LABELS}.current === 1`);
    await waitFor(page, PAGES_COUNTED, { timeoutMs: 30_000 });
    const region = `document.querySelector('.sr-only[role=status]')`;
    expect(await page.evaluate(`${region}.getAttribute('aria-live')`)).toBe("polite");
    // 前の試験の知らせは、しばらくして消える。本を開いただけでは、新しく言わない
    await waitFor(page, `${region}.textContent === ''`, { timeoutMs: 15_000 });
    await turn("ArrowLeft");
    await turn("ArrowLeft");
    // 送っている間は黙り、止めて少しすると 1 度だけ
    await waitFor(page, `${region}.textContent.length > 0`, { timeoutMs: 5_000 });
    const said = await page.evaluate(`${region}.textContent`);
    expect(said).toMatch(/\d/);
    expect(said).toContain(String(await totalPages()));
  }, 60_000);
});

describe("fullscreen reading", () => {
  test("F11 fills the viewport or leaves room for the high-contrast toolbar, and Escape exits", async () => {
    await open("horizontal");
    const highContrast = await page.evaluate("matchMedia('(prefers-contrast: more)').matches");
    if (process.env.HAYATE_E2E_HIGH_CONTRAST) expect(highContrast).toBe(true);
    const originalHeight = await page.evaluate(`document.querySelector('.epub-content').clientHeight`);
    const originalFrame = `window.e2eBeforeFullscreen`;

    // Xvfb has no window manager. Stub only the native fullscreen calls so the
    // real webview has to resize and repaginate even when its viewport stays the same.
    await page.evaluate(`(() => {
      const content = document.querySelector('.epub-content');
      const visibleView = () => [...content.querySelectorAll('[data-chapter-view]')]
        .find((row) => getComputedStyle(row).visibility === 'visible');
      ${originalFrame} = content.querySelector('[data-active-chapter-view] iframe');
      window.e2eFullscreenWentBlank = false;
      const observer = new MutationObserver(() => {
        if (!visibleView()) window.e2eFullscreenWentBlank = true;
      });
      observer.observe(content, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });

      const tauri = window.__TAURI_INTERNALS__;
      const invoke = tauri.invoke;
      let fullscreen = false;
      tauri.invoke = (cmd, args, options) => {
        if (cmd === 'plugin:window|is_fullscreen') return Promise.resolve(fullscreen);
        if (cmd === 'plugin:window|set_fullscreen') {
          fullscreen = args.value;
          return Promise.resolve();
        }
        return invoke.call(tauri, cmd, args, options);
      };
      window.e2eRestoreFullscreen = () => {
        tauri.invoke = invoke;
        observer.disconnect();
        delete ${originalFrame};
        delete window.e2eFullscreenWentBlank;
      };
    })()`);

    try {
      await press(page, "F11", { selector: "body" });
      await waitFor(page, `(() => {
        const content = document.querySelector('.fullscreen-reading .epub-content');
        if (!content) return false;
        const rect = content.getBoundingClientRect();
        const toolbar = document.querySelector('.toolbar').getBoundingClientRect();
        return rect.top === (${highContrast} ? toolbar.bottom : 0) &&
          rect.left === 0 && rect.width === innerWidth && rect.bottom === innerHeight;
      })()`);
      if (!highContrast) {
        await waitFor(page, `[...document.querySelectorAll('[data-active-chapter-view] iframe')].some((frame) =>
          frame !== ${originalFrame} && frame.getBoundingClientRect().height > ${originalHeight})`);
      }
      expect(await page.evaluate(`window.e2eFullscreenWentBlank`)).toBe(false);
      await waitFor(page, `document.querySelector('.toolbar.idle') !== null`);
      if (highContrast) {
        expect(await page.evaluate("getComputedStyle(document.querySelector('.toolbar')).opacity")).toBe("1");
        expect(await page.evaluate("getComputedStyle(document.querySelector('.nav-zone-left')).cursor")).not.toBe("none");
      } else {
        expect(await page.evaluate("document.querySelector('.fullscreen-reading.cursor-hidden') !== null")).toBe(true);
        expect(await page.evaluate("getComputedStyle(document.querySelector('.nav-zone-left')).cursor")).toBe("none");
      }
      const screenshots = path.join(RUN_DIR, "screenshots");
      mkdirSync(screenshots, { recursive: true });
      writeFileSync(path.join(screenshots, highContrast ? "fullscreen-high-contrast.png" : "fullscreen-reading.png"), await page.screenshot());

      await page.evaluate(`window.dispatchEvent(new MouseEvent('mousemove'))`);
      await waitFor(page, `document.querySelector('.toolbar:not(.idle)') !== null`);
      expect(await page.evaluate("document.querySelector('.cursor-hidden') === null")).toBe(true);
      expect(await page.evaluate("getComputedStyle(document.querySelector('.nav-zone-left')).cursor")).toBe("w-resize");
      const height = await page.evaluate("document.querySelector('.epub-content').clientHeight");
      if (highContrast) expect(height).toBe(originalHeight);
      else expect(height).toBeGreaterThan(originalHeight);
      await openDisplay();
      await press(page, "Escape");
      await waitFor(page, `document.querySelector('.display-panel.open') === null`);
      expect(await page.evaluate(`document.querySelector('.fullscreen-reading') !== null`)).toBe(true);
      await press(page, "Escape");
      await waitFor(page, "document.querySelector('.fullscreen-reading') === null");

      // ツールバーの全画面ボタンから入っても、ホバーやフォーカスが残らずキー送りでツールバーが隠れる
      await page.evaluate(`(() => {
        const header = document.querySelector('.toolbar');
        const button = document.querySelector('.toolbar button[aria-keyshortcuts="F11"]');
        header.dispatchEvent(new MouseEvent('mouseenter', { screenX: 1100, screenY: 40, clientX: 1100, clientY: 20 }));
        button.focus();
        button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      })()`);
      await waitFor(page, "document.querySelector('.fullscreen-reading') !== null");
      expect(await page.evaluate(`document.activeElement === document.querySelector('.toolbar button[aria-keyshortcuts="F11"]')`)).toBe(false);
      await press(page, "ArrowRight", { selector: "body" });
      await waitFor(page, "document.querySelector('.toolbar.idle') !== null");
      if (!highContrast) {
        expect(await page.evaluate("getComputedStyle(document.querySelector('.toolbar')).opacity")).toBe("0");
      }
      await press(page, "Escape");
      await waitFor(page, "document.querySelector('.fullscreen-reading') === null");
    } finally {
      await page.evaluate(`window.e2eRestoreFullscreen(); delete window.e2eRestoreFullscreen`);
    }
  });
});

describe("0.1.3 reading shortcuts and navigation", () => {
  test("toggles spread with p, jumps by page number with Ctrl+G, steps search hits with n/N, and returns to recent books", async () => {
    await open("horizontal");
    await waitFor(page, "document.querySelectorAll('.epub-content [data-active-chapter-view] iframe').length >= 1");

    // p キーで見開き / 1 ページを切り替えられる (単ページ表示にしてページ番号ジャンプも確かめる)
    await openDisplay();
    const initialSpread = await page.evaluate(
      `document.querySelector('.spread-mode-switcher button:nth-child(2)').getAttribute('aria-pressed') === 'true'`
    );
    await press(page, "Escape");
    await waitFor(page, "document.querySelector('.display-panel.open') === null");
    await press(page, "p", { selector: "body" });
    await openDisplay();
    await waitFor(
      page,
      `document.querySelector('.spread-mode-switcher button:nth-child(2)').getAttribute('aria-pressed') === '${!initialSpread}'`
    );
    await press(page, "Escape");
    await waitFor(page, "document.querySelector('.display-panel.open') === null");
    // 単ページ表示になっていることを保証する
    if (!initialSpread) {
      await press(page, "p", { selector: "body" });
    }
    await waitFor(page, "document.querySelectorAll('.epub-content [data-active-chapter-view] iframe').length === 1");

    // Ctrl+G でページ番号を直接入力してジャンプできる
    const targetPage = Math.min(3, await totalPages());
    await press(page, "g", { selector: "body", ctrl: true });
    await waitFor(page, "document.querySelector('.page-jump-input') !== null");
    await fill(page, ".page-jump-input", String(targetPage));
    await page.evaluate(`document.querySelector('.page-jump-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))`);
    await waitFor(page, "document.querySelector('.page-jump-input') === null");
    await waitFor(page, `document.querySelector('.position-jump-button')?.textContent?.trim() === '${targetPage}'`);
    if (initialSpread) {
      await press(page, "p", { selector: "body" });
    }

    // 検索結果を n / N で次・前の一致へ移動できる
    await press(page, "/", { selector: "body" });
    await waitFor(page, "document.querySelector('.search-input') !== null");
    await fill(page, ".search-input", "the");
    await click(page, ".search-button");
    await waitFor(page, "document.querySelectorAll('.search-hit').length >= 2");
    await press(page, "Escape");
    await waitFor(page, "document.querySelector('.sidebar.open') === null");
    await press(page, "n", { selector: "body" });
    await press(page, "n", { selector: "body" });
    await press(page, "/", { selector: "body" });
    await waitFor(page, "document.querySelector('.search-hit.active') !== null");
    const activeIndexAfterNext = await page.evaluate(
      `[...document.querySelectorAll('.search-hit')].findIndex((el) => el.classList.contains('active'))`
    );
    expect(activeIndexAfterNext).toBe(1);
    await press(page, "Escape");
    await waitFor(page, "document.querySelector('.sidebar.open') === null");
    await press(page, "N", { selector: "body", shift: true });
    await press(page, "/", { selector: "body" });
    await waitFor(
      page,
      `[...document.querySelectorAll('.search-hit')].findIndex((el) => el.classList.contains('active')) === 0`
    );
    await press(page, "Escape");
    await waitFor(page, "document.querySelector('.sidebar.open') === null");

    // ツールバーのボタンで本を閉じて「最近読んだ本」画面に戻れる
    await page.evaluate(`document.querySelector('.toolbar-left .toolbar-button')?.click()`);
    await waitFor(page, "document.querySelector('.welcome-screen') !== null");
    await waitFor(page, "document.querySelectorAll('.recent-item').length >= 1");
  });
});

describe("overall", () => {
  test("a screenshot can be taken", async () => {
    const png = await page.screenshot();
    expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
    mkdirSync(path.join(RUN_DIR, "screenshots"), { recursive: true });
    writeFileSync(path.join(RUN_DIR, "screenshots", "e2e-reader.png"), png);
  });

  test("nothing was logged as an error since the restart", async () => {
    // watchConsole は、呼ばれる前にページが出したログも流し直す
    const watcher = await watchConsole(page);
    watcher.stop();
    // 章の iframe は script を許さない (reader/views.ts の sandbox)。WebView2 は、Tauri が
    // すべての文書に入れる初期化の script をそこで止めるたびに、エラーとして知らせる。止めるのは
    // 決めたとおりのことなので数えない (WebKitGTK は知らせない)
    const blockedBySandbox = (m) =>
      /^Blocked script execution in 'blob:[^']*' because the document's frame is sandboxed and the 'allow-scripts' permission is not set\.$/.test(
        m.text,
      );
    // CSP が止めた、手元のサーバー (the book that points at a server of ours) への読み込み。止めるのは
    // 決めたとおりのことなので、数えない。ほかの CSP の違反は数える
    const refusedOurServer = (m) => /^Refused to /.test(m.text) && ourServers.some((origin) => m.text.includes(origin));
    const errors = [...consoleWatch.messages, ...watcher.messages].filter(
      (m) => m.level === "error" && !blockedBySandbox(m) && !refusedOurServer(m),
    );
    expect(errors).toEqual([]);
  });
});
