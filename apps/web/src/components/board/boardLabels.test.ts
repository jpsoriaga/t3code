import { describe, expect, it } from "vite-plus/test";

import { BOARD_LABEL_COLOR_CLASSES, labelColorClass } from "./boardLabels";

describe("labelColorClass", () => {
  it("returns a stable palette entry regardless of casing or surrounding whitespace", () => {
    const first = labelColorClass("Frontend");
    expect(BOARD_LABEL_COLOR_CLASSES).toContain(first);
    expect(labelColorClass("frontend")).toBe(first);
    expect(labelColorClass("  FRONTEND  ")).toBe(first);
  });

  it("distributes distinct labels across the palette", () => {
    const samples = [
      "bug",
      "feature",
      "ux",
      "backend",
      "infra",
      "docs",
      "perf",
      "security",
      "mobile",
      "desktop",
      "refactor",
      "release",
    ];
    const buckets = new Set(samples.map(labelColorClass));
    expect(buckets.size).toBeGreaterThan(1);
    for (const value of buckets) {
      expect(BOARD_LABEL_COLOR_CLASSES).toContain(value);
    }
  });
});
