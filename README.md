# suction

A minimal, fast, self-hosted alternative to Notion for small teams: pages you write together in real time, and simple databases with relations, filters and sorting. AI assistants can read the workspace through MCP, but cannot change it.

![A page in suction](docs/design/page.png)

**Status: in development (milestone M0).** What it will do is described in [SPEC.md](SPEC.md).

## Try it on your computer

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) (or Docker Engine on Linux) and git.

```sh
git clone https://github.com/MaRaMinden/suction.git
cd suction
docker build -t suction .
docker run -d --name suction -p 3000:3000 -v suction-data:/data \
  -e PUBLIC_URL=http://localhost:3000 \
  -e BETTER_AUTH_SECRET=local-testing-secret-at-least-32-characters \
  suction
docker exec suction node src/server/cli.ts user add you@example.org "Your Name"
```

Open http://localhost:3000 and sign in with the printed password. To get the newest version: `git pull`, `docker build -t suction .`, `docker rm -f suction`, then the `docker run` line again (your data stays in the `suction-data` volume).

## Run it on a server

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

You need Node.js 24 (22.18 or newer works too).

```sh
npm install
npm run user -- add you@example.org     # prints a password; data goes to ./data
npm run dev                             # open http://localhost:5173
npm run check                           # typecheck, build, all tests
```

`npm run dev` reloads the browser when you change client code and restarts the server when you change server code. Stop it with Ctrl+C. It uses port 3000, so stop a running Docker copy first (`docker stop suction`).

The code is written and maintained with AI. [CLAUDE.md](CLAUDE.md) holds the working rules, and every test names the requirement in SPEC.md that it checks.

## Licence

[AGPL-3.0](LICENSE)
