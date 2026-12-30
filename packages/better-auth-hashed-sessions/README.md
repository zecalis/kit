# @zecalis/better-auth-hashed-sessions

[better-auth](https://better-auth.com) stores session tokens as they are. Whoever reads the session
table, or a backup of it, can sign in as anyone in it when they also have the app's secret, or with
no secret when the app uses `bearer()` without `requireSignature`. With this plugin the database
holds only a hash. Cookies and bearer tokens do not change.

```ts
import { hashedSessions } from "@zecalis/better-auth-hashed-sessions";

export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: "pg", schema }),
  plugins: [hashedSessions()],
});
```

The hash is a plain SHA-256, without salt or stretching. Those protect a password, which can be
guessed; a session token is 32 random characters, which cannot.

## What changes for the app

- **`token` is the stored form (`sha256:…`) in a list of sessions** (`listSessions`, the admin
  plugin's `listUserSessions`) and in database hooks that delete one. Revoking takes it back as it
  is. To mark the current session in a list, compare `id`, not `token`.
- **A stored value never signs in.** It can only end a session: someone who has it, in an app whose
  `bearer()` does not set `requireSignature`, can sign that session out.
- `/revoke-session` and `/revoke-other-sessions` are the plugin's own. better-auth's would answer
  `status: true` and leave the sessions open.
- Your own query on the session table needs `await hashSessionToken(token)`, which gives the stored
  form. Through better-auth's adapter, pass the real token. Never sign someone in from
  `adapter.findMany`: without a `join` it also finds a stored value.
- A token can be searched for only with `eq` and `in`; any other operator throws.
- `secondaryStorage` and the `one-time-token` plugin keep real tokens on the server, so better-auth
  does not start with them. `session.cookieCache` is fine: the token stays in the person's own
  cookie. As always with it, a revoked session can be read until the cache ends.

## An app that already has sessions

Without this step everyone is signed out. For Postgres, with your own table and column names:

```sql
update session
set token = 'sha256:' || encode(sha256(convert_to(token, 'UTF8')), 'hex')
where token not like 'sha256:%';
```

It can run again: hashed rows are left alone. The column must hold 71 characters.

Old code cannot read a hashed row and new code cannot read a plain one, and either clears the
cookie of a session it does not find. So a person whose request meets the wrong one is signed out,
and signs in again:

1. Stop the old code, run the SQL, start the new code: nobody is signed out.
2. In a rolling deploy, run it when the new code starts to serve, and **again when the last old
   process has ended**: that hashes the sessions old code wrote meanwhile. Whoever used the app in
   between may be signed out.

Until the old code has ended, and after a rollback to it, a stored value is a working token there.
Older backups still hold real tokens: delete them, or revoke the sessions they hold.

## Limits

Tested with better-auth 1.7.6, the `organization`, `admin`, `bearer` and `multi-session` plugins, and
Drizzle on Postgres (PGlite). Another plugin that copies a session token into a table of its own is
not covered. `better-auth` is a peer dependency, 1.7.x from 1.7.6: this relies on how it reads and
deletes sessions, so run your own sign-in and revoke tests when you raise it.
