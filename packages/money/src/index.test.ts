import { expect, test } from "bun:test";
import {
  amountOf,
  amountSchema,
  amountWhere,
  figureSchema,
  percentChange,
  sum,
  toAmount,
  vatAt,
} from "./index.js";

test("sum is exact where Number is not", () => {
  expect(0.1 + 0.2).not.toBe(0.3);
  expect(toAmount(sum(["0.1", "0.2"]))).toBe("0.30");
});

test("toAmount rounds half-up to 2 places", () => {
  expect(toAmount("1.005")).toBe("1.01");
  expect(toAmount("-1.005")).toBe("-1.01");
  expect(toAmount(0)).toBe("0.00");
});

test("amountSchema takes numeric strings only", () => {
  expect(amountSchema.safeParse("1200.50").success).toBe(true);
  expect(amountSchema.safeParse("-5").success).toBe(true);
  expect(amountSchema.safeParse("1.234").success).toBe(false);
  expect(amountSchema.safeParse("1,200").success).toBe(false);
});

test("percentChange: whole percent, null without a base", () => {
  expect(percentChange("114", "100")).toBe(14);
  expect(percentChange("94", "100")).toBe(-6);
  expect(percentChange("0.1", "0.3")).toBe(-67);
  expect(percentChange("50", "0")).toBeNull();
});

test("a rule over an amount never throws on what is not an amount yet", () => {
  // zod v4 keeps checking after the regex failed; Decimal("") used to escape
  // safeParse and take the form down
  const positive = amountWhere((d) => d.gt(0));
  for (const typed of ["", " ", "1.2.3", "abc", "-"]) {
    expect(() => positive.safeParse(typed)).not.toThrow();
    expect(positive.safeParse(typed).success).toBe(false);
  }
  expect(positive.safeParse("0").success).toBe(false);
  expect(positive.safeParse("850").success).toBe(true);
  expect(amountOf("")).toBeUndefined();
  expect(amountOf("850")?.toFixed(2)).toBe("850.00");
});

test("an amount stops at numeric(14,2); a figure does not", () => {
  for (const ok of ["999999999999.99", "-999999999999.99", "0000000000001.00"])
    expect(amountSchema.safeParse(ok).success).toBe(true);
  for (const over of ["1000000000000", "-1000000000000.00", "99999999999999"])
    expect(
      amountSchema.safeParse(over).error?.issues.map((i) => i.code),
    ).toEqual(["too_big"]);
  expect(figureSchema.safeParse("99999999999999.00").success).toBe(true);
});

test("vatAt keeps the exact figure until toAmount rounds it", () => {
  expect(vatAt("0.50", 7).toString()).toBe("0.035");
  expect(toAmount(vatAt("0.50", 7))).toBe("0.04");
  expect(toAmount(vatAt("100", 0))).toBe("0.00");
});
