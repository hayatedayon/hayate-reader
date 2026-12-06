#!/usr/bin/env node
// README のスクリーンショット (docs/*.png) を撮り直す。
//
// `node scripts/agent/screenshots.js` (`npm run screenshots`)。app.js と同じ所 (Linux と
// Windows) で動く。読む画面が変わったら撮り直し、コミットの前に docs/ の差分を見る。
//
// - 本はパブリックドメインの作品で、.agent-run/showcase/ に EPUB として書く。夏目漱石の
//   『吾輩は猫である』の冒頭 (縦書き・右綴じ・ルビ付き) と、『不思議の国のアリス』の冒頭
//   (横書き)
// - ウィンドウの大きさとページの拡大率を決めておき、毎回同じようにページが写るようにする。
//   GTK の text-scaling-factor は webview の拡大率になるので、GSettings を既定のものに
//   差し替える (メモリの中で)
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ROOT, RUN_DIR, connectApp, openBook, setLanguage, startApp, stopApp } from "./app.js";
import { epub, escapeXml } from "./formats.js";
import { click, press, waitFor } from "./page.js";

const SHOWCASE_DIR = path.join(RUN_DIR, "showcase");
const DOCS = path.join(ROOT, "docs");
const WINDOW = { width: 1440, height: 900 };

// Aozora Bunko's notation: 漢字《よみ》 puts the reading over the run of
// kanji just before it.
const NEKO = [
  "吾輩《わがはい》は猫《ねこ》である。名前はまだ無い。",
  "どこで生れたかとんと見当《けんとう》がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。吾輩はここで始めて人間というものを見た。しかもあとで聞くとそれは書生《しょせい》という人間中で一番獰悪《どうあく》な種族であったそうだ。この書生というのは時々我々を捕《つかま》えて煮《に》て食うという話である。しかしその当時は何という考《かんがえ》もなかったから別段恐しいとも思わなかった。ただ彼の掌《てのひら》に載せられてスーと持ち上げられた時何だかフワフワした感じがあったばかりである。掌の上で少し落ちついて書生の顔を見たのがいわゆる人間というものの見始《みはじめ》であろう。この時妙なものだと思った感じが今でも残っている。第一毛をもって装飾《そうしょく》されべきはずの顔がつるつるしてまるで薬缶《やかん》だ。その後《ご》猫にもだいぶ逢《あ》ったがこんな片輪《かたわ》には一度も出会《でく》わした事がない。のみならず顔の真中があまりに突起している。そうしてその穴の中から時々ぷうぷうと煙《けむり》を吹く。どうも咽《む》せぽくて実に弱った。これが人間の飲む煙草《たばこ》というものである事はようやくこの頃知った。",
  "この書生の掌の裏《うち》でしばらくはよい心持に坐っておったが、しばらくすると非常な速力で運転し始めた。書生が動くのか自分だけが動くのか分らないが無暗《むやみ》に眼が廻る。胸が悪くなる。到底《とうてい》助からないと思っていると、どさりと音がして眼から火が出た。それまでは記憶しているがあとは何の事やらいくら考え出そうとしても分らない。",
  "ふと気が付いて見ると書生はいない。たくさんおった兄弟が一疋《ぴき》も見えぬ。肝心《かんじん》の母親さえ姿を隠してしまった。その上今までの所とは違って無暗に明るい。眼を明いていられぬくらいだ。はてな何でも容子《ようす》がおかしいと、のそのそ這《は》い出して見ると非常に痛い。吾輩は藁《わら》の上から急に笹原の中へ棄てられたのである。",
  "ようやくの思いで笹原を這い出すと向うに大きな池がある。吾輩は池の前に坐ってどうしたらよかろうと考えて見た。別にこれという分別《ふんべつ》も出ない。しばらくして泣いたら書生がまた迎に来てくれるかと考え付いた。ニャー、ニャーと試みにやって見たが誰も来ない。そのうち池の上をさらさらと風が渡って日が暮れかかる。腹が非常に減って来た。泣きたくても声が出ない。仕方がない、何でもよいから食物《くいもの》のある所まであるこうと決心をしてそろりそろりと池を左《ひだ》りに廻り始めた。",
  "どうも非常に苦しい。そこを我慢して無理やりに這って行くとようやくの事で何となく人間臭い所へ出た。ここへ這入ったら、どうにかなると思って竹垣の崩れた穴から、とある邸内にもぐり込んだ。縁は不思議なもので、もしこの竹垣が破れていなかったなら、吾輩はついに路傍に餓死したかも知れんのである。一樹《いちじゅ》の蔭《かげ》とはよく云ったものだ。この垣根の穴は今日に至るまで吾輩が隣家の三毛《みけ》を訪問する時の通路になっている。",
  "さて邸《やしき》へは忍び込んだもののこれから先どうして善いか分らない。そのうちに暗くなる、腹は減る、寒さは寒し、雨が降って来るという始末でもう一刻の猶予《ゆうよ》が出来なくなった。仕方がないからとにかく明るくて暖かそうな方へ方へとあるいて行く。今から考えるとその時はすでに家の内に這入っておったのだ。ここで吾輩は彼《か》の書生以外の人間を再び見るべき機会に遭遇したのである。第一に逢ったのがおさんである。",
];

const ALICE = [
  "Alice was beginning to get very tired of sitting by her sister on the bank, and of having nothing to do: once or twice she had peeped into the book her sister was reading, but it had no pictures or conversations in it, “and what is the use of a book,” thought Alice “without pictures or conversations?”",
  "So she was considering in her own mind (as well as she could, for the hot day made her feel very sleepy and stupid), whether the pleasure of making a daisy-chain would be worth the trouble of getting up and picking the daisies, when suddenly a White Rabbit with pink eyes ran close by her.",
  "There was nothing so very remarkable in that; nor did Alice think it so very much out of the way to hear the Rabbit say to itself, “Oh dear! Oh dear! I shall be late!” (when she thought it over afterwards, it occurred to her that she ought to have wondered at this, but at the time it all seemed quite natural); but when the Rabbit actually took a watch out of its waistcoat-pocket, and looked at it, and then hurried on, Alice started to her feet, for it flashed across her mind that she had never before seen a rabbit with either a waistcoat-pocket, or a watch to take out of it, and burning with curiosity, she ran across the field after it, and fortunately was just in time to see it pop down a large rabbit-hole under the hedge.",
  "In another moment down went Alice after it, never once considering how in the world she was to get out again.",
  "The rabbit-hole went straight on like a tunnel for some way, and then dipped suddenly down, so suddenly that Alice had not a moment to think about stopping herself before she found herself falling down a very deep well.",
  "Either the well was very deep, or she fell very slowly, for she had plenty of time as she went down to look about her and to wonder what was going to happen next. First, she tried to look down and make out what she was coming to, but it was too dark to see anything; then she looked at the sides of the well, and noticed that they were filled with cupboards and book-shelves; here and there she saw maps and pictures hung upon pegs. She took down a jar from one of the shelves as she passed; it was labelled “ORANGE MARMALADE”, but to her great disappointment it was empty: she did not like to drop the jar for fear of killing somebody underneath, so managed to put it into one of the cupboards as she fell past it.",
  "“Well!” thought Alice to herself, “after such a fall as this, I shall think nothing of tumbling down stairs! How brave they’ll all think me at home! Why, I wouldn’t say anything about it, even if I fell off the top of the house!” (Which was very likely true.)",
  "Down, down, down. Would the fall never come to an end? “I wonder how many miles I’ve fallen by this time?” she said aloud. “I must be getting somewhere near the centre of the earth. Let me see: that would be four thousand miles down, I think—” (for, you see, Alice had learnt several things of this sort in her lessons in the schoolroom, and though this was not a very good opportunity for showing off her knowledge, as there was no one to listen to her, still it was good practice to say it over) “—yes, that’s about the right distance—but then I wonder what Latitude or Longitude I’ve got to?” (Alice had no idea what Latitude was, or Longitude either, but thought they were nice grand words to say.)",
];

/** 最初のページでマーカーを引く言葉と、それぞれの色のボタン */
const HIGHLIGHTS = [
  { words: "薄暗いじめじめした所でニャーニャー泣いていた", color: 1 },
  { words: "この書生というのは時々我々を", color: 3 },
];

/** 青空文庫のルビの記法を XHTML に */
function aozoraRuby(text) {
  return escapeXml(text).replace(/([一-鿿々〆ヶ]+)《([^》]+)》/g, "<ruby>$1<rt>$2</rt></ruby>");
}

function createShowcaseBooks(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const neko = path.join(dir, "wagahai-wa-neko-de-aru.epub");
  writeFileSync(
    neko,
    epub({
      identifier: "urn:uuid:hayate-showcase-neko",
      title: "吾輩は猫である",
      author: "夏目漱石",
      language: "ja",
      direction: "rtl",
      css: "html { writing-mode: vertical-rl; -epub-writing-mode: vertical-rl; -webkit-writing-mode: vertical-rl; }\n",
      chapters: [
        {
          title: "第一章",
          body: ["<h2>吾輩は猫である</h2>", ...NEKO.map((p) => `<p>\u3000${aozoraRuby(p)}</p>`)].join("\n"),
        },
      ],
    }),
  );
  const alice = path.join(dir, "alices-adventures-in-wonderland.epub");
  writeFileSync(
    alice,
    epub({
      identifier: "urn:uuid:hayate-showcase-alice",
      title: "Alice’s Adventures in Wonderland",
      author: "Lewis Carroll",
      language: "en",
      direction: "ltr",
      chapters: [
        {
          title: "Chapter I. Down the Rabbit-Hole",
          body: [
            "<h2>Chapter I.<br/>Down the Rabbit-Hole</h2>",
            ...ALICE.map((p) => `<p>${escapeXml(p)}</p>`),
          ].join("\n"),
        },
      ],
    }),
  );
  return { neko: realpathSync(neko), alice: realpathSync(alice) };
}

/**
 * 画面のページの `words` の上を、それを選ぶ人と同じようにマウスでドラッグする
 * (e2e/reader.e2e.js と同じやり方)。言葉は 1 つの文字のノードの中になければならない。間に
 * ルビがあってはならない。
 */
const DRAG_OVER_WORDS = (words) => `(() => {
  const frame = [...document.querySelectorAll('.epub-content iframe')]
    .find((f) => getComputedStyle(f).visibility !== 'hidden');
  const doc = frame.contentDocument;
  const box = frame.getBoundingClientRect();
  const walker = doc.createTreeWalker(doc.getElementById('epub-content-wrapper'), NodeFilter.SHOW_TEXT);
  const words = ${JSON.stringify(words)};
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const start = node.data.indexOf(words);
    if (start < 0) continue;
    const rectOf = (i) => {
      const range = doc.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      return range.getBoundingClientRect();
    };
    const point = (r) => ({ x: box.left + r.left + r.width / 2, y: box.top + r.top + 1 });
    const from = point(rectOf(start));
    const to = point(rectOf(start + words.length - 1));
    const mouse = (p) => ({ bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 0, buttons: 1, view: window });
    document.elementFromPoint(from.x, from.y).dispatchEvent(new MouseEvent('mousedown', mouse(from)));
    window.dispatchEvent(new MouseEvent('mousemove', mouse({ x: from.x + 3, y: from.y + 20 })));
    window.dispatchEvent(new MouseEvent('mousemove', mouse(to)));
    window.dispatchEvent(new MouseEvent('mouseup', mouse(to)));
    return true;
  }
  return false;
})()`;

const DISPLAY_BUTTON = "header.toolbar .display-button";
const SPREAD_BUTTON = ".display-panel.open .spread-mode-switcher .mode-button:nth-child(2)";
/** 「表示」のパネルのテーマのタイルの順 (1 つ目は「自動」) */
const THEME_BUTTON = { light: 2, sepia: 3, dark: 4 };

/** 「表示」のパネルを開く */
async function openDisplay(page) {
  await click(page, DISPLAY_BUTTON);
  await waitFor(page, `document.querySelector('.display-panel.open') !== null`);
}

/** 開いているパネルを閉じる */
async function closePanels(page) {
  await press(page, "Escape", { selector: "body" });
  await waitFor(page, `document.querySelector('.display-panel.open, .sidebar.open') === null`);
}

/** 本を開き、ページを組み終えるのを待つ */
async function waitForBook(page, title) {
  await waitFor(
    page,
    `document.querySelector('.book-title')?.textContent === ${JSON.stringify(title)}
      && document.querySelector('.epub-content-visible') !== null
      && document.querySelector('.loading-overlay') === null
      && [...document.querySelectorAll('.epub-content iframe')]
        .some((f) => getComputedStyle(f).visibility !== 'hidden' && f.contentDocument?.readyState === 'complete')`,
    { timeoutMs: 60_000 },
  );
}

/** 「表示」のパネルでテーマを選ぶ。パネルは開いたままにする */
async function theme(page, name) {
  if (!(await page.evaluate(`document.querySelector('.display-panel.open') !== null`))) await openDisplay(page);
  await click(page, `.display-panel.open .theme-tiles > .theme-option:nth-child(${THEME_BUTTON[name]})`);
  await waitFor(
    page,
    `[...document.querySelectorAll('.epub-content iframe')]
      .some((f) => getComputedStyle(f).visibility !== 'hidden' && f.contentDocument?.readyState === 'complete')`,
  );
}

async function shoot(page, name, theme = "") {
  // 明暗の対の画面 (紹介のページ用)。README が使う docs/screenshot-*.png は上書きせず、名前に -light / -dark を付ける
  if (theme) name = name.replace(/\.png$/, `-${theme}.png`);
  // 読んでいる間はポインタが止まるとツールバーのボタンが隠れる。ポインタを動かして出しておく
  // (隠れるまでの 2.5 秒より前に撮る)
  await page.evaluate(`window.dispatchEvent(new MouseEvent('mousemove', { clientX: 400, clientY: 300 }))`);
  // テーマの移り変わりとページの組み直しが落ち着くのを待つ
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  const file = path.join(DOCS, name);
  writeFileSync(file, await page.screenshot());
  console.log(path.relative(ROOT, file));
}

/**
 * 紹介のページで明暗を切り替える画面の元。`node scripts/agent/screenshots.js themed` で、README の画像と同じ手順
 * （吾輩は猫である＝縦書きの見開き、アリス＝横書きの見開きで「表示」のパネルを開いたまま）を、ライトとダークの
 * 両方で撮り、docs/screenshot-neko-{light,dark}.png・screenshot-alice-{light,dark}.png に書く。セピアは
 * テーマそのものを見せる画面なので対にしない。
 */
async function mainThemed() {
  const books = createShowcaseBooks(SHOWCASE_DIR);
  await startApp({
    book: books.neko,
    windowSize: WINDOW,
    env: { GSETTINGS_BACKEND: "memory", LANG: "ja_JP.UTF-8", LANGUAGE: "ja" },
    onProgress: (line) => console.error(`…waiting for the app: ${line}`),
  });
  const page = await connectApp();
  try {
    await setLanguage(page, "ja");
    await openBook(books.neko);
    await waitForBook(page, "吾輩は猫である");
    await openDisplay(page);
    await click(page, SPREAD_BUTTON);
    for (const name of ["light", "dark"]) {
      await theme(page, name);
      await closePanels(page);
      await shoot(page, "screenshot-neko.png", name);
    }
    await openBook(books.alice);
    await waitForBook(page, "Alice’s Adventures in Wonderland");
    for (const name of ["light", "dark"]) {
      await theme(page, name);
      await shoot(page, "screenshot-alice.png", name);
    }
  } finally {
    await page.close();
    await stopApp();
  }
}

async function main() {
  const books = createShowcaseBooks(SHOWCASE_DIR);
  await startApp({
    book: books.neko,
    windowSize: WINDOW,
    env: { GSETTINGS_BACKEND: "memory", LANG: "ja_JP.UTF-8", LANGUAGE: "ja" },
    onProgress: (line) => console.error(`…waiting for the app: ${line}`),
  });
  const page = await connectApp();
  try {
    // 表示言語を日本語に決める (設定のファイル。src/i18n/core.ts)。LANG は日本語のロケールが
    // 無い環境 (Xvfb だけのマシンなど) では効かず、画面が英語になる。読み込み直すと起動時に
    // 渡した本は開き直されないので、起動中のアプリにもう一度渡す
    await setLanguage(page, "ja");
    await openBook(books.neko);
    await waitForBook(page, "吾輩は猫である");
    await openDisplay(page);
    await click(page, SPREAD_BUTTON);
    await theme(page, "dark");
    await closePanels(page);
    await shoot(page, "screenshot-dark.png");

    // セピア。マーカーをページに描き、サイドバーに並べる
    await theme(page, "sepia");
    await closePanels(page);
    // テーマを変えるとページを組み直す。画面のページが出そろってからドラッグする
    await waitFor(
      page,
      `[...document.querySelectorAll('.epub-content iframe')]
        .some((f) => getComputedStyle(f).visibility !== 'hidden' && f.contentDocument?.readyState === 'complete')`,
    );
    for (const { words, color } of HIGHLIGHTS) {
      if (!(await page.evaluate(DRAG_OVER_WORDS(words)))) throw new Error(`Not on the page: ${words}`);
      await waitFor(page, `document.querySelector('.selection-menu') !== null`);
      await click(page, `.selection-menu .selection-color:nth-child(${color})`);
      await waitFor(page, `document.querySelector('.selection-menu') === null`);
    }
    await click(page, "header.toolbar .toolbar-left > button[aria-controls='sidebar-panel']");
    await click(page, ".sidebar-tabs .sidebar-tab:nth-child(3)");
    await waitFor(page, `document.querySelectorAll('.sidebar .highlight-item, .sidebar li').length >= ${HIGHLIGHTS.length}`);
    await shoot(page, "screenshot-sepia.png");
    await click(page, ".sidebar-header .close-button");

    // ライトと、横書きの本。「表示」のパネルを開いたまま (ページを暗くしないので、本文も見える)
    await openBook(books.alice);
    await waitForBook(page, "Alice’s Adventures in Wonderland");
    await theme(page, "light");
    await shoot(page, "screenshot-light.png");
  } finally {
    await page.close();
    await stopApp();
  }
}

(process.argv[2] === "themed" ? mainThemed : main)().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
