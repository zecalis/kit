// Bangkok dates and times, whatever timezone the device is set to.
// Thailand is a fixed +07:00 (no DST since 1920), so plain UTC
// arithmetic is exact.
// A calendar date is a "yyyy-mm-dd" string, a period "yyyy-mm", a moment an
// ISO string with "+07:00" — never a Date crossing a boundary.
import { z } from "zod";

export const BKK_OFFSET = "+07:00";
const OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const bkkDateTimeSchema = z.iso.datetime({ offset: true });

/** A moment → "yyyy-mm-ddTHH:mm:ss+07:00". */
export const bkkDateTime = (at: Date): string =>
  `${new Date(at.getTime() + OFFSET_MS).toISOString().slice(0, 19)}${BKK_OFFSET}`;

/** A moment → its Bangkok date, "yyyy-mm-dd". */
export const bkkDate = (at: Date): string => bkkDateTime(at).slice(0, 10);

/** Date + "HH:mm" typed in Bangkok → the moment. */
export const atBkk = (date: string, time: string): string =>
  `${date}T${time}:00${BKK_OFFSET}`;

/** Any ISO moment → its Bangkok date and "HH:mm". */
export const splitBkk = (iso: string) => {
  const s = bkkDateTime(new Date(iso));
  return { date: s.slice(0, 10), time: s.slice(11, 16) };
};

const utc = (y: number, m: number, d: number) =>
  new Date(Date.UTC(y, m - 1, d));
const ymd = (at: Date) => at.toISOString().slice(0, 10);

export const addDays = (date: string, n: number): string =>
  ymd(new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS));

/** Whole days from `from` to `to` (เครดิต: docDate → dueDate). */
export const daysBetween = (from: string, to: string): number =>
  Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
  );

export const addMonths = (month: string, n: number): string =>
  ymd(utc(Number(month.slice(0, 4)), Number(month.slice(5, 7)) + n, 1)).slice(
    0,
    7,
  );

/**
 * The one window of a month, in Bangkok time. `end` is the next month's 1st —
 * read it with `<` (`lt(col, end)`), never `<=`; `last` is the month's last day
 * for a paper dated on it. `startAt`/`endAt` are the same two edges as moments
 * for a timestamp column.
 */
export const monthRange = (month: string) => {
  const start = `${month}-01`;
  const end = `${addMonths(month, 1)}-01`;
  return {
    start,
    end,
    last: addDays(end, -1),
    startAt: `${start}T00:00:00${BKK_OFFSET}`,
    endAt: `${end}T00:00:00${BKK_OFFSET}`,
  };
};

/** The years a paper can be dated in, ค.ศ.: 1900–2199 (พ.ศ. 2443–2742). A year
 * outside is a mistyped one (14/5/9999 reads as พ.ศ. 9999 = ค.ศ. 9456), never a
 * date; wide enough for an old stock paper and a long contract. */
const FIRST_YEAR = 1900;
const LAST_YEAR = 2199;

/** Real calendar date, in the years a paper has, or null (31/02 is not a date). */
const dateOf = (y: number, m: number, d: number): string | null => {
  if (y < FIRST_YEAR || y > LAST_YEAR) return null;
  const at = utc(y, m, d);
  return at.getUTCFullYear() === y &&
    at.getUTCMonth() === m - 1 &&
    at.getUTCDate() === d
    ? ymd(at)
    : null;
};

// Years are shown in ค.ศ.; a typed พ.ศ. year still parses. Values are ISO.
const BE = 543;
/** A typed year: 2400+ is พ.ศ. (no ค.ศ. year here is that far out). */
const typedYear = (y: string) =>
  Number(y) >= 2400 ? Number(y) - BE : Number(y);

const THAI_DIGITS = /[๐-๙]/g;

/** The year nearest `now` that ends in these two digits. */
const nearestYear = (now: number, yy: number): number => {
  let d = (((yy - now) % 100) + 100) % 100;
  if (d >= 50) d -= 100;
  return now + d;
};

/** A two-digit year, ค.ศ. or พ.ศ., by the rule in parseDate. */
const shortYear = (yy: number, today: string): number => {
  const now = Number(today.slice(0, 4));
  const ce = nearestYear(now, yy);
  // พ.ศ. = ค.ศ. + 543, so the ค.ศ. year ends in yy − 43
  const be = nearestYear(now, (yy + 57) % 100);
  return Math.abs(be - now) < Math.abs(ce - now) ? be : ce;
};

/** 1..12 for a Thai month written whole (พฤษภาคม) or short (พ.ค., พ.ค); 0 else. */
const thaiMonth = (word: string): number => {
  const w = word.replace(/\.$/, "");
  const i = THAI_MONTHS.indexOf(w);
  return (
    (i >= 0
      ? i
      : MONTHS_TH_SHORT.findIndex((s) => s.replace(/\.$/, "") === w)) + 1
  );
};

/** "14 พ.ค. 2568" · "14 พฤษภาคม 68": the date, null when it names a month and
 * is no date, undefined when it is not written that way. */
const readNamed = (t: string, today: string): string | null | undefined => {
  const named = /^(\d{1,2})\s*([\u0E00-\u0E7F.]+?)\s*(\d+)$/.exec(t);
  if (!named) return undefined;
  const month = thaiMonth(named[2]!);
  const year = named[3]!;
  if (!month || (year.length !== 2 && year.length !== 4)) return null;
  return dateOf(
    year.length === 2 ? shortYear(Number(year), today) : typedYear(year),
    month,
    Number(named[1]),
  );
};

/**
 * What people type → "yyyy-mm-dd" or null. The one place that reads a date.
 *
 * Always read: 1/10/2569 · 01-10-2569 · 1.10.2026 (four digits, either era)
 * and 2026-10-01 (ISO, ค.ศ.).
 *
 * Read only when the caller gives `today` (a box a person types in, which
 * shows the full date it read back): space around a separator (14 / 5 / 2568),
 * Thai numerals in any form, a two-digit year (14/5/68, 14.5.68),
 * eight digits with no separator (14052568, ddmmyyyy), six digits (140568,
 * ddmmyy), Thai numerals, and the month in words: 14 พ.ค. 2568 · 14 พฤษภาคม 68
 * (the names of THAI_MONTHS and MONTHS_TH_SHORT, the year four digits or two). A two-digit year is read in ค.ศ. and in พ.ศ.,
 * each as the year nearest today, and the one nearer today wins (a tie goes
 * to ค.ศ.): today 2026, 68 = พ.ศ. 2568 = 2025, 69 = 2026, 25 = 2025, 26 = 2026;
 * 00–47 are ค.ศ. 2000–2047, 48–97 are พ.ศ. 2548–2597 (2005–2054), 98–99 are
 * ค.ศ. 1998–1999. So the years it can answer run from 28 years before today
 * to 28 after, and move with the year; a paper further away needs four
 * digits. Six digits are read only when they cannot also be yymmdd: 140525 is
 * 14 May 2025 or 25 May 2014 and stays unread, 140568 cannot be the second.
 * Anything else, and a day the calendar lacks (31/02/2569, 29/2/68), is null,
 * and so is a year no paper has: before 1900 or after 2199 ค.ศ. (14/5/9999),
 * for the strict forms too.
 *
 * A caller that reads a file, a model's answer, a URL or a search word calls
 * without `today`: it keeps the strict forms and never guesses.
 */
export const parseDate = (text: string, today?: string): string | null => {
  // a box a person types in: Thai numerals, a month in words, and space
  // around a separator
  const digits = today
    ? text.replace(THAI_DIGITS, (c) => String(c.charCodeAt(0) - 0x0e50))
    : text;
  const named = today ? readNamed(digits.trim(), today) : undefined;
  if (named !== undefined) return named;
  const t = today ? digits.replace(/\s*([/.-])\s*/g, "$1").trim() : text.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (iso) return dateOf(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  if (dmy) return dateOf(typedYear(dmy[3]!), Number(dmy[2]), Number(dmy[1]));
  if (!today) return null;

  const short = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2})$/.exec(t);
  if (short)
    return dateOf(
      shortYear(Number(short[3]), today),
      Number(short[2]),
      Number(short[1]),
    );
  const eight = /^(\d{2})(\d{2})(\d{4})$/.exec(t);
  if (eight)
    return dateOf(typedYear(eight[3]!), Number(eight[2]), Number(eight[1]));
  const six = /^(\d{2})(\d{2})(\d{2})$/.exec(t);
  if (!six) return null;
  const [a, b, c] = [Number(six[1]), Number(six[2]), Number(six[3])];
  const asDmy = dateOf(shortYear(c, today), b, a);
  const asYmd = dateOf(shortYear(a, today), b, c);
  return asYmd ? null : asDmy;
};

/** "2026-10-01" → "01/10/2026". */
export const formatDmy = (date: string): string =>
  `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;

/** 10/2569 · 10/2026 · 2026-10 (ISO, ค.ศ.) → "2026-10". */
export const parseMonth = (text: string): string | null => {
  const t = text.trim();
  const my = /^(\d{1,2})[/.-](\d{4})$/.exec(t);
  const month = my ? `${typedYear(my[2]!)}-${my[1]?.padStart(2, "0")}` : t;
  return monthSchema.safeParse(month).success ? month : null;
};

/** "2026-10" → "10/2026". */
export const formatMy = (month: string): string =>
  `${month.slice(5, 7)}/${month.slice(0, 4)}`;

export const MONTHS_TH_SHORT = [
  "ม.ค.",
  "ก.พ.",
  "มี.ค.",
  "เม.ย.",
  "พ.ค.",
  "มิ.ย.",
  "ก.ค.",
  "ส.ค.",
  "ก.ย.",
  "ต.ค.",
  "พ.ย.",
  "ธ.ค.",
] as const;

/** "2026-09" → "ก.ย. 69": Thai short month and the BE year's last two digits. */
export const formatMyTh = (month: string): string =>
  `${MONTHS_TH_SHORT[Number(month.slice(5, 7)) - 1]} ${String(Number(month.slice(0, 4)) + 543).slice(-2)}`;

/** A printed "12/10/2026" (formatDmy) → "12 ต.ค. 2569": Thai short month, BE year. */
export const formatDmyThShort = (dmy: string): string => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(dmy);
  return m
    ? `${Number(m[1])} ${MONTHS_TH_SHORT[Number(m[2]) - 1]} ${Number(m[3]) + 543}`
    : dmy;
};

/** Weeks of a month, Sunday first; days outside the month are null. */
export const monthWeeks = (month: string): (string | null)[][] => {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const first = utc(y, m, 1);
  const days = utc(y, m + 1, 0).getUTCDate();
  const cells: (string | null)[] = Array(first.getUTCDay()).fill(null);
  for (let d = 1; d <= days; d++)
    cells.push(`${month}-${String(d).padStart(2, "0")}`);
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) =>
    cells.slice(i * 7, i * 7 + 7),
  );
};

export const THAI_MONTHS = [
  "มกราคม",
  "กุมภาพันธ์",
  "มีนาคม",
  "เมษายน",
  "พฤษภาคม",
  "มิถุนายน",
  "กรกฎาคม",
  "สิงหาคม",
  "กันยายน",
  "ตุลาคม",
  "พฤศจิกายน",
  "ธันวาคม",
];
