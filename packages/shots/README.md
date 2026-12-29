# @zecalis/shots

Pictures of every page of a web app, on a phone and a desktop, for people who do not want to run
it. Each page is also checked: it must not scroll sideways, log an error, or get an answer of 400
and up.

```ts
import { takeShots } from "@zecalis/shots";
import { chromium } from "playwright";

const browser = await chromium.launch();
const shots = await takeShots({
  browser,
  origin: "http://127.0.0.1:3000",
  out: ".shots",
  only: process.argv.slice(2), // words of scene names; none = every scene
  scenes: [
    { name: "home", path: "/" },
    {
      name: "tasks-new",
      path: "/tasks",
      as: "editor",
      act: (page) => page.getByRole("button", { name: "New task" }).click(),
    },
  ],
  signIn: (context, as) =>
    context.request.post("/api/sign-in", {
      data: { user: as, password: "made-up" },
      failOnStatusCode: true,
    }),
});
await browser.close();
process.exit(shots.some(({ problems }) => problems.length) ? 1 : 0);
```

It prints a line for each picture, and what is wrong under it:

```
✓ home-phone
✗ tasks-new-phone
    scrolls 24px sideways
```

- The app must already be running, with data you can show. Starting it is your script's job.
- `ready` waits until a page is drawn; `check` adds your own checks; `views` and `context` take
  Playwright's context options (`locale`, `colorScheme`).
- `expect: ["401 /api/x"]` on a scene allows an answer that belongs to it.
- A full run removes older `<scene>-<view>.png` files from `out`, and nothing else.

Runs in Node and Bun, not in a browser. `playwright` is a peer dependency; get its browser once
with `npx playwright install chromium`. Tested with Chromium only.
