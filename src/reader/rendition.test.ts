import { describe, expect, it } from "vitest";
import type { SpineItem } from "../types/epub";
import {
  canShiftFixedSpread,
  ceilFloat32Scale,
  fitViewport,
  fitViewportToPixels,
  getFixedSpreadRange,
  parseViewportMeta,
  physicalPixelStep,
  spreadHalfWidth,
} from "./rendition";

// 引数 1 つにスパインの項目 1 つ。それぞれ渡した itemref の properties を持つ
const spineOf = (...properties: string[][]): SpineItem[] =>
  properties.map((props, i) => ({ id: `p${i}`, href: `p${i}.xhtml`, linear: true, properties: props }));

const allFixed = () => true;

describe("parseViewportMeta", () => {
  it("reads the size with name before content", () => {
    expect(parseViewportMeta('<meta name="viewport" content="width=1072, height=1448"/>')).toEqual({
      width: 1072,
      height: 1448,
    });
  });

  it("reads the size with content before name, in any case, separated by semicolons", () => {
    expect(parseViewportMeta("<META content='width=600;height=800' NAME='viewport'>")).toEqual({
      width: 600,
      height: 800,
    });
  });

  it("ignores incomplete sizes and documents without the meta tag", () => {
    expect(parseViewportMeta('<meta name="viewport" content="width=device-width, initial-scale=1"/>')).toBeNull();
    expect(parseViewportMeta('<meta name="viewport" content="width=0, height=800"/>')).toBeNull();
    expect(parseViewportMeta("<p>no meta</p>")).toBeNull();
  });
});

describe("getFixedSpreadRange", () => {
  it("shows the cover alone and pairs the following pages when no side is declared", () => {
    const spine = spineOf([], [], [], [], []);
    expect([0, 1, 2, 3, 4].map((i) => getFixedSpreadRange(spine, i, "ltr", allFixed))).toEqual([
      { start: 0, count: 1 },
      { start: 1, count: 2 },
      { start: 1, count: 2 },
      { start: 3, count: 2 },
      { start: 3, count: 2 },
    ]);
  });

  it.each(["ltr", "rtl"] as const)("pairs the cover and leaves the odd last page alone (%s)", (direction) => {
    const spine = spineOf([], [], [], [], []);
    const ranges = [0, 1, 2, 3, 4].map((index) => getFixedSpreadRange(spine, index, direction, allFixed, true));
    expect(ranges).toEqual([
      { start: 0, count: 2 },
      { start: 0, count: 2 },
      { start: 2, count: 2 },
      { start: 2, count: 2 },
      { start: 4, count: 1 },
    ]);
  });

  it("pairs the even last page when shifted", () => {
    const spine = spineOf([], [], [], []);
    expect(getFixedSpreadRange(spine, 3, "ltr", allFixed)).toEqual({ start: 3, count: 1 });
    expect(getFixedSpreadRange(spine, 3, "ltr", allFixed, true)).toEqual({ start: 2, count: 2 });
  });

  it("does not cross a reflowable item when shifted", () => {
    const spine = spineOf([], [], [], []);
    const fixed = (index: number) => index !== 1;
    expect(getFixedSpreadRange(spine, 0, "rtl", fixed, true)).toEqual({ start: 0, count: 1 });
    expect(getFixedSpreadRange(spine, 1, "rtl", fixed, true)).toEqual({ start: 1, count: 1 });
    expect(getFixedSpreadRange(spine, 2, "rtl", fixed, true)).toEqual({ start: 2, count: 2 });
  });

  it("pairs a right page with the following left page in a right-to-left book", () => {
    const spine = spineOf([], ["page-spread-right"], ["rendition:page-spread-left"]);
    expect(getFixedSpreadRange(spine, 1, "rtl", allFixed)).toEqual({ start: 1, count: 2 });
    expect(getFixedSpreadRange(spine, 2, "rtl", allFixed, true)).toEqual({ start: 1, count: 2 });
    expect(getFixedSpreadRange(spine, 2, "rtl", allFixed)).toEqual({ start: 1, count: 2 });
  });

  it("keeps pages alone when their declared sides do not face each other", () => {
    const spine = spineOf(["page-spread-right"], ["page-spread-left"]);
    expect(getFixedSpreadRange(spine, 0, "ltr", allFixed)).toEqual({ start: 0, count: 1 });
    expect(getFixedSpreadRange(spine, 1, "ltr", allFixed)).toEqual({ start: 1, count: 1 });
  });

  it("flips declared page-spread sides when the user reverses page direction", () => {
    const spine = spineOf([], ["page-spread-right"], ["rendition:page-spread-left"]);
    expect(getFixedSpreadRange(spine, 1, "ltr", allFixed, false, true)).toEqual({ start: 1, count: 2 });
    expect(getFixedSpreadRange(spine, 2, "ltr", allFixed, false, true)).toEqual({ start: 1, count: 2 });
  });

  it("never pairs a centered page or a reflowable neighbour", () => {
    const spine = spineOf(["page-spread-center"], [], []);
    expect(getFixedSpreadRange(spine, 0, "ltr", allFixed)).toEqual({ start: 0, count: 1 });
    expect(getFixedSpreadRange(spine, 1, "ltr", (i) => i !== 2)).toEqual({ start: 1, count: 1 });
  });
});

describe("canShiftFixedSpread", () => {
  it.each(["page-spread-left", "rendition:page-spread-right", "rendition:page-spread-center"])(
    "keeps the book's spread alignment when it specifies %s",
    (side) => {
      expect(canShiftFixedSpread(spineOf([], [], [side]), "PrePaginated")).toBe(false);
    }
  );

  it("needs two consecutive fixed pages and follows item layout overrides", () => {
    expect(canShiftFixedSpread(spineOf([], []), "PrePaginated")).toBe(true);
    expect(canShiftFixedSpread(spineOf([]), "PrePaginated")).toBe(false);
    expect(canShiftFixedSpread(spineOf([], []), "Reflowable")).toBe(false);
    const fixed = ["rendition:layout-pre-paginated"];
    expect(canShiftFixedSpread(spineOf(fixed, fixed), "Reflowable")).toBe(true);
    expect(canShiftFixedSpread(spineOf(fixed, [], fixed), "Reflowable")).toBe(false);
  });
});

describe("fitViewport", () => {
  it("scales to the tighter dimension, keeping the aspect ratio", () => {
    expect(fitViewport({ width: 1000, height: 500 }, 500, 500)).toEqual({ width: 500, height: 250, scale: 0.5 });
    expect(fitViewport({ width: 600, height: 800 }, 1200, 400)).toEqual({ width: 300, height: 400, scale: 0.5 });
  });
});

describe("fitViewportToPixels", () => {
  const page = { width: 1178, height: 1667 };

  it("makes the page an integer number of pixels, so the scaled body covers it exactly", () => {
    // 1440 の窓の見開きの半分 (720) と、高さ 847 (ツールバーの下) に収める。小数のままだと 598.53px になり、
    // 最後の 1 列が部分的にしか塗られなかった
    const fit = fitViewportToPixels(page, 720, 847);
    expect(Number.isInteger(fit.width)).toBe(true);
    expect(Number.isInteger(fit.height)).toBe(true);
    expect(page.width * fit.scale).toBeCloseTo(fit.width, 9);
  });

  it("never exceeds the box and never leaves the body shorter than the page", () => {
    for (const [w, h] of [[720, 847], [719.5, 600], [333, 2000], [1000, 300], [361, 361]]) {
      const fit = fitViewportToPixels(page, w, h);
      expect(fit.width).toBeLessThanOrEqual(Math.max(1, Math.floor(w)));
      expect(fit.height).toBeLessThanOrEqual(h);
      // body は縮小しても pane の高さ以上
      expect(page.height * fit.scale).toBeGreaterThanOrEqual(fit.height);
      expect(fit.height).toBeGreaterThan(fit.width * 1.4 - 2); // 縦横比がほぼ保たれる
    }
  });

  it("keeps the same aspect ratio as fitViewport within a few pixels", () => {
    const exact = fitViewport(page, 719, 600);
    const fit = fitViewportToPixels(page, 719, 600);
    expect(Math.abs(exact.width - fit.width)).toBeLessThan(3);
    expect(Math.abs(exact.height - fit.height)).toBeLessThan(3);
  });

  it("makes the leftover when centering an integer, by matching parity with the container", () => {
    for (const cw of [1439, 1440, 1441, 997]) {
      for (const ch of [847, 848]) {
        const fit = fitViewportToPixels(page, cw, ch, { width: cw, height: ch });
        expect((cw - fit.width) % 2).toBe(0);
        expect((ch - fit.height) % 2).toBe(0);
      }
    }
  });

  it("does not match parity when no centering is asked for (pages flush against the middle)", () => {
    const fit = fitViewportToPixels(page, 719, 847);
    expect(fit.width).toBe(Math.floor(fit.scale * page.width));
    // 高さの偶奇だけを求めたときは、幅は 8px の範囲で小さくなるだけ
    const tall = fitViewportToPixels(page, 719, 847, { height: 847 });
    expect(fit.width - tall.width).toBeLessThanOrEqual(8);
    expect((847 - tall.height) % 2).toBe(0);
  });

  it("treats an infinite height as fit-to-width", () => {
    const fit = fitViewportToPixels(page, 600, Infinity, { width: 600, height: Infinity });
    expect(fit.width).toBe(600);
    expect(fit.height).toBe(Math.floor((1667 * 600) / 1178));
  });

  it("works for tiny boxes", () => {
    const fit = fitViewportToPixels(page, 0.4, 0.4);
    expect(fit.width).toBe(1);
    expect(fit.height).toBe(1);
  });

  it("aligns spread pane widths to whole physical pixels for fractional DPR", () => {
    for (const dpr of [1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
      const step = physicalPixelStep(dpr);
      expect(Math.abs(step * dpr - Math.round(step * dpr))).toBeLessThan(1e-4);
      for (const cw of [911, 1093, 1279, 1463, 1707, 1920, 2194]) {
        const leftWidth = spreadHalfWidth(cw, dpr);
        expect(Math.abs(leftWidth * dpr - Math.round(leftWidth * dpr))).toBeLessThan(1e-4);
        const pageMaxWidth = Math.min(leftWidth, cw - leftWidth);
        for (const ch of [680, 767, 847, 960, 1080]) {
          const fit = fitViewportToPixels(page, pageMaxWidth, ch, { height: ch }, dpr);
          expect(fit.width % step).toBe(0);
          expect(Math.abs(fit.width * dpr - Math.round(fit.width * dpr))).toBeLessThan(1e-4);
          expect((ch - fit.height) % 2).toBe(0);
          expect(page.height * fit.scale).toBeGreaterThanOrEqual(fit.height);
        }
      }
    }
  });
  it("aligns spread seam to whole physical pixels for fractional DPRs including 110%", () => {
    // 110% (DPR 1.1)・幅 1002 CSS px でも継ぎ目が物理ピクセル境界 (551 物理 px) にそろう
    const seam110 = spreadHalfWidth(1002, 1.1);
    expect(seam110 * 1.1).toBeCloseTo(551, 9);
    expect(Math.abs(seam110 * 1.1 - Math.round(seam110 * 1.1))).toBeLessThan(1e-6);

    for (const dpr of [1.1, 1.15, 1.37]) {
      for (const cw of [911, 1002, 1279, 1707, 1920]) {
        const seam = spreadHalfWidth(cw, dpr);
        expect(Math.abs(seam * dpr - Math.round(seam * dpr))).toBeLessThan(1e-6);
        const pageMaxWidth = Math.min(seam, cw - seam);
        const fit = fitViewportToPixels(page, pageMaxWidth, 847, { height: 847 }, dpr);
        expect(Number.isInteger(fit.width)).toBe(true);
        expect(Number.isInteger(fit.height)).toBe(true);
        expect(fit.width).toBeLessThanOrEqual(pageMaxWidth);
      }
    }
  });
});

describe("ceilFloat32Scale", () => {
  it("never underflows the target width after 32-bit float rounding", () => {
    for (const vpWidth of [1122, 1177, 1178, 1280, 1600]) {
      for (let width = 300; width <= 960; width += 7) {
        const scale = ceilFloat32Scale(width, vpWidth);
        expect(Math.fround(scale) * vpWidth).toBeGreaterThanOrEqual(width);
        expect(Math.fround(scale) * vpWidth - width).toBeLessThan(0.001);
      }
    }
  });
});
