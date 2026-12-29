import { Decimal } from "decimal.js";
import { z } from "zod";

/** A written figure to the satang, of any size: a sum of rows,
 * which may pass what one column holds, or a half-typed box's shape check. */
export const figureSchema = z.string().regex(/^-?\d+(\.\d{1,2})?$/);

/** 13 significant digits before the point: past `numeric(14,2)`. */
export const overColumn = (v: string | null | undefined): boolean =>
  /^-?0*[1-9]\d{12,}(\.\d*)?$/.test(v ?? "");

/** `numeric(14,2)` as Postgres returns it and as we write it back. THB only.
 * Past the column is refused here (`too_big`), never an
 * error from the database. */
export const amountSchema = figureSchema.superRefine((v, ctx) => {
  if (overColumn(v))
    ctx.addIssue({
      code: "too_big",
      origin: "number",
      maximum: 999_999_999_999.99,
      inclusive: true,
      message: "over_column",
    });
});
export type Amount = z.infer<typeof amountSchema>;

/** The Decimal behind a written amount; undefined for text that is not one
 *  yet. A form safeParses what is half typed, and `new Decimal("")` throws. */
export const amountOf = (v: string): Decimal | undefined =>
  amountSchema.safeParse(v).success ? new Decimal(v) : undefined;

/** amountSchema plus a rule over its value — the rule only sees a written
 *  amount: zod v4 keeps running checks after the amount's regex failed, so a
 *  bare `new Decimal(v)` throws out of safeParse and takes the form down. */
export const amountWhere = (rule: (d: Decimal) => boolean, message?: string) =>
  amountSchema.refine(
    (v) => {
      const d = amountOf(v);
      return !!d && rule(d);
    },
    message ? { message } : undefined,
  );

export const sum = (values: readonly Decimal.Value[]): Decimal =>
  values.reduce<Decimal>((acc, v) => acc.plus(v), new Decimal(0));

/** Back to a numeric string: 2 places, half-up — the one rounding rule. */
export const toAmount = (value: Decimal.Value): Amount =>
  new Decimal(value).toFixed(2, Decimal.ROUND_HALF_UP);

/** Whole-percent change from `prev` to `cur` — null without a base (prev 0). */
export const percentChange = (
  cur: Decimal.Value,
  prev: Decimal.Value,
): number | null => {
  const base = new Decimal(prev);
  if (base.isZero()) return null;
  return new Decimal(cur)
    .minus(base)
    .div(base.abs())
    .times(100)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
};

/** A line's VAT at a whole percent (7 · 10 · 0), not rounded. */
export const vatAt = (net: Decimal.Value, percent: number): Decimal =>
  new Decimal(net).times(percent).div(100);
