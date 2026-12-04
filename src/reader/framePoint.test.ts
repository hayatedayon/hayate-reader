// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { frameScale, pointInFrame } from "./framePoint";

const frame = (clientWidth: number, clientHeight: number): HTMLIFrameElement => {
  const iframe = document.createElement("iframe");
  Object.defineProperty(iframe, "clientWidth", { value: clientWidth });
  Object.defineProperty(iframe, "clientHeight", { value: clientHeight });
  return iframe;
};

describe("pointInFrame", () => {
  it("is the point relative to the frame when it is drawn at its own size", () => {
    const box = new DOMRect(100, 50, 500, 750);
    expect(frameScale(frame(500, 750), box)).toEqual({ x: 1, y: 1 });
    expect(pointInFrame(frame(500, 750), box, 150, 80)).toEqual({ x: 50, y: 30 });
  });

  it("divides by the scale the frame is drawn at when the page is zoomed", () => {
    const box = new DOMRect(-200, -300, 1500, 2250);
    expect(frameScale(frame(500, 750), box)).toEqual({ x: 3, y: 3 });
    expect(pointInFrame(frame(500, 750), box, 100, 150)).toEqual({ x: 100, y: 150 });
  });

  it("falls back to 1 when the frame cannot be measured", () => {
    expect(frameScale(frame(0, 0), new DOMRect(0, 0, 100, 100))).toEqual({ x: 1, y: 1 });
  });
});
