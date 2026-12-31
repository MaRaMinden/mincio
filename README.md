# mincio

A minimal collaboration tool for small teams working with AI assistants. It runs as one container with one SQLite file.

**Aim:** Provide a parsimonious, no-nonsense European alternative to tools like Notion that just works.

**Features:**

- **Collaborative Pages** you write together in real time, with named cursors, images, @-links to any page and a trash.
- **Databases** with text, number, select, date and relation properties, two-sided relations between databases, filters, sorting, saved views and a page for every row.
- **Search** with Ctrl/Cmd+K over titles and page text.
- **AI access, read-only by default.** AI apps that speak MCP can search and read pages and database rows, through OAuth sign-in or a personal API key. A key or app you explicitly allow to write can also create and change pages, rows (up to 100 at once) and databases with their columns and select options, and move them to the trash. What it changed shows "Edited by AI" until a person edits it. What it overwrites or merges cannot be restored: there is no page history.

**Scope:** built for one team of up to 10 under [SPEC.md](SPEC.md); features outside it are declined; forks welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

**Status:** version 1. The [releases page](https://github.com/MaRaMinden/mincio/releases) lists what is published. As long as 1.0.0 is not listed there, the default image tag `1` does not exist yet; set `MINCIO_VERSION=main` in `.env` to try the current state.

![A page in mincio with headings, lists, tasks and a link to a database](docs/screenshots/page.png)

![A database in mincio as a table with select, date and relation columns, filtered and sorted in a saved view](docs/screenshots/database.png)

## What it does not do

- **Permissions:** every member can read and edit everything. No roles, guests, private pages or public pages, and one workspace per instance.
- **Page history:** no earlier versions of a page or a cell. The trash brings back deleted pages and rows, and a nightly backup brings back the whole workspace, not a single page.
- **Offline work:** during a short disconnect you can keep typing in an open page; everything else needs a connection, and a page cannot be opened or reloaded offline.
- **Import and export:** no CSV and no Markdown file download. AI apps and scripts can read pages as Markdown and add rows in bulk, and all data sits in one SQLite file.
- **Databases:** tables only, with no board or calendar views, formulas or rollups, and no database views embedded in a page.
- **Pages:** no tables inside a page, comments, templates or backlinks, and no attachments except PNG and JPEG images up to 5 MB.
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

Port 3000 is published on `127.0.0.1` only, so it can be reached from the same machine and nowhere else: remote access goes through a reverse proxy that does HTTPS. If the proxy runs on another machine, change the port line in `docker-compose.yml` (for example to `"<this machine's private address>:3000:3000"`) and firewall it, because Docker's published ports bypass `ufw`. If the proxy appends to `X-Forwarded-For` (nginx), set `TRUSTED_PROXIES` in `.env` ([.env.example](.env.example)).

[docker-compose.yml](docker-compose.yml) runs `ghcr.io/maraminden/mincio:${MINCIO_VERSION:-1}` on `127.0.0.1:3000` with data in the `mincio_data` volume. To run it for a team on a server, follow [docs/deploy.md](docs/deploy.md): HTTPS in front, a pinned version, backups off the machine, Authentik. [docs/deploy-vps.md](docs/deploy-vps.md) is a worked example on a fresh VPS.

Update: `docker compose pull && docker compose up -d`. `MINCIO_VERSION` in `.env` picks the release: `1` (the default) follows the newest 1.x, `1.2.3` stays exactly there. Releases follow [SemVer](https://semver.org): patch versions fix bugs, minor versions add features (their database changes only add tables and columns), a major version may need manual steps and says so in its [release notes](https://github.com/MaRaMinden/mincio/releases). Prerelease tags such as `1.0.0-rc.1` never move `1` or `latest`. The running version is shown by `/health`.

### Backups and restore

The server backs itself up: every night at 03:00 it writes a copy of the database to `/data/backups/` (`BACKUP_DIR`) and keeps the newest 7 (`BACKUP_KEEP`). Before an update runs database migrations it also saves `pre-migration-<time>-to-<migration>.db` there. Take one by hand any time, even while mincio runs (copying the live file is not safe):

```sh
docker compose exec mincio node src/server/cli.ts backup /data/backups/manual.db
```

Restore: stop the app, put a backup in place of the database, start it.

```sh
docker compose stop mincio
docker compose run --rm --no-deps --entrypoint sh mincio -c \
  'rm -f /data/mincio.db-wal /data/mincio.db-shm && cp /data/backups/<file>.db /data/mincio.db'
docker compose start mincio
```

The backups sit in the same volume as the data, so also copy them to another machine ([docs/deploy.md](docs/deploy.md#backups)). To roll back an update, set `MINCIO_VERSION` to the previous version, restore the newest `pre-migration` snapshot and `docker compose up -d`. A version refuses to start on a database a newer version migrated (it names the migration); restoring the snapshot fixes that.

### Accounts

There is no sign-up page. The command prints the password:

```sh
docker compose exec mincio node src/server/cli.ts user add you@example.org "Your Name"
```

Also `user reset-password <email>` and `user remove <email>`.

### Sign-in with Authentik or another OIDC provider (optional)

In the provider, create a confidential OAuth2/OpenID client with scopes `openid email profile` and redirect URI `<PUBLIC_URL>/api/auth/callback/authentik`. Put `OIDC_ISSUER` (e.g. `https://auth.example.org/application/o/mincio`), `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` into `.env` and restart.

A first OIDC sign-in creates an account, or links one with the same email, but only if the provider reports that email as verified (`email_verified`); an unverified email is refused. Two settings in Authentik keep this safe:

- **Bind the mincio application to a group** (Applications → mincio → Policy / Group / User Bindings). Everyone Authentik lets into the application gets full access to the workspace, so only the team's group may be bound.
- **Turn off self-service email changes** (Authentik: System → Settings, "Allow users to change email"; or remove the email field from the user settings flow). Otherwise a user could set a teammate's address and be linked to that teammate's mincio account.

## Connect an AI app

The MCP endpoint is `<PUBLIC_URL>/mcp`, with the tools `search`, `read_page` and `query_database`. The AI sees what its user sees. A key or app allowed to write also gets `create_page`, `create_row`, `edit_page`, `update_row`, `rename_page`, `move_page` and `trash_page`, `create_rows` for up to 100 rows at once, and for database columns `create_database`, `add_property`, `rename_property` and `rename_option` (SPEC.md, AI-6, AI-7, AI-8 and AI-10).

- **Chat apps with remote MCP** (Claude, Le Chat, …): add `<PUBLIC_URL>/mcp` as a connector, sign in and approve; tick "Also allow changes" only if the app should write. Revoke under Settings.
- **Claude Code, scripts, local models**: create an API key under Settings (tick "Allow writing" for write access) and send `Authorization: Bearer <key>`:
  `claude mcp add --transport http mincio <PUBLIC_URL>/mcp --header "Authorization: Bearer <key>"`
- **Plain HTTP**: `GET <PUBLIC_URL>/api/pages/<id>.md` with the same header returns a page as Markdown.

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
