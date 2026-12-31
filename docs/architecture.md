# mincio – architecture and decisions

How mincio is built and why. What it does is in [SPEC.md](../SPEC.md), which wins wherever the two differ. IDs such as PG-2 or REL-1 are requirements there. Read this when you change the stack, the data model or the way data syncs; a normal feature or fix does not need it.

## Tech stack

Each part below is needed for a requirement in SPEC.md; anything a few lines of our own code can do is not a dependency. Everything is TypeScript in one package and one server process. AI writes TypeScript best, client and server share types, and Yjs, the most mature co-editing library, is native to it.

| Part | Choice | Needed for |
| --- | --- | --- |
| Language and runtime | TypeScript (strict) on Node.js 24 LTS | Node 24 runs TypeScript directly (type stripping is stable since 24.12), so the server needs no build step |
| HTTP server | Hono | Routes for the API, sign-in, images and change events |
| Co-editing | Yjs + Hocuspocus 4, in the same process (its WebSocket attaches to the Node server through crossws) | Merging, cursors and reconnects, ready-made; MIT licence |
| Editor | Tiptap 3 with its collaboration and Markdown extensions and its suggestion utility (for the @ list) | Editing, @-links, Markdown shortcuts and paste, Markdown output for AI |
| Frontend | React 19, Vite, React Router | React has Tiptap's main bindings; Vite builds the client; the router keeps filters and sort in the URL |
| Styling | One plain CSS file | A plain look needs no styling tool |
| Database and search | SQLite via better-sqlite3, with FTS5; plain SQL and numbered `.sql` migration files | All data in one file; search built in |
| Sign-in | Better Auth: built-in email and password, plus its generic OAuth plugin for Authentik | Tested password hashing, sessions and rate limiting |
| Validation | Zod | Rejects bad API input; the client uses the same schemas |
| Tests | Node's built-in test runner, Playwright | Unit tests with no extra library; Playwright drives two browsers for the co-editing test |
| CI and running | GitHub Actions, Docker Compose | Checks every pull request; runs the app on any Docker host, behind the host's HTTPS reverse proxy (Caddy in the VPS example) |
| AI access | Official MCP TypeScript SDK; Better Auth's API Key, MCP (OAuth), JWT and CIMD plugins | The MCP endpoint, personal API keys and OAuth sign-in for AI apps, all ready-made |

**Alternatives rejected**

- **Locking blocks while someone edits instead of Yjs:** needs custom lock handling (stale locks, disconnects, handing over). Yjs + Hocuspocus is less code to own.
- **A Go backend:** Yjs servers outside JavaScript are less mature, so a Node service would be needed anyway.
- **Postgres, an ORM, Redis or object storage:** not needed at team scale. Each would add a service or a layer to maintain.
- **Further tools (a CSS framework, a data-fetching library, a virtual-scrolling library, a linter, a separate test framework):** plain CSS, a small fetch helper, loading all rows at once, TypeScript's own checks and Node's test runner cover v1.
- **Patching open tables cell by cell:** reloading the rows after a change event is simpler and fast enough at this size.
- **Magic-link sign-in:** needs an SMTP provider. Passwords set with a server command need nothing extra.

## Architecture

One container serves the app, the API and real-time sync, and keeps all data in one SQLite file.

```
Browser (React app)            AI apps (any MCP client, any model)
   | HTTPS, WebSocket, SSE        | MCP over HTTPS (OAuth or API key)
   v                              v
Reverse proxy with HTTPS (the host's; Caddy in the VPS example)
   |
   v
Node.js process (one Docker container)
   - Hono HTTP API: REST, images, sign-in (Better Auth)
   - Hocuspocus: Yjs page documents, named cursors
   - Change events: one SSE stream per browser
   - MCP server: read tools, plus write tools for keys and apps allowed to write
   |                                    \
   v                                     -> Authentik (optional OIDC sign-in)
SQLite database file: pages, properties, cell values, relations, views,
Yjs state, images, FTS5 index, sessions, API keys
   |
   v
nightly backups and pre-migration snapshots (BACKUP_DIR);
off-site copy by the host
```

The reverse proxy handles HTTPS. Page text syncs through Hocuspocus over a WebSocket. Page tree and database edits go through the HTTP API. Each open browser holds one server-sent event (SSE) stream, and each event names what changed (the page tree or a database), so the sidebar or open tables reload.

### How data syncs

- **Page bodies** are Yjs documents. Hocuspocus merges edits, shows cursors and saves the document to SQLite about 2 seconds after the last change. Each save also stores the page's plain text for search.
- **Database data** is plain SQL: row titles are in `pages`, values in `cell_values` and links in `relations`. Filtering and sorting run as SQL queries. Every edit is an HTTP call. After it, the server sends a "database changed" event, and open tables of that database reload their rows.

### Data model

| Table | Holds | Columns |
| --- | --- | --- |
| `pages` | Pages, databases and rows | `id`, `parent_id`, `kind` (page, database, row), `title`, `doc` (Yjs state), `plain_text`, `deleted_at`, `created_by`, `created_at`, `updated_at`, `ai_edited_by` (AI-6) |
| `properties` | A database's columns | `id`, `database_id`, `name`, `type` (text, number, select, relation, date), `position`, `options` (JSON: the select options, or for a relation the other database and the paired property) |
| `cell_values` | One value per row and property | `row_id`, `property_id`, `text_value`, `number_value`; select values and dates (`YYYY-MM-DD`) are stored as text |
| `relations` | Links between rows; each link is stored once and read from both sides | `row_id`, `property_id`, `target_row_id` |
| `views` | Saved views | `id`, `database_id`, `name`, `filters`, `sort` (JSON) |
| `files` | Images | `id`, `data` (blob), `mime`, `size`, `created_by`, `created_at` |
| `pages_fts` | Search index (FTS5), kept in step by triggers | `id`, `title`, `plain_text` |
| `pages_fts_map` | The rowid of each page in `pages_fts` | `id`, `page_id` |
| `purged_pages` | IDs of pages, databases, rows, properties and views deleted permanently, so a create sent again cannot bring them back (CO-4) | `id` |
| `schema_migrations` | Migrations already applied (DS-2) | Managed by the migration runner |
| Better Auth tables | Users, password hashes, sessions, OIDC accounts, API keys, OAuth clients and tokens | Managed by Better Auth |

Pages sort alphabetically, and rows by creation time unless a sort is set. Each column has a `position` number; "Move left" and "Move right" swap it with the neighbouring column's.

### Code layout

One package:

- `src/client`: React app
- `src/server`: Hono routes, Hocuspocus, sign-in, SQL, user commands, MCP tools
- `src/shared`: Zod schemas and types used by both
- `migrations/`: numbered `.sql` files
- `e2e/`: Playwright tests
- `deploy/`: `docker-compose.yml`, `Caddyfile` for the VPS example (docs/deploy-vps.md)

## Milestones, publishing and hosting

The core of v1 was built in four milestones, M0 to M3. Each ends with something the team could use on the real server. Work beyond that core goes into M4 · Hardening after 1.0 and M5 · Later. Despite its name, the M5 requirements in SPEC.md (DB-8, AI-6, AI-7, AI-8 and AI-10) were finished before the release and ship in 1.0.0.

| Milestone | Scope | Gate |
| --- | --- | --- |
| M0 · Foundation | Repository, CI, Docker image, deploy on merge (to a staging instance, where one exists); password sign-in, optional Authentik; `CLAUDE.md` | The team can sign in on the team's instance |
| M1 · Collaborative pages | Page tree, Tiptap editor with Yjs and Hocuspocus, named cursors; @-links, images, trash, Markdown; MCP tools, OAuth and API keys | The team writes docs together in it |
| M2 · Databases | Properties, two-sided relations, table, filter, sort, change events; saved views, column order, row pages, MCP tools for rows | CRM data entered and in use |
| M3 · Search and release 1.0 | Search box, README, public repository; version tag, deployment guide | v1.0 tagged, the team's instance runs it |
| M4 · Hardening after 1.0 | Accessibility, UX, operations and performance fixes found in use and in reviews | — |
| M5 · Later | New requirements once real use asks for them; those in SPEC.md ship in 1.0.0 | — |

A milestone starts when the previous one's automated checks pass and its manual checks are done locally.

**Local first.** v1 was built and tested locally; Authentik sign-in is tested against a mock OIDC provider (AC-2). Everything that needs a real server is checked together at the end of M3, before v1.0 is tagged, on the team's instance: sign-in with the real Authentik, the off-site copy of the backups (DS-1), the manual checks that name the team's instance, and the gates in the table above.

The editor is collaborative from the first day. Adding Yjs to a finished editor would mean rewriting how pages are stored.

### How the build works

Claude Code writes and maintains the code, one requirement ID per pull request, by the rules in [CLAUDE.md](../CLAUDE.md). GitHub Actions runs every check, and a pull request that fails is not merged. A milestone is done when every automated check of its IDs passes and its manual checks are signed off; its gate, and the checks that need the team's instance, are met at the end of M3 (Local first).

### Publishing

- A public GitHub repository under AGPL-3.0, with a README covering what mincio is and is not, screenshots and setup with `docker compose up`.
- Each version tag builds a Docker image and publishes it to the GitHub Container Registry (REL-1 lists the image tags).
- The repository includes an example `docker-compose.yml` and `.env.example`.

### Hosting

- mincio runs on any Docker host with HTTPS in front and a persistent volume for its data; docs/deploy.md says what the host needs and must take care of (pinned version, off-site backups, Authentik rules).
- The team's instance runs on a team member's server, with Authentik sign-in, on a pinned release (REL-1).
- A staging instance that follows `main` is optional. docs/deploy-vps.md sets one up next to production on a VPS with Caddy; `deploy-staging.yml` redeploys it once its secrets exist.
- Configuration is set through environment variables: the public URL and, if Authentik is used, the OIDC issuer URL, client ID and secret.
- An uptime monitor checks the `/health` endpoint.

## Decisions

| Topic | Decision |
| --- | --- |
| Linkable databases | Two-sided relation properties between databases; no embedded views |
| @-links | To any page, including database rows |
| Property types | Title, text, number, select, relation and date; URLs, emails and phone numbers go into text fields |
| Property type changes | Not possible; create a new property instead |
| Column order | "Move left" and "Move right" in the column menu |
| Page tree | Sorted alphabetically; pages move with a "Move to…" picker |
| CSV import and export | Not in v1; only if real use shows the need |
| Sign-in | Email and password, with accounts created by a server command; Authentik (OIDC) optional |
| Email (SMTP) | Not needed in v1 |
| Permissions | Every member can read and edit everything |
| Team size | Up to 10 people working at the same time |
| Data safety | In-app nightly backups and pre-migration snapshots, off-site copy by the host (its own backup system, or restic) |
| Licence | AGPL-3.0 |
| Code hosting | GitHub |
| Name and domain | mincio; the subdomain is decided later |
| AI access | MCP server built into mincio, usable with any MCP client and any model; read-only by default; writing only for a key or app the user allowed to write, with an "Edited by AI" marker and trash but no permanent deletion (AI-6); no built-in AI chat |
| AI authentication | OAuth sign-in for chat apps (Claude apps, Le Chat); personal API keys for Claude Code, local models and scripts |
| AI search | Keyword search (FTS5) in v1; semantic search with embeddings later, if keyword search proves too weak |
| Offline | v1 handles short drops for page text only, with an offline-ready design (CO-4); spotty-connection support not now, only if real use shows the need; no full offline mode |

### Sources

- [Hocuspocus 4 release notes](https://github.com/ueberdosis/hocuspocus/releases)
- [Tiptap Markdown extension docs](https://tiptap.dev/docs/editor/markdown)
- [Better Auth Generic OAuth plugin](https://better-auth.com/docs/plugins/generic-oauth)
- [Better Auth plugin list](https://better-auth.com/docs/plugins)
- [Node.js TypeScript docs (type stripping)](https://nodejs.org/api/typescript.html)
- [MCP specification changelog (2026-07-28)](https://modelcontextprotocol.io/specification/latest/changelog)
- [Linux Foundation: Agentic AI Foundation and MCP](https://www.linuxfoundation.org/press/linux-foundation-announces-the-formation-of-the-agentic-ai-foundation)
- [Better Auth API Key plugin](https://better-auth.com/docs/plugins/api-key)
- [Better Auth MCP plugin (OAuth for MCP clients)](https://better-auth.com/docs/plugins/mcp)
