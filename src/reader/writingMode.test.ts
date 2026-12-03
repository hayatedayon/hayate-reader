import { describe, expect, it } from "vitest";
import type { EpubMetadata } from "../types/epub";
import { chooseWritingMode, detectWritingMode } from "./writingMode";

const metadata = (over: Partial<EpubMetadata> = {}): EpubMetadata => ({
  title: "",
  author: "",
  authors: [],
  language: "",
  publisher: "",
  description: "",
  direction: "",
  writing_mode: "",
  identifier: "",
  modified: "",
  layout: "Reflowable",
  spread: "Auto",
  flow: "Auto",
  viewport_width: null,
  viewport_height: null,
  cover_id: null,
  ...over,
});

describe("detectWritingMode", () => {
  it("defaults to horizontal left-to-right", () => {
    expect(detectWritingMode(metadata(), "")).toEqual({ writingMode: "horizontal", pageDirection: "ltr" });
  });

  it("takes the page direction from the package", () => {
    expect(detectWritingMode(metadata({ direction: "rtl" }), "")).toEqual({
      writingMode: "horizontal",
      pageDirection: "rtl",
    });
  });

  it("reads vertical and horizontal-rl from the package writing mode", () => {
    expect(detectWritingMode(metadata({ writing_mode: "vertical-rl" }), "")).toEqual({
      writingMode: "vertical",
      pageDirection: "rtl",
    });
    expect(detectWritingMode(metadata({ writing_mode: "horizontal-rl" }), "")).toEqual({
      writingMode: "horizontal",
      pageDirection: "rtl",
    });
  });

  it("finds vertical text in the chapter CSS, in every spelling", () => {
    for (const css of [
      "body { writing-mode: vertical-rl }",
      "body{writing-mode:vertical-rl}",
      "body { -epub-writing-mode: vertical-rl }",
      "body { -WEBKIT-WRITING-MODE: VERTICAL-RL }",
    ]) {
      expect(detectWritingMode(metadata(), css)).toEqual({ writingMode: "vertical", pageDirection: "rtl" });
    }
  });

  it("lets an explicitly horizontal chapter undo a vertical package claim", () => {
    expect(
      detectWritingMode(metadata({ writing_mode: "vertical-rl" }), "body { writing-mode: horizontal-tb }")
    ).toEqual({ writingMode: "horizontal", pageDirection: "ltr" });
  });

  it("keeps the package right-to-left for a horizontal script", () => {
    expect(
      detectWritingMode(metadata({ direction: "rtl" }), "body { writing-mode: horizontal-tb }")
    ).toEqual({ writingMode: "horizontal", pageDirection: "rtl" });
  });

  it("gives page-progression-direction in the CSS the last word", () => {
    expect(detectWritingMode(metadata(), "p { page-progression-direction: rtl }").pageDirection).toBe("rtl");
    expect(
      detectWritingMode(metadata({ direction: "rtl" }), "p { page-progression-direction: ltr }").pageDirection
    ).toBe("ltr");
  });
});

describe("chooseWritingMode", () => {
  const vertical = { writingMode: "vertical", pageDirection: "rtl" } as const;
  const arabic = { writingMode: "horizontal", pageDirection: "rtl" } as const;

  it("keeps the book's own layout without a choice, or with the one it asks for", () => {
    expect(chooseWritingMode(vertical, null)).toBe(vertical);
    expect(chooseWritingMode(vertical, "vertical")).toBe(vertical);
    // 横書きの右綴じの本は、綴じ方向を保つ
    expect(chooseWritingMode(arabic, "horizontal")).toBe(arabic);
  });

  it("takes the binding that goes with the mode the book is turned to", () => {
    expect(chooseWritingMode(vertical, "horizontal")).toEqual({ writingMode: "horizontal", pageDirection: "ltr" });
    expect(chooseWritingMode(arabic, "vertical")).toEqual({ writingMode: "vertical", pageDirection: "rtl" });
  });
});
