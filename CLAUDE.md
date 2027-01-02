# CLAUDE.md – working on mincio

mincio is a minimal, fast, self-hosted Notion alternative for a team of up to 10. Simple beats clever: build exactly what SPEC.md asks for, nothing more. Keep this file short: rules only; what the app does belongs in the spec, why in `docs/architecture.md`.

## The contract

- The spec is the only source of truth: `SPEC.md` (scope, what is out of scope, list of all IDs) and one file per area in `docs/spec/`. A requirement has an ID (`PG-3`), a milestone and checks. Read only the ones you need: `sed -n '/^\*\*PG-3 /,/^\*\*[A-Z]*-[0-9]\|^#/p' docs/spec/*.md` (NF-1 to NF-5: `grep '^| NF-' docs/spec/quality.md`). A new ID also goes into the list in `SPEC.md`; `npm run requirements` checks that.
- Write each fact in one place and link to it from elsewhere: behaviour and scope in the spec, how it is built in `docs/architecture.md`, hosting in `docs/deploy.md`, table columns in `migrations/`, rules here. Exceptions, to update together: the README's features and "What it does not do" (summary for newcomers), `.env.example` (settings), and `docs/spec/ui.md` with `tokens.css`.
- One requirement ID per pull request. If the spec is unclear or wrong, change it in the same PR and say so there; never quietly do something else.
- Each ID outside the NF table has one issue, titled `ID · Name`, in its milestone (`gh issue create --milestone`). Its body is only a link to SPEC.md plus what is open; never copy the spec's text.
- A proposal can be an issue first, its body starting "Proposed; not in SPEC.md yet". The PR that builds it moves the text to `docs/spec/` and leaves the link.
- Every automated check becomes a test whose title starts with the ID: `test("DB-3: deleting a row hides its links", …)`. Note `manual` checks in the PR description; there is no staging instance.

## Tests first

0. In a fresh checkout, or when `package-lock.json` changed: `npm install`. Before e2e runs and after every client change: `npm run build` (e2e serves `dist/client`; an old build tests the old client).
1. The plan lists the test titles and, for e2e, the roles and labels the UI will use.
2. The first commit holds only the tests. Run just those and see them fail because the feature is missing, not because of a typo: `node --test --test-name-pattern "<ID>" test/<id>.test.ts`, `npx playwright test e2e/<id>.spec.ts -g "<ID>"`.
3. Implement until `npm run typecheck`, `npm test` and the e2e specs of the touched IDs pass (`--project=desktop`; the phone project only for phone layout). CI runs everything; run `npm run check` locally only when shared test helpers or UI that many specs use changed.
4. Run anything longer than a minute in the background and wait for the notice; no `sleep` polling. A timing test (NF-2, NF-5, PG-3) that fails while other things run: rerun it alone, never loosen it.
5. Never change a test just to make it pass. If it was wrong, fix it and say why in the PR description.

## Local check before pushing

The owner tries every change that shows in the app before it is pushed. Other changes (tests, scripts, docs) skip this; say so when asking to push.

1. Start `npm run dev` in the background and create accounts with `npm run user -- add <email> [name]` (two for anything live).
2. Make data that shows the change and its edge cases, through the app's API or a seed script. Sign in yourself to check the setup.
3. Give the owner the URL, the local test accounts with their passwords, and steps for each check: where to click, what to type, what should happen. Wait; fix what they report; ask again.
4. After their OK, merge `origin/main`. If that brought code, repeat step 3 of "Tests first". Then push, open the PR and stop the dev server.

A PR is done when CI passes, `npm run requirements` shows its ID as `tested`, and the UI roughly matches `docs/design/` (UI-1).

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | server and Vite with reload, on two ports per checkout (`DEV_PORT` overrides); open the URL it prints |
| `npm run user -- add <email> [name]` | create an account and print its password (also `reset-password`, `remove`) |
| `npm run typecheck`, `npm run build` | `tsc`; the client into `dist/client` |
| `npm test` | unit and mcp tests (`test/`); NF-1 needs a build |
| `npm run test:e2e` | Playwright (`e2e/`) against a throwaway server, own port per checkout (`E2E_PORT` overrides); `PW_CHROME=<path>` uses an installed Chrome |
| `npm run requirements` | every ID and whether a test names it (`-- --strict M5` fails on gaps, as in CI) |
| `npm run check` | all of the above; CI also builds and starts the Docker image |

## Code rules

**General**
- TypeScript, strict, run by Node's type stripping: erasable syntax only (no `enum`, `namespace`, parameter properties); import local files with `.ts`.
- Few dependencies: a new one needs a sentence in the PR description. No ORM, no UI library.
- Colours, radii and spacing only from `src/client/tokens.css` (UI-2).

**Data changes (CO-4)**
- IDs are UUIDv7 made by the client. Every change goes through one idempotent queue: a variant in `Mutation` (`src/shared/pages.ts`), applied in `applyMutation` (`src/server/pages.ts`), sent with `enqueue()` (`src/client/mutations.ts`). Exceptions: page bodies (Yjs, below), image upload (`uploadImage()`, PG-5) and Better Auth's own endpoints.
- After a change the server emits an event (`tree` or `database`) and clients reload that data; they don't patch it (CO-3).
- A mutation that changes titles, cells or a schema must list every page and database it changes in `contentTargets()` (both sides of a link), and AI writes pass `aiName`: that keeps the "Edited by AI" marker right (AI-6, AI-7).

**Database (DS-2, REL-1)**
- Plain SQL. Schema changes are new files `migrations/NNNN_name.sql`, with a test; never edit an old one. They only add: never drop or rename what the previous release reads. Rebuilding a referenced table needs the line `-- foreign_keys: off`.
- Never add `ON DELETE CASCADE` from content tables to `user`: pages outlive their author.
- After adding a Better Auth plugin, save the output of `node scripts/generate-auth-migration.ts` as the next migration.

**Page bodies (PG-2, CO-1)**
- Yjs through Hocuspocus (`src/server/collab.ts`), never the queue. The one Hocuspocus and event hub are created in `main.ts` and shared, so AI writes reach open editors.
- Elements are add-only: y-prosemirror deletes what the schema does not know from stored pages. Never remove or rename an element, mark or attribute without migrating them; add new ones to `test/fixtures/pg-2-elements.json` too, one that holds a page link or an image also to `relink` in `src/server/export.ts` (DS-3), and raise `ELEMENTS_VERSION` (`src/shared/elements.ts`): the server closes the editor connection of an open tab that names a lower one, since that tab would delete the new element.
- `src/shared/elements.ts` is the pure schema (server may import it), `src/shared/markdown.ts` converts Markdown, `src/client/editor/extensions.ts` registers extensions. On the client nothing outside `src/client/editor/` imports Tiptap or Yjs, so the editor stays a lazy chunk (NF-1).

**Access (AC-3, AI-2, AI-6, SEC-3)**
- Credentials are checked only in `authenticate()` (`src/server/app.ts`). `/api` needs a session, except `PUBLIC_API_ROUTES` and, for API keys, the read-only `API_KEY_ROUTES`. An AI credential must never reach an `/api` route that changes data.
- AI writes only through the MCP write tools, registered only when `authenticate()` says `write`. They use `applyMutation(…, aiName)` and a Hocuspocus direct connection with `{ ai: name }`, never go around them, and never delete permanently.
- `src/server/hidden.ts` alone decides what is hidden from AI (AI-11). Every query or lookup an AI can reach uses it with the reader `"ai"`, inside the SQL before any limit or count, and the error for something hidden is the one for an unknown id or name.
- MCP: `src/server/mcp.ts` (tools), `read.ts`, `write.ts`, `edit.ts` (AI-8: works on the live document inside `transact`, changes only the blocks it touches).

## Layout

`src/server`, `src/client` (React, plain CSS), `src/shared` (types and Zod schemas for both), `migrations`, `test` and `e2e` (files named by ID), `scripts`, `docs` (deployment, architecture, design), `deploy` (VPS example).

## Releasing

Merging to `main` builds the image `:main`. A pushed tag `vX.Y.Z` publishes the release image (REL-1); then `gh release create vX.Y.Z --generate-notes`. Only when the owner says so. Major = manual steps or data an older image cannot read, minor = features, patch = fixes. Hosting: `docs/deploy.md`.
