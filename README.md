# mincio

A minimal collaboration tool for small teams working with AI assistants. It runs as one container with one SQLite file.

**Aim:** Provide a parsimonious, no-nonsense European alternative to tools like Notion that just works.

**Features:**

- **Collaborative Pages** you write together in real time, with named cursors, images, drawings, @-links to any page, a "Linked from" list on every page and a trash.
- **Databases** with text, number, select, date and relation properties, two-sided relations between databases, filters, sorting, saved views and a page for every row.
- **Search** with Ctrl/Cmd+K over titles and page text.
- **AI access, read-only by default.** AI apps that speak MCP can search and read pages and database rows, through OAuth sign-in or a personal API key. A key or app you explicitly allow to write can also create and change pages, rows (up to 100 at once) and databases with their columns and select options, and move them to the trash. Pages, databases, rows and columns can be hidden from AI: no key or app can then find, read or change them. What an AI changed shows "Edited by AI" until a person edits it. What it overwrites or merges cannot be restored: there is no page history.

**Scope:** built for one team of up to 10 under [SPEC.md](SPEC.md); features outside it are declined; forks welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

**Status:** version 1. The [releases page](https://github.com/MaRaMinden/mincio/releases) lists what is published. As long as 1.0.0 is not listed there, the default image tag `1` does not exist yet; set `MINCIO_VERSION=main` in `.env` to try the current state.

![A page in mincio with headings, lists, tasks and a link to a database](docs/screenshots/page.png)

![A database in mincio as a table with select, date and relation columns, filtered and sorted in a saved view](docs/screenshots/database.png)

## What it does not do

- **Permissions:** every member can read and edit everything. No roles, guests, private pages or public pages, and one workspace per instance.
- **Page history:** no earlier versions of a page or a cell. The trash brings back deleted pages and rows, and a nightly backup brings back the whole workspace, not a single page.
- **Offline work:** during a short disconnect you can keep typing in an open page; everything else needs a connection, and a page cannot be opened or reloaded offline.
- **Import and export:** no import, no CSV and no download in the app. A server command [exports the whole workspace as Markdown files](docs/deploy.md#markdown-export), AI apps and scripts can read pages as Markdown and add rows in bulk, and all data sits in one SQLite file.
- **Databases:** tables only, with no board or calendar views, formulas or rollups, and no database views embedded in a page.
- **Pages:** no tables inside a page, comments or templates, and no attachments except PNG and JPEG images up to 5 MB. One person at a time edits a drawing, and a drawing holds no images.
- **Search:** covers titles and page text, not database cells (filters do that), and matches words, not meaning.
- **AI:** no built-in chat; you bring your own AI app.
- **Accounts and email:** no sign-up page (accounts are created on the server or by OIDC sign-in), no password reset by email, no notifications or reminders; mincio sends no email. It has no two-factor sign-in of its own; an OIDC provider can add that.
- **Scale and platforms:** one server process for up to 10 people. It runs in the browser, on phones too, with no native apps, in English only and without a dark mode.

## FAQ

- **Why is AI access read-only by default?** In my experience, AI used for knowledge management creates unhandleable amounts of slop. So an AI can only write if you allow it for that one key or app, every AI change is marked "Edited by AI" until a person has touched it, and an AI can move pages, rows and databases to the trash but never delete them permanently, nor delete a column. That does not protect against everything: text and cells an AI overwrites, and select options it merges, can only be brought back from a backup.
- **Why call it mincio?** It's an anagrammatic portmanteau of minimalist, collaboration and AI. Also, mincio is a [river in northern italy](https://en.wikipedia.org/wiki/Mincio), and Jeff Bozo should lick eggs.
- **Why does it not have feature X?** I'm trying to be radically parsimonious with this and only build something with a proven benefit for our own team. Feel free to fork / contribute!

## Run it

Needs Docker with Compose.

```sh
git clone https://github.com/MaRaMinden/mincio.git && cd mincio
cp .env.example .env    # set PUBLIC_URL and BETTER_AUTH_SECRET (openssl rand -base64 32)
docker compose up -d    # http://localhost:3000
```

This starts the newest 1.x release on `127.0.0.1:3000`, reachable from the same machine only, with data in the `mincio_data` volume. There is no sign-up page; create an account on the command line, which prints the password:

```sh
docker compose exec mincio node src/server/cli.ts user add you@example.org "Your Name"
```

mincio backs itself up every night, and before an update changes the database. Copying the backups to another machine is up to you.

[docs/deploy.md](docs/deploy.md) has everything else: running it for a team behind HTTPS, all settings, [accounts and sign-in with Authentik](docs/deploy.md#accounts), [backups and restore](docs/deploy.md#backups), [Markdown export](docs/deploy.md#markdown-export), [updates and rollback](docs/deploy.md#updates-and-rollback). [docs/deploy-vps.md](docs/deploy-vps.md) is a worked example on a fresh VPS.

## Connect an AI app

The MCP endpoint is `<PUBLIC_URL>/mcp`. The AI sees what its user sees, except what is hidden from AI: it can search, read pages and query databases, and change them only with a key or app allowed to write. [docs/spec/ai.md](docs/spec/ai.md) describes every tool.

- **Chat apps with remote MCP** (Claude, Le Chat, …): add `<PUBLIC_URL>/mcp` as a connector, sign in and approve; tick "Also allow changes" only if the app should write. Revoke under Settings.
- **Claude Code, scripts, local models**: create an API key under Settings (tick "Allow writing" for write access) and send `Authorization: Bearer <key>`:
  `claude mcp add --transport http mincio <PUBLIC_URL>/mcp --header "Authorization: Bearer <key>"`
- **Plain HTTP**: `GET <PUBLIC_URL>/api/pages/<id>.md` with the same header returns a page as Markdown.
- **Hide from AI**: the switch under a title hides a page, database or row and everything under it from every key and app; a column has it in its menu. Links in visible pages keep the hidden page's title, and a visible relation column shows the titles of hidden rows ([AI-11](docs/spec/ai.md) has the limits).

## Develop

Needs Node.js 24.

```sh
npm install
npm run user -- add you@example.org   # prints a password; data goes to ./data
npm run dev                           # prints the URL to open
npm run check                         # typecheck, build, all tests
```

[CLAUDE.md](CLAUDE.md) has the working rules, [SPEC.md](SPEC.md) is the source of truth, [docs/architecture.md](docs/architecture.md) says how it is built and why, [docs/deploy.md](docs/deploy.md) covers running it on a server, and [docs/deploy-vps.md](docs/deploy-vps.md) is the VPS example with staging and production.

## Licence

[AGPL-3.0](LICENSE)
