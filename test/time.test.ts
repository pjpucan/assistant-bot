import { describe, expect, it } from "vitest";
import { parseBriefTime } from "../src/bot";
import { splitMessage } from "../src/telegram";
import {
  endOfManilaDay,
  followUpAt,
  manilaDay,
  nextOccurrence,
  parseManila,
  tomorrowMorning,
  toManilaLocal,
} from "../src/time";

const at = (local: string) => parseManila(local)!;

describe("Manila time", () => {
  it("converts to UTC and back", () => {
    expect(new Date(at("2026-12-25T07:30")).toISOString()).toBe("2026-12-24T23:30:00.000Z");
    expect(toManilaLocal(at("2026-12-25T07:30"))).toBe("2026-12-25T07:30");
    expect(manilaDay(at("2026-12-25T00:00"))).toBe("2026-12-25");
    expect(endOfManilaDay(at("2026-12-25T00:00"))).toBe(at("2026-12-26T00:00"));
  });

  it("rejects times that don't exist", () => {
    for (const bad of ["2026-02-30T09:00", "2026-12-25T24:30", "2026-12-25", "bukas", "2026-12-25T09:00Z"]) {
      expect(parseManila(bad), bad).toBeNull();
    }
  });
});

describe("nextOccurrence", () => {
  const next = (due: string, repeat: "daily" | "weekly" | "monthly", day: number, now: string) =>
    toManilaLocal(nextOccurrence(at(due), repeat, day, at(now)));

  it("moves to the next date and skips missed ones", () => {
    expect(next("2026-12-22T09:00", "daily", 22, "2026-12-22T09:00")).toBe("2026-12-23T09:00");
    expect(next("2026-12-22T09:00", "daily", 22, "2026-12-25T10:00")).toBe("2026-12-26T09:00");
    expect(next("2026-12-22T09:00", "weekly", 22, "2026-12-22T12:00")).toBe("2026-12-29T09:00");
    expect(next("2026-12-15T06:00", "monthly", 15, "2026-12-15T06:00")).toBe("2027-01-15T06:00");
  });

  it("skips today's date when marked done early", () => {
    expect(next("2026-12-22T21:00", "daily", 22, "2026-12-22T08:00")).toBe("2026-12-23T21:00");
  });

  it("uses the last day of shorter months, then returns to the 31st", () => {
    expect(next("2027-01-31T09:00", "monthly", 31, "2027-01-31T09:00")).toBe("2027-02-28T09:00");
    expect(next("2027-02-28T09:00", "monthly", 31, "2027-02-28T09:00")).toBe("2027-03-31T09:00");
  });
});

describe("follow-ups", () => {
  const follow = (now: string) => toManilaLocal(followUpAt(at(now)));

  it("asks again after four hours, but not at night", () => {
    expect(follow("2026-12-22T09:00")).toBe("2026-12-22T13:00");
    expect(follow("2026-12-22T18:30")).toBe("2026-12-23T07:00");
    expect(follow("2026-12-22T23:00")).toBe("2026-12-23T07:00");
    expect(follow("2026-12-22T03:00")).toBe("2026-12-22T07:00");
  });

  it("moves to 9 AM tomorrow", () => {
    expect(toManilaLocal(tomorrowMorning(at("2026-12-31T23:59")))).toBe("2027-01-01T09:00");
  });
});

it("reads brief times", () => {
  expect(parseBriefTime("7am")).toBe(420);
  expect(parseBriefTime("12am")).toBe(0);
  expect(parseBriefTime("12:15PM")).toBe(735);
  expect(parseBriefTime("19:00")).toBe(1140);
  expect(parseBriefTime("off")).toBe("off");
  for (const bad of ["25:00", "13pm", "7:75", "umaga"]) expect(parseBriefTime(bad), bad).toBeNull();
});

it("splits long messages without losing text", () => {
  const text = Array.from({ length: 900 }, (_, i) => `line ${i}`).join("\n");
  const parts = splitMessage(text);
  expect(parts.every((p) => p.length <= 4096)).toBe(true);
  expect(parts.join("\n")).toBe(text);
});
