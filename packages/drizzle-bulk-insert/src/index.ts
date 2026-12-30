import {
  type AnyRelations,
  getColumns,
  type InferSelectModel,
  is,
  type Logger,
  SQL,
  sql,
} from "drizzle-orm";
import {
  type IndexColumn,
  type PgAsyncDatabase,
  PgCustomColumn,
  PgDialect,
  type PgInsert,
  type PgInsertOnConflictDoUpdateConfig,
  type PgInsertValue,
  type PgQueryResultHKT,
  type PgTable,
  type SelectedFieldsFlat,
} from "drizzle-orm/pg-core";
import type { SelectResultFields } from "drizzle-orm/query-builders/select.types";

/** Postgres refuses a statement with more parameters than this. */
const POSTGRES_MAX = 65_535;
const DEFAULT_MAX = 10_000;

/** A Drizzle database or transaction; one narrowed to `insert` will do. */
export type Inserter = Pick<
  PgAsyncDatabase<PgQueryResultHKT, AnyRelations>,
  "insert"
>;

type Conflict<T extends PgTable> =
  | {
      /** `true`, or the target. Of two rows with one key, the first is kept. */
      onConflictDoNothing?:
        | true
        | { target?: IndexColumn | IndexColumn[]; where?: SQL };
      onConflictDoUpdate?: never;
    }
  | {
      onConflictDoNothing?: never;
      /** Two rows with one target are refused before anything is sent. */
      onConflictDoUpdate?: PgInsertOnConflictDoUpdateConfig<PgInsert<T>>;
    };

export type InsertRowsOptions<T extends PgTable> = Conflict<T> & {
  /** The most parameters in one statement, 1 to 65,535. Default 10,000. */
  maxParameters?: number;
};

/**
 * Inserts `rows` in as many statements as the parameter limit needs, one after
 * the other. No rows, no statement.
 *
 * It opens NO transaction. Pass one as `tx` for all-or-nothing: with a plain
 * database, the statements before a failed one stay written.
 */
export async function insertRows<T extends PgTable>(
  tx: Inserter,
  table: T,
  rows: readonly PgInsertValue<T>[],
  options?: InsertRowsOptions<T> & { returning?: undefined },
): Promise<void>;
export async function insertRows<T extends PgTable>(
  tx: Inserter,
  table: T,
  rows: readonly PgInsertValue<T>[],
  options: InsertRowsOptions<T> & { returning: true },
): Promise<InferSelectModel<T>[]>;
export async function insertRows<
  T extends PgTable,
  F extends SelectedFieldsFlat,
>(
  tx: Inserter,
  table: T,
  rows: readonly PgInsertValue<T>[],
  options: InsertRowsOptions<T> & { returning: F },
): Promise<SelectResultFields<F>[]>;
export async function insertRows<T extends PgTable>(
  tx: Inserter,
  table: T,
  rows: readonly PgInsertValue<T>[],
  options: InsertRowsOptions<T> & {
    returning?: true | SelectedFieldsFlat;
  } = {},
): Promise<unknown> {
  const { onConflictDoNothing, onConflictDoUpdate, returning } = options;
  const max = checkMax(options.maxParameters);

  const build = (values: PgInsertValue<T>[]) => {
    const query = tx.insert(table).values(values).$dynamic();
    if (onConflictDoNothing)
      query.onConflictDoNothing(
        onConflictDoNothing === true ? undefined : onConflictDoNothing,
      );
    if (onConflictDoUpdate) query.onConflictDoUpdate(onConflictDoUpdate);
    if (returning === true) query.returning();
    else if (returning) query.returning(returning);
    return query;
  };

  const results: unknown[] = [];
  if (rows.length) {
    if (onConflictDoUpdate)
      refuseRepeats(table, rows, [onConflictDoUpdate.target].flat());

    // what the conflict and returning clauses add to every statement
    const allDefaults = Object.fromEntries(
      Object.keys(getColumns(table)).map((key) => [key, sql`default`]),
    ) as PgInsertValue<T>;
    const fixed = build([allDefaults]).toSQL().params.length;

    // every batch is planned before the first is sent
    for (const batch of split(table, rows, max, fixed)) {
      const returned = await build(batch);
      if (returning) for (const row of returned as unknown[]) results.push(row);
    }
  }
  return returning ? results : undefined;
}

export type ParameterGuardOptions = {
  /**
   * What happens to a statement over the limit. `"throw"` stops it, for tests.
   * `"warn"` lets it run and logs it once, however many rows it holds. A
   * function is called each time, and what it throws stops the statement.
   */
  onExceeded:
    | "throw"
    | "warn"
    | ((statement: { sql: string; parameters: number }) => void);
  /** The most parameters allowed, 1 to 65,535. Default 10,000. */
  maxParameters?: number;
  /** Another logger, which still gets every statement, before `onExceeded`. */
  logger?: Logger;
};

/**
 * A Drizzle `logger` that reports statements with too many parameters. The
 * handler gets the count, never the values.
 */
export function parameterGuard(options: ParameterGuardOptions): Logger {
  const { logger } = options;
  const max = checkMax(options.maxParameters);
  const onExceeded =
    typeof options.onExceeded === "function"
      ? options.onExceeded
      : report(options.onExceeded, max);
  return {
    logQuery(query, params) {
      logger?.logQuery(query, params);
      if (params.length > max)
        onExceeded({ sql: query, parameters: params.length });
    },
  };
}

/** How many statements `"warn"` remembers, and how much of each. */
const REMEMBERED = 500;
const KEY_LENGTH = 2_000;

function report(mode: "throw" | "warn", max: number) {
  const warned = new Set<string>();
  return ({ sql, parameters }: { sql: string; parameters: number }) => {
    const message = `a statement has ${parameters} parameters, over the limit of ${max}: ${sql.slice(0, 300)}`;
    if (mode === "throw") throw new Error(message);
    // its different words in order: more rows only repeat them
    const words = new Set(sql.split(/[\s,()]+|\$\d+/));
    const key = [...words].join(" ").slice(0, KEY_LENGTH);
    if (warned.has(key)) return;
    if (warned.size === REMEMBERED) warned.clear();
    warned.add(key);
    console.warn(message);
  };
}

function checkMax(max = DEFAULT_MAX): number {
  if (!Number.isInteger(max) || max < 1 || max > POSTGRES_MAX)
    throw new RangeError(
      `maxParameters must be a whole number from 1 to ${POSTGRES_MAX}`,
    );
  return max;
}

const dialect = new PgDialect();

function split<T extends PgTable>(
  table: T,
  rows: readonly PgInsertValue<T>[],
  max: number,
  fixed: number,
): PgInsertValue<T>[][] {
  const columns = Object.entries(getColumns(table));
  const batches: PgInsertValue<T>[][] = [];
  let batch: PgInsertValue<T>[] = [];
  let used = fixed;
  for (const [index, row] of rows.entries()) {
    const cells = row as Record<string, unknown>;
    // one parameter a column, except where a value is SQL and may hold several
    let size = columns.length;
    for (const [key, column] of columns) {
      const value = cells[key];
      if (is(value, SQL) || (value != null && is(column, PgCustomColumn)))
        size +=
          dialect.sqlToQuery(sql`${sql.param(value, column)}`).params.length -
          1;
    }
    if (fixed + size > max)
      throw new RangeError(
        `row ${index} needs ${fixed + size} parameters, over the limit of ${max}`,
      );
    if (used + size > max) {
      batches.push(batch);
      batch = [];
      used = fixed;
    }
    batch.push(row);
    used += size;
  }
  batches.push(batch);
  return batches;
}

/**
 * Postgres refuses an upsert that meets one row twice, but only within a
 * statement: split in two, the last would win in silence. So the same rows
 * are refused here whatever the batch size.
 */
function refuseRepeats<T extends PgTable>(
  table: T,
  rows: readonly PgInsertValue<T>[],
  target: IndexColumn[],
): void {
  const columns = Object.entries(getColumns(table)).filter(([, column]) =>
    target.some(({ name }) => name === column.name),
  );
  // not a column of this table: Postgres says so better
  if (columns.length < target.length) return;
  const seen = new Map<string, number>();
  for (const [index, row] of rows.entries()) {
    const values = columns.map(([key, column]) => {
      const value = (row as Record<string, unknown>)[key];
      return value == null || is(value, SQL)
        ? undefined
        : column.mapToDriverValue(value);
    });
    // null never conflicts, and only Postgres knows a default or an expression
    if (values.some((value) => value == null || is(value, SQL))) continue;
    const id = JSON.stringify(
      values.map((v) => (typeof v === "object" ? JSON.stringify(v) : `${v}`)),
    );
    const first = seen.get(id);
    if (first !== undefined)
      throw new Error(
        `rows ${first} and ${index} have the same conflict target (${columns.map(([key]) => key).join(", ")})`,
      );
    seen.set(id, index);
  }
}
