# mincio – v1 spec

This file and the files in [docs/spec/](docs/spec/) are the only source of truth for what mincio does and does not do: the summary and scope are here, the requirements are there, one file per area. Change it through pull requests. Why it is built the way it is (tech stack, architecture, data model, milestones, decisions) is in [docs/architecture.md](docs/architecture.md).

## Summary

mincio is a small, self-hosted workspace for a team of up to 10. It has Markdown pages that several people can edit at once, and simple databases that can link to each other (a CRM is the first use case). Any AI app that supports MCP, an open standard, can search and read both, except what someone has hidden from AI (AI-11), whatever model it runs on; AI writes into the workspace only through a key or app its user explicitly allowed to write (AI-6), and its changes stay marked. It runs as one container with one SQLite file on a small server, AI writes and maintains it, and it is published on GitHub under AGPL-3.0.

**Why build instead of adopt:** Outline and Docmost have no databases, so CRM-style use is impossible. AFFiNE and AppFlowy have databases but are too heavy, and AppFlowy was buggy and slow in testing.

**Rules for every decision**

- **Occam's razor.** A feature, dependency or service goes in only if v1 cannot do its job without it. Function comes before looks.
- **Mainstream tech.** Pick what fits the functional and non-functional requirements best and what AI models know best, not what is newest.
- **One process, one file.** One server process and one SQLite file that holds everything, images included. The database runs in WAL mode, so copying the file while the app runs can miss recent writes; backups use SQLite's online backup (DS-1).
- **Fast.** Few dependencies, filtering on the server and a small first load (targets in [quality.md](docs/spec/quality.md)).
- **Portable data.** Every page is readable as Markdown over HTTP (AI-5) and, unless it is hidden from AI (AI-11), through MCP (AI-3), a server command exports the whole workspace as Markdown files (DS-3), and all data sits in one SQLite file that standard tools can read.

## Scope of v1

v1 is done when the team runs its CRM and its working docs in mincio without falling back to another tool. Everything in the right-hand column waits until real use shows it is needed.

| Area | In v1 | Out of v1 |
| --- | --- | --- |
| Pages | Page tree, collaborative Markdown editor, @-links to other pages, backlinks, images, drawings, trash | Slash menu, Markdown file download in the app (the export of DS-3 is a server command), tables inside pages, comments, page history, templates, public pages |
| Databases | Table view; text, number, select, relation and date properties; filter, sort and saved views; each row opens as a page; columns can be reordered | More property types (text fields cover URLs, emails and phones), board and calendar views, formulas, rollups, database views embedded in a page, CSV import and export |
| Collaboration | Real-time co-editing of pages with named cursors; open tables reload when someone else changes the database | Working through spotty connections (only if real use shows the need; prepared by CO-4), full offline mode, showing who is editing a cell, chat |
| Accounts | Email and password (accounts created with a server command), optional Authentik sign-in (OIDC); every member can read and edit everything | Sign-up page, password reset by email, magic links, roles, guests, page permissions, multiple workspaces |
| Search | One search box (Ctrl/Cmd+K) over titles and page text | Search inside database cells, favourites, recent pages |
| Ops | One Docker image, health endpoint, in-app backups and a snapshot before each migration (DS-1), Markdown export with a server command (DS-3) | Point-in-time restore, metrics, scaling beyond one server |
| AI access | Built-in MCP server (search and read pages and database rows), OAuth sign-in for AI apps, personal API keys, pages as Markdown over HTTP; writing for keys and apps the user allows (AI-6, AI-7, AI-8, AI-10); pages, databases, rows and columns can be hidden from AI (AI-11) | AI writing without the user's permission per key or app, AI deleting permanently, built-in AI chat, semantic (embedding) search |

## Requirements

Every requirement has an ID, the milestone it belongs to and checks. Each check says how it is verified: **unit** (Node test against server code), **e2e** (Playwright in a real browser), **mcp** (a real MCP client against a running server) or **manual** (a person, on a local instance or, where the check says so, on the team's instance). Every automated test names the ID it covers, for example `DB-3: deleting a row hides its links`.

| Area | Requirements |
| --- | --- |
| [Pages](docs/spec/pages.md) | PG-1 Page tree · PG-2 Editor elements · PG-3 Markdown input · PG-4 @-links · PG-5 Images · PG-6 Trash · PG-7 Backlinks · PG-8 Drawings |
| [Databases](docs/spec/databases.md) | DB-1 Databases and rows · DB-2 Property types · DB-3 Two-sided relations · DB-4 Filters · DB-5 Sort and column order · DB-6 URL state and saved views · DB-7 Editing rows · DB-8 Date property |
| [Collaboration](docs/spec/collaboration.md) | CO-1 Co-editing · CO-2 Short disconnects · CO-3 Live database updates · CO-4 Offline-ready design |
| [Accounts and access](docs/spec/access.md) | AC-1 Password sign-in · AC-2 Authentik sign-in (OIDC) · AC-3 Access |
| [Search and AI access](docs/spec/ai.md) | SE-1 Search box · AI-1 MCP endpoint · AI-2 AI sign-in · AI-3 Tool contract · AI-5 Markdown over HTTP · AI-6 AI writes · AI-7 AI database schema · AI-8 Targeted AI edits · AI-10 Many rows at once · AI-11 Hidden from AI |
| [Performance, security, data and releases](docs/spec/quality.md) | NF-1 First load · NF-2 Filter and sort · NF-3 Opening a page · NF-4 Live edits · NF-5 AI tool calls · SEC-1 Passwords and sessions · SEC-2 Allowed content · SEC-3 AI credentials · DS-1 Backups · DS-2 Migrations · DS-3 Markdown export · REL-1 Releases and rollback |
| [User interface](docs/spec/ui.md) | UI-1 Screens · UI-2 Design tokens |
