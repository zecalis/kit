import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { asc, eq, inArray, type Logger, sql } from "drizzle-orm";
import {
  bigint,
  customType,
  integer,
  numeric,
  type PgInsertValue,
  type PgTable,
  pgTable,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { insertRows, parameterGuard } from "./index.js";

const items = pgTable("items", {
  id: integer().primaryKey(),
  name: text().notNull(),
  note: text().default("none"),
  tag: text().$defaultFn(() => "made"),
});
const authors = pgTable("authors", {
  id: serial().primaryKey(),
  email: text().unique(),
});
const nodes = pgTable("nodes", {
  id: integer().primaryKey(),
  parent: integer(),
});
const keyed = pgTable("keyed", {
  big: bigint({ mode: "bigint" }),
  at: timestamp({ withTimezone: true }),
  amount: numeric(),
});
const lists = pgTable("lists", { words: text().array().unique() });
const pair = customType<{ data: [number, number]; driverData: string }>({
  dataType: () => "text",
  toDriver: ([a, b]) => sql`concat(${a}::int, '/', ${b}::int)`,
  fromDriver: (value) => value.split("/").map(Number) as [number, number],
});
const pairs = pgTable("pairs", { id: integer().primaryKey(), at: pair() });
const wideKeys = Array.from({ length: 200 }, (_, i) => `c${i}`);
const wide = pgTable(
  "wide",
  Object.fromEntries(wideKeys.map((key) => [key, integer()])),
);

const client = new PGlite();
const sent: { sql: string; parameters: number }[] = [];
const logger: Logger = {
  logQuery: (query, params) =>
    void sent.push({ sql: query, parameters: params.length }),
};
const db = drizzle({ client, logger });

await client.exec(`
  create table items (id int primary key, name text not null, note text default 'none', tag text);
  create table authors (id serial primary key, email text unique);
  create table nodes (id int primary key, parent int references nodes);
  create table keyed (big bigint, at timestamptz, amount numeric, unique (big, at));
  create table lists (words text[] unique);
  create table pairs (id int primary key, at text);
  create table wide (${wideKeys.map((key) => `${key} int`).join(", ")});
`);
afterAll(() => client.close());
beforeEach(async () => {
  await client.exec(
    "truncate items, authors, nodes, keyed, lists, pairs, wide restart identity",
  );
  sent.length = 0;
});

const inserts = () =>
  sent.filter(({ sql }) => sql.startsWith("insert")).map((s) => s.parameters);
const many = (count: number, from = 0) =>
  Array.from({ length: count }, (_, i) => ({
    id: from + i,
    name: `n${from + i}`,
    note: "x",
    tag: "y",
  }));
const ids = (count: number) => Array.from({ length: count }, (_, i) => i);
const stored = () => db.select().from(items).orderBy(asc(items.id));

describe("batches", () => {
  test("fill a statement to the limit, and one row more starts another", async () => {
    await insertRows(db, items, many(5), { maxParameters: 20 });
    expect(inserts()).toEqual([20]);
    await insertRows(db, items, many(6, 5), { maxParameters: 20 });
    expect(inserts()).toEqual([20, 20, 4]);
    await insertRows(db, items, many(5, 11), { maxParameters: 19 });
    expect(inserts().slice(3)).toEqual([16, 4]);
    expect(await stored()).toEqual(many(16));
  });

  test("hold 10,000 parameters by default", async () => {
    await insertRows(db, items, many(2501));
    expect(inserts()).toEqual([10_000, 4]);
  });

  test("carry a list that one Drizzle insert cannot", async () => {
    const rows = many(16_384); // 65,536 parameters
    const direct = await db
      .insert(items)
      .values(rows)
      .catch(() => "refused");
    expect(direct).toBe("refused");
    await insertRows(db, items, rows);
    expect(await db.$count(items)).toBe(16_384);
  });

  test("send one row a statement when the table is that wide", async () => {
    const row = Object.fromEntries(wideKeys.map((key, i) => [key, i]));
    await insertRows(db, wide, [row, row], { maxParameters: 200 });
    expect(inserts()).toEqual([200, 200]);
  });

  test("refuse a row over the limit before anything is sent", async () => {
    const name = sql<string>`concat(${"a"}::text, ${"b"}::text)`;
    const rows = [...many(3), { id: 3, name, note: "x", tag: "y" }];
    const error = insertRows(db, items, rows, { maxParameters: 4 });
    await expect(error).rejects.toThrow("row 3 needs 5 parameters");
    expect(sent).toEqual([]);
  });

  test("count what SQL values and the other clauses add", async () => {
    const name = sql<string>`concat(${"a"}::text, ${"b"}::text)`;
    await insertRows(
      db,
      items,
      many(4).map((row) => ({ ...row, name })),
      {
        maxParameters: 17, // 3 for the clauses, 5 a row
        onConflictDoUpdate: {
          target: items.id,
          set: { name: "again" },
          setWhere: eq(items.note, "x"),
        },
        returning: { id: items.id, label: sql<string>`${"l"}::text` },
      },
    );
    expect(inserts()).toEqual([13, 13]);
  });

  test("count a custom column that writes SQL", async () => {
    const rows = [1, 2, 3].map((id) => ({
      id,
      at: [id, 9] as [number, number],
    }));
    await insertRows(db, pairs, rows, { maxParameters: 6 });
    expect(inserts()).toEqual([6, 3]);
    expect(await db.select().from(pairs)).toEqual(rows);
  });

  test("send nothing for no rows", async () => {
    expect(await insertRows(db, items, [])).toBeUndefined();
    expect(await insertRows(db, items, [], { returning: true })).toEqual([]);
    expect(sent).toEqual([]);
  });

  test("refuse a limit Postgres does not take", async () => {
    for (const maxParameters of [0, -1, 1.5, Number.NaN, 65_536])
      await expect(
        insertRows(db, items, many(1), { maxParameters }),
      ).rejects.toThrow(RangeError);
  });
});

test("rows with different keys are stored as by one Drizzle insert", async () => {
  const rows = [
    { id: 1, name: "a" },
    { id: 2, name: "b", note: null },
    { name: "c", id: 3, tag: "own" },
    { id: 4, name: "d", note: undefined, tag: undefined },
  ];
  await db.insert(items).values(rows);
  const direct = await stored();
  await db.delete(items);
  await insertRows(db, items, rows, { maxParameters: 8 });
  expect(await stored()).toEqual(direct);
  expect(direct.map(({ note, tag }) => [note, tag])).toEqual([
    ["none", "made"],
    [null, "made"],
    ["none", "own"],
    ["none", "made"],
  ]);
});

describe("returning", () => {
  test("gives every batch, in input order", async () => {
    const rows = many(9).reverse();
    const all = await insertRows(db, items, rows, {
      maxParameters: 8,
      returning: true,
    });
    expect(all).toEqual(rows);
    const some = await insertRows(
      db,
      authors,
      ["c", "a", "b"].map((email) => ({ email })),
      {
        maxParameters: 2,
        returning: { id: authors.id, mail: authors.email },
      },
    );
    // the types follow the selection
    const typed: { id: number; mail: string | null }[] = some;
    expect(typed).toEqual([
      { id: 1, mail: "c" },
      { id: 2, mail: "a" },
      { id: 3, mail: "b" },
    ]);
  });
});

describe("conflicts", () => {
  test("doNothing keeps the first row and returns only what it wrote", async () => {
    await insertRows(db, items, many(1, 2));
    const rows = [...many(4), { ...many(1)[0]!, name: "late" }];
    for (const onConflictDoNothing of [true, { target: items.id }] as const) {
      await db.delete(items).where(sql`${items.id} <> 2`);
      const written = await insertRows(db, items, rows, {
        maxParameters: 8,
        onConflictDoNothing,
        returning: { id: items.id },
      });
      expect(written).toEqual([{ id: 0 }, { id: 1 }, { id: 3 }]);
      expect(await stored()).toEqual(many(4));
    }
  });

  test("doUpdate writes over what is stored, in every batch", async () => {
    await insertRows(db, items, many(5));
    const rows = many(6).map((row) => ({ ...row, name: "new" }));
    const written = await insertRows(db, items, rows, {
      maxParameters: 8,
      onConflictDoUpdate: {
        target: items.id,
        set: { name: sql`excluded.name` },
      },
      returning: true,
    });
    expect(written).toEqual(rows);
    expect(await stored()).toEqual(rows);
  });

  test("doUpdate refuses the same target twice, whatever the batch size", async () => {
    const onConflictDoUpdate = {
      target: items.id,
      set: { name: sql`excluded.name` },
    };
    const rows = [...many(4), { ...many(1)[0]!, name: "late" }];
    // the rule being kept: Postgres refuses it in one statement
    const direct = await db
      .insert(items)
      .values(rows)
      .onConflictDoUpdate(onConflictDoUpdate)
      .catch((error) => String(error.cause));
    expect(direct).toContain("cannot affect row a second time");
    sent.length = 0;
    for (const maxParameters of [4, 8, 10_000]) {
      const error = await insertRows(db, items, rows, {
        maxParameters,
        onConflictDoUpdate,
      }).catch(String);
      await expect(error).toBe(
        "Error: rows 0 and 4 have the same conflict target (id)",
      );
    }
    expect(sent).toEqual([]);
  });

  test("doUpdate compares every target column, by its stored form", async () => {
    const onConflictDoUpdate = {
      target: [keyed.big, keyed.at],
      set: { amount: sql`excluded.amount` },
    };
    const at = (ms: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, 0, ms));
    const row = { big: 1n, at: at(1), amount: "1" };
    await insertRows(
      db,
      keyed,
      [
        row,
        { ...row, at: at(2) },
        { ...row, big: 2n },
        { ...row, at: null },
        { ...row, at: null }, // null is never equal to null
      ],
      { maxParameters: 3, onConflictDoUpdate },
    );
    expect(await db.$count(keyed)).toBe(5);
    await expect(
      insertRows(db, keyed, [row, { ...row, at: at(1), amount: "2" }], {
        onConflictDoUpdate,
      }),
    ).rejects.toThrow("rows 0 and 1");
    // refused even though a partial index may cover only one of them
    await expect(
      insertRows(db, keyed, [row, { ...row, amount: "2" }], {
        onConflictDoUpdate: {
          ...onConflictDoUpdate,
          targetWhere: eq(keyed.amount, "1"),
        },
      }),
    ).rejects.toThrow("rows 0 and 1");
    // one text when joined, two different lists
    await insertRows(db, lists, [{ words: ["a,b"] }, { words: ["a", "b"] }], {
      maxParameters: 2,
      onConflictDoUpdate: { target: lists.words, set: { words: ["z"] } },
    });
    expect(await db.$count(lists)).toBe(2);
  });
});

describe("transactions", () => {
  const rows = [...many(4), ...many(1)]; // the last row repeats a key

  test("the caller's transaction takes back the earlier batches", async () => {
    const failed = await db
      .transaction((tx) => insertRows(tx, items, rows, { maxParameters: 8 }))
      .catch(() => "failed");
    expect(failed).toBe("failed");
    expect(inserts()).toEqual([8, 8, 4]);
    expect(await stored()).toEqual([]);
  });

  test("without one, the earlier batches stay", async () => {
    await insertRows(db, items, rows, { maxParameters: 8 }).catch(() => {});
    expect(await stored()).toEqual(many(4));
  });

  test("a row must come after the row it points to, once split", async () => {
    const childFirst = [
      { id: 1, parent: 2 },
      { id: 2, parent: null },
    ];
    await insertRows(db, nodes, childFirst);
    await db.delete(nodes);
    await expect(
      insertRows(db, nodes, childFirst, { maxParameters: 2 }),
    ).rejects.toThrow();
  });
});

describe("parameterGuard", () => {
  const seen: unknown[] = [];
  beforeEach(() => {
    seen.length = 0;
  });

  test("is silent at the limit and reports one over, without values", () => {
    const guard = parameterGuard({
      maxParameters: 2,
      onExceeded: (...args) => void seen.push(args),
    });
    guard.logQuery("select $1, $2", ["secret", "secret"]);
    expect(seen).toEqual([]);
    guard.logQuery("select $1, $2, $3", ["secret", "secret", "secret"]);
    expect(seen).toEqual([[{ sql: "select $1, $2, $3", parameters: 3 }]]);
  });

  test("allows 10,000 by default", () => {
    const guard = parameterGuard({ onExceeded: (s) => void seen.push(s) });
    guard.logQuery("a", Array(10_000).fill(0));
    guard.logQuery("b", Array(10_001).fill(0));
    expect(seen).toEqual([{ sql: "b", parameters: 10_001 }]);
  });

  test("stops the statement when the handler throws, after the other logger", async () => {
    const guarded = drizzle({
      client,
      logger: parameterGuard({
        logger,
        maxParameters: 8,
        onExceeded: ({ parameters }) => {
          throw new Error(`${parameters} parameters`);
        },
      }),
    });
    await insertRows(guarded, items, many(4), { maxParameters: 8 });
    const direct = await guarded.insert(items).values(many(3, 4)).catch(String);
    expect(direct).toBe("Error: 12 parameters");
    expect(inserts()).toEqual([8, 8, 12]);
    expect(await stored()).toEqual(many(4));
  });

  test('"throw" stops the statement, without its values', async () => {
    const guarded = drizzle({
      client,
      logger: parameterGuard({ maxParameters: 8, onExceeded: "throw" }),
    });
    await guarded.insert(items).values(many(2));
    const error = await guarded.insert(items).values(many(3, 2)).catch(String);
    expect(error).toStartWith(
      'Error: a statement has 12 parameters, over the limit of 8: insert into "items"',
    );
    expect(error).not.toContain("n2");
    expect(await stored()).toEqual(many(2));
  });

  test('"warn" lets it run and logs each statement once, whatever its rows', async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const guarded = drizzle({
        client,
        logger: parameterGuard({ maxParameters: 8, onExceeded: "warn" }),
      });
      const note = sql<string>`upper(${"secret"}::text)`;
      let from = 0;
      for (const rows of [3, 3, 4, 50]) {
        await guarded.insert(items).values(many(rows, from));
        from += rows;
      }
      expect(warn).toHaveBeenCalledTimes(1);
      // other statements on the same table, each with its own row counts
      for (const rows of [5, 6]) {
        await guarded
          .insert(items)
          .values(many(rows, from).map((row) => ({ ...row, note })));
        from += rows;
      }
      expect(warn).toHaveBeenCalledTimes(2);
      for (const size of [9, 10])
        await guarded
          .select()
          .from(items)
          .where(inArray(items.id, ids(size)));
      expect(warn).toHaveBeenCalledTimes(3);
      expect(warn.mock.calls.join()).not.toContain("secret");
      expect(await db.$count(items)).toBe(from);
    } finally {
      warn.mockRestore();
    }
  });

  test('"warn" does not remember without end', () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const guard = parameterGuard({ maxParameters: 1, onExceeded: "warn" });
      const log = (i: number) => guard.logQuery(`select t${i}`, [1, 2]);
      for (let i = 0; i < 500; i++) log(i);
      log(0);
      expect(warn).toHaveBeenCalledTimes(500);
      log(500);
      log(0); // forgotten, so said again
      expect(warn).toHaveBeenCalledTimes(502);
    } finally {
      warn.mockRestore();
    }
  });

  test("refuses a limit Postgres does not take", () => {
    expect(() =>
      parameterGuard({ maxParameters: 65_536, onExceeded() {} }),
    ).toThrow(RangeError);
  });
});

// Checked by `tsc`, never run.
export function types() {
  const rows = many(1);
  // @ts-expect-error: a column is missing
  insertRows(db, items, [{ id: 1 }]);
  // @ts-expect-error: one conflict mode at a time
  insertRows(db, items, rows, {
    onConflictDoNothing: true,
    onConflictDoUpdate: { target: items.id, set: { name: "a" } },
  });
  insertRows(db, items, rows, {
    // @ts-expect-error: not a column of the table
    onConflictDoUpdate: { target: items.id, set: { nope: "a" } },
  });
  // a transaction narrowed to what an app lets its code use
  type Narrow = Pick<typeof db, "select" | "insert" | "update" | "delete">;
  const narrow = (tx: Narrow): Promise<{ id: number }[]> =>
    insertRows(tx, items, rows, { returning: { id: items.id } });
  db.transaction(narrow);
  // a helper that knows no table can pass one on
  return <T extends PgTable>(table: T, list: PgInsertValue<T>[]) =>
    insertRows(db, table, list);
}
