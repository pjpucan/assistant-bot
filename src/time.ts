// The Philippines is UTC+8 all year, so Manila time is a fixed offset.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OFFSET = 8 * HOUR;

export type Repeat = "none" | "daily" | "weekly" | "monthly";

/** How many times one occurrence is sent: the reminder, then two follow-ups. */
export const MAX_SENDS = 3;
const FOLLOW_UP_GAP = 4 * HOUR;
const QUIET_FROM = 22;
const QUIET_UNTIL = 7;

/** A Date whose UTC fields read as Manila wall-clock time. */
function wallClock(ms: number): Date {
  return new Date(ms + OFFSET);
}

export function manilaDay(ms: number): string {
  return wallClock(ms).toISOString().slice(0, 10);
}

export function manilaMinute(ms: number): number {
  const d = wallClock(ms);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

export function endOfManilaDay(ms: number): number {
  return Math.floor((ms + OFFSET) / DAY) * DAY + DAY - OFFSET;
}

/** Parses "2026-12-25T09:00" as Manila time. Returns null if it isn't a real time. */
export function parseManila(local: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const ms = Date.parse(`${local}:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 16) !== local) return null;
  return ms - OFFSET;
}

export function toManilaLocal(ms: number): string {
  return wallClock(ms).toISOString().slice(0, 16);
}

export function formatManila(ms: number): string {
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(ms);
}

export function formatMinute(minute: number): string {
  const h = Math.floor(minute / 60);
  const suffix = h < 12 ? "AM" : "PM";
  return `${h % 12 || 12}:${String(minute % 60).padStart(2, "0")} ${suffix}`;
}

/** The first occurrence after `now`, keeping the original time of day. */
export function nextOccurrence(
  dueAt: number,
  repeat: Exclude<Repeat, "none">,
  anchorDay: number,
  now: number,
): number {
  if (repeat !== "monthly") {
    const step = repeat === "daily" ? DAY : 7 * DAY;
    const missed = Math.max(0, Math.floor((now - dueAt) / step));
    return dueAt + (missed + 1) * step;
  }
  const d = wallClock(dueAt);
  const timeOfDay = (dueAt + OFFSET) % DAY;
  let year = d.getUTCFullYear();
  let month = d.getUTCMonth();
  let next: number;
  do {
    month += 1;
    if (month === 12) {
      month = 0;
      year += 1;
    }
    // Day 0 of the next month is the last day of this one, so the 31st
    // becomes the 30th or 28th in shorter months.
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    next = Date.UTC(year, month, Math.min(anchorDay, lastDay)) + timeOfDay - OFFSET;
  } while (next <= now);
  return next;
}

export function manilaDayOfMonth(ms: number): number {
  return wallClock(ms).getUTCDate();
}

/** When to ask again if the user hasn't answered, avoiding late-night messages. */
export function followUpAt(now: number): number {
  const at = now + FOLLOW_UP_GAP;
  const hour = wallClock(at).getUTCHours();
  if (hour >= QUIET_UNTIL && hour < QUIET_FROM) return at;
  const midnight = Math.floor((at + OFFSET) / DAY) * DAY - OFFSET;
  return midnight + (hour >= QUIET_FROM ? DAY : 0) + QUIET_UNTIL * HOUR;
}

/** 9:00 AM tomorrow in Manila, for the "Tomorrow" button. */
export function tomorrowMorning(now: number): number {
  return endOfManilaDay(now) + 9 * HOUR;
}
