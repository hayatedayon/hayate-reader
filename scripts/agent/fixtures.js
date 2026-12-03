// `app.js start --fixture` と e2e/ のテストが開く見本の本。
//
// リーダーが動かし続けなければならないレイアウトごとに 1 冊 (AGENTS.md の 3)。縦書きの
// 右綴じ、横書きの左綴じ、固定レイアウト、青空文庫のテキストとその zip、コミックのアーカイブ (CBZ)。
// 中身は決まっていて e2e のテストがそれに頼っているので、本を変えたらテストも見直す。
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";

import { epub, escapeXml, png, zip } from "./formats.js";

/** XDG_DATA_HOME の下の、読書位置のファイルの場所 (reading_state.rs) */
export const SHARED_DIR = "com.hayatedayon.hayate-shared";

export const FIXTURE_BOOKS = {
  vertical: {
    file: "vertical.epub",
    title: "縦書きの試験",
    author: "疾風太郎",
    chapters: ["第一章　風の朝", "第二章　挿絵のある章", "第三章　夕暮れ"],
  },
  horizontal: {
    file: "horizontal.epub",
    title: "The Test Voyage",
    author: "Jane Roe",
    chapters: ["Chapter 1: Departure", "Chapter 2: Open Water", "Chapter 3: Landfall"],
  },
  // 日本語の横書き。長い段落が続くので、ページが段落の途中から始まる。WebKitGTK は、そのページの
  // 最初の文字の位置を、前のページの終わりにも返す (src/reader/rects.ts)
  horizontalJa: {
    file: "horizontal-ja.epub",
    title: "横書きの試験",
    author: "疾風四郎",
    chapters: ["第一章　峠", "第二章　谷"],
  },
  // 本文の中のリンク (src/reader/links.ts)。1 章は本の中に置かれた目次のページ。2 章に、章をまたぐ
  // 相互参照・同じ章の中のリンク・目次へのリンク・本の外へのリンク・壊れたリンク・注の番号がある
  linksVertical: {
    file: "links-vertical.epub",
    title: "リンクの試験（縦書き）",
    author: "疾風太郎",
    chapters: ["目次", "第一章　風の朝", "第二章　夕暮れ"],
  },
  linksHorizontal: {
    file: "links-horizontal.epub",
    title: "Link Test",
    author: "Jane Roe",
    chapters: ["Contents", "Chapter 1: Departure", "Chapter 2: Landfall"],
  },
  fixedLayout: {
    file: "fixed-layout.epub",
    title: "固定レイアウトの試験",
    author: "疾風次郎",
    pages: 4,
  },
  aozora: {
    file: "aozora.txt",
    title: "青空の試験",
    author: "疾風花子",
  },
  aozoraZip: {
    file: "aozora.zip",
    title: "青空の zip の試験",
    author: "疾風花子",
  },
  // 青空文庫の注記 (外字の面区点・返り点・左ルビ・割り注・罫囲み・字詰め・窓見出し) の見本
  aozoraNotation: {
    file: "aozora-notation.txt",
    title: "注記の見本",
    author: "疾風花子",
  },
  aozoraMoreNotation: {
    file: "aozora-more-notation.txt",
    title: "組版の見本",
    author: "疾風花子",
  },
  aozoraMoreNotationZip: {
    file: "aozora-more-notation.zip",
    title: "組版の見本",
    author: "疾風花子",
  },
  aozoraImages: {
    file: "aozora-images.zip",
    title: "挿絵のある青空文庫",
    author: "疾風花子",
  },
  // 凡例も底本も無い作品。同じバイト列を .txt と .zip の両方で開く
  plainText: {
    file: "plain-text.txt",
    title: "凡例のない作品",
    author: "疾風花子",
  },
  plainTextZip: {
    file: "plain-text.zip",
    title: "凡例のない作品",
    author: "疾風花子",
  },
  comic: {
    file: "comic.cbz",
    title: "はやて漫画 1",
    author: "疾風三郎",
    pages: 5,
  },
  comicLeft: {
    file: "comic-left.zip",
    title: "Left-to-Right Comic",
    author: "Jane Roe",
    pages: 4,
  },
  // 画像だけを入れた zip (青空文庫の zip と同じ拡張子)。書誌は無いので、題名は zip の名前
  comicZip: {
    file: "comic-zip.zip",
    title: "comic-zip",
    author: "",
    pages: 4,
  },
  // 説明の .txt が 2 つあっても、画像 10 枚ならコミック
  comicZipNotes: {
    file: "comic-zip-notes.zip",
    title: "comic-zip-notes",
    author: "",
    pages: 10,
  },
  // 画像 10 枚と、青空文庫の形式ではない説明の .txt。項目は同じフォルダに入っている
  comicZipNote: {
    file: "comic-zip-note.zip",
    title: "comic-zip-note",
    author: "",
    pages: 10,
  },
};

/**
 * ほかの端末の Reader が共有ファイル (`reading-state.json`) に書いた記録の見本。この端末では
 * 本を開いたことがない (localStorage にも何も無い) ので、最近読んだ本の著者は、共有ファイルの
 * `authors` だけから出る。`older` は、`authors` を持たない相手の古い書き方 (最初の 1 人 `author`
 * だけ)。返すのは、`books` に足す { 鍵のパス: 記録 }
 *
 * @param {string} dir 本のあるフォルダ (記録の `path`。本のファイルは作らない。使う側が、鍵を作る前に空のファイルを置く)
 */
export function sharedRecords(dir) {
  const record = (file, title, author, extra = {}) => ({
    path: path.join(dir, file),
    identifier: `urn:uuid:hayate-fixture-${file}`,
    title,
    author,
    chapterIndex: 0,
    pageInChapter: 0,
    progress: 0.3,
    finished: false,
    lastReadAt: "2099-01-01T00:00:00.000Z",
    ...extra,
  });
  return {
    elsewhere: record("elsewhere.epub", "Read Elsewhere", "Anna Kim", {
      authors: [
        { name: "Anna Kim", role: "aut" },
        { name: "神西清", role: "trl" },
        { name: "Bob Lee", role: "ill" },
      ],
    }),
    older: record("older.epub", "Read by an Old Build", "Old Writer"),
  };
}

const JA_SENTENCES = [
  "風が吹くと、野原の草がいっせいに揺れて、銀色の波のように光った。",
  "少年は坂の上に立って、遠くの山の稜線をしばらく眺めていた。",
  "「もうすぐ雨になるよ」と、どこかで誰かが言ったような気がした。",
  "川の音は昨日よりも少し高く、石の間を急いで流れていく。",
  "家々の屋根には朝の光があたり、煙突からは白い煙が細くのぼっていた。",
];

const EN_SENTENCES = [
  "The ship left the harbour an hour before dawn, while the town was still asleep.",
  "Gulls followed the wake for a while and then turned back toward the cliffs.",
  "By noon the coast had become a thin grey line that came and went with the swell.",
  "The captain wrote in the log that the wind was steady and the sky was clear.",
  "Nobody on board had crossed this stretch of water before, and nobody said so.",
];

function paragraphs(sentences, count, offset = 0, separator = "") {
  return Array.from({ length: count }, (_, i) => {
    const text = [0, 1, 2].map((j) => sentences[(i + j + offset) % sentences.length]).join(separator);
    return `<p>${escapeXml(text)}</p>`;
  }).join("\n");
}

function longParagraphs(sentences, count, offset = 0) {
  return Array.from({ length: count }, (_, i) => {
    const text = Array.from({ length: 10 }, (_, j) => sentences[(i + j + offset) % sentences.length]).join("");
    return `<p>${escapeXml(text)}</p>`;
  }).join("\n");
}

/**
 * 見本の本を `dir` に書き、鍵ごとの本当のパスを返す。
 * @param {string} dir
 * @returns {Record<keyof typeof FIXTURE_BOOKS, string>}
 */
export function createBookFixtures(dir) {
  mkdirSync(dir, { recursive: true });
  const { vertical, horizontal, horizontalJa, linksVertical, linksHorizontal, fixedLayout, aozora, aozoraZip, plainText, plainTextZip, comic, comicZip, comicZipNote, comicZipNotes } = FIXTURE_BOOKS;

  write(
    dir,
    vertical.file,
    epub({
      identifier: "urn:uuid:hayate-fixture-vertical",
      title: vertical.title,
      author: vertical.author,
      language: "ja",
      direction: "rtl",
      css: "html { writing-mode: vertical-rl; -epub-writing-mode: vertical-rl; -webkit-writing-mode: vertical-rl; }\n",
      chapters: vertical.chapters.map((title, i) => ({
        title,
        body: [
          `<h2>${escapeXml(title)}</h2>`,
          i === 0 ? "<p><ruby>疾風<rt>はやて</rt></ruby>が野を渡っていった。</p>" : "",
          i === 1 ? '<p><img src="illustration.png" alt="挿絵"/></p>' : "",
          paragraphs(JA_SENTENCES, 24, i),
        ].join("\n"),
      })),
      images: [
        { name: "cover.png", data: png(300, 450, [52, 101, 164]), cover: true },
        { name: "illustration.png", data: png(600, 400, [78, 154, 6]) },
      ],
    }),
  );

  write(
    dir,
    horizontal.file,
    epub({
      identifier: "urn:uuid:hayate-fixture-horizontal",
      title: horizontal.title,
      author: horizontal.author,
      language: "en",
      direction: "ltr",
      // 注を 2 つ。1 つは EPUB 3 の印を付けて本の終わりに、もう 1 つは同じ章にあって注に
      // 見えるだけのもの (<sup> の中の番号)。多くの本がそう書く
      chapters: horizontal.chapters.map((title, i) => ({
        title,
        body: [
          `<h2>${escapeXml(title)}</h2>`,
          i === 0
            ? `<p>The log begins here.<a epub:type="noteref" href="ch3.xhtml#note-1">*1</a> The mate kept it.<sup><a href="#fn-2">2</a></sup></p>`
            : "",
          paragraphs(EN_SENTENCES, 24, i, " "),
          i === 0 ? `<aside epub:type="footnote" id="fn-2"><p>2 In pencil, <ruby>always<rt>ALWAYS</rt></ruby>.</p></aside>` : "",
          i === 2
            ? `<section epub:type="endnotes"><p id="note-1"><a href="ch1.xhtml">*1</a> The log is kept in the chart room.</p></section>`
            : "",
        ].join("\n"),
      })),
    }),
  );

  write(
    dir,
    horizontalJa.file,
    epub({
      identifier: "urn:uuid:hayate-fixture-horizontal-ja",
      title: horizontalJa.title,
      author: horizontalJa.author,
      language: "ja",
      direction: "ltr",
      css: "html { writing-mode: horizontal-tb; }\n",
      chapters: horizontalJa.chapters.map((title, i) => ({
        title,
        // 1 つの段落が 10 文 (およそ 300 字)。ページの境目はほとんど段落の途中に来る
        body: [`<h2>${escapeXml(title)}</h2>`, longParagraphs(JA_SENTENCES, 20, i)].join("\n"),
      })),
    }),
  );

  write(
    dir,
    linksVertical.file,
    epub({
      identifier: "urn:uuid:hayate-fixture-links-vertical",
      title: linksVertical.title,
      author: linksVertical.author,
      language: "ja",
      direction: "rtl",
      css: "html { writing-mode: vertical-rl; -epub-writing-mode: vertical-rl; -webkit-writing-mode: vertical-rl; }\n",
      chapters: linkChapters(linksVertical.chapters, JA_SENTENCES, "", {
        crossRef: "第二章の終わりを参照",
        toEnd: "この章の終わりへ",
        toToc: "目次へ戻る",
        outside: "外部のサイト",
        broken: "壊れたリンク",
        tocFirst: "第一章　風の朝",
        tocLate: "第二章　夕暮れの終わり",
        noteMark: "*1",
        noteText: "1 注の本文。",
        end: "章の終わりの段落",
        late: "第二章の終わりの段落",
      }),
    }),
  );

  write(
    dir,
    linksHorizontal.file,
    epub({
      identifier: "urn:uuid:hayate-fixture-links-horizontal",
      title: linksHorizontal.title,
      author: linksHorizontal.author,
      language: "en",
      direction: "ltr",
      chapters: linkChapters(linksHorizontal.chapters, EN_SENTENCES, " ", {
        crossRef: "See the end of Chapter 2",
        toEnd: "Go to the end of this chapter",
        toToc: "Back to the contents",
        outside: "A site outside the book",
        broken: "A broken link",
        tocFirst: "Chapter 1: Departure",
        tocLate: "End of Chapter 2",
        noteMark: "*1",
        noteText: "1 The note text.",
        end: "The last paragraph of this chapter.",
        late: "The last paragraph of Chapter 2.",
      }),
    }),
  );

  const pageColors = [
    [204, 0, 0],
    [245, 121, 0],
    [78, 154, 6],
    [52, 101, 164],
  ];
  write(
    dir,
    fixedLayout.file,
    epub({
      identifier: "urn:uuid:hayate-fixture-fixed",
      title: fixedLayout.title,
      author: fixedLayout.author,
      language: "ja",
      direction: "rtl",
      fixedLayout: { width: 600, height: 800 },
      css: "html, body { margin: 0; padding: 0; } img { display: block; width: 600px; height: 800px; }\n",
      chapters: pageColors.map((_, i) => ({
        title: `${i + 1} ページ`,
        body: `<img src="page${i + 1}.png" alt="${i + 1} ページ"/>`,
      })),
      images: pageColors.map((color, i) => ({ name: `page${i + 1}.png`, data: png(600, 800, color), cover: i === 0 })),
    }),
  );

  write(dir, aozora.file, aozoraText(aozora.title, aozora.author));
  // 青空文庫が配る形。テキスト 1 つと、使わない挿絵の画像
  write(
    dir,
    aozoraZip.file,
    zip([
      { name: "aozora_zip.txt", data: aozoraText(aozoraZip.title, aozoraZip.author) },
      { name: "fig001.png", data: png(60, 40, [200, 200, 200]) },
    ]),
  );

  write(dir, FIXTURE_BOOKS.aozoraNotation.file, aozoraNotationText(FIXTURE_BOOKS.aozoraNotation));

  const more = FIXTURE_BOOKS.aozoraMoreNotation;
  const moreText = aozoraNotationText(more, moreNotationSections);
  write(dir, more.file, moreText);
  write(dir, FIXTURE_BOOKS.aozoraMoreNotationZip.file, zip([
    { name: "work/book.txt", data: moreText },
    { name: "work/a.png", data: png(138, 88, [65, 115, 177]) },
    { name: "outside.png", data: png(60, 48, [190, 112, 57]) },
  ]));

  const illustrated = FIXTURE_BOOKS.aozoraImages;
  write(dir, illustrated.file, zip([
    { name: "work/book.txt", data: [
      illustrated.title, illustrated.author, "",
      "一［＃「一」は中見出し］",
      "絵の前の文章。［＃「緑の挿絵」のキャプション付きの図（fig01.png、横320×縦240）入る］絵の後の文章。",
      "［＃改ページ］",
      "二［＃「二」は中見出し］",
      "大きな絵の前。［＃図（fig02.png）入る］大きな絵の後。",
      "［＃改ページ］",
      "三［＃「三」は中見出し］",
      "代わりの表示の前。［＃挿絵（../escape.png）入る］［＃挿絵（/absolute.png）入る］［＃図（C:drive.png）入る］［＃図（back\\slash.png）入る］",
      "［＃「見つからない図」のキャプション付きの図（missing.png）入る］［＃図（fake.png）入る］［＃図（script.svg）入る］代わりの表示の後。",
      "底本：手元で作った見本", "",
    ].join("\n") },
    { name: "work/fig01.png", data: png(320, 240, [78, 154, 6]) },
    { name: "work/fig02.png", data: png(1600, 1200, [52, 101, 164]) },
    { name: "escape.png", data: png(100, 100, [200, 0, 0]) },
    { name: "work/fake.png", data: "<html>画像ではありません</html>" },
    { name: "work/script.svg", data: "<svg/>" },
    { name: "work/unreferenced.png", data: png(100, 100, [200, 0, 0]) },
  ]));

  // 文字として並べると 10 ページ目が 2 ページ目より前に来る名前のページと、シリーズを
  // 名乗り右から左に読むと言う ComicInfo.xml
  const [series, number] = comic.title.split(" ");
  write(
    dir,
    comic.file,
    zip([
      ...Array.from({ length: comic.pages }, (_, i) => ({
        name: `pages/p${i + 1}.png`,
        data: png(500, 750, pageColors[i % pageColors.length]),
      })),
      {
        name: "ComicInfo.xml",
        data: `<?xml version="1.0" encoding="utf-8"?>\n<ComicInfo><Series>${escapeXml(series)}</Series><Number>${number}</Number><Writer>${escapeXml(comic.author)}</Writer><Manga>YesAndRightToLeft</Manga></ComicInfo>\n`,
      },
    ]),
  );

  const left = FIXTURE_BOOKS.comicLeft;
  write(
    dir,
    left.file,
    zip([
      ...Array.from({ length: left.pages }, (_, i) => ({
        name: `pages/p${i + 1}.png`,
        data: png(500, 750, pageColors[i]),
      })),
      {
        name: "ComicInfo.xml",
        data: `<?xml version="1.0" encoding="utf-8"?>
<ComicInfo><Title>${escapeXml(left.title)}</Title><Writer>${escapeXml(left.author)}</Writer><Manga>No</Manga></ComicInfo>
`,
      },
    ]),
  );

  const markerless = `${plainText.title}\n${plainText.author}\n\n\u3000疾風《はやて》が吹く。<script> は本文の文字。\n${Array.from({ length: 80 }, (_, i) => `\u3000${JA_SENTENCES[i % JA_SENTENCES.length]}`).join("\n")}\n`;
  write(dir, plainText.file, markerless);
  write(dir, plainTextZip.file, zip([{ name: "work/short.txt", data: markerless }]));
  write(
    dir,
    comicZipNotes.file,
    zip([
      { name: "readme.txt", data: "画像の説明です。\n" },
      { name: "license.txt", data: "配布の説明です。\n" },
      ...Array.from({ length: comicZipNotes.pages }, (_, i) => ({
        name: `pages/${i + 1}.png`,
        data: png(500, 750, pageColors[i % pageColors.length]),
      })),
    ]),
  );

  // 画像だけの zip。ページは、文字として並べると 10 ページ目が 2 ページ目より前に来る名前
  write(
    dir,
    comicZip.file,
    zip(
      Array.from({ length: comicZip.pages }, (_, i) => ({
        name: `p${i + 7}.png`,
        data: png(500, 750, pageColors[i % pageColors.length]),
      })),
    ),
  );
  // 画像 10 枚 (フォルダの中) と、説明の .txt (Shift_JIS ではなく UTF-8。青空文庫の印は無い)
  write(
    dir,
    comicZipNote.file,
    zip([
      { name: "scan-info/readme.txt", data: "スキャンの覚え書き\nこの zip は画像 10 枚です。\nScanned for a test.\n" },
      ...Array.from({ length: comicZipNote.pages }, (_, i) => ({
        name: `scan-info/${String(i + 1).padStart(3, "0")}.png`,
        data: png(500, 750, pageColors[i % pageColors.length]),
      })),
    ]),
  );

  return Object.fromEntries(
    Object.entries(FIXTURE_BOOKS).map(([key, book]) => [key, realpathSync(path.join(dir, book.file))]),
  );
}

/**
 * リンクの試験の本の章。1 章は目次のページ、2 章はリンクの並んだ章 (ページの頭にリンク、終わりに
 * `#end`)、3 章は終わりに `#late` のある章。リンクの id は e2e のテストが押す
 * (toc-first・toc-late・cross-ref・to-end・to-toc・outside・broken・same-note)。
 */
function linkChapters(titles, sentences, separator, text) {
  const filler = (offset) => paragraphs(sentences, 24, offset, separator);
  return [
    {
      title: titles[0],
      body: [
        `<h2>${escapeXml(titles[0])}</h2>`,
        "<ul>",
        `<li><a id="toc-first" href="ch2.xhtml">${escapeXml(text.tocFirst)}</a></li>`,
        `<li><a id="toc-late" href="ch3.xhtml#late">${escapeXml(text.tocLate)}</a></li>`,
        "</ul>",
      ].join("\n"),
    },
    {
      title: titles[1],
      body: [
        `<h2>${escapeXml(titles[1])}</h2>`,
        `<p><a id="cross-ref" href="ch3.xhtml#late">${escapeXml(text.crossRef)}</a></p>`,
        `<p><a id="to-end" href="#end">${escapeXml(text.toEnd)}</a></p>`,
        `<p><a id="to-toc" href="ch1.xhtml">${escapeXml(text.toToc)}</a></p>`,
        `<p><a id="outside" href="https://example.com/outside?q=1" target="_blank">${escapeXml(text.outside)}</a></p>`,
        `<p><a id="broken" href="missing.xhtml">${escapeXml(text.broken)}</a></p>`,
        `<p>${escapeXml(sentences[0])}<a id="same-note" epub:type="noteref" href="#fn-1">${escapeXml(text.noteMark)}</a></p>`,
        filler(1),
        `<p id="end">${escapeXml(text.end)}</p>`,
        `<aside epub:type="footnote" id="fn-1"><p>${escapeXml(text.noteText)}</p></aside>`,
      ].join("\n"),
    },
    {
      title: titles[2],
      body: [`<h2>${escapeXml(titles[2])}</h2>`, filler(2), `<p id="late">${escapeXml(text.late)}</p>`].join("\n"),
    },
  ];
}

/** ふつうの形の青空文庫のテキスト。見出し、凡例、作品、底本 */
function aozoraText(title, author) {
  const body = (offset) =>
    Array.from({ length: 12 }, (_, i) =>
      `\u3000${[0, 1, 2].map((j) => JA_SENTENCES[(i + j + offset) % JA_SENTENCES.length]).join("")}`,
    ).join("\n");
  return [
    title,
    author,
    "",
    "-------------------------------------------------------",
    "【テキスト中に現れる記号について】",
    "",
    "《》：ルビ",
    "（例）疾風《はやて》",
    "",
    "｜：ルビの付く文字列の始まりを特定する記号",
    "（例）青空｜文庫《ぶんこ》",
    "",
    "［＃］：入力者注　主に外字の説明や、傍点の位置の指定",
    "-------------------------------------------------------",
    "",
    "［＃５字下げ］一［＃「一」は中見出し］",
    "",
    "　疾風《はやて》が野を渡り、青空｜文庫《ぶんこ》の本が風にめくれた。",
    body(0),
    "",
    "［＃改ページ］",
    "",
    "［＃５字下げ］二［＃「二」は中見出し］",
    "",
    body(2),
    "",
    "",
    "",
    `底本：「${title}」テスト出版`,
    "　　　2026（令和8）年1月1日第1刷発行",
    "入力：テスト",
    "",
  ].join("\n");
}

/**
 * 青空文庫の注記の見本。節ごとに改ページで章に分け、章の題名を見出しにする。
 * 本文の文字は決めてあり、e2e (「Aozora Bunko notation」) と画面の確認がそれに頼る。
 */
const moreNotationSections = [
  [
    "縦中横［＃「縦中横」は中見出し］",
    "",
    "令和２０［＃「２０」は縦中横］年。注記の無い２０と比べる。",
    "第［＃縦中横］12［＃縦中横終わり］回の会合で決めた。",
  ],
  [
    "傍点と傍線［＃「傍点と傍線」は中見出し］",
    "黒ゴマ［＃「黒ゴマ」に傍点］、白ゴマ［＃「白ゴマ」に白ゴマ傍点］、丸［＃「丸」に丸傍点］、白丸［＃「白丸」に白丸傍点］。",
    "黒三角［＃「黒三角」に黒三角傍点］、白三角［＃「白三角」に白三角傍点］、二重丸［＃「二重丸」に二重丸傍点］、蛇の目［＃「蛇の目」に蛇の目傍点］、ばつ［＃「ばつ」にばつ傍点］。",
    "左の傍点［＃「左の傍点」の左に傍点］、左の白丸［＃「左の白丸」の左に白丸傍点］。",
    "二重の傍線［＃「二重の傍線」に二重傍線］、鎖の傍線［＃「鎖の傍線」に鎖線］、破れた傍線［＃「破れた傍線」に破線］、波の傍線［＃「波の傍線」に波線］、左の傍線［＃「左の傍線」の左に傍線］。",
  ],
  [
    "上付きと下付き［＃「上付きと下付き」は中見出し］",
    "比較の行。H2O、3m2、三ヶ月。",
    "H2［＃「2」は下付き小文字］O、3m2［＃「2」は上付き小文字］、三ヶ［＃「ヶ」は小書き］月。",
    "記号の後ろの行。",
  ],
  [
    "文字の大きさ［＃「文字の大きさ」は中見出し］",
    "前の行の大きさを比べる。",
    "春［＃「春」は１段階大きな文字］の夜［＃「夜」は２段階小さな文字］、大［＃「大」は９段階大きな文字］と小［＃「小」は９段階小さな文字］。",
    "［＃ここから２段階大きな文字］",
    "二段階大きな文字の行。",
    "もう一行。",
    "［＃ここで大きな文字終わり］",
    "後ろの行は本文と同じ。",
  ],
  [
    "折り返し［＃「折り返し」は中見出し］",
    "目印。ふつうの行はここから始まる。",
    "［＃ここから２０字詰め］",
    "［＃ここから改行天付き、折り返して３字下げ］",
    "天付きひとつ目の行は頭をそろえ、長い文章が折り返す位置から三字下がる。",
    "［＃ここで改行天付き終わり］",
    "［＃ここから３字下げ、折り返して５字下げ］",
    "三字下げの最初の行から始まって、次の行になったところで五字下げになる。",
    "［＃ここで字下げ終わり］",
    "［＃ここで字詰め終わり］",
    "［＃地付き］同じ末尾",
    "［＃地から３字上げ］同じ末尾",
  ],
  [
    "横組み［＃「横組み」は中見出し］",
    "前に続く。",
    "前［＃横組み］ABC、横［＃横組み終わり］後。",
    "［＃ここから横組み］",
    "（横組み）の一行目。",
    "二行目の本文。",
    "［＃ここで横組み終わり］",
    "元の向きに戻る。",
  ],
  [
    "写真とキャプション［＃「写真とキャプション」は中見出し］",
    "青い写真の前。",
    "［＃写真（a.png）入る］",
    "［＃キャプション］",
    "青い写真の説明。",
    "［＃キャプション終わり］",
    "写真の後に続く文章。",
    "［＃写真（../outside.png）入る］",
  ],
  [
    "罫囲みと右ルビ［＃「罫囲みと右ルビ」は中見出し］",
    "ふつうの行。",
    "前の文。［＃罫囲み］囲みの字［＃罫囲み終わり］と日本語［＃「日本語」の右に「にほんご」のルビ］の続き。",
    "名指しの囲み［＃「名指しの囲み」は罫囲み］と、通常の右ルビの海《うみ》。",
    "［＃ここから１４字詰め］",
    "折り返し。［＃罫囲み］囲みの中の長い言葉は行の途中から次の行にまたがる。［＃罫囲み終わり］",
    "［＃ここで字詰め終わり］",
    "ふつうの最後の行。",
  ],
];

function aozoraNotationText({ title, author }, selectedSections) {
  const sections = selectedSections ?? [
    // 外字: 第3水準 (1 面)・第4水準 (2 面)・結合文字の組・面区点の無いもの・表に無いもの
    [
      "［＃５字下げ］外字［＃「外字」は中見出し］",
      "",
      "　第三水準の※［＃「てへん＋劣」、第3水準1-84-77］、第四水準の※［＃「日＋卓」、第4水準2-14-6］と※［＃「𪚲」、第4水準2-94-86、5-3］、二の字点の※［＃二の字点、1-2-22、5-1］が並ぶ。",
      "　結合文字の※［＃「か」に半濁点、1-4-87］は 1 字で、表に無い※［＃「魚＋完」、第3水準2-2-23］は説明のまま、ルビは※［＃「てへん＋劣」、第3水準1-84-77］《れつ》に付く。",
    ],
    // 返り点・訓点 (漢文)
    [
      "［＃５字下げ］返り点［＃「返り点」は中見出し］",
      "",
      "　子曰、學而時習之、不［＃レ］亦説［＃（バ）］乎。",
      "　不［＃レ］入［＃二］虎穴［＃一］、不［＃レ］得［＃二］虎子［＃一］。",
      "　人不［＃レ］知而不［＃レ］慍、不［＃二］亦君子［＃一］乎。",
      "　為［＃（ス）］可［＃一レ］見［＃（ル）］、未［＃（ダ）］嘗［＃（テ）］不［＃（ンバ）］。",
      "　上［＃上］中［＃中］下［＃下］、甲［＃甲］乙［＃乙］丙［＃丙］丁［＃丁］、天［＃天］地［＃地］人［＃人］、一レ［＃一レ］上レ［＃上レ］。",
    ],
    // 左ルビ (縦書きは字の左、横書きは字の下)
    [
      "［＃５字下げ］左ルビ［＃「左ルビ」は中見出し］",
      "",
      "　左だけの日本語［＃「日本語」の左に「にほんご」のルビ］と、右のルビがすでにある漢字《かんじ》［＃「漢字」の左に「ひだり」のルビ］（左は出さない）が、同じ行に並ぶ。",
      "　ルビの無い行、右だけの疾風《はやて》、左だけの青空［＃「青空」の左に「あおぞら」のルビ］、行をまたぐ長い文章が続いて、折り返した次の行にも左ルビのある言葉［＃「言葉」の左に「ことば」のルビ］が来る。",
      "　ルビの無い最後の行は、行の送りがそろっていることを見るための文章。",
    ],
    // 割り注
    [
      "［＃５字下げ］割り注［＃「割り注」は中見出し］",
      "",
      "　本文［＃割り注］甲乙丙丁戊己庚辛［＃割り注終わり］の続き。割り注の字は本文と同じく数える。",
      "　改行で分けた［＃割り注］春は曙［＃改行］夏は夜［＃割り注終わり］と、奇数の字数の［＃割り注］いろはにほへと［＃割り注終わり］と、ルビ付きの［＃割り注］東京《とうきょう》［＃改行］大阪《おおさか》［＃割り注終わり］。",
      "　折り返しを見るための長い一行。吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。［＃割り注］割り注が行の途中にあるときも、前後の字と同じ行に並ぶ。［＃割り注終わり］その後ろの字。",
      "　割り注の無い最後の行。",
    ],
    // 罫囲み・字詰め・窓見出し・同行見出し
    [
      "［＃５字下げ］囲みと字詰め［＃「囲みと字詰め」は中見出し］",
      "",
      "　囲みの前の本文。",
      "［＃ここから罫囲み］",
      "囲みの一行目。罫が、列の上と下、最初と最後の列の外側に引かれる。",
      "囲みの二行目。",
      "",
      "囲みの最後の行。",
      "［＃ここで罫囲み終わり］",
      "　囲みの後の本文。行の格子はずれない。",
      "［＃ここから２０字詰め］",
      "［＃ここから罫囲み］",
      "字詰めを重ねた囲みは、二十字のところで折り返して、囲みも二十字の幅になる。吾輩は猫である。名前はまだ無い。",
      "［＃ここで罫囲み終わり］",
      "［＃ここで字詰め終わり］",
      "　字詰めの外の本文は、これまでの幅のまま続く。吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。",
      "一　同行見出しの行は、本文が同じ行に続く［＃「一」は同行中見出し］。",
      "序　窓見出しは、段落の頭の隅に置いて、本文を回り込ませる。吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。［＃「序」は窓中見出し］",
      "　窓見出しの後の本文。",
    ],
  ];
  return [
    title,
    author,
    "",
    "-------------------------------------------------------",
    "【テキスト中に現れる記号について】",
    "",
    "《》：ルビ",
    "-------------------------------------------------------",
    "",
    sections.map((lines) => lines.join("\n")).join("\n［＃改ページ］\n"),
    "",
    `底本：「${title}」テスト出版`,
    "",
  ].join("\n");
}

function write(dir, name, data) {
  writeFileSync(path.join(dir, name), data);
}
