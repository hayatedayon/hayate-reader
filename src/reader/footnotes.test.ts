// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  MAX_NOTE_CHARS,
  fragmentId,
  looksLikeNoteMarker,
  namesNote,
  namesNoteref,
  noteElement,
  noteLinkAt,
  noteParagraphs,
  resolveNoteHref,
} from "./footnotes";
import { setBody } from "../testing/dom";

describe("looksLikeNoteMarker", () => {
  it("takes the ways books write a note reference", () => {
    for (const marker of ["1", "12", "*", "*1", "＊１", "※2", "(3)", "（３）", "注4", "[５]", "〔六〕", "†", " 7 "]) {
      expect(looksLikeNoteMarker(marker), marker).toBe(true);
    }
  });

  it("does not take words, chapter titles or long numbers of things", () => {
    for (const text of ["", "注", "note", "第1章", "次へ", "1ページ目へ", "1234567890"]) {
      expect(looksLikeNoteMarker(text), text).toBe(false);
    }
  });
});

describe("namesNoteref and namesNote", () => {
  it("read epub:type and role values, which may hold several tokens", () => {
    expect(namesNoteref("noteref")).toBe(true);
    expect(namesNoteref(null, "doc-noteref")).toBe(true);
    expect(namesNoteref("glossref noteref")).toBe(true);
    expect(namesNoteref("biblioref", null)).toBe(false);
    expect(namesNote("footnote")).toBe(true);
    expect(namesNote("rearnote")).toBe(true);
    expect(namesNote(null, "doc-endnote")).toBe(true);
    expect(namesNote("chapter")).toBe(false);
  });
});

describe("resolveNoteHref", () => {
  it("resolves a reference against the chapter it is written in", () => {
    expect(resolveNoteHref("text/ch1.xhtml", "#n1")).toBe("text/ch1.xhtml#n1");
    expect(resolveNoteHref("text/ch1.xhtml", "notes.xhtml#n1")).toBe("text/notes.xhtml#n1");
    expect(resolveNoteHref("text/ch1.xhtml", "../notes/all.xhtml#n2")).toBe("notes/all.xhtml#n2");
    expect(resolveNoteHref("ch1.xhtml", "p-013.xhtml#note-1")).toBe("p-013.xhtml#note-1");
  });

  it("keeps the escapes of a name, which the spine is matched against decoded", () => {
    expect(resolveNoteHref("text/ch 1.xhtml", "#注1")).toBe("text/ch%201.xhtml#%E6%B3%A81");
    expect(fragmentId("text/ch%201.xhtml#%E6%B3%A81")).toBe("注1");
    expect(fragmentId("a.xhtml#100%")).toBe("100%");
  });

  it("is not a note when it leaves the book or names a whole chapter", () => {
    expect(resolveNoteHref("text/ch1.xhtml", "https://example.com/#n1")).toBeNull();
    expect(resolveNoteHref("text/ch1.xhtml", "mailto:a@example.com#x")).toBeNull();
    expect(resolveNoteHref("text/ch1.xhtml", "ch2.xhtml")).toBeNull();
    expect(resolveNoteHref("text/ch1.xhtml", "#")).toBeNull();
    expect(resolveNoteHref("text/ch1.xhtml", "//evil.example/x#n1")).toBeNull();
  });
});

function parse(body: string): Document {
  return new DOMParser().parseFromString(`<html><body>${body}</body></html>`, "text/html");
}

describe("noteElement", () => {
  it("takes the marked note, or the block around an anchor in it, but nothing as large as the body", () => {
    const doc = parse(`
      <aside epub:type="footnote" id="n1"><p>注の本文</p></aside>
      <section><p><a id="n2"></a>二つ目の注</p></section>
      <a id="loose"></a>`);
    expect(noteElement(doc.getElementById("n1")!)!.localName).toBe("aside");
    expect(noteElement(doc.getElementById("n2")!)!.localName).toBe("p");
    expect(noteElement(doc.getElementById("loose")!)).toBeNull();
  });
});

describe("noteParagraphs", () => {
  it("reads the note as paragraphs of text, without ruby readings or scripts", () => {
    const doc = parse(`<aside id="n">
      <p>一つ目の<ruby>段落<rt>だんらく</rt></ruby>。</p>
      <p>二つ目、<b>太字</b>も文字として<br/>改行の後</p>
      <script>alert(1)</script></aside>`);
    expect(noteParagraphs(doc.getElementById("n")!)).toEqual([
      "一つ目の段落。",
      "二つ目、太字も文字として",
      "改行の後",
    ]);
  });

  it("cuts a note longer than a popup can show", () => {
    const doc = parse(`<p id="n">${"長".repeat(MAX_NOTE_CHARS + 100)}</p>`);
    const [text] = noteParagraphs(doc.getElementById("n")!);
    expect(text).toHaveLength(MAX_NOTE_CHARS + 1);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("noteLinkAt", () => {
  /** 章を出した枠。`hit` はその点にある要素として答えるもの */
  function frame(body: string, hitSelector: string | null, left = 0) {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    const doc = iframe.contentDocument!;
    setBody(doc, body);
    iframe.getBoundingClientRect = () => new DOMRect(left, 0, 400, 600);
    const hit = hitSelector ? doc.querySelector(hitSelector) : null;
    doc.elementFromPoint = () => hit;
    for (const link of doc.querySelectorAll("a")) link.getBoundingClientRect = () => new DOMRect(10, 20, 8, 12);
    return iframe;
  }
  const chapter = () => "text/ch1.xhtml";

  it("finds a reference marked as one, and the note when it is in the same chapter", () => {
    const iframe = frame(
      `<p>本文<a epub:type="noteref" href="#n1"><sup>注</sup></a></p><aside epub:type="footnote" id="n1">注</aside>`,
      "sup",
      100
    );
    const link = noteLinkAt([iframe], 150, 30, chapter)!;
    expect(link.href).toBe("text/ch1.xhtml#n1");
    expect(link.target?.id).toBe("n1");
    // 番号の場所はウィンドウの座標
    expect(link.rect).toEqual(new DOMRect(110, 20, 8, 12));
  });

  it("finds a reference that looks like one, to a note in another chapter", () => {
    const iframe = frame(`<p>本文<a href="notes.xhtml#n3">※3</a></p>`, "a");
    expect(noteLinkAt([iframe], 5, 5, chapter)).toMatchObject({ href: "text/notes.xhtml#n3", target: null });
  });

  it("finds a plain link that points at a note in the same chapter", () => {
    const iframe = frame(`<p><a href="#n1">こちら</a></p><p epub:type="footnote" id="n1">注</p>`, "a");
    expect(noteLinkAt([iframe], 5, 5, chapter)?.href).toBe("text/ch1.xhtml#n1");
  });

  it("leaves other links, points outside the page, and chapters it cannot place", () => {
    const toc = frame(`<p><a href="ch2.xhtml#s1">第二章へ</a></p>`, "a");
    expect(noteLinkAt([toc], 5, 5, chapter)).toBeNull();
    const web = frame(`<p><a href="https://example.com/#1">1</a></p>`, "a");
    expect(noteLinkAt([web], 5, 5, chapter)).toBeNull();
    const text = frame(`<p>リンクの無い本文</p>`, "p");
    expect(noteLinkAt([text], 5, 5, chapter)).toBeNull();
    const note = frame(`<p><a epub:type="noteref" href="#n1">1</a></p>`, "a");
    expect(noteLinkAt([note], 500, 5, chapter)).toBeNull();
    expect(noteLinkAt([note], 5, 5, () => null)).toBeNull();
  });
});
