import { describe, expect, it } from "vitest";
import {
  clampPan,
  fitScale,
  fittedState,
  isViewableImageSource,
  isZoomableSize,
  scaleLimits,
  toggleZoom,
  zoomTo,
} from "./imageZoom";

const viewport = { width: 1000, height: 800 };
const large = { width: 2000, height: 3000 };
const small = { width: 200, height: 100 };

describe("isZoomableSize", () => {
  it("leaves out character-sized gaiji images", () => {
    expect(isZoomableSize(24, 24)).toBe(false);
  });

  it("offers illustrations", () => {
    expect(isZoomableSize(300, 40)).toBe(true);
  });
});

describe("isViewableImageSource", () => {
  it("accepts the data and blob URLs the reader creates", () => {
    expect(isViewableImageSource("data:image/png;base64,AAAA")).toBe(true);
    expect(isViewableImageSource("blob:http://localhost/1234")).toBe(true);
  });

  it("accepts the pictures the backend serves from the book", () => {
    expect(isViewableImageSource("book-resource://localhost/0123abcd/OEBPS/p1.jpg")).toBe(true);
    expect(isViewableImageSource("http://book-resource.localhost/0123abcd/OEBPS/p1.jpg")).toBe(true);
  });

  it("refuses references to anything outside the book", () => {
    expect(isViewableImageSource("https://example.com/tracker.png")).toBe(false);
    expect(isViewableImageSource("data:text/html,<script>")).toBe(false);
    expect(isViewableImageSource("images/p1.jpg")).toBe(false);
    expect(isViewableImageSource("http://book-resource.localhost.example.com/p1.jpg")).toBe(false);
  });
});

describe("fitScale", () => {
  it("shrinks a large picture to fit its longer side", () => {
    expect(fitScale(large, viewport)).toBeCloseTo((800 * 0.95) / 3000);
  });

  it("enlarges a small picture to fill the window", () => {
    expect(fitScale(small, viewport)).toBeCloseTo((1000 * 0.95) / 200);
  });

  it("does not divide by a picture with no size", () => {
    expect(fitScale({ width: 0, height: 0 }, viewport)).toBe(1);
  });
});

describe("clampPan", () => {
  it("centres a picture narrower than the window", () => {
    const state = clampPan({ scale: 0.1, x: 300, y: -200 }, large, viewport);
    expect(state).toEqual({ scale: 0.1, x: 0, y: 0 });
  });

  it("stops an enlarged picture where its edge meets the window", () => {
    // 2000 x 3000 で描く: 横は両側に 500 px、縦は 1100 のゆとり
    const state = clampPan({ scale: 1, x: 900, y: -2000 }, large, viewport);
    expect(state).toEqual({ scale: 1, x: 500, y: -1100 });
  });
});

describe("zoomTo", () => {
  it("keeps the point under the pointer in place", () => {
    const start = { scale: 1, x: 0, y: 0 };
    const focus = { x: 200, y: 100 };
    const next = zoomTo(start, 2, focus, large, viewport);
    // 焦点の下の画像の点。前と後
    expect((focus.x - start.x) / start.scale).toBeCloseTo((focus.x - next.x) / next.scale);
    expect((focus.y - start.y) / start.scale).toBeCloseTo((focus.y - next.y) / next.scale);
  });

  it("never goes below the fitted size or past the limit", () => {
    const { min, max } = scaleLimits(large, viewport);
    const start = fittedState(large, viewport);
    expect(zoomTo(start, 0.001, { x: 0, y: 0 }, large, viewport).scale).toBe(min);
    expect(zoomTo(start, 1000, { x: 0, y: 0 }, large, viewport).scale).toBe(max);
  });
});

describe("toggleZoom", () => {
  it("goes to the picture's own pixels from fitted, and back", () => {
    const fitted = fittedState(large, viewport);
    const zoomed = toggleZoom(fitted, { x: 0, y: 0 }, large, viewport);
    expect(zoomed.scale).toBe(1);
    expect(toggleZoom(zoomed, { x: 0, y: 0 }, large, viewport)).toEqual(fitted);
  });

  it("doubles a small picture that is already shown past its own size", () => {
    const fitted = fittedState(small, viewport);
    expect(toggleZoom(fitted, { x: 0, y: 0 }, small, viewport).scale).toBeCloseTo(fitted.scale * 2);
  });
});
