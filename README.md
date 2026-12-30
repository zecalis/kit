# kit

Small TypeScript packages shared by zecalis projects. We build them for our own use: you are
welcome to use them, but we do not promise support or a stable API before 1.0.

| Package                                                                        | What it does                                                               |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| [`@zecalis/money`](packages/money)                                             | Exact amounts as strings and `Decimal`: validate, add, round to two places |
| [`@zecalis/thai-date`](packages/thai-date)                                     | Bangkok dates and times, Buddhist years, Thai digits and month names       |
| [`@zecalis/shots`](packages/shots)                                             | Pictures of every page of a web app, and what is wrong with each page      |
| [`@zecalis/drizzle-bulk-insert`](packages/drizzle-bulk-insert)                 | Any number of rows into Postgres with Drizzle, under the parameter limit   |
| [`@zecalis/better-auth-hashed-sessions`](packages/better-auth-hashed-sessions) | Only a hash of better-auth session tokens in the database                  |

## Work on it

```bash
bun install
(cd packages/shots && bunx playwright install chromium) # once, for its tests
bun run gate
```

`gate` runs the type check, lint and tests, then packs each package and imports it in Node and Bun.

## Licence

MIT
