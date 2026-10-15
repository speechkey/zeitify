// Formatting and time helpers (ported from frontend/src/utils.js). Pure TypeScript.

const pad = (n: number) => String(n).padStart(2, "0");

/** Minutes → "hh:mm". */
export function fmtHM(minutes: number): string {
  const m = Math.max(0, Math.round(minutes || 0));
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

/** Elapsed seconds → "h:mm" (menu bar, list accessories). */
export function fmtElapsed(seconds: number): string {
  const m = Math.max(0, Math.floor(seconds / 60));
  return `${Math.floor(m / 60)}:${pad(m % 60)}`;
}

export function timeAgo(unix: number | null | undefined, now = Date.now() / 1000): string {
  if (!unix) return "never";
  const s = Math.max(0, now - unix);
  const units: [string, number][] = [
    ["year", 365 * 86400],
    ["month", 30 * 86400],
    ["week", 7 * 86400],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ];
  for (const [name, size] of units) {
    const n = Math.floor(s / size);
    if (n >= 1) return `${n} ${name}${n > 1 ? "s" : ""} ago`;
  }
  return "just now";
}

export const toUnix = (d: Date) => Math.floor(d.getTime() / 1000);
export const fromUnix = (unix: number) => new Date(unix * 1000);
export const clock = (unix: number) => {
  const d = fromUnix(unix);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const dateKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** [from, to) unix bounds of the local day containing `d`, shifted by `offsetDays`. */
export function dayBounds(d = new Date(), offsetDays = 0): { from: number; to: number } {
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() + offsetDays);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
  return { from: toUnix(start), to: toUnix(end) };
}

/** "Thu, 1 Oct" (with the year when it isn't the current one). */
export function fmtDay(d: Date): string {
  const opts: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
  return d.toLocaleDateString("en-GB", opts);
}

/** "HH:MM" → minutes after midnight, or null when invalid. */
export function parseClock(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

/** "1:30", "1.5", "1,5", "90m" → minutes; null when empty or invalid. */
export function parseDuration(s: string): number | null {
  const t = s.trim();
  if (!t) return null;
  let m = /^(\d+):(\d{1,2})$/.exec(t);
  if (m) return Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : null;
  m = /^(\d+)\s*m(in)?$/i.exec(t);
  if (m) return Number(m[1]);
  const n = Number(t.replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 60) : null;
}

/** Date (day) + minutes after midnight → unix seconds in local time. */
export function atMinutes(day: Date, minutes: number): number {
  return toUnix(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes));
}
