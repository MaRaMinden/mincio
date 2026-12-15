# CLAUDE.md – working on suction

suction is a minimal, fast, self-hosted Notion alternative for a team of up to 10 people.
Simple beats clever: build exactly what SPEC.md asks for, nothing more. Keep this file up to date when conventions change.

## The contract

- `SPEC.md` is the only source of truth. Every requirement has an ID (`PG-3`, `DB-5`, …), a milestone and checks.
- Each requirement ID outside the NF table has one GitHub issue, titled `ID · Name` (e.g. `PG-1 · Page tree`), in its GitHub milestone (`M1 · Collaborative pages`, …), with the requirement's text and checks from SPEC.md as the body. A new ID in SPEC.md gets its issue with `gh issue create --milestone`.
- Work on one issue (one requirement ID) per pull request. If the spec is unclear or wrong, change SPEC.md in the same PR and say so in the PR description; never quietly do something else.
- Every automated check in SPEC.md becomes a test whose title starts with the ID: `test("DB-3: deleting a row hides its links", …)`.
- `manual` checks are done by a person, locally until staging exists (SPEC.md, "Local first": no VPS or live Authentik before all of v1 works locally); note them in the PR description.
- Do not build things the spec lists as out of scope (CSV, Markdown download, callouts, quotes, sign-up page, AI writing to the workspace, …).

## Tests first

Each issue's tests are written from its SPEC.md checks before the code:

1. The plan lists the test titles (one or more per check, each starting with the ID) and, for e2e tests, the roles and labels the UI will use.
2. The first commit holds only these tests. Run them once and make sure they fail for the right reason (the feature is missing), not because of a typo or setup error.
3. Then implement until `npm run check` passes.
4. Never change a test just to make it pass. If a test was wrong, fix it and say why in the PR description.

## Definition of done for a PR

1. `npm run check` passes (typecheck, build, unit tests, e2e tests).
2. Every check of the issue's ID has a test named with the ID, and `npm run requirements` shows the ID as `tested`.
3. UI matches the screenshot in `docs/design/` roughly (UI-1) and uses only tokens (UI-2).
4. New migrations, if any, are added and tested; old migrations are never edited.

## Commands

| Command | What it does |
| --- | --- |
| `npm install` | install dependencies (Node 24) |
| `npm run dev` | server on :3000 (restarts on change) and Vite on :5173 (reloads on change, proxies `/api`); open :5173. Also separately: `dev:server`, `dev:client` |
| `npm run user -- add <email> [name]` | create an account and print its password (also `reset-password`, `remove`) |
| `npm run typecheck` | `tsc` in strict mode, no output files |
| `npm run build` | build the client into `dist/client` |
| `npm test` | unit and mcp tests (`node:test`, `test/**/*.test.ts`); mcp tests start the server on a free port and connect an SDK client; needs a build for NF-1 |
| `npm run test:e2e` | Playwright tests in `e2e/` against a throwaway server (`scripts/e2e-server.ts`); locally `PW_CHROME=/path/to/chrome` uses an installed Chrome |
| `npm run requirements` | lists every requirement ID and whether a test names it; `-- --strict M1` fails if an automated ID up to M1 has none |
| `npm run check` | everything CI runs |

## Code conventions

- TypeScript, strict. The server runs `.ts` files directly with Node's type stripping, so use only erasable syntax: no `enum`, no `namespace`, no parameter properties. Import local files with the `.ts` extension.
- Server: Hono. Routes under `/api` need a session, except those in `PUBLIC_API_ROUTES` (`src/server/app.ts`); AC-3's test checks every route.
- Credentials are checked in one place, `authenticate()` in `src/server/app.ts`, for `/api` and `/mcp`.
- MCP: `src/server/mcp.ts`, official SDK v2 (`@modelcontextprotocol/server`), one stateless server per request for both protocol revisions. Tools only read.
- Data: SQLite through better-sqlite3, plain SQL, no ORM. Schema changes are new files `migrations/NNNN_name.sql`, run in order at startup (DS-2).
- Auth: Better Auth. After adding a Better Auth plugin, run `node scripts/generate-auth-migration.ts` and save its output as the next migration.
- Pages and rows must survive the deletion of the user who made them: never add `ON DELETE CASCADE` from content tables to `user`.
- Client: React, plain CSS. Colours, radii and spacing come only from the variables in `src/client/tokens.css` (UI-2 test). No UI library.
- IDs are UUIDv7 made by the client (`uuidv7()` in `src/shared/uuid.ts`). Every database change goes through the one idempotent mutation queue: add a variant to `Mutation` in `src/shared/pages.ts`, apply it in `applyMutation` (`src/server/pages.ts`) behind `POST /api/mutations`, and call `enqueue()` (`src/client/mutations.ts`) from components. Never call the API to change data from anywhere else (CO-4).
- Page bodies are Yjs documents synced through Hocuspocus over the WebSocket `/api/collab` (`src/server/collab.ts`, same process and port; it checks the session itself, AC-3), never through the mutation queue. Hocuspocus saves `pages.doc` and `pages.plain_text` about 2 s after the last change. Tiptap extensions are registered in one place, `src/client/editor/extensions.ts`; the editor stays a lazily loaded chunk (NF-1), so nothing outside `src/client/editor/` imports Tiptap or Yjs.
- Change events: one SSE stream per browser (`GET /api/events`). After a change the server emits an event naming what changed (`{type: "tree"}`, later a database), and the client reloads that data instead of patching it.
- Routing: React Router. Pages live at `/p/<id>`.
- Keep dependencies few. Adding one needs a sentence in the PR description saying why.
- No AI-written content goes into the workspace: AI access is read-only (AI-1 to AI-5).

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
deploy/               docker-compose.yml and Caddyfile for the VPS
```

## Deploying

Each merge to `main` builds `ghcr.io/maraminden/suction:main` and redeploys staging over SSH (`.github/workflows/deploy-staging.yml`). A tag `vX.Y.Z` publishes `:vX.Y.Z` and `:latest`. Server setup is in `docs/deploy.md`.
