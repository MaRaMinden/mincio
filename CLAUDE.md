# CLAUDE.md – working on mincio

mincio is a minimal, fast, self-hosted Notion alternative for a team of up to 10 people.
Simple beats clever: build exactly what SPEC.md asks for, nothing more. Keep this file up to date when conventions change.

## The contract

- `SPEC.md` is the only source of truth. Every requirement has an ID (`PG-3`, `DB-5`, …), a milestone and checks.
- Each requirement ID outside the NF table has one GitHub issue, titled `ID · Name` (e.g. `PG-1 · Page tree`), in its GitHub milestone (`M1 · Collaborative pages`, …), with the requirement's text and checks from SPEC.md as the body. A new ID in SPEC.md gets its issue with `gh issue create --milestone`.
- A requirement proposed for later can exist as an issue first, its body starting "Proposed; not in SPEC.md yet"; the PR that builds it adds the requirement to SPEC.md. Until then it is not part of the contract.
- Work on one issue (one requirement ID) per pull request. If the spec is unclear or wrong, change SPEC.md in the same PR and say so in the PR description; never quietly do something else.
- Every automated check in SPEC.md becomes a test whose title starts with the ID: `test("DB-3: deleting a row hides its links", …)`.
- `manual` checks are done by a person, locally or on the team's instance (SPEC.md, "Local first"; there is no staging instance); note them in the PR description.
- Do not build things the spec lists as out of scope (CSV, Markdown download, callouts, quotes, sign-up page, …).

## Tests first

Each issue's tests are written from its SPEC.md checks before the code:

0. Before the first test run in a checkout, run `npm install` if `package-lock.json` changed since the last install (a missing package stops the e2e server with `ERR_MODULE_NOT_FOUND`), and `npm run build`: the e2e server serves the built client in `dist/client`, so an old build makes even unchanged specs fail.
1. The plan lists the test titles (one or more per check, each starting with the ID) and, for e2e tests, the roles and labels the UI will use.
2. The first commit holds only these tests. Run only the new tests once (`npx playwright test e2e/<id>.spec.ts -g "<ID>"`, `node --test --test-name-pattern "<ID>" test/<id>.test.ts`) and make sure they fail for the right reason (the feature is missing), not because of a typo or setup error.
3. Then implement until the local checks pass: `npm run typecheck`, `npm test`, and the e2e specs of the IDs the change touches, desktop only (`npm run build && npx playwright test e2e/<id> --project=desktop`: rebuild after every client change, or the specs test the old client; add the phone project only when the change touches phone layout). The full e2e suite, both projects, runs in CI. Run all of it locally (`npm run check`) only when the change touches shared test helpers or moves UI that many specs rely on.
4. Start runs longer than about a minute in the background and wait for the completion notice; don't poll them with `sleep`.
5. Never change a test just to make it pass. If a test was wrong, fix it and say why in the PR description.
6. Before pushing, the owner tests the change by hand (see "Local check before pushing").

## Local check before pushing

Every change that runs in the app is tried by hand on a hot-reloading dev instance after the local checks pass (see "Tests first") and before anything is pushed, so CI only runs on changes the owner has seen working.

1. Start `npm run dev` in the background in this checkout. It prints the URL to open; each checkout has its own ports, so parallel worktrees don't collide.
2. Create the accounts the change needs with `npm run user -- add <email> [name]` (two for anything collaborative or live, such as co-editing or change events). These are local test accounts: print each email and password in chat.
3. Create the data that shows the change, including its edge cases: through the app's API or a small seed script, not by editing the database by hand where the app can do it. Then open the URL in the browser pane and sign in to check the setup works.
4. Give the owner the URL, the accounts with their passwords, and step-by-step instructions for each check of the issue plus anything that changed in the plan: where to click, what to type and what should happen (for two-browser checks, say to use a second browser or a private window). Then wait. Fix what they report in the running instance (it reloads on save), re-run the affected tests, and ask again.
5. Push and open the PR only after the owner says it works. Merge `origin/main` first: if it brought no code (only docs or other non-code files), push without re-running anything; otherwise run typecheck, `npm test` and the affected e2e specs again. Then stop the dev server.

Changes that cannot be seen in the app (tests only, scripts, docs) skip this check; say so when asking to push.

## Definition of done for a PR

1. CI passes (typecheck, build, unit tests, all e2e tests); locally, the checks from "Tests first" passed before the owner's check.
2. Every check of the issue's ID has a test named with the ID, and `npm run requirements` shows the ID as `tested`.
3. UI matches the screenshot in `docs/design/` roughly (UI-1) and uses only tokens (UI-2).
4. New migrations, if any, are added and tested; old migrations are never edited.

## Commands

| Command | What it does |
| --- | --- |
| `npm install` | install dependencies (Node 24) |
| `npm run dev` | server (restarts on change) and Vite (reloads on change, proxies `/api`) on two ports picked per checkout (`DEV_PORT=<n>` overrides: server n, Vite n+1); open the URL it prints. Also separately: `dev:server` (:3000), `dev:client` (:5173) |
| `npm run user -- add <email> [name]` | create an account and print its password (also `reset-password`, `remove`) |
| `npm run typecheck` | `tsc` in strict mode, no output files |
| `npm run build` | build the client into `dist/client` |
| `npm test` | unit and mcp tests (`node:test`, `test/**/*.test.ts`); mcp tests start the server on a free port and connect an SDK client; needs a build for NF-1 |
| `npm run test:e2e` | Playwright tests in `e2e/` against a throwaway server (`scripts/e2e-server.ts`) that serves the built client, so run `npm run build` first; locally `PW_CHROME=/path/to/chrome` uses an installed Chrome. Each checkout gets its own port (from its path; `E2E_PORT` overrides), so worktrees can run e2e at the same time |
| `npm run requirements` | lists every requirement ID and whether a test names it; `-- --strict M1` fails if an automated ID up to M1 has none |
| `npm run check` | typecheck, build, unit and e2e tests and the requirement report. CI also builds and starts the Docker image and runs `requirements -- --strict M5` |

## Code conventions

- TypeScript, strict. The server runs `.ts` files directly with Node's type stripping, so use only erasable syntax: no `enum`, no `namespace`, no parameter properties. Import local files with the `.ts` extension.
- Server: Hono. Routes under `/api` need a session, except those in `PUBLIC_API_ROUTES` (`src/server/app.ts`), which the session middleware and AC-3's test both read through `isPublicApiRoute()`; AC-3's test checks every route.
- Credentials are checked in one place, `authenticate()` in `src/server/app.ts`, for `/api` and `/mcp`. It returns the user and how they proved it (`via`: session, API key or OAuth token). `/api` accepts only sessions, so an AI credential can never reach a route of the app's API that changes data, with one exception: the read-only `GET /api/pages/<id>.md` (AI-5) also accepts an API key (not an OAuth token), listed in `API_KEY_ROUTES` in `src/server/app.ts` by method and path; `/mcp` accepts all three. AI writes (AI-6) happen only through the MCP write tools, and only when `authenticate()` says `write`: an API key whose permissions include `workspace: write` (set once at creation from "Allow writing", server-only) or an OAuth token with the `write` scope (the user ticked "Also allow changes"). A session at `/mcp` only reads.
- AI sign-in (AI-2): personal API keys (`@better-auth/api-key`, prefix `mincio_`, hashed) and OAuth for chat apps (`@better-auth/mcp` with the `jwt` plugin, `cimd`). OAuth access tokens are JWTs, so `authenticate()` also checks that the user's `oauthConsent` row still exists: revoking an app in settings works on the next request. Better Auth's own endpoints (`/api/auth/api-key/*`, `/api/auth/oauth2/*`) serve settings and the consent page; they hold auth data, not workspace data, so they don't use the mutation queue. In `npm run dev`, `PUBLIC_URL` is the Vite URL (sign-in and consent pages live there; Vite also forwards `/mcp` and `/.well-known`).
- MCP: `src/server/mcp.ts`, official SDK v2 (`@modelcontextprotocol/server`), one stateless server per request for both protocol revisions. The three read tools are for every credential; the twelve write tools (AI-6, AI-7 and AI-10, logic in `src/server/write.ts`) are registered only for a credential that may write. Write tools change data through `applyMutation(db, m, userId, aiName)` and page bodies through a Hocuspocus direct connection with the context `{ ai: name }`, never around them. Targeted edits (AI-8) are worked out in `src/server/edit.ts`, inside the `transact` callback on the live document, and change only the blocks they touch. No tool deletes permanently.
- Data: SQLite through better-sqlite3, plain SQL, no ORM. Schema changes are new files `migrations/NNNN_name.sql`, run in order at startup (DS-2). Migrations are additive (REL-1): add tables and columns, never drop or rename what the previous release still reads; removing something is a later release (expand now, contract later), so a rollback of one version works. The app refuses to start on a database that holds migrations it does not know. A migration that rebuilds a referenced table (to change a CHECK, say) holds the line `-- foreign_keys: off`; `migrate()` then turns foreign keys off around it and checks them before committing.
- Page elements are add-only (PG-2): y-prosemirror deletes what the schema does not know from stored documents, so never remove or rename an element, mark or attribute without a server-side migration of the stored documents. A new one also goes into `test/fixtures/pg-2-elements.json`.
- Auth: Better Auth. After adding a Better Auth plugin, run `node scripts/generate-auth-migration.ts` and save its output as the next migration.
- Pages and rows must survive the deletion of the user who made them: never add `ON DELETE CASCADE` from content tables to `user`.
- Client: React, plain CSS. Colours, radii and spacing come only from the variables in `src/client/tokens.css` (UI-2 test). No UI library.
- IDs are UUIDv7 made by the client (`uuidv7()` in `src/shared/uuid.ts`). Every database change goes through the one idempotent mutation queue: add a variant to `Mutation` in `src/shared/pages.ts`, apply it in `applyMutation` (`src/server/pages.ts`) behind `POST /api/mutations`, and call `enqueue()` (`src/client/mutations.ts`) from components. Never call the API to change data from anywhere else (CO-4). The one exception is image upload (PG-5): `uploadImage()` in `src/client/files.ts` sends the raw bytes to `PUT /api/files/<id>`; images are served at `GET /files/<id>` behind a session.
- Page bodies are Yjs documents synced through Hocuspocus over the WebSocket `/api/collab` (`src/server/collab.ts`, same process and port; it checks the session itself, AC-3), never through the mutation queue. Hocuspocus saves `pages.doc` and `pages.plain_text` about 2 s after the last change. `main.ts` creates the one Hocuspocus and the change-event hub and passes both to `createApp`, so MCP writes reach open editors. Tiptap extensions are registered in one place, `src/client/editor/extensions.ts`; the editor stays a lazily loaded chunk (NF-1), so on the client nothing outside `src/client/editor/` imports Tiptap or Yjs. The list of page elements is `src/shared/elements.ts` (PG-2), a pure schema the server may import too; `src/shared/markdown.ts` (PG-3) converts Markdown to and from it for the editor and the server.
- Connection state: `src/client/connection.ts` (browser online/offline plus the editor's WebSocket). While offline the mutation queue refuses mutations with an error instead of queueing them (CO-2); page text keeps working through the provider's own reconnect.
- Change events: one SSE stream per browser (`GET /api/events`). After a change the server emits an event naming what changed (`{type: "tree"}` or `{type: "database", id}`), and the client reloads that data instead of patching it.
- Routing: React Router. Pages live at `/p/<id>`.
- Keep dependencies few. Adding one needs a sentence in the PR description saying why.
- AI-written content enters the workspace only through a key or app the user allowed to write (AI-6). It is marked: `pages.ai_edited_by` holds the key's or app's name after an AI change of a title, body or cells, and any change by a person (a mutation without `aiName`, or a body edit without the AI context) sets it back to null. Keep it that way when adding mutations: pass the name through for AI writes and list every page whose title or cells a mutation changes in `contentTargets()` (`src/server/pages.ts`), both sides of a link included, and every database whose schema it changes (AI-7).

## Layout

```
SPEC.md               requirements, architecture, decisions
docs/design/          screenshots each screen should roughly match
migrations/           numbered SQL migrations
src/server/           Hono app, auth, database, CLI
src/client/           React app, tokens.css, app.css
src/shared/           types and Zod schemas used by both sides
test/                 unit tests, named by requirement ID
e2e/                  Playwright tests, named by requirement ID
scripts/              requirement report, dev runner, e2e server, auth migration helper
deploy/               docker-compose.yml and Caddyfile for the VPS example
```

## Deploying

Each merge to `main` builds `ghcr.io/maraminden/mincio:main` (`.github/workflows/deploy-staging.yml`, which would also redeploy a staging instance over SSH once its secrets exist; there is none: the team's instance runs on a team member's server). A tag `vX.Y.Z` publishes `:X`, `:X.Y`, `:X.Y.Z` and, without a prerelease suffix, `:latest` (REL-1, `scripts/release-tags.ts`); the version comes from the tag into the image's `package.json` (`src/server/version.ts`: `/health`, MCP server info). SemVer: major = manual steps or data an older image cannot read, minor = features, patch = fixes. Instances pin `MINCIO_VERSION`. Release with `gh release create vX.Y.Z --generate-notes` after pushing the tag. Running it on a server, updates and rollback: `docs/deploy.md` (any host); `docs/deploy-vps.md` is the VPS example with Caddy, staging and production.
