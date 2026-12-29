// Opens each scene of a running web app in each view, saves a picture, and says
// what is wrong with the page: it scrolls sideways, logs an error, or gets an
// answer it should not.
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
  Page,
  ViewportSize,
} from "playwright";

/** Playwright's context options for one kind of screen. */
export type View = BrowserContextOptions & { viewport: ViewportSize };

export const VIEWS = {
  // a touch screen, which can set the size of buttons and fields
  phone: {
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: true,
  },
  desktop: { viewport: { width: 1280, height: 900 } },
} satisfies Record<string, View>;

export type Scene<As extends string = string> = {
  /** Names the picture: `<name>-<view>.png`. */
  name: string;
  path: string;
  /** Signed in as this one; signed out without it. */
  as?: As;
  /** Steps before the picture. */
  act?: (page: Page) => Promise<unknown>;
  /** Answers of 400 and up that belong to this scene, as "401 /api/x". */
  expect?: string[];
};

export type ShotsOptions<As extends string = string> = {
  /** Playwright's browser. The caller launches it and closes it. */
  browser: Browser;
  /** Where the app runs, as "http://127.0.0.1:3000". */
  origin: string;
  /** The folder for the pictures. */
  out: string;
  scenes: readonly Scene<As>[];
  /** Only the scenes whose name has one of these words; all when empty. */
  only?: readonly string[];
  /** Default: `VIEWS`, a phone and a desktop. */
  views?: Record<string, View>;
  /** For every view, such as `locale` and `timezoneId`. A view's own win. */
  context?: BrowserContextOptions;
  /** Signs a new context in. Called once for each `as`, not for each scene. */
  signIn?: (context: BrowserContext, as: As) => Promise<unknown>;
  /** Waits until a page is drawn, before the scene's `act`. */
  ready?: (page: Page) => Promise<unknown>;
  /** The app's own checks, after `act`: returns what is wrong. */
  check?: (page: Page) => Promise<string[]>;
};

export type Shot = {
  scene: string;
  view: string;
  file: string;
  /** Empty when the page is fine. With one, `file` may not have been written. */
  problems: string[];
};

type Session = Awaited<ReturnType<BrowserContext["storageState"]>>;

function pick<As extends string>(
  scenes: readonly Scene<As>[],
  only: readonly string[],
) {
  const names = scenes.map(({ name }) => name);
  for (const [i, name] of names.entries()) {
    if (/[\\/]/.test(name)) throw new Error(`scene name has a slash: ${name}`);
    if (names.indexOf(name) !== i)
      throw new Error(`two scenes are named ${name}`);
  }
  const picked = scenes.filter(
    ({ name }) => !only.length || only.some((word) => name.includes(word)),
  );
  if (!picked.length)
    throw new Error(`no such scene; there are: ${names.join(", ")}`);
  return picked;
}

/** Removes the pictures of these views and leaves every other file. */
function clear(out: string, views: string[]) {
  let files: string[] = [];
  try {
    files = readdirSync(out);
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") throw error;
  }
  for (const file of files)
    if (views.some((view) => file.endsWith(`-${view}.png`)))
      rmSync(join(out, file));
}

async function signInAll<As extends string>(
  { browser, origin, signIn, context }: ShotsOptions<As>,
  scenes: Scene<As>[],
) {
  const sessions = new Map<As, Session>();
  for (const as of new Set(scenes.flatMap((scene) => scene.as ?? []))) {
    if (!signIn) throw new Error(`a scene is signed in as ${as}: give signIn`);
    const signedIn = await browser.newContext({ ...context, baseURL: origin });
    try {
      await signIn(signedIn, as);
      sessions.set(as, await signedIn.storageState());
    } finally {
      await signedIn.close();
    }
  }
  return sessions;
}

/** Takes one picture, and returns what is wrong with the page. */
async function shoot<As extends string>(
  options: ShotsOptions<As>,
  scene: Scene<As>,
  view: View,
  session: Session | undefined,
  file: string,
) {
  const context = await options.browser.newContext({
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
    ...options.context,
    ...view,
    baseURL: options.origin,
    storageState: session,
  });
  context.setDefaultTimeout(10_000);
  const problems: string[] = [];
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => problems.push(error.message));
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const text = message.text();
      // an answer of 400 and up is reported below, with its address
      if (text.includes("the server responded with a status of")) return;
      problems.push(
        text.startsWith("Failed to load")
          ? `${text} ${message.location().url}`
          : text,
      );
    });
    page.on("response", (res) => {
      const answer = `${res.status()} ${new URL(res.url()).pathname}`;
      if (res.status() >= 400 && !scene.expect?.includes(answer))
        problems.push(answer);
    });
    await page.goto(scene.path, { waitUntil: "networkidle" });
    await options.ready?.(page);
    await scene.act?.(page);
    await page.waitForLoadState("networkidle");
    // as text, so the types of this package need no DOM
    await page.evaluate("document.fonts.ready.then(() => undefined)");
    // against the view's width: a phone's innerWidth grows with a wide page
    const wide =
      (await page.evaluate<number>("document.documentElement.scrollWidth")) -
      view.viewport.width;
    if (wide > 0) problems.push(`scrolls ${wide}px sideways`);
    if (options.check) problems.push(...(await options.check(page)));
    // a window as tall as the page, so what sticks to its edges sits there
    const height = await page.evaluate<number>(
      "document.documentElement.scrollHeight",
    );
    await page.setViewportSize({ width: view.viewport.width, height });
    await page.screenshot({ path: file });
  } catch (error) {
    // the first line names the step; the rest is a stack
    problems.push(String(error).split("\n")[0] as string);
  } finally {
    await context.close();
  }
  return problems;
}

/**
 * Takes a picture of every scene in every view, and prints a line for each.
 * A page with a problem does not stop the rest. A wrong list of scenes or a
 * sign-in that fails throws.
 */
export async function takeShots<As extends string = string>(
  options: ShotsOptions<As>,
): Promise<Shot[]> {
  const { out, only = [], views = VIEWS } = options;
  const scenes = pick(options.scenes, only);
  const sessions = await signInAll(options, scenes);
  // a full run leaves no picture of a scene that is gone
  if (!only.length) clear(out, Object.keys(views));
  const shots: Shot[] = [];
  for (const scene of scenes)
    shots.push(
      ...(await Promise.all(
        Object.entries(views).map(async ([name, view]) => {
          const file = join(out, `${scene.name}-${name}.png`);
          const session = scene.as && sessions.get(scene.as);
          const problems = await shoot(options, scene, view, session, file);
          const lines = problems.map((problem) => `\n    ${problem}`).join("");
          console.log(
            `${problems.length ? "✗" : "✓"} ${scene.name}-${name}${lines}`,
          );
          return { scene: scene.name, view: name, file, problems };
        }),
      )),
    );
  return shots;
}
