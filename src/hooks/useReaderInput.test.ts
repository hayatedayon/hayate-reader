import { describe, expect, it } from "vitest";
import { keyAction, swipeDirection } from "./useReaderInput";

describe("keyAction", () => {
  it("reads on and back with the keys a browser pages with", () => {
    expect(keyAction(" ", false, "ltr")).toBe("next");
    expect(keyAction(" ", true, "ltr")).toBe("prev");
    expect(keyAction("PageDown", false, "rtl")).toBe("next");
    expect(keyAction("PageUp", false, "rtl")).toBe("prev");
    expect(keyAction("Home", false, "ltr")).toBe("first");
    expect(keyAction("End", false, "ltr")).toBe("last");
  });

  it("turns left and right the way the book is bound", () => {
    expect(keyAction("ArrowLeft", false, "ltr")).toBe("prev");
    expect(keyAction("ArrowLeft", false, "rtl")).toBe("next");
    expect(keyAction("l", false, "rtl")).toBe("prev");
    expect(keyAction("j", false, "rtl")).toBe("next");
  });

  it("knows G however shift reaches it, and leaves a lone g to the hook", () => {
    expect(keyAction("G", true, "ltr")).toBe("last");
    expect(keyAction("g", true, "ltr")).toBe("last");
    expect(keyAction("g", false, "ltr")).toBeNull();
  });

  it("opens the search with a slash", () => {
    expect(keyAction("/", false, "ltr")).toBe("search");
  });

  it("writes a note with m and lists the keys with ?", () => {
    expect(keyAction("m", false, "rtl")).toBe("note");
    // ほとんどの配列で Shift+/
    expect(keyAction("?", true, "ltr")).toBe("help");
  });

  it("switches comic pages between fitting the window and the width with w", () => {
    expect(keyAction("w", false, "rtl")).toBe("fixedView");
    expect(keyAction("w", false, "ltr")).toBe("fixedView");
  });

  it("turns the text between vertical and horizontal with v", () => {
    expect(keyAction("v", false, "rtl")).toBe("writingMode");
    expect(keyAction("v", false, "ltr")).toBe("writingMode");
  });

  it("shifts fixed-layout spreads with s in either direction", () => {
    expect(keyAction("s", false, "rtl")).toBe("fixedSpreadShift");
    expect(keyAction("s", false, "ltr")).toBe("fixedSpreadShift");
  });

  it("toggles spread mode with p and steps through search matches with n/N and F3", () => {
    expect(keyAction("p", false, "rtl")).toBe("spreadMode");
    expect(keyAction("p", false, "ltr")).toBe("spreadMode");
    expect(keyAction("n", false, "ltr")).toBe("nextSearchHit");
    expect(keyAction("n", true, "ltr")).toBe("prevSearchHit");
    expect(keyAction("N", true, "ltr")).toBe("prevSearchHit");
    expect(keyAction("F3", false, "ltr")).toBe("nextSearchHit");
    expect(keyAction("F3", true, "ltr")).toBe("prevSearchHit");
  });

  it("ignores other keys", () => {
    expect(keyAction("x", false, "ltr")).toBeNull();
    expect(keyAction("Enter", false, "ltr")).toBeNull();
  });
});

describe("swipeDirection", () => {
  it("reads a quick sideways stroke as a swipe", () => {
    expect(swipeDirection(-120, 10, 200)).toBe("left");
    expect(swipeDirection(90, -20, 300)).toBe("right");
  });

  it("leaves taps, slow drags and mostly vertical strokes alone", () => {
    expect(swipeDirection(5, 3, 100)).toBeNull();
    expect(swipeDirection(-200, 0, 1500)).toBeNull();
    expect(swipeDirection(60, 80, 200)).toBeNull();
  });
});
