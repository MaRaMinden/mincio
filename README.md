# mincio

A minimal, fast, self-hosted tool for small teams working with AI assistants. It runs as one container with one SQLite file.

**Aim:** Provide a parsimonious, no-nonsense European alternative to tools like Notion that just works.

**Features:**

- **Collaborative Pages** you write together in real time, with named cursors, images, @-links to any page and a trash.
- **Databases** with text, number, select and relation properties, two-sided relations between databases, filters, sorting, saved views and a page for every row.
- **Search** with Ctrl/Cmd+K over titles and page text.
- **Read-only AI access.** AI apps that speak MCP can search and read pages and database rows, through OAuth sign-in or a personal API key. AI never writes into the workspace.



**Status: v1 release candidate, not yet tagged.** The full list of requirements is in [SPEC.md](SPEC.md).

![A page in mincio](docs/design/page.png)


## Set it up

You need [Docker](https://docs.docker.com/get-docker/) with Compose.

```sh
git clone https://github.com/MaRaMinden/mincio.git
cd mincio
cp .env.example .env
```

Edit `.env`: put at least 32 random characters into `BETTER_AUTH_SECRET` (`openssl rand -base64 32` makes them) and set `PUBLIC_URL` to the address people will open. Then start it:

```sh
docker compose up -d
```

[docker-compose.yml](docker-compose.yml) runs the published image `ghcr.io/maraminden/mincio:latest` on port 3000 and keeps your data in the `mincio_data` volume. Open http://localhost:3000.

There is no sign-up page. Create each account with a command on the server; it prints the password:

```sh
docker compose exec mincio node src/server/cli.ts user add you@example.org "Your Name"
```

Other commands: `user reset-password <email>` and `user remove <email>`.

To update: `docker compose pull && docker compose up -d`. To pin a version, use a tag such as `ghcr.io/maraminden/mincio:v1.0.0` in the compose file.

For a public server, put a reverse proxy with HTTPS (Caddy, nginx, Traefik) in front of port 3000 and set `PUBLIC_URL` to the HTTPS address. `deploy/` holds the setup the maintainers use (Caddy, staging and production on one VPS, see [docs/deploy.md](docs/deploy.md)); the compose file in the repository root is the simple single-instance one. Back up the `mincio_data` volume: everything is in the SQLite file inside it.

### Sign-in with Authentik (optional)

Passwords work out of the box. To also offer "Sign in with Authentik" (any OIDC provider works), fill in `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` in `.env` and register `<PUBLIC_URL>/api/auth/callback/authentik` as the redirect URI. A first sign-in creates an account; an existing account with the same email is linked. Details are in [docs/deploy.md](docs/deploy.md).

## Connect an AI app

AI access is read-only: the tools are `search`, `read_page` and `query_database`. The MCP address is `<PUBLIC_URL>/mcp`, for example `https://mincio.example.org/mcp`.

- **Chat apps** (Claude, Le Chat and others that support remote MCP servers): add `<PUBLIC_URL>/mcp` as a connector, sign in to mincio and approve read access. You can revoke the app later under Settings.
- **Claude Code, local models and scripts**: open Settings, create an API key and send it as `Authorization: Bearer <key>`. A key is shown once. For example, with Claude Code: `claude mcp add --transport http mincio <PUBLIC_URL>/mcp --header "Authorization: Bearer <key>"`.
- **Plain HTTP**: `GET <PUBLIC_URL>/api/pages/<page id>.md` with the same header returns a page as Markdown.

The AI sees what the user who owns the key or approval sees.

## Develop

You need Node.js 24 (22.18 or newer works too).

```sh
npm install
npm run user -- add you@example.org     # prints a password; data goes to ./data
npm run dev                             # prints the URL to open
npm run check                           # typecheck, build, all tests
```

`npm run dev` reloads the browser when you change client code and restarts the server when you change server code. The code is written and maintained with AI. [CLAUDE.md](CLAUDE.md) holds the working rules and conventions, and [SPEC.md](SPEC.md) is the single source of truth: every test names the requirement it checks.

## Licence

[AGPL-3.0](LICENSE)
