import {
  afterAll,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright";
import { chromium } from "playwright";
import { type Scene, type ShotsOptions, takeShots } from "./index.js";

setDefaultTimeout(30_000);

const PAGES: Record<string, string> = {
  "/": "<h1>Home</h1><button onclick=\"document.body.append('open')\">Open</button>",
  "/tall": '<h1>Tall</h1><div style="height:2000px"></div>',
  "/wide": '<h1>Wide</h1><div style="width:600px;height:9px"></div>',
  "/logs": '<h1>Logs</h1><script>console.error("made-up error")</script>',
  "/throws": '<h1>Throws</h1><script>throw new Error("broke")</script>',
  "/asks": '<h1>Asks</h1><script>fetch("/api/missing")</script>',
  "/offline":
    '<h1>Offline</h1><script>fetch("http://127.0.0.1:9/x").catch(() => {})</script>',
};

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let origin: string;
let out: string;

beforeAll(async () => {
  browser = await chromium.launch();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/sign-in")
        return new Response("ok", {
          headers: { "set-cookie": `who=${req.headers.get("x-who")}; Path=/` },
        });
      const body =
        pathname === "/me"
          ? `<h1>${req.headers.get("cookie") ?? "signed out"}</h1>`
          : PAGES[pathname];
      if (!body) return new Response(null, { status: 404 });
      return new Response(
        `<!doctype html><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,">${body}`,
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
});

afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
});

beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), "kit-shots-"));
  return () => rmSync(out, { recursive: true, force: true });
});

const take = (scenes: Scene[], more: Partial<ShotsOptions> = {}) =>
  takeShots({ browser, origin, out, scenes, ...more });

/** Width and height, from the head of a PNG file. */
const size = (name: string) => {
  const png = readFileSync(join(out, name));
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
};

test("takes the whole page on a phone and a desktop, at twice the size", async () => {
  const shots = await take([{ name: "tall", path: "/tall" }]);
  expect(shots.map(({ view, problems }) => [view, problems])).toEqual([
    ["phone", []],
    ["desktop", []],
  ]);
  expect(size("tall-phone.png")[0]).toBe(750);
  expect(size("tall-phone.png")[1]).toBeGreaterThan(4000);
  expect(size("tall-desktop.png")[0]).toBe(2560);
});

test("says what is wrong with a page, and goes on to the next", async () => {
  const shots = await take([
    { name: "wide", path: "/wide" },
    { name: "logs", path: "/logs" },
    { name: "throws", path: "/throws" },
    { name: "asks", path: "/asks" },
    { name: "offline", path: "/offline" },
    { name: "home", path: "/" },
  ]);
  const of = (scene: string, view = "desktop") =>
    shots.find((s) => s.scene === scene && s.view === view)?.problems;
  expect(of("wide", "phone")?.join()).toMatch(/^scrolls \d+px sideways$/);
  expect(of("wide")).toEqual([]);
  expect(of("logs")).toEqual(["made-up error"]);
  expect(of("throws")).toEqual(["broke"]);
  expect(of("asks")).toEqual(["404 /api/missing"]);
  expect(of("offline")?.join()).toContain("http://127.0.0.1:9/x");
  expect(of("home")).toEqual([]);
});

test("an answer the scene expects is not a problem", async () => {
  const shots = await take([
    { name: "asks", path: "/asks", expect: ["404 /api/missing"] },
  ]);
  expect(shots.flatMap(({ problems }) => problems)).toEqual([]);
});

test("runs ready, then act, then check, and a step that fails is a problem", async () => {
  const steps: string[] = [];
  const views = { small: { viewport: { width: 320, height: 500 } } };
  const [fine, stuck] = await take(
    [
      {
        name: "open",
        path: "/",
        act: async (page) => {
          steps.push("act");
          await page.getByRole("button", { name: "Open" }).click();
        },
      },
      {
        name: "stuck",
        path: "/",
        act: async () => {
          throw new Error("no such button\n  at a stack");
        },
      },
    ],
    {
      views,
      ready: async (page) => {
        steps.push("ready");
        await page.locator("h1").waitFor();
      },
      check: async (page) => {
        steps.push("check");
        return [`saw ${await page.locator("body").innerText()}`];
      },
    },
  );
  expect(steps).toEqual(["ready", "act", "check", "ready"]);
  expect(fine?.problems.join()).toMatch(/^saw Home[\s\S]*open$/);
  expect(stuck?.problems).toEqual(["Error: no such button"]);
  expect(existsSync(stuck?.file as string)).toBe(false);
});

test("signs in once for each person, and a scene without one is signed out", async () => {
  const calls: string[] = [];
  const seen: string[] = [];
  await take(
    [
      { name: "a", path: "/me", as: "ann" },
      { name: "b", path: "/me", as: "bob" },
      { name: "a-again", path: "/me", as: "ann" },
      { name: "nobody", path: "/me" },
    ],
    {
      views: { small: { viewport: { width: 320, height: 500 } } },
      signIn: async (context, as) => {
        calls.push(as);
        await context.request.get("/sign-in", { headers: { "x-who": as } });
      },
      check: async (page) => {
        seen.push(await page.locator("h1").innerText());
        return [];
      },
    },
  );
  expect(calls).toEqual(["ann", "bob"]);
  expect(seen).toEqual(["who=ann", "who=bob", "who=ann", "signed out"]);
});

test("a full run removes old pictures only; a part of it removes none", async () => {
  for (const name of ["gone-phone.png", "logo.png", "notes.md"])
    writeFileSync(join(out, name), "");
  const scenes = [
    { name: "home", path: "/" },
    { name: "tall", path: "/tall" },
  ];
  await take(scenes, { only: ["hom"] });
  expect(readdirSync(out).sort()).toEqual([
    "gone-phone.png",
    "home-desktop.png",
    "home-phone.png",
    "logo.png",
    "notes.md",
  ]);
  await take(scenes);
  expect(readdirSync(out).sort()).toEqual([
    "home-desktop.png",
    "home-phone.png",
    "logo.png",
    "notes.md",
    "tall-desktop.png",
    "tall-phone.png",
  ]);
});

test("refuses a wrong list of scenes before it removes a picture", async () => {
  writeFileSync(join(out, "home-phone.png"), "");
  const home = { name: "home", path: "/" };
  await expect(take([home], { only: ["zzz"] })).rejects.toThrow(
    "there are: home",
  );
  await expect(take([home, home])).rejects.toThrow("two scenes are named home");
  await expect(take([{ name: "../up", path: "/" }])).rejects.toThrow("slash");
  await expect(take([{ ...home, as: "ann" }])).rejects.toThrow("give signIn");
  expect(existsSync(join(out, "home-phone.png"))).toBe(true);
});
