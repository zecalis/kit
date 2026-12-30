import type {
  AuthContext,
  BetterAuthPlugin,
  DBAdapter,
  DBTransactionAdapter,
  Where,
} from "better-auth";
import {
  initGetDefaultFieldName,
  initGetDefaultModelName,
} from "better-auth/adapters";
import {
  createAuthEndpoint,
  revokeOtherSessions,
  revokeSession,
} from "better-auth/api";

const PREFIX = "sha256:";

/** What the database holds for a session token: `sha256:` and 64 hex digits. */
export async function hashSessionToken(token: string): Promise<string> {
  const bytes = new TextEncoder().encode(token);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0"));
  return PREFIX + hex.join("");
}

/**
 * A better-auth plugin that keeps only a hash of each session token in the
 * database. Cookies, bearer tokens and better-auth itself keep the real token.
 */
export function hashedSessions(): Pick<BetterAuthPlugin, "init"> & {
  id: "hashed-sessions";
} {
  const plugin = {
    id: "hashed-sessions",
    init(ctx) {
      if (ctx.options.secondaryStorage)
        throw new Error(
          "hashed-sessions: secondaryStorage keeps session tokens in plain text",
        );
      if (ctx.hasPlugin("one-time-token"))
        throw new Error(
          "hashed-sessions: the one-time-token plugin writes session tokens to the verification table in plain text",
        );
      // in place: better-auth finds its schema check by this object, and
      // another plugin may already hold it
      hashTokens(ctx.adapter, tokenFinder(ctx));
    },
    // These two take a token from a list of sessions, which here is the stored
    // one. better-auth's own would look it up as a sign-in does and find
    // nothing, or not see which session is the current one.
    endpoints: {
      revokeSession: createAuthEndpoint(
        "/revoke-session",
        revokeSession.options,
        async (ctx) => {
          const { token } = ctx.body;
          const [own] = await ctx.context.adapter.findMany({
            model: "session",
            where: [
              { field: "token", value: token },
              { field: "userId", value: ctx.context.session.user.id },
            ],
            limit: 1,
          });
          if (own) await ctx.context.internalAdapter.deleteSession(token);
          return ctx.json({ status: true });
        },
      ),
      revokeOtherSessions: createAuthEndpoint(
        "/revoke-other-sessions",
        revokeOtherSessions.options,
        async (ctx) => {
          const { internalAdapter, session } = ctx.context;
          const current = await hashSessionToken(session.session.token);
          const sessions = await internalAdapter.listSessions(session.user.id, {
            onlyActiveSessions: true,
          });
          await Promise.all(
            sessions
              .filter(({ token }) => token !== current)
              .map(({ token }) => internalAdapter.deleteSession(token)),
          );
          return ctx.json({ status: true });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
  return plugin;
}

type Query = {
  model: string;
  where?: Where[];
  join?: unknown;
  data?: Row;
  update?: Row;
  set?: Row;
};
type Row = Record<string, unknown>;
type TokenFinder = {
  isSession: (model: string) => boolean;
  isToken: (model: string, field: string) => boolean;
};

/** Knows the session table and its token by better-auth's name or the app's. */
function tokenFinder({ adapter, tables: schema }: AuthContext): TokenFinder {
  const usePlural = adapter.options?.adapterConfig.usePlural;
  const modelName = initGetDefaultModelName({ schema, usePlural });
  const fieldName = initGetDefaultFieldName({ schema, usePlural });
  return {
    isSession: (model) => modelName(model) === "session",
    isToken: (model, field) => fieldName({ model, field }) === "token",
  };
}

const METHODS = [
  "create",
  "findOne",
  "findMany",
  "count",
  "update",
  "updateMany",
  "delete",
  "deleteMany",
  "consumeOne",
  "incrementOne",
] as const;

// an adapter without transactions hands itself to the callback
const done = new WeakSet<object>();

function hashTokens(
  adapter: DBAdapter | DBTransactionAdapter,
  find: TokenFinder,
): void {
  if (done.has(adapter)) return;
  done.add(adapter);

  for (const method of METHODS) {
    const run = adapter[method].bind(adapter) as (q: Query) => Promise<unknown>;
    const hashed = async (query: Query) => {
      if (!find.isSession(query.model)) return run(query);

      // A list of sessions gives stored tokens, and a revoke sends one back.
      // Only a delete takes it, with the plain read better-auth does before
      // each delete. A sign-in reads by findOne or with a join: there a stored
      // token is hashed again and finds nothing.
      const takesStored =
        method === "delete" ||
        method === "deleteMany" ||
        (method === "findMany" && !query.join);
      const plain = new Map<string, string>();
      const hash = async (token: unknown) => {
        if (typeof token !== "string")
          throw new Error("hashed-sessions: a session token must be a string");
        if (takesStored && token.startsWith(PREFIX)) return token;
        const stored = await hashSessionToken(token);
        plain.set(stored, token);
        return stored;
      };

      const next = { ...query };
      if (query.where)
        next.where = await Promise.all(
          query.where.map(async (clause) => {
            if (!find.isToken(query.model, clause.field)) return clause;
            const { operator = "eq", mode, value } = clause;
            if (mode === "insensitive" || !["eq", "in"].includes(operator))
              throw new Error(
                `hashed-sessions: a session token cannot be searched with ${mode === "insensitive" ? mode : operator}`,
              );
            return {
              ...clause,
              value: Array.isArray(value)
                ? await Promise.all(value.map(hash))
                : await hash(value),
            };
          }),
        );
      for (const key of ["data", "update", "set"] as const) {
        const values = query[key];
        if (values?.token !== undefined)
          next[key] = { ...values, token: await hash(values.token) };
      }

      // the caller gets back the tokens it named, and no other
      const named = (row: Row | null) => {
        const token = plain.get(row?.token as string);
        return token ? { ...row, token } : row;
      };
      const result = await run(next);
      return Array.isArray(result) ? result.map(named) : named(result as Row);
    };
    Object.assign(adapter, { [method]: hashed });
  }

  if ("transaction" in adapter) {
    const transaction = adapter.transaction.bind(adapter);
    adapter.transaction = (callback) =>
      transaction((trx) => {
        hashTokens(trx, find);
        return callback(trx);
      });
  }
}
