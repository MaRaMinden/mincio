# suction

A minimal, fast, self-hosted alternative to Notion for small teams: pages you write together in real time, and simple databases with relations, filters and sorting. AI assistants can read the workspace through MCP, but cannot change it.

![A page in suction](docs/design/page.png)

**Status: in development (milestone M0).** What it will do is described in [SPEC.md](SPEC.md).

## Run it

You need Docker and a domain pointing at your server.

```sh
git clone https://github.com/MaRaMinden/suction.git
cd suction/deploy
cp staging.env.example staging.env      # fill in PUBLIC_URL and BETTER_AUTH_SECRET
STAGING_DOMAIN=suction.example.org docker compose up -d
docker compose exec app-staging node src/server/cli.ts user add you@example.org "Your Name"
```

The last command prints your password. There is no sign-up page: accounts are made with that command. Sign-in through Authentik (OIDC) is optional; see `staging.env.example`.

The full server setup is in [docs/deploy.md](docs/deploy.md).

## Develop

```sh
npm install
npm run user -- add you@example.org     # prints a password
npm run dev:server                      # http://localhost:3000
npm run dev:client                      # http://localhost:5173
npm run check                           # typecheck, build, all tests
```

The code is written and maintained with AI. [CLAUDE.md](CLAUDE.md) holds the working rules, and every test names the requirement in SPEC.md that it checks.

## Licence

[AGPL-3.0](LICENSE)
