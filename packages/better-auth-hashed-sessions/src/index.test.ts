import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { PGlite } from "@electric-sql/pglite";
import {
  type BetterAuthOptions,
  type BetterAuthPlugin,
  betterAuth,
} from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import {
  admin,
  bearer,
  multiSession,
  oneTimeToken,
  organization,
} from "better-auth/plugins";
import { defineRelations } from "drizzle-orm";
import {
  boolean,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { hashedSessions, hashSessionToken } from "./index.js";

const date = () => timestamp({ withTimezone: true });
const user = pgTable("user", {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean().notNull(),
  image: text(),
  createdAt: date().notNull(),
  updatedAt: date().notNull(),
  role: text(),
  banned: boolean(),
  banReason: text(),
  banExpires: date(),
});
const session = pgTable("session", {
  id: text().primaryKey(),
  token: text().notNull().unique(),
  userId: text().notNull(),
  expiresAt: date().notNull(),
  createdAt: date().notNull(),
  updatedAt: date().notNull(),
  ipAddress: text(),
  userAgent: text(),
  impersonatedBy: text(),
  activeOrganizationId: text(),
});
const account = pgTable("account", {
  id: text().primaryKey(),
  accountId: text().notNull(),
  providerId: text().notNull(),
  userId: text().notNull(),
  accessToken: text(),
  refreshToken: text(),
  idToken: text(),
  accessTokenExpiresAt: date(),
  refreshTokenExpiresAt: date(),
  scope: text(),
  password: text(),
  createdAt: date().notNull(),
  updatedAt: date().notNull(),
});
const verification = pgTable("verification", {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: date().notNull(),
  createdAt: date().notNull(),
  updatedAt: date().notNull(),
});
const organizations = pgTable("organization", {
  id: text().primaryKey(),
  name: text().notNull(),
  slug: text().notNull(),
  logo: text(),
  metadata: text(),
  createdAt: date().notNull(),
});
const member = pgTable("member", {
  id: text().primaryKey(),
  organizationId: text().notNull(),
  userId: text().notNull(),
  role: text().notNull(),
  createdAt: date().notNull(),
});
const invitation = pgTable("invitation", {
  id: text().primaryKey(),
  organizationId: text().notNull(),
  email: text().notNull(),
  role: text(),
  status: text().notNull(),
  expiresAt: date().notNull(),
  createdAt: date().notNull(),
  inviterId: text().notNull(),
  uses: integer(),
});
const schema = {
  user,
  session,
  account,
  verification,
  organization: organizations,
  member,
  invitation,
};
const relations = defineRelations(schema, (r) => ({
  user: { sessions: r.many.session(), accounts: r.many.account() },
  session: { user: r.one.user({ from: r.session.userId, to: r.user.id }) },
  account: { user: r.one.user({ from: r.account.userId, to: r.user.id }) },
  member: {
    user: r.one.user({ from: r.member.userId, to: r.user.id }),
    organization: r.one.organization({
      from: r.member.organizationId,
      to: r.organization.id,
    }),
  },
  organization: {
    members: r.many.member(),
    invitations: r.many.invitation(),
  },
  invitation: {
    organization: r.one.organization({
      from: r.invitation.organizationId,
      to: r.organization.id,
    }),
  },
}));

const client = new PGlite();
const db = drizzle({ client, relations });
const time = "timestamptz";
await client.exec(`
  create table "user" (id text primary key, name text not null, email text not null unique,
    "emailVerified" boolean not null, image text, "createdAt" ${time} not null, "updatedAt" ${time} not null,
    role text, banned boolean, "banReason" text, "banExpires" ${time});
  create table session (id text primary key, token text not null unique, "userId" text not null references "user",
    "expiresAt" ${time} not null, "createdAt" ${time} not null, "updatedAt" ${time} not null, "ipAddress" text,
    "userAgent" text, "impersonatedBy" text, "activeOrganizationId" text);
  create table account (id text primary key, "accountId" text not null, "providerId" text not null,
    "userId" text not null references "user", "accessToken" text, "refreshToken" text, "idToken" text,
    "accessTokenExpiresAt" ${time}, "refreshTokenExpiresAt" ${time}, scope text, password text,
    "createdAt" ${time} not null, "updatedAt" ${time} not null);
  create table verification (id text primary key, identifier text not null, value text not null,
    "expiresAt" ${time} not null, "createdAt" ${time} not null, "updatedAt" ${time} not null);
  create table organization (id text primary key, name text not null, slug text not null, logo text,
    metadata text, "createdAt" ${time} not null);
  create table member (id text primary key, "organizationId" text not null, "userId" text not null,
    role text not null, "createdAt" ${time} not null);
  create table invitation (id text primary key, "organizationId" text not null, email text not null, role text,
    status text not null, "expiresAt" ${time} not null, "createdAt" ${time} not null, "inviterId" text not null, uses int);
`);
afterAll(() => client.close());
beforeEach(() =>
  client.exec(
    `truncate "user", session, account, verification, organization, member, invitation`,
  ),
);

const ORIGIN = "http://app.test";
const PASSWORD = "correct horse battery";
let resetToken = "";
let deleted: string[] = [];

const options = (plugins: BetterAuthPlugin[]) =>
  ({
    secret: "a secret made up for these tests only, 0123456789",
    baseURL: ORIGIN,
    logger: { disabled: true },
    telemetry: { enabled: false },
    rateLimit: { enabled: false },
    emailAndPassword: {
      enabled: true,
      revokeSessionsOnPasswordReset: true,
      // bcrypt and scrypt are not what is tested here
      password: {
        hash: async (password) => `h:${password}`,
        verify: async ({ hash, password }) => hash === `h:${password}`,
      },
      sendResetPassword: async ({ token }) => {
        resetToken = token;
      },
    },
    databaseHooks: {
      session: {
        delete: { after: async (row) => void deleted.push(row.id) },
      },
    },
    plugins,
  }) satisfies BetterAuthOptions;

const appPlugins = () => [organization(), admin(), bearer()];
const postgres = (transaction = true) =>
  drizzleAdapter(db, { provider: "pg", schema, transaction });
const auth = betterAuth({
  ...options([...appPlugins(), hashedSessions()]),
  database: postgres(),
  advanced: { database: { joins: true } },
});
// what the app ran before it had the plugin
const plainAuth = betterAuth({
  ...options(appPlugins()),
  database: postgres(),
  advanced: { database: { joins: true } },
});

type Handler = { handler: (request: Request) => Promise<Response> };

/** A browser: keeps cookies, or sends one bearer token instead. */
function browser(app: Handler = auth, bearerToken?: string) {
  const cookies = new Map<string, string>();
  const send = async (method: string, path: string, body?: unknown) => {
    const headers = new Headers({ origin: ORIGIN });
    if (body !== undefined) headers.set("content-type", "application/json");
    if (cookies.size)
      headers.set(
        "cookie",
        [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
      );
    if (bearerToken) headers.set("authorization", `Bearer ${bearerToken}`);
    const response = await app.handler(
      new Request(`${ORIGIN}/api/auth${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    for (const line of response.headers.getSetCookie()) {
      const [pair = "", ...flags] = line.split("; ");
      const [name = "", value = ""] = pair.split("=");
      if (flags.includes("Max-Age=0")) cookies.delete(name);
      else cookies.set(name, value);
    }
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  return {
    cookies,
    get: (path: string) => send("GET", path),
    post: (path: string, body: unknown = {}) => send("POST", path, body),
    /** The token the cookie carries, without its signature. */
    token: () =>
      decodeURIComponent(cookies.get("better-auth.session_token") ?? "").split(
        ".",
      )[0]!,
    signedIn: async () => (await send("GET", "/get-session")).body !== null,
  };
}
type Browser = ReturnType<typeof browser>;

async function signUp(name: string, app: Handler = auth) {
  const person = browser(app);
  const email = `${name}@example.test`;
  const answer = await person.post("/sign-up/email", {
    name,
    email,
    password: PASSWORD,
  });
  expect(answer.status).toBe(200);
  return { ...person, email, id: answer.body.user.id as string };
}
async function signIn(email: string, app: Handler = auth) {
  const person = browser(app);
  const answer = await person.post("/sign-in/email", {
    email,
    password: PASSWORD,
  });
  expect(answer.status).toBe(200);
  return person;
}
const signedIn = (...people: Browser[]) =>
  Promise.all(people.map((person) => person.signedIn()));
const stored = async () =>
  (await db.select().from(session)).map(({ token }) => token).sort();
const hashes = async (...people: Browser[]) =>
  (await Promise.all(people.map((p) => hashSessionToken(p.token())))).sort();

test("the stored form is sha256: and the hex of a known digest", async () => {
  expect(await hashSessionToken("abc")).toBe(
    "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

describe("a session", () => {
  test("is stored by hash only, and signs in, reads and signs out", async () => {
    const ann = await signUp("ann");
    const again = await signIn(ann.email);
    expect(ann.token()).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(await stored()).toEqual(await hashes(ann, again));
    const { body } = await again.get("/get-session");
    expect(body.user.email).toBe(ann.email);
    // as better-auth answers without the plugin
    expect(body.session.token).toBe(again.token());

    expect((await again.post("/sign-out")).status).toBe(200);
    expect(await stored()).toEqual(await hashes(ann));
    expect(await signedIn(ann, again)).toEqual([true, false]);
  });

  test("is refreshed under the same token", async () => {
    const ann = await signUp("ann");
    const token = ann.token();
    const soon = new Date(Date.now() + 60_000);
    await db.update(session).set({ expiresAt: soon });
    expect(await ann.signedIn()).toBe(true);
    const [row] = await db.select().from(session);
    expect(row!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 864e5);
    expect(ann.token()).toBe(token);
    expect(await stored()).toEqual(await hashes(ann));
    expect(await ann.signedIn()).toBe(true);
  });

  test("ends when it expires, and its row goes", async () => {
    const ann = await signUp("ann");
    await db.update(session).set({ expiresAt: new Date(Date.now() - 1000) });
    expect(await ann.signedIn()).toBe(false);
    expect(await stored()).toEqual([]);
  });

  test("keeps its token when a plugin updates the row", async () => {
    const ann = await signUp("ann");
    const made = await ann.post("/organization/create", {
      name: "Example",
      slug: "example",
    });
    expect(made.status).toBe(200);
    const { body } = await ann.get("/get-session");
    expect(body.session.activeOrganizationId).toBe(made.body.id);
    expect(await stored()).toEqual(await hashes(ann));
  });

  test("works with a bearer token, signed or not", async () => {
    const ann = await signUp("ann");
    const signed = ann.cookies.get("better-auth.session_token")!;
    expect(
      await signedIn(browser(auth, signed), browser(auth, ann.token())),
    ).toEqual([true, true]);
  });

  test("works with the cookie cache", async () => {
    const cached = betterAuth({
      ...options([hashedSessions()]),
      database: postgres(),
      session: { cookieCache: { enabled: true } },
    });
    const ann = await signUp("ann", cached);
    const other = await signIn(ann.email, cached);
    await db.delete(session);
    // better-auth's own trade: a cached session outlives its row
    expect(await ann.signedIn()).toBe(true);
    ann.cookies.delete("better-auth.session_data");
    expect(await ann.signedIn()).toBe(false);
    // but nothing sensitive is done with it
    expect((await other.post("/revoke-other-sessions")).status).toBe(401);
  });
});

describe("revoke", () => {
  test("the list shows stored tokens, never a real one", async () => {
    const ann = await signUp("ann");
    const other = await signIn(ann.email);
    const { body } = await ann.get("/list-sessions");
    expect(body.map((s: { token: string }) => s.token).sort()).toEqual(
      await hashes(ann, other),
    );
  });

  test("one, by the token from the list, or by the real one", async () => {
    const ann = await signUp("ann");
    const [b, c] = [await signIn(ann.email), await signIn(ann.email)];
    deleted = [];
    for (const [target, token] of [
      [b, (await hashes(b))[0]],
      [c, c.token()],
    ] as const) {
      const answer = await ann.post("/revoke-session", { token });
      expect(answer).toEqual({ status: 200, body: { status: true } });
      expect(await target.signedIn()).toBe(false);
    }
    expect(deleted).toHaveLength(2);
    expect(await ann.signedIn()).toBe(true);
  });

  test("not another person's", async () => {
    const ann = await signUp("ann");
    const bob = await signUp("bob");
    for (const token of [bob.token(), (await hashes(bob))[0]])
      await ann.post("/revoke-session", { token });
    expect(await signedIn(ann, bob)).toEqual([true, true]);
  });

  test("needs a sign-in", async () => {
    const ann = await signUp("ann");
    const token = (await hashes(ann))[0]!;
    // a leaked row, as the bearer and as the target
    const thief = browser(auth, token);
    expect((await thief.post("/revoke-session", { token })).status).toBe(401);
    expect((await thief.post("/revoke-other-sessions")).status).toBe(401);
    expect(await ann.signedIn()).toBe(true);
  });

  test("all others, and not the current one", async () => {
    const ann = await signUp("ann");
    const others = [await signIn(ann.email), await signIn(ann.email)];
    const bob = await signUp("bob");
    const answer = await ann.post("/revoke-other-sessions");
    expect(answer).toEqual({ status: 200, body: { status: true } });
    expect(await stored()).toEqual(await hashes(ann, bob));
    expect(await signedIn(ann, ...others)).toEqual([true, false, false]);
  });

  test("all others, asked with a bearer token", async () => {
    const ann = await signUp("ann");
    const other = await signIn(ann.email);
    await browser(auth, ann.token()).post("/revoke-other-sessions");
    expect(await signedIn(ann, other)).toEqual([true, false]);
  });

  test("all", async () => {
    const ann = await signUp("ann");
    const other = await signIn(ann.email);
    await ann.post("/revoke-sessions");
    expect(await stored()).toEqual([]);
    expect(await signedIn(ann, other)).toEqual([false, false]);
  });

  test("on a password reset", async () => {
    const ann = await signUp("ann");
    const other = await signIn(ann.email);
    await ann.post("/request-password-reset", { email: ann.email });
    const reset = await browser().post("/reset-password", {
      token: resetToken,
      newPassword: PASSWORD,
    });
    expect(reset.status).toBe(200);
    expect(await signedIn(ann, other)).toEqual([false, false]);
  });

  test("on a password change, which signs this browser in again", async () => {
    const ann = await signUp("ann");
    const other = await signIn(ann.email);
    const changed = await ann.post("/change-password", {
      currentPassword: PASSWORD,
      newPassword: PASSWORD,
      revokeOtherSessions: true,
    });
    expect(changed.status).toBe(200);
    expect(await signedIn(ann, other)).toEqual([true, false]);
    expect(await stored()).toEqual(await hashes(ann));
  });
});

describe("admin", () => {
  async function boss() {
    const person = await signUp("boss");
    await db.update(user).set({ role: "admin" });
    return person;
  }

  test("revokes one listed session, then all", async () => {
    const root = await boss();
    const ann = await signUp("ann");
    const other = await signIn(ann.email);
    const list = await root.post("/admin/list-user-sessions", {
      userId: ann.id,
    });
    const tokens = list.body.sessions.map((s: { token: string }) => s.token);
    expect(tokens.sort()).toEqual(await hashes(ann, other));

    const [sessionToken] = await hashes(other);
    await root.post("/admin/revoke-user-session", { sessionToken });
    expect(await signedIn(ann, other)).toEqual([true, false]);
    await root.post("/admin/revoke-user-sessions", { userId: ann.id });
    expect(await signedIn(root, ann)).toEqual([true, false]);
  });

  test("impersonates and returns to the same session", async () => {
    const root = await boss();
    const own = root.token();
    const ann = await signUp("ann");
    await root.post("/admin/impersonate-user", { userId: ann.id });
    expect((await root.get("/get-session")).body.user.id).toBe(ann.id);
    expect(root.token()).not.toBe(own);
    const during = await stored();
    expect(during).toHaveLength(3);
    expect(during.every((token) => token.startsWith("sha256:"))).toBe(true);

    const back = await root.post("/admin/stop-impersonating");
    expect(back.status).toBe(200);
    expect(root.token()).toBe(own);
    expect((await root.get("/get-session")).body.user.id).toBe(root.id);
    expect(await stored()).toEqual(await hashes(root, ann));
  });
});

describe("a value copied from the database", () => {
  test("signs nobody in: not as a bearer, not as a signed cookie", async () => {
    const ann = await signUp("ann");
    const [value] = await hashes(ann);
    const { internalAdapter, secret } = await auth.$context;
    // bearer() signs a token that has no signature, so this one is signed too
    expect(await browser(auth, value).signedIn()).toBe(false);
    // signed by someone who also has the secret
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sign = async (token: string) => {
      const bytes = new TextEncoder().encode(token);
      const mac = await crypto.subtle.sign("HMAC", key, bytes);
      return encodeURIComponent(
        `${token}.${Buffer.from(mac).toString("base64")}`,
      );
    };
    const forger = browser();
    for (const [token, works] of [
      [ann.token(), true],
      [value!, false],
    ] as const) {
      forger.cookies.set("better-auth.session_token", await sign(token));
      expect(await forger.signedIn()).toBe(works);
    }
    expect(await internalAdapter.findSession(value!)).toBeNull();
    expect(await internalAdapter.findSessions([value!])).toEqual([]);
    expect(await internalAdapter.updateSession(value!, {})).toBeNull();
    expect(await ann.signedIn()).toBe(true);
  });
});

describe("the adapter", () => {
  const where = (value: string, rest = {}) => [
    { field: "token", value, ...rest },
  ];

  test("gives back the token that was named, joined or not", async () => {
    const ann = await signUp("ann");
    const { adapter } = await auth.$context;
    const token = ann.token();
    const one = await adapter.findOne<Record<string, unknown>>({
      model: "session",
      where: where(token),
      join: { user: true },
    });
    expect(one).toMatchObject({ token, user: { id: ann.id } });
    const many = await adapter.findMany({
      model: "session",
      where: [{ field: "token", operator: "in", value: [token, "unknown"] }],
      join: { user: true },
    });
    expect(many).toMatchObject([{ token, user: { id: ann.id } }]);
    // from the other side nobody named a token
    const owner = await adapter.findOne({
      model: "user",
      where: [{ field: "id", value: ann.id }],
      join: { session: true },
    });
    expect(JSON.stringify(owner)).toContain((await hashes(ann))[0]!);
    expect(JSON.stringify(owner)).not.toContain(token);
  });

  test("hashes in every other method", async () => {
    const ann = await signUp("ann");
    const { adapter } = await auth.$context;
    const token = ann.token();
    const model = "session";
    expect(await adapter.count({ model, where: where(token) })).toBe(1);
    expect(
      await adapter.updateMany({
        model,
        where: where(token),
        update: { userAgent: "x", token: "second" },
      }),
    ).toBe(1);
    expect(await stored()).toEqual([await hashSessionToken("second")]);
    expect(
      await adapter.update<{ token: string }>({
        model,
        where: where("second"),
        update: { token: "third" },
      }),
    ).toMatchObject({ token: "third" });
    expect(await stored()).toEqual([await hashSessionToken("third")]);
    expect(
      await adapter.consumeOne<{ token: string }>({
        model,
        where: where("third"),
      }),
    ).toMatchObject({ token: "third" });
    expect(await stored()).toEqual([]);
  });

  test("refuses a search a hash cannot answer, and does not show the token", async () => {
    const { adapter } = await auth.$context;
    for (const rest of [
      { operator: "contains" },
      { operator: "starts_with" },
      { operator: "ends_with" },
      { operator: "ne" },
      { operator: "not_in" },
      { operator: "gt" },
      { mode: "insensitive" },
    ] as const) {
      const error = await adapter
        .findMany({ model: "session", where: where("private", rest) })
        .catch(String);
      expect(error).toContain("a session token cannot be searched with");
      expect(error).not.toContain("private");
    }
  });

  test("leaves the token of another table alone", async () => {
    const { internalAdapter } = await auth.$context;
    await internalAdapter.createVerificationValue({
      identifier: "i",
      value: "v",
      expiresAt: new Date(Date.now() + 1000),
    });
    expect(await internalAdapter.findVerificationValue("i")).toMatchObject({
      value: "v",
    });
  });

  test("hashes once in a transaction, and rolls back", async () => {
    const ann = await signUp("ann");
    const withoutTransactions = betterAuth({
      ...options([hashedSessions()]),
      database: postgres(false), // hands itself to the callback
    });
    for (const app of [auth, withoutTransactions]) {
      await db.delete(session);
      const { adapter } = await app.$context;
      const now = new Date();
      const data = {
        token: "inside",
        userId: ann.id,
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + 60_000),
      };
      await adapter.transaction(async (trx) => {
        await trx.create({ model: "session", data });
        expect(
          await trx.findOne<object>({
            model: "session",
            where: where("inside"),
          }),
        ).toMatchObject({ token: "inside" });
      });
      expect(await stored()).toEqual([await hashSessionToken("inside")]);
    }
    const { adapter } = await auth.$context;
    await adapter
      .transaction(async (trx) => {
        await trx.delete({ model: "session", where: where("inside") });
        throw new Error("no");
      })
      .catch(() => {});
    expect(await stored()).toHaveLength(1);
  });

  test("knows the table and column by the app's own names", async () => {
    const tables: Record<string, Record<string, unknown>[]> = {
      user: [],
      login: [],
      account: [],
      verification: [],
    };
    const renamed = betterAuth({
      ...options([hashedSessions()]),
      database: memoryAdapter(tables),
      session: { modelName: "login", fields: { token: "secret_key" } },
    });
    const ann = await signUp("ann", renamed);
    expect(await ann.signedIn()).toBe(true);
    const [value] = await hashes(ann);
    expect(tables.login).toMatchObject([{ secret_key: value }]);
    const { adapter } = await renamed.$context;
    const found = await adapter.findOne<object>({
      model: "login",
      where: [{ field: "secret_key", value: ann.token() }],
    });
    expect(found).toMatchObject({ token: ann.token() });
  });

  test("keeps better-auth's schema check", async () => {
    expect((await auth.$context).checkSchema).toBeDefined();
  });
});

describe("other plugins", () => {
  test("multi-session switches and revokes by the real token", async () => {
    const app = betterAuth({
      ...options([multiSession(), hashedSessions()]),
      database: postgres(),
    });
    const device = await signUp("ann", app);
    const first = device.token();
    await device.post("/sign-up/email", {
      name: "bob",
      email: "bob@example.test",
      password: PASSWORD,
    });
    const list = await device.get("/multi-session/list-device-sessions");
    expect(list.body).toHaveLength(2);
    const set = await device.post("/multi-session/set-active", {
      sessionToken: first,
    });
    expect(set.status).toBe(200);
    expect(device.token()).toBe(first);
    await device.post("/multi-session/revoke", { sessionToken: first });
    expect(await stored()).toEqual(await hashes(device));
    expect(device.token()).not.toBe(first);
  });

  test("what would keep a real token on the server is refused", async () => {
    const values = new Map<string, string>();
    const withStorage = betterAuth({
      ...options([hashedSessions()]),
      database: postgres(),
      secondaryStorage: {
        get: (key) => values.get(key) ?? null,
        getAndDelete: (key) => values.get(key) ?? null,
        set: (key, value) => void values.set(key, value),
        delete: (key) => void values.delete(key),
        increment: () => 1,
      },
    });
    await expect(withStorage.$context).rejects.toThrow("secondaryStorage");
    // whichever comes first
    const withOneTime = betterAuth({
      ...options([hashedSessions(), oneTimeToken()]),
      database: postgres(),
    });
    await expect(withOneTime.$context).rejects.toThrow("one-time-token");
  });
});

describe("moving an app that has sessions", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const migration = readme.match(/```sql\n([\s\S]+?)```/)![1]!;

  test("the SQL in the README keeps everyone signed in, run once or twice", async () => {
    const ann = await signUp("ann", plainAuth);
    expect(await stored()).toEqual([ann.token()]);
    await client.exec(migration);
    expect(await stored()).toEqual(await hashes(ann));

    // a session that old code wrote during the deploy
    const late = await signIn(ann.email, plainAuth);
    await client.exec(migration);
    expect(await stored()).toEqual(await hashes(ann, late));

    for (const person of [ann, late]) {
      const now = browser(auth);
      for (const [name, value] of person.cookies) now.cookies.set(name, value);
      expect(await now.signedIn()).toBe(true);
    }
  });

  test("a row in plain text signs nobody in", async () => {
    const ann = await signUp("ann", plainAuth);
    expect(await browser(auth, ann.token()).signedIn()).toBe(false);
  });

  test("old code signs out a hashed session, and takes a stored value as a token", async () => {
    const ann = await signUp("ann");
    const [value] = await hashes(ann);
    // why the README says to end the old code
    expect(await browser(plainAuth, ann.token()).signedIn()).toBe(false);
    expect(await browser(plainAuth, value).signedIn()).toBe(true);
  });
});
