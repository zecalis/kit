# @zecalis/money

Amounts travel as strings (`"1200.50"`) and are worked out with
[decimal.js](https://github.com/MikeMcl/decimal.js), never `Number`.

```ts
import { amountSchema, sum, toAmount, vatAt } from "@zecalis/money";

toAmount(sum(["0.1", "0.2"])); // "0.30"
toAmount(vatAt("0.50", 7)); // "0.04", rounded half-up
amountSchema.safeParse("1,200").success; // false
```

`amountSchema` accepts what a Postgres `numeric(14,2)` column holds. `decimal.js` and `zod` are
peer dependencies, so your app and this package share one copy.
