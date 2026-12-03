// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { MAX_SELECTION_QUERY_CHARS, queryFromSelection } from "./searchQuery";
import { findInPieces } from "./search";
import { readableTextBetween, readableTextNodes } from "./textPosition";

describe("queryFromSelection", () => {
  it("trims the spaces and line breaks at both ends", () => {
    expect(queryFromSelection("  \n吾輩は猫である\r\n ")).toBe("吾輩は猫である");
    expect(queryFromSelection("\u3000一字下げの行")).toBe("一字下げの行");
  });

  it("turns a line break in the middle (with the spaces around it) into one space", () => {
    expect(queryFromSelection("吾輩は\n猫である")).toBe("吾輩は 猫である");
    expect(queryFromSelection("吾輩は \r\n\u3000猫である")).toBe("吾輩は 猫である");
    expect(queryFromSelection("one\n\n\ntwo")).toBe("one two");
  });

  it("leaves other spaces in the middle as they are, so that it matches the text", () => {
    expect(queryFromSelection("a  b\u3000c")).toBe("a  b\u3000c");
  });

  it("gives nothing for an empty selection", () => {
    expect(queryFromSelection("")).toBeNull();
    expect(queryFromSelection(" \n\u3000 ")).toBeNull();
  });

  it("accepts up to the limit and gives nothing for a longer selection, without cutting it", () => {
    expect(queryFromSelection("あ".repeat(MAX_SELECTION_QUERY_CHARS))).toBe("あ".repeat(MAX_SELECTION_QUERY_CHARS));
    expect(queryFromSelection("あ".repeat(MAX_SELECTION_QUERY_CHARS + 1))).toBeNull();
    // 1 文字が 2 つの UTF-16 の単位の文字も 1 文字と数える
    expect(queryFromSelection("𠮷".repeat(MAX_SELECTION_QUERY_CHARS))).not.toBeNull();
  });

  it("does not put the ruby readings in, and the result finds the same words in the text", () => {
    const doc = document.implementation.createHTMLDocument("");
    doc.body.innerHTML = "<p><ruby>吾輩<rp>(</rp><rt>わがはい</rt><rp>)</rp></ruby>は猫である。</p>";
    const text = readableTextBetween(doc, 0, 100);
    expect(text).toBe("吾輩は猫である。");
    const query = queryFromSelection(text)!;
    // 検索の側 (章の文字を同じ読み方で並べたもの) でも、先頭から見つかる
    const pieces = readableTextNodes(doc).map((node) => node.data);
    expect(pieces.join("")).toBe(text);
    expect(findInPieces(pieces, query, 0)).toEqual({ startPiece: 0, startOffset: 0, endPiece: pieces.length - 1, endOffset: pieces[pieces.length - 1].length });
  });
});
