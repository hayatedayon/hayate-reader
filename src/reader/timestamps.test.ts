import { describe, expect, it } from "vitest";
import { FUTURE_LIMIT_MS, stampAfter } from "./timestamps";

describe("stampAfter", () => {
  const now = "2026-01-02T00:00:00.000Z";

  it("is now when what is changed is older, or has no time", () => {
    expect(stampAfter(now, "2026-01-01T00:00:00.000Z")).toBe(now);
    expect(stampAfter(now, undefined)).toBe(now);
    expect(stampAfter(now, "")).toBe(now);
  });

  it("is just after a time from a clock running ahead", () => {
    expect(stampAfter(now, "2026-01-03T00:00:00.000Z")).toBe("2026-01-03T00:00:00.001Z");
    expect(stampAfter(now, now)).toBe("2026-01-02T00:00:00.001Z");
  });

  it("ignores a time more than a day ahead, and takes exactly a day ahead", () => {
    expect(stampAfter(now, "2026-01-03T00:00:00.000Z")).toBe("2026-01-03T00:00:00.001Z");
    expect(stampAfter(now, "2026-01-03T00:00:00.001Z")).toBe(now);
    expect(stampAfter(now, "9999-12-31T23:59:59.999Z")).toBe(now);
  });

  it("ignores a time that is not one", () => {
    expect(stampAfter(now, "zzz")).toBe(now);
  });
});

// Hayate Library の stamp_after (src/reading_marks.rs) も同じ見本を読む。どちらかだけを変えると、
// 時計の進んだ端末の記録を付け直したときに、端末ごとに勝つ方が変わる
const vectorFiles = import.meta.glob("../../shared-format/vectors/stamp-after.json", {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;

interface StampVector {
  name: string;
  now: string;
  previous: string | null;
  expected: string;
}

describe("stampAfter against the shared vectors", () => {
  const raw = Object.values(vectorFiles)[0];
  const cases: StampVector[] = JSON.parse(raw).cases;

  it("has the vectors", () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  it.each(cases)("stamp-after.json: $name", ({ now, previous, expected }) => {
    expect(stampAfter(now, previous ?? undefined)).toBe(expected);
  });
});

const constantFiles = import.meta.glob("../../shared-format/vectors/constants.json", {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;

describe("the limit on a time ahead", () => {
  it("is the shared one", () => {
    const constants = JSON.parse(Object.values(constantFiles)[0]);
    expect(FUTURE_LIMIT_MS).toBe(constants.limits.futureSeconds * 1000);
  });
});
