// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { displayAddress, MAX_ADDRESS_CHARS, pageLinkAt, resolveLink } from "./links";
import { spineIndexOfHref } from "./hrefs";
import { setBody } from "../testing/dom";

describe("resolveLink", () => {
  const from = "OEBPS/text/ch1.xhtml";
  const book = (href: string) => ({ kind: "book", href });

  it("resolves a fragment alone against the chapter the link is in", () => {
    expect(resolveLink(from, "#sec2")).toEqual(book("OEBPS/text/ch1.xhtml#sec2"));
  });

  it("resolves other chapters from the chapter's own file, not from the table of contents", () => {
    expect(resolveLink(from, "ch2.xhtml")).toEqual(book("OEBPS/text/ch2.xhtml"));
    expect(resolveLink(from, "ch2.xhtml#a")).toEqual(book("OEBPS/text/ch2.xhtml#a"));
    expect(resolveLink(from, "./ch2.xhtml")).toEqual(book("OEBPS/text/ch2.xhtml"));
    expect(resolveLink(from, "../notes/n.xhtml#n3")).toEqual(book("OEBPS/notes/n.xhtml#n3"));
    expect(resolveLink(from, "../../../x.xhtml")).toEqual(book("x.xhtml"));
    expect(resolveLink(from, "/OEBPS/text/ch3.xhtml")).toEqual(book("OEBPS/text/ch3.xhtml"));
    expect(resolveLink("ch1.xhtml", "ch2.xhtml")).toEqual(book("ch2.xhtml"));
  });

  it("drops an empty fragment and the query, and keeps percent-encoding for the spine match", () => {
    expect(resolveLink(from, "ch2.xhtml#")).toEqual(book("OEBPS/text/ch2.xhtml"));
    expect(resolveLink(from, "ch2.xhtml?x=1#a")).toEqual(book("OEBPS/text/ch2.xhtml#a"));
    const spine = [{ href: "OEBPS/text/第 二章.xhtml" }, { href: "OEBPS/text/ch1.xhtml" }] as never;
    for (const raw of ["第 二章.xhtml#a", "%E7%AC%AC%20%E4%BA%8C%E7%AB%A0.xhtml", "第%20二章.xhtml"]) {
      const link = resolveLink(from, raw);
      expect(link?.kind, raw).toBe("book");
      expect(spineIndexOfHref(spine, (link as { href: string }).href), raw).toBe(0);
    }
  });

  it("finds a file the spine does not have as a book link; the match decides", () => {
    const link = resolveLink(from, "missing.xhtml") as { href: string };
    expect(spineIndexOfHref([{ href: "OEBPS/text/ch1.xhtml" }] as never, link.href)).toBe(-1);
  });

  it("returns null for an empty href", () => {
    expect(resolveLink(from, "")).toBeNull();
    expect(resolveLink(from, "  \n ")).toBeNull();
  });

  it("treats every scheme as outside the book, whatever the case or the characters hidden in it", () => {
    const outside = [
      "http://example.com/a",
      "HTTPS://example.com",
      "mailto:a@example.com",
      "tel:+81312345678",
      "ftp://example.com/f",
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "  javascript:alert(1)",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "\u0001javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "blob:https://book.invalid/ab",
      "file:///etc/passwd",
      "tauri://localhost/index.html",
      "book-resource://localhost/t/x.png",
      "http://book.invalid/OEBPS/text/ch2.xhtml",
      "https://book.invalid/OEBPS/text/ch2.xhtml#a",
      "//example.com/x",
      "\\\\example.com\\x",
      "C:\\Windows\\x",
    ];
    for (const raw of outside) expect(resolveLink(from, raw)?.kind, JSON.stringify(raw)).toBe("outside");
  });

  it("does not let a link outside the book turn into a path in the book", () => {
    expect(resolveLink(from, "http://example.com/ch2.xhtml")).toMatchObject({ kind: "outside" });
    expect(resolveLink(from, "http://example.com/ch2.xhtml")).not.toHaveProperty("href");
  });

  it("returns the address as text it can show", () => {
    expect(resolveLink(from, "https://example.com/a?b=1")).toEqual({ kind: "outside", address: "https://example.com/a?b=1" });
  });
});

describe("displayAddress", () => {
  it("removes control characters, bidi overrides and zero-width characters", () => {
    expect(displayAddress("https://a.example/\u0000x\u0007y")).toBe("https://a.example/ x y");
    expect(displayAddress("https://\u202Eevil.example/\u200Bgp.exe")).toBe("https://evil.example/gp.exe");
    expect(displayAddress("a\u2028b\u2029c")).toBe("a b c");
    expect(displayAddress("  a\n\tb  ")).toBe("a b");
  });

  it("cuts a long address", () => {
    const long = `https://example.com/${"a".repeat(1000)}`;
    const shown = displayAddress(long);
    expect([...shown]).toHaveLength(MAX_ADDRESS_CHARS + 1);
    expect(shown.endsWith("…")).toBe(true);
    expect(displayAddress("日".repeat(300))).toBe(`${"日".repeat(MAX_ADDRESS_CHARS)}…`);
  });

  it("leaves markup as it is, for the screen to show as text", () => {
    expect(displayAddress('x"><img src=x onerror=alert(1)>')).toBe('x"><img src=x onerror=alert(1)>');
  });
});

describe("pageLinkAt", () => {
  function frame(body: string, hitSelector: string | null, left = 0) {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    const doc = iframe.contentDocument!;
    setBody(doc, body);
    iframe.getBoundingClientRect = () => new DOMRect(left, 0, 400, 600);
    const hit = hitSelector ? doc.querySelector(hitSelector) : null;
    doc.elementFromPoint = () => hit;
    return iframe;
  }
  const chapter = () => "text/ch1.xhtml";

  it("finds the link under the point, also when the point is on something inside it", () => {
    const iframe = frame(`<p><a href="ch2.xhtml#s1"><em>第二章</em></a></p>`, "em", 100);
    expect(pageLinkAt([iframe], 150, 30, chapter)).toEqual({ kind: "book", href: "text/ch2.xhtml#s1" });
  });

  it("is not moved by target or download, which it does not read", () => {
    const iframe = frame(`<p><a href="ch2.xhtml" target="_blank" download="x.zip" rel="noopener">二</a></p>`, "a");
    expect(pageLinkAt([iframe], 5, 5, chapter)).toEqual({ kind: "book", href: "text/ch2.xhtml" });
    const web = frame(`<p><a href="https://example.com/" target="_self">e</a></p>`, "a");
    expect(pageLinkAt([web], 5, 5, chapter)).toEqual({ kind: "outside", address: "https://example.com/" });
  });

  it("finds a link outside the book, a dangerous scheme and a broken one, all as outside", () => {
    for (const href of ["javascript:alert(1)", "data:text/html,x", "mailto:a@example.com"]) {
      const iframe = frame(`<p><a href="${href}">x</a></p>`, "a");
      expect(pageLinkAt([iframe], 5, 5, chapter)?.kind, href).toBe("outside");
    }
  });

  it("finds nothing off a link, outside the frame, or in a chapter it cannot place", () => {
    const text = frame(`<p>リンクの無い本文</p><a>名前だけ</a>`, "p");
    expect(pageLinkAt([text], 5, 5, chapter)).toBeNull();
    const anchor = frame(`<a name="x">名前だけ</a>`, "a");
    expect(pageLinkAt([anchor], 5, 5, chapter)).toBeNull();
    const link = frame(`<a href="#a">a</a>`, "a");
    expect(pageLinkAt([link], 500, 5, chapter)).toBeNull();
    expect(pageLinkAt([link], 5, 5, () => null)).toBeNull();
    const empty = frame(`<a href="">a</a>`, "a");
    expect(pageLinkAt([empty], 5, 5, chapter)).toBeNull();
  });
});
