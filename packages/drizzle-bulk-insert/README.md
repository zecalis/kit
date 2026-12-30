# @zecalis/drizzle-bulk-insert

Postgres takes at most 65,535 parameters in a statement, and an insert uses one for each column of
each row. `insertRows` splits a list of any length with [Drizzle](https://orm.drizzle.team);
`parameterGuard` finds the statements that grew too large elsewhere.

```ts
import { insertRows, parameterGuard } from "@zecalis/drizzle-bulk-insert";
import { sql } from "drizzle-orm";

const db = drizzle({
  client,
  logger: parameterGuard({
    onExceeded: process.env.NODE_ENV === "test" ? "throw" : "warn",
  }),
});

const ids = await db.transaction((tx) =>
  insertRows(tx, books, rows, {
    onConflictDoUpdate: {
      target: books.isbn,
      set: { title: sql`excluded.title` },
    },
    returning: { id: books.id }, // or `true` for every column
  }),
);
```

**`insertRows` opens no transaction.** Pass one, as above, for all-or-nothing. With a plain `db`,
the statements before a failed one stay written.

## insertRows

- A statement holds up to `maxParameters` (default 10,000), counted from the table's columns, SQL
  values and the other clauses. A row that alone needs more is refused before anything is sent. A
  `$defaultFn` that returns SQL counts as one parameter.
- No rows, no statement. Rows with different keys work as in one Drizzle insert: a missing key
  takes the column's default.
- `onConflictDoNothing` (`true`, or a target) keeps the first of two rows with one key.
- `onConflictDoUpdate` refuses two rows with one target, before anything is sent. Postgres refuses
  them within a statement; across statements the last would win in silence.
  - Values are compared as they are sent. Two that only Postgres finds equal (`citext`, `1.0` and
    `1`, a default, an SQL value) are not seen: in different statements, the last wins.
  - With `targetWhere`, two rows with one target are refused even if the index covers only one.
- `returning` gives the rows of every statement, in input order. Postgres keeps that order in
  practice but does not promise it. Rows that a conflict or `setWhere` skipped are missing, so do
  not match results to input by position.
- A row that points to another row of the list must come after it, unless the foreign key is
  deferred. Statement triggers fire once for each statement.

## parameterGuard

A Drizzle `logger` that acts on a statement over `maxParameters` (default 10,000). `onExceeded` is:

- `"throw"`, for tests: the statement stops before it reaches the database.
- `"warn"`, elsewhere: the statement runs, and `console.warn` names it once in the process, whatever
  its number of rows. It remembers 500 statements, then starts again.
- a function, called each time with the statement text and the count. What it throws stops the
  statement.

None of them is given the values. The app decides which one; the package reads no environment. Pass
your own `logger` to keep it: it still gets every statement, values included.

`drizzle-orm` is a peer dependency, from `1.0.0-rc.4`; 0.x is not supported. Postgres only.
