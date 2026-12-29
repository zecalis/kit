// Runs in New York on purpose: Bangkok answers must not depend on the device.
process.env.TZ = "America/New_York";

import { describe, expect, test } from "bun:test";
import {
  addDays,
  addMonths,
  atBkk,
  bkkDate,
  bkkDateTime,
  daysBetween,
  formatDmy,
  formatDmyThShort,
  formatMy,
  formatMyTh,
  monthRange,
  monthWeeks,
  parseDate,
  parseMonth,
  splitBkk,
} from "./index.js";

describe("datetime (device in New York)", () => {
  test("the device really is in New York", () => {
    expect(new Date("2026-10-01T12:00:00Z").getTimezoneOffset()).toBe(240);
  });

  test("23:30 on the 31st in Bangkok is still the 31st", () => {
    const at = new Date(atBkk("2026-10-31", "23:30"));
    expect(bkkDate(at)).toBe("2026-10-31");
    expect(splitBkk(at.toISOString())).toEqual({
      date: "2026-10-31",
      time: "23:30",
    });
  });

  test("a moment always comes out as +07:00", () => {
    expect(bkkDateTime(new Date("2026-10-31T16:30:00Z"))).toBe(
      "2026-10-31T23:30:00+07:00",
    );
    expect(atBkk("2026-10-01", "09:05")).toBe("2026-10-01T09:05:00+07:00");
  });

  test("typed dates", () => {
    expect(parseDate("1/10/2026")).toBe("2026-10-01");
    expect(parseDate(" 01-10-2026 ")).toBe("2026-10-01");
    expect(parseDate("2026-10-01")).toBe("2026-10-01");
    expect(parseDate("31/02/2026")).toBeNull();
    expect(parseDate("1/10/26")).toBeNull();
    // shown in ค.ศ.; a typed พ.ศ. year still parses
    expect(parseDate("1/10/2569")).toBe("2026-10-01");
    expect(parseDate("29/02/2571")).toBe("2028-02-29");
    expect(parseDate("29/02/2569")).toBeNull();
    expect(formatDmy("2026-10-01")).toBe("01/10/2026");
    expect(parseDate(formatDmy("2026-10-01"))).toBe("2026-10-01");
  });

  test("typed months", () => {
    expect(parseMonth("9/2026")).toBe("2026-09");
    expect(parseMonth("2026-10")).toBe("2026-10");
    expect(parseMonth("13/2026")).toBeNull();
    expect(parseMonth("9/2569")).toBe("2026-09");
    expect(formatMy("2026-09")).toBe("09/2026");
    expect(parseMonth(formatMy("2026-09"))).toBe("2026-09");
  });

  test("day and month steps cross year ends", () => {
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
  });

  test("monthRange: a month's first day, the next month's first day (exclusive) and its last day", () => {
    expect(monthRange("2026-10")).toEqual({
      start: "2026-10-01",
      end: "2026-11-01",
      last: "2026-10-31",
      startAt: "2026-10-01T00:00:00+07:00",
      endAt: "2026-11-01T00:00:00+07:00",
    });
    expect(monthRange("2026-12").end).toBe("2027-01-01");
    expect(monthRange("2028-02").last).toBe("2028-02-29");
    expect(monthRange("2027-02").last).toBe("2027-02-28");
    // the moment edges are Bangkok midnight whatever the device zone is
    expect(new Date(monthRange("2026-10").endAt).toISOString()).toBe(
      "2026-10-31T17:00:00.000Z",
    );
  });

  test("เครดิต 30 วัน: 22/11 → 22/12 and back", () => {
    expect(addDays("2026-11-22", 30)).toBe("2026-12-22");
    expect(daysBetween("2026-11-22", "2026-12-22")).toBe(30);
  });

  test("month weeks start on Sunday", () => {
    const weeks = monthWeeks("2026-10"); // 1 Oct 2026 is a Thursday
    expect(weeks[0]).toEqual([
      null,
      null,
      null,
      null,
      "2026-10-01",
      "2026-10-02",
      "2026-10-03",
    ]);
    expect(weeks.flat().filter(Boolean)).toHaveLength(31);
    expect(weeks.every((w) => w.length === 7)).toBe(true);
  });
});

// What a person writes in a date box (parseDate with `today`): a short year
// is the era nearer today, eight or six digits with no separator are
// ddmmyyyy / ddmmyy. Today in these tables is 2026-12-15 (พ.ศ. 2569).
describe("typed dates, read the way people write them", () => {
  const TODAY = "2026-12-15";
  const read = (t: string, today = TODAY) => parseDate(t, today);

  test("a two-digit year is the era that lands nearer today", () => {
    const rows: [string, string][] = [
      ["14/5/68", "2025-05-14"], // พ.ศ. 2568
      ["14.5.68", "2025-05-14"],
      ["14-05-68", "2025-05-14"],
      ["14/5/25", "2025-05-14"], // ค.ศ. 2025
      ["14/5/69", "2026-05-14"], // พ.ศ. 2569
      ["14/5/26", "2026-05-14"], // ค.ศ. 2026
      ["1/1/70", "2027-01-01"], // พ.ศ. 2570
      ["1/1/27", "2027-01-01"],
      ["1/1/00", "2000-01-01"],
      ["1/1/99", "1999-01-01"], // ค.ศ. 1999 is nearer than พ.ศ. 2599
    ];
    for (const [typed, date] of rows) expect(read(typed), typed).toBe(date);
  });

  test("the cut between the two eras moves with today", () => {
    // 2026: 47 is ค.ศ. 2047 (21 away), 48 is พ.ศ. 2548 = 2005 (21 away) and wins
    expect(read("1/6/47")).toBe("2047-06-01");
    expect(read("1/6/48")).toBe("2005-06-01");
    // the other cut: 98 is ค.ศ. 1998, 97 is พ.ศ. 2597 = 2054
    expect(read("1/6/98")).toBe("1998-06-01");
    expect(read("1/6/97")).toBe("2054-06-01");
    // 2030: the cuts are four years later
    expect(read("1/6/51", "2030-01-01")).toBe("2051-06-01");
    expect(read("1/6/52", "2030-01-01")).toBe("2009-06-01");
    // the turn of a century: 99 and then 00 around the 31st of December 2099
    expect(read("31/12/99", "2099-12-31")).toBe("2099-12-31");
    expect(read("1/1/00", "2099-12-31")).toBe("2100-01-01");
    expect(read("31/12/99", "2100-01-01")).toBe("2099-12-31");
  });

  test("a leap day only where that year has one", () => {
    expect(read("29/2/68")).toBeNull(); // 2025
    expect(read("29/2/67")).toBe("2024-02-29"); // พ.ศ. 2567
    expect(read("29/2/24")).toBe("2024-02-29");
    expect(read("29/2/72")).toBeNull(); // พ.ศ. 2572 = 2029
    expect(read("29/2/28")).toBe("2028-02-29");
    expect(read("29022568")).toBeNull();
    expect(read("29022567")).toBe("2024-02-29");
    expect(read("31/02/2569")).toBeNull();
    expect(read("31/4/68")).toBeNull();
  });

  test("eight digits are ddmmyyyy, either era", () => {
    expect(read("14052568")).toBe("2025-05-14");
    expect(read("14052025")).toBe("2025-05-14");
    expect(read("01102569")).toBe("2026-10-01");
    expect(read("32052568")).toBeNull();
    expect(read("14132568")).toBeNull();
  });

  test("six digits are ddmmyy only when nothing else fits", () => {
    expect(read("140568")).toBe("2025-05-14");
    // 25 is a day too: 14 May 2025, or 25 May 2014. Said wrong, never guessed
    expect(read("140525")).toBeNull();
    expect(read("140512")).toBeNull();
    expect(read("320568")).toBeNull();
  });

  test("Thai digits and surrounding space read the same", () => {
    expect(read(" ๑๔/๕/๖๘ ")).toBe("2025-05-14");
    expect(read("๑๔๐๕๒๕๖๘")).toBe("2025-05-14");
  });

  test("what the strict forms read is read the same way", () => {
    expect(read("14/5/2568")).toBe("2025-05-14");
    expect(read("2026-10-01")).toBe("2026-10-01");
    expect(read("1.10.2026")).toBe("2026-10-01");
    expect(read("31/02/2026")).toBeNull();
  });

  test("no reading: stays null", () => {
    for (const t of [
      "",
      "14/5",
      "14/5/6",
      "14/5/685",
      "1405685",
      "abc",
      "14/5/6x",
      "1/2/3/4",
    ])
      expect(read(t), t).toBeNull();
  });

  test("without today the strict forms only: a search or an import never guesses", () => {
    for (const t of ["14/5/68", "14052568", "140568", "14.5.68"])
      expect(parseDate(t), t).toBeNull();
    expect(parseDate("14/5/2568")).toBe("2025-05-14");
  });

  test("the box shows the full date it understood, and reads it back", () => {
    const shown = formatDmy(read("14/5/68")!);
    expect(shown).toBe("14/05/2025");
    expect(read(shown)).toBe("2025-05-14");
  });
});

describe("typed dates: Thai numerals, spaces and the years a paper has", () => {
  const read = (t: string) => parseDate(t, "2026-12-15");

  test("Thai digits read in a four-digit year too, and spaces around the separators", () => {
    expect(read("๑๔/๕/๒๕๖๘")).toBe("2025-05-14");
    expect(read("14 / 5 / 2568")).toBe("2025-05-14");
    expect(read("14 / 5 / 68")).toBe("2025-05-14");
    expect(read(" ๑๔ - ๐๕ - ๒๕๖๘ ")).toBe("2025-05-14");
    // a space inside a number is no separator
    expect(read("1 4/5/2568")).toBeNull();
    expect(read("14 05 2568")).toBeNull();
  });

  test("a year no paper can have is no date", () => {
    // 1900–2199 ค.ศ. (พ.ศ. 2443–2742), either era, any way it is written
    expect(read("1/1/1900")).toBe("1900-01-01");
    expect(read("31/12/2199")).toBe("2199-12-31");
    for (const t of [
      "14/5/9999",
      "14059999",
      "1/1/1899",
      "1/1/2200",
      "1/1/2400", // พ.ศ. 2400 = ค.ศ. 1857
      "9999-01-01",
    ])
      expect(read(t), t).toBeNull();
    // the strict reading holds the same bound
    expect(parseDate("14/5/9999")).toBeNull();
    expect(parseDate("9999-01-01")).toBeNull();
  });
});

describe("typed dates with a Thai month name", () => {
  const read = (t: string) => parseDate(t, "2026-12-15");

  test("the month in words, short or whole, the year in either era or two digits", () => {
    for (const t of [
      "14 พ.ค. 2568",
      "14 พ.ค 2568",
      "14พ.ค.2568",
      "14 พฤษภาคม 2568",
      "14 พฤษภาคม 68",
      "14 พ.ค. 68",
      "14  พ.ค.  68",
      "๑๔ พ.ค. ๒๕๖๘",
      "๑๔ พฤษภาคม ๒๕๖๘",
      "14 พ.ค. 2025",
    ])
      expect(read(t), t).toBe("2025-05-14");
    expect(read("1 ม.ค. 2569")).toBe("2026-01-01");
    expect(read("29 ก.พ. 2567")).toBe("2024-02-29");
    expect(read("31 ธ.ค. 69")).toBe("2026-12-31");
  });

  test("a word that is no month, a day the month lacks and a year no paper has are no date", () => {
    for (const t of [
      "14 พ.ศ. 2568",
      "14 ค.ศ. 2568",
      "14 พฤษภา 2568",
      "14 พ.ค. 6",
      "14 พ.ค. 25689",
      "31 เม.ย. 2568",
      "29 ก.พ. 2568",
      "32 ม.ค. 2568",
      "14 พ.ค. 9999",
      "พ.ค. 2568",
      "14 พ.ค.",
    ])
      expect(read(t), t).toBeNull();
  });

  test("only a box a person types in reads it: a file, a model or a URL keeps the strict forms", () => {
    expect(parseDate("14 พ.ค. 2568")).toBeNull();
    expect(parseDate("14 พฤษภาคม 2568")).toBeNull();
  });
});

describe("formatDmyThShort", () => {
  test("a printed 12/10/2026 reads 12 ต.ค. 2569; anything else is left as it is", () => {
    expect(formatDmyThShort("12/10/2026")).toBe("12 ต.ค. 2569");
    expect(formatDmyThShort("01/01/2027")).toBe("1 ม.ค. 2570");
    expect(formatDmyThShort("")).toBe("");
    expect(formatDmyThShort("12 ต.ค. 2569")).toBe("12 ต.ค. 2569");
  });
});

describe("formatMyTh", () => {
  test("short month and the last two digits of the พ.ศ. year", () => {
    expect(formatMyTh("2026-09")).toBe("ก.ย. 69");
    expect(formatMyTh("2057-01")).toBe("ม.ค. 00");
  });
});
