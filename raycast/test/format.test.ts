import { describe, expect, it } from "vitest";
import { atMinutes, dayBounds, fmtElapsed, fmtHM, parseClock, parseDuration, timeAgo } from "../src/lib/format";
import { links } from "../src/lib/links";

describe("format", () => {
  it("formats durations", () => {
    expect(fmtHM(0)).toBe("00:00");
    expect(fmtHM(90)).toBe("01:30");
    expect(fmtHM(6000)).toBe("100:00");
    expect(fmtElapsed(59)).toBe("0:00");
    expect(fmtElapsed(3725)).toBe("1:02");
  });

  it("parses durations and clock times", () => {
    expect(parseDuration("1:30")).toBe(90);
    expect(parseDuration("1,5")).toBe(90);
    expect(parseDuration("45m")).toBe(45);
    expect(parseDuration("0:00")).toBe(0);
    expect(parseDuration("1:75")).toBeNull();
    expect(parseDuration("abc")).toBeNull();
    expect(parseDuration("")).toBeNull();
    expect(parseClock("09:05")).toBe(545);
    expect(parseClock("24:00")).toBeNull();
    expect(parseClock("9:5")).toBeNull();
  });

  it("computes local day bounds", () => {
    const { from, to } = dayBounds(new Date(2026, 9, 3, 15, 0));
    expect(new Date(from * 1000).getHours()).toBe(0);
    expect(to - from).toBeGreaterThanOrEqual(23 * 3600); // DST-safe
    expect(atMinutes(new Date(2026, 9, 3), 90)).toBe(from + 5400);
  });

  it("says how long ago", () => {
    expect(timeAgo(null)).toBe("never");
    expect(timeAgo(1000, 1000 + 120)).toBe("2 minutes ago");
    expect(timeAgo(1000, 1000 + 86400)).toBe("1 day ago");
  });
});

describe("deep links", () => {
  it("match the web app's formats", () => {
    expect(links.task(9)).toBe("#projects?task=9");
    expect(links.entry(123)).toBe("#entries?entry=123");
    expect(links.projectEntries(4)).toBe("#entries?preset=month&project=4");
    expect(links.screen("analytics")).toBe("#analytics");
  });
});
