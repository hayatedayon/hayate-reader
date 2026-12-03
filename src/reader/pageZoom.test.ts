import { describe, expect, test } from "vitest";
import {
  HOME,
  MAX_PAGE_ZOOM,
  cameraAt,
  canPan,
  clampCamera,
  panBy,
  panIntent,
  pannable,
  stepCamera,
  wheelFactor,
  zoomAt,
  zoomBy,
  zoomKey,
  type Block,
  type Camera,
} from "./pageZoom";

// 窓 1000x800 の中央に、窓に収めた 500x750 のページ
const VIEWPORT = { width: 1000, height: 800 };
const FIT: Block = { left: 250, top: 25, width: 500, height: 750 };
// 幅に合わせた 1000x1500 のページ。窓より縦に長く、中心は窓の中心
const WIDTH: Block = { left: 0, top: -350, width: 1000, height: 1500 };

describe("clampCamera", () => {
  test("keeps a page that fits where it was laid out", () => {
    expect(clampCamera({ scale: 1, x: 40, y: -30 }, FIT, VIEWPORT)).toEqual(HOME);
  });

  test("limits the zoom to the original size and eight times it", () => {
    expect(clampCamera({ scale: 0.3, x: 0, y: 0 }, FIT, VIEWPORT).scale).toBe(1);
    expect(clampCamera({ scale: 99, x: 0, y: 0 }, FIT, VIEWPORT).scale).toBe(MAX_PAGE_ZOOM);
  });

  test("cannot be dragged so far that the page leaves the window", () => {
    // 2 倍: ページは 1000x1500。窓 1000x800 の端を越えて動かせない
    const far = clampCamera({ scale: 2, x: 5000, y: 5000 }, FIT, VIEWPORT);
    expect(far.x).toBe(0);
    expect(far.y).toBe(350);
    const wide = clampCamera({ scale: 4, x: 5000, y: -5000 }, FIT, VIEWPORT);
    expect(wide.x).toBe(500);
    expect(wide.y).toBe(-1100);
  });
});

describe("pannable", () => {
  test("a page fitted to the window cannot be moved, a zoomed or width-fitted one can", () => {
    expect(canPan(HOME, FIT, VIEWPORT)).toBe(false);
    expect(pannable({ scale: 2, x: 0, y: 0 }, FIT, VIEWPORT)).toEqual({ x: false, y: true });
    expect(pannable({ scale: 3, x: 0, y: 0 }, FIT, VIEWPORT)).toEqual({ x: true, y: true });
    expect(pannable(HOME, WIDTH, VIEWPORT)).toEqual({ x: false, y: true });
  });
});

describe("cameraAt", () => {
  test("starts a right-to-left page at its top right and ends it at its bottom left", () => {
    const start = cameraAt(3, "start", FIT, VIEWPORT, "rtl");
    expect(start).toEqual({ scale: 3, x: -250, y: 725 });
    const end = cameraAt(3, "end", FIT, VIEWPORT, "rtl");
    expect(end).toEqual({ scale: 3, x: 250, y: -725 });
  });

  test("starts a left-to-right page at its top left and ends it at its bottom right", () => {
    expect(cameraAt(3, "start", FIT, VIEWPORT, "ltr")).toEqual({ scale: 3, x: 250, y: 725 });
    expect(cameraAt(3, "end", FIT, VIEWPORT, "ltr")).toEqual({ scale: 3, x: -250, y: -725 });
  });

  test("a page fitted to the width starts at its top and ends at its bottom", () => {
    expect(cameraAt(1, "start", WIDTH, VIEWPORT, "rtl")).toEqual({ scale: 1, x: 0, y: 350 });
    expect(cameraAt(1, "end", WIDTH, VIEWPORT, "rtl")).toEqual({ scale: 1, x: 0, y: -350 });
  });

  test("does not move a page that fits", () => {
    expect(cameraAt(1, "start", FIT, VIEWPORT, "rtl")).toEqual(HOME);
  });
});

describe("zoomAt", () => {
  test("keeps the point under the pointer where it is", () => {
    // 縦だけがはみ出す 2 倍。ページの (400, 300) の上で拡大しても、その点は同じ画面の位置にある
    const next = zoomAt(HOME, 2, { x: 400, y: 300 }, FIT, VIEWPORT);
    // 点の画面の位置 = 中心 + ずれ + 倍率 * (点 - 中心)
    const centre = { x: 500, y: 400 };
    expect(centre.y + next.y + 2 * (300 - centre.y)).toBeCloseTo(300);
    // 横は窓に収まるので動かない
    expect(next.x).toBe(0);
  });

  test("never lets the page leave a gap at the edge of the window", () => {
    const next = zoomAt(HOME, 3, { x: 250, y: 25 }, FIT, VIEWPORT);
    // 3 倍は 1500x2250。左の角を指しても、ページは窓の左の端より内側にはならない
    expect(next.x).toBe(250);
    expect(next.y).toBe(725);
  });

  test("zooming out back to the original size puts the page back", () => {
    const zoomed = zoomAt(HOME, 4, { x: 300, y: 100 }, FIT, VIEWPORT);
    expect(zoomAt(zoomed, 1, { x: 300, y: 100 }, FIT, VIEWPORT)).toEqual(HOME);
  });

  test("zoomBy goes towards the middle of the window", () => {
    const next = zoomBy(HOME, 2, FIT, VIEWPORT);
    expect(next).toEqual({ scale: 2, x: 0, y: 0 });
  });
});

describe("stepCamera", () => {
  const zoomedStart = (direction: "rtl" | "ltr"): Camera => cameraAt(3, "start", FIT, VIEWPORT, direction);

  test("an arrow moves the view that way, and says nothing is left at the edge", () => {
    const start = zoomedStart("rtl");
    // 右上にいる。右・上へは動けない
    expect(stepCamera(start, "right", FIT, VIEWPORT, "rtl")).toBeNull();
    expect(stepCamera(start, "up", FIT, VIEWPORT, "rtl")).toBeNull();
    const left = stepCamera(start, "left", FIT, VIEWPORT, "rtl");
    // 窓の 0.8 倍 (800) は残りの幅 (500) より大きいので、端で止まる
    expect(left).toEqual({ scale: 3, x: 250, y: 725 });
    const down = stepCamera(start, "down", FIT, VIEWPORT, "rtl");
    expect(down).toEqual({ scale: 3, x: -250, y: 725 - 640 });
  });

  test("a page that is only too tall moves up and down, and turns on left and right", () => {
    const top = cameraAt(1, "start", WIDTH, VIEWPORT, "rtl");
    expect(stepCamera(top, "left", WIDTH, VIEWPORT, "rtl")).toBeNull();
    expect(stepCamera(top, "right", WIDTH, VIEWPORT, "rtl")).toBeNull();
    expect(stepCamera(top, "down", WIDTH, VIEWPORT, "rtl")?.y).toBe(350 - 640);
    expect(stepCamera(top, "up", WIDTH, VIEWPORT, "rtl")).toBeNull();
  });

  test("reading order goes along the line, then down to the next line, then asks to turn", () => {
    let camera: Camera | null = zoomedStart("rtl");
    const seen: [number, number][] = [];
    for (let i = 0; i < 50 && camera; i++) {
      seen.push([camera.x, camera.y]);
      camera = stepCamera(camera, "forward", FIT, VIEWPORT, "rtl");
    }
    expect(camera).toBeNull();
    // 最初の行は右から左へ。次の行は右の端から
    expect(seen[0]).toEqual([-250, 725]);
    expect(seen[1][0]).toBeGreaterThan(seen[0][0]);
    expect(seen[1][1]).toBe(725);
    const nextLine = seen.findIndex(([, y]) => y < 725);
    expect(seen[nextLine][0]).toBe(-250);
    // 最後は左下の角
    expect(seen[seen.length - 1]).toEqual([250, -725]);
  });

  test("backward walks the same way in reverse", () => {
    let camera: Camera | null = cameraAt(3, "end", FIT, VIEWPORT, "rtl");
    let steps = 0;
    for (; steps < 50 && camera; steps++) camera = stepCamera(camera, "backward", FIT, VIEWPORT, "rtl");
    expect(camera).toBeNull();
    let forward: Camera | null = zoomedStart("rtl");
    let forwardSteps = 0;
    for (; forwardSteps < 50 && forward; forwardSteps++) forward = stepCamera(forward, "forward", FIT, VIEWPORT, "rtl");
    expect(steps).toBe(forwardSteps);
  });

  test("a left-to-right page reads along its lines from the left", () => {
    const start = zoomedStart("ltr");
    const next = stepCamera(start, "forward", FIT, VIEWPORT, "ltr");
    expect(next?.x).toBeLessThan(start.x);
  });

  test("a page that fits has nothing to step through", () => {
    expect(stepCamera(HOME, "forward", FIT, VIEWPORT, "rtl")).toBeNull();
    expect(stepCamera(HOME, "down", FIT, VIEWPORT, "rtl")).toBeNull();
  });
});

describe("panBy", () => {
  test("moves and stays inside the page", () => {
    const camera = cameraAt(3, "start", FIT, VIEWPORT, "ltr");
    expect(panBy(camera, -100, 0, FIT, VIEWPORT).x).toBe(150);
    expect(panBy(camera, 9999, 9999, FIT, VIEWPORT)).toEqual(camera);
  });
});

describe("keys", () => {
  test("+ = - 0 are the zoom keys", () => {
    expect(zoomKey("+")).toBe("in");
    expect(zoomKey("=")).toBe("in");
    expect(zoomKey("-")).toBe("out");
    expect(zoomKey("0")).toBe("reset");
    expect(zoomKey("a")).toBeNull();
  });

  test("arrows and hjkl say which way to look, Space and Page keys read on", () => {
    expect(panIntent("ArrowLeft", false)).toBe("left");
    expect(panIntent("h", false)).toBe("left");
    expect(panIntent("ArrowRight", false)).toBe("right");
    expect(panIntent("j", false)).toBe("down");
    expect(panIntent("k", false)).toBe("up");
    expect(panIntent(" ", false)).toBe("forward");
    expect(panIntent(" ", true)).toBe("backward");
    expect(panIntent("PageDown", false)).toBe("forward");
    expect(panIntent("PageUp", false)).toBe("backward");
    expect(panIntent("Home", false)).toBeNull();
  });
});

describe("wheelFactor", () => {
  test("400 pixels doubles, in the same way as the picture viewer", () => {
    expect(wheelFactor(-400, 0)).toBeCloseTo(2);
    expect(wheelFactor(400, 0)).toBeCloseTo(0.5);
    expect(wheelFactor(-25, 1)).toBeCloseTo(2);
  });
});
