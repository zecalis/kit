# CLAUDE.md

**kit** (`zecalis/kit`): small TypeScript packages, published to npm as `@zecalis/*`.

## This repo is public

Code, commits, branches, PRs, issues and pictures can be read by anyone, and cannot be taken back.

- Never write a customer, a person, an internal plan, a ledger id or a private repo's name.
- Never use a real screen, document or record as an example or a fixture. Make one up.
- Never copy git history from another repo. Bring the files only.

## What goes in

A package knows no product (no product name, route, table or sign-in) and has its own tests here.
It enters by either door:

1. **Two users.** Two real projects use it, or it is planned for a second one.
2. **A foundation**, with one user, when all four hold:
   - every app on the same stack will meet the problem;
   - forgetting it damages data or safety, or is costly to retrofit;
   - its rule can be stated without naming a business;
   - its surface is small and was tried on real work in at least one app.

A package that still has one user after three months is reviewed, and moves back to that project if
no second user is coming.

One package does one job. There is no `utils` package.

## Packages

- `packages/<name>/src/index.ts` is the public surface. Leave out what no project uses.
- A library whose types appear in the API (`zod`, `decimal.js`) is a peer dependency.
- Use web-standard APIs, so a package runs in Node, Bun, browsers and Workers. A package that
  cannot says so in its README.
- A change in what a function returns raises the version. Projects pin exact versions.

## Checks and git

- `bun run gate`: typecheck, lint, tests, and an install of the packed packages.
- One branch per PR; create it with `git switch -c`. PR titles follow Conventional Commits.
- Only the owner merges and publishes.
- Release: raise the version in a PR; after the merge the owner runs the `release` workflow on
  `main` (npm trusted publishing). A new package: first version by hand, then add it to
  `release.yml` and set its trusted publisher on npm.
