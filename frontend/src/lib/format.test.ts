import { describe, expect, it } from "vitest";

import { axisTick, formatCompact, humanize, timeAgo } from "./format";

describe("format helpers", () => {
  it("compacts large numbers and shows a dash for missing values", () => {
    expect(formatCompact(18_358_983)).toBe("18.4M");
    expect(formatCompact(null)).toBe("—");
  });

  it("uses one tick style per axis based on its maximum", () => {
    expect(axisTick(5_000)(2_500)).toBe("2,500");
    expect(axisTick(20_000_000)(15_000_000)).toBe("15M");
  });

  it("describes relative times", () => {
    const now = Date.parse("2026-12-29T12:00:00Z");
    expect(timeAgo("2026-12-29T11:59:30Z", now)).toBe("just now");
    expect(timeAgo("2026-12-29T09:00:00Z", now)).toBe("3 hours ago");
    expect(timeAgo("2026-12-28T12:00:00Z", now)).toBe("yesterday");
    expect(timeAgo(null, now)).toBe("never");
  });

  it("humanizes identifiers", () => {
    expect(humanize("update_frequency")).toBe("Update frequency");
  });
});
