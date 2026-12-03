import { describe, expect, it } from "vitest";
import type { SpineItem } from "../types/epub";
import { spineIndexOfHref } from "./hrefs";

const spine = (...hrefs: string[]) => hrefs.map((href, i) => ({ id: `s${i}`, href }) as SpineItem);

describe("spineIndexOfHref", () => {
  it("finds the same path, with or without a fragment", () => {
    const items = spine("text/ch1.xhtml", "text/ch2.xhtml");
    expect(spineIndexOfHref(items, "text/ch2.xhtml")).toBe(1);
    expect(spineIndexOfHref(items, "text/ch2.xhtml#s3")).toBe(1);
  });

  it("matches a link written from another directory", () => {
    const items = spine("text/ch1.xhtml", "text/ch2.xhtml");
    expect(spineIndexOfHref(items, "../text/ch2.xhtml")).toBe(1);
    expect(spineIndexOfHref(items, "ch2.xhtml")).toBe(1);
    expect(spineIndexOfHref(spine("ch1.xhtml"), "OEBPS/ch1.xhtml")).toBe(0);
  });

  it("does not take a file whose name merely ends the same way", () => {
    const items = spine("subchap1.xhtml", "chap1.xhtml");
    expect(spineIndexOfHref(items, "chap1.xhtml")).toBe(1);
    expect(spineIndexOfHref(spine("subchap1.xhtml"), "chap1.xhtml")).toBe(-1);
  });

  it("prefers the item that shares more of the path", () => {
    const items = spine("a/ch1.xhtml", "b/ch1.xhtml");
    expect(spineIndexOfHref(items, "../b/ch1.xhtml")).toBe(1);
  });

  it("compares percent-encoded and plain names alike", () => {
    expect(spineIndexOfHref(spine("text/第1章.xhtml"), "text/%E7%AC%AC1%E7%AB%A0.xhtml")).toBe(0);
    expect(spineIndexOfHref(spine("text/50%.xhtml"), "text/50%.xhtml")).toBe(0);
  });

  it("finds nothing for a bare fragment or an empty link", () => {
    const items = spine("ch1.xhtml");
    expect(spineIndexOfHref(items, "#s1")).toBe(-1);
    expect(spineIndexOfHref(items, "")).toBe(-1);
  });
});
