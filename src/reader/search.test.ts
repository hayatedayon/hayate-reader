// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { findInDocument, findInPieces, fold, type TextSpan } from "./search";
import { queryFromSelection } from "./searchQuery";
import { readableTextBetween } from "./textPosition";

/** 空白を当てる前の数え方 (問い合わせの文字を 1 つずつそのまま比べる)。元の形の写し */
function legacyFind(pieces: string[], query: string, occurrence: number): TextSpan | null {
  const wanted = Array.from(query.trim()).slice(0, 200).map(fold);
  if (wanted.length === 0) return null;
  const chars: { ch: string; piece: number; offset: number; width: number }[] = [];
  pieces.forEach((piece, index) => {
    let offset = 0;
    for (const ch of piece) {
      chars.push({ ch: fold(ch), piece: index, offset, width: ch.length });
      offset += ch.length;
    }
  });
  let found = 0;
  let at = 0;
  while (at + wanted.length <= chars.length) {
    if (!wanted.every((ch, i) => chars[at + i].ch === ch)) {
      at += 1;
      continue;
    }
    if (found === occurrence) {
      const first = chars[at];
      const last = chars[at + wanted.length - 1];
      return { startPiece: first.piece, startOffset: first.offset, endPiece: last.piece, endOffset: last.offset + last.width };
    }
    found += 1;
    at += wanted.length;
  }
  return null;
}

/** 1 つの断片の本文から、すべての一致の文字を順に */
function matchedTexts(text: string, query: string): string[] {
  const out: string[] = [];
  for (let n = 0; n < 50; n += 1) {
    const span = findInPieces([text], query, n);
    if (!span) break;
    out.push(text.slice(span.startOffset, span.endOffset));
  }
  return out;
}

describe("fold", () => {
  it("lowercases one character at a time", () => {
    expect(fold("A")).toBe("a");
    expect(fold("猫")).toBe("猫");
    // İ を小文字にすると 2 文字になる。Rust 側と同じく、そのままにする
    expect(fold("İ")).toBe("İ");
  });
});

describe("findInPieces", () => {
  it("counts to the match asked for", () => {
    expect(findInPieces(["猫と猫。", "また猫"], "猫", 2)).toEqual({
      startPiece: 1,
      startOffset: 2,
      endPiece: 1,
      endOffset: 3,
    });
  });

  it("finds a match that runs across pieces", () => {
    expect(findInPieces(["吾輩は", "猫", "である"], "は猫で", 0)).toEqual({
      startPiece: 0,
      startOffset: 2,
      endPiece: 2,
      endOffset: 1,
    });
  });

  it("ignores case and does not count overlapping matches", () => {
    expect(findInPieces(["aAaa"], "AA", 1)).toEqual({ startPiece: 0, startOffset: 2, endPiece: 0, endOffset: 4 });
    expect(findInPieces(["aAaa"], "AA", 2)).toBeNull();
  });

  it("measures offsets in UTF-16 units, as a Range does", () => {
    // 𠮷 は UTF-16 で 2 単位
    expect(findInPieces(["𠮷野家"], "野", 0)).toEqual({ startPiece: 0, startOffset: 2, endPiece: 0, endOffset: 3 });
  });

  it("finds nothing for an empty query", () => {
    expect(findInPieces(["abc"], "  ", 0)).toBeNull();
  });

  it("handles empty pieces and space runs spanning multiple pieces", () => {
    expect(findInPieces(["", "a", "", "  ", "\n\u3000", "", "b", ""], "a b", 0)).toEqual({
      startPiece: 1,
      startOffset: 0,
      endPiece: 6,
      endOffset: 1,
    });
  });
});

describe("spaces in the query", () => {
  const isSpace = (c: string) => [" ", "\t", "\n", "\r", "\f", "\u3000"].includes(c);
  const onlySingleSpaces = (text: string) => {
    let previous = false;
    for (const c of text) {
      const space = isSpace(c);
      if (space && (c !== " " || previous)) return false;
      previous = space;
    }
    return true;
  };

  it("counts the same as before for a query with no space in the middle (and for single plain spaces)", () => {
    // search.rs の同名の試験と同じ本文と問い合わせ。何番目の一致か、どこかが変わらない
    const texts = [
      "吾輩は猫である。名前はまだ無い。\n　どこで生れたかとんと見当がつかぬ。猫猫猫",
      "Hello hello HELLO world. The Quick brown fox, the quick one. aAaaAa",
      "Ä ä ǅ ǆ İi ΑΣ ας 𠮷野家𠮷 \u00a0nbsp\u00a0x",
      "a\tb\nc\r\nd\u3000e f  g",
      "",
      "x",
    ];
    const queries = [
      "猫", "猫猫", "吾輩は猫", "どこで", "。", "hello", "HELLO", "the quick", "o", "aa", "Aa", "ä",
      "ǆ", "i", "𠮷", "𠮷野", "\u00a0", "nbsp", "b", "x", "zzz", "a b", "e f", "f  g", "c\r\nd",
    ];
    let compared = 0;
    for (const text of texts) {
      for (const query of queries) {
        const trimmed = query.trim();
        if (!trimmed) continue;
        if ([...trimmed].some(isSpace) && !(onlySingleSpaces(text) && onlySingleSpaces(trimmed))) continue;
        for (let n = 0; n < 8; n += 1) {
          expect(findInPieces([text], query, n), `${JSON.stringify(text)} / ${JSON.stringify(query)} / ${n}`).toEqual(
            legacyFind([text], query, n)
          );
        }
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThan(100);
    // 断片をまたぐ一致も同じ
    expect(findInPieces(["吾輩は", "猫", "である"], "は猫で", 0)).toEqual(legacyFind(["吾輩は", "猫", "である"], "は猫で", 0));
  });

  it("matches a space in the query to a run of spaces in the text, as search.rs does", () => {
    // 段落をまたぐ選択: 本文の段落の間は、改行・改行と字下げの全角の空白・何も無い、のどれでもよい
    for (const between of ["\n", "\n\n", "\n  ", "\n\u3000", " ", "\r\n\t", "  "]) {
      // 元の数え方では、1 つの空白の連なりのほかには当たらなかった
      if (between !== " ") expect(legacyFind([`前の段落の終わり${between}次の段落の始まり`], "終わり 次の段落", 0)).toBeNull();
      expect(matchedTexts(`前の段落の終わり${between}次の段落の始まり`, "終わり 次の段落")).toEqual([`終わり${between}次の段落`]);
    }
    for (const query of ["a b", "a\nb", "a\n\u3000b", "a   b", "a\t\tb"]) {
      expect(matchedTexts("x a \n\u3000 b y a b", query)).toHaveLength(2);
    }
    expect(matchedTexts("前の終わり次の段落", "終わり 次")).toEqual([]);
    expect(matchedTexts("a\u00a0b", "a b")).toEqual([]);
    expect(matchedTexts("ab  cd", " ab  ")).toEqual(["ab"]);
    expect(matchedTexts("a  b  c", "a b")).toEqual(["a  b"]);
    expect(matchedTexts("a b a b", "a b")).toHaveLength(2);
    expect(matchedTexts("a b b", "b b")).toHaveLength(1);
  });

  it("finds a selection that runs across paragraphs, from the words the selection menu searches for", () => {
    for (const markup of [
      "<p>前の段落の終わり</p>\n<p>次の段落の始まり</p>",
      "<p>前の段落の終わり</p>\n<p>\u3000次の段落の始まり</p>",
      "<p>前の段落の終わり</p><p>次の段落の始まり</p>",
      "<p>前の段落の終わり<br/>\n次の段落の始まり</p>",
    ]) {
      const doc = new DOMParser().parseFromString(`<body><div id="epub-content-wrapper">${markup}</div></body>`, "text/html");
      const text = readableTextBetween(doc, 3, 100);
      const selected = text.slice(0, text.indexOf("次の段落の") + 5);
      const query = queryFromSelection(selected);
      expect(query, markup).not.toBeNull();
      const range = findInDocument(doc, query!, 0);
      expect(range, markup).not.toBeNull();
      // 選んだ文字と同じ範囲に当たる (段落の間の空白も含めて)
      expect(range!.toString(), markup).toBe(selected);
    }
  });
});

describe("findInDocument", () => {
  const doc = new DOMParser().parseFromString(
    `<body><div id="epub-content-wrapper"><p>吾輩は<em>猫</em>である。<ruby>猫<rt>ねこ</rt></ruby>の話。</p><script>猫</script></div></body>`,
    "text/html"
  );

  it("finds the match the text search counted, across elements and without ruby readings", () => {
    expect(findInDocument(doc, "は猫で", 0)?.toString()).toBe("は猫で");
    const second = findInDocument(doc, "猫", 1)!;
    expect(second.startContainer.parentElement?.localName).toBe("ruby");
    // スクリプトの中は数えない
    expect(findInDocument(doc, "ねこ", 0)).toBeNull();
  });

  it("falls back on the first match when the book's markup was mended differently", () => {
    expect(findInDocument(doc, "猫", 5)?.startContainer.parentElement?.localName).toBe("em");
    expect(findInDocument(doc, "犬", 0)).toBeNull();
  });
});
