# @zecalis/thai-date

Bangkok dates and times, whatever timezone the device uses. A date is `"yyyy-mm-dd"`, a month
`"yyyy-mm"`, and a moment an ISO string with `+07:00`.

```ts
import { bkkDate, monthRange, parseDate } from "@zecalis/thai-date";

bkkDate(new Date("2026-10-31T17:00:00Z")); // "2026-11-01"
parseDate("1/10/2569"); // "2026-10-01"
parseDate("๑๔ พ.ค. ๖๘", "2026-12-15"); // "2025-05-14"
monthRange("2026-10").end; // "2026-11-01", exclusive
```

Without the second argument, `parseDate` reads only four-digit years and never guesses. Pass
today's date for a box a person types in. `zod` is a peer dependency.
