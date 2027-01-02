# Running mincio for a team

This guide works on any server: a rented VPS, a machine in the office, or a server someone on the team already runs. It says what mincio needs and what the person hosting it has to take care of. [deploy-vps.md](deploy-vps.md) is one worked example, step by step, on a fresh VPS with Caddy.

To try mincio on your own computer, the README's [Run it](../README.md#run-it) is enough.

## What mincio needs

- **Docker** (with Compose, or any tool that runs a container). The image is `ghcr.io/maraminden/mincio`. It listens on port 3000 and keeps everything in `/data`.
- **A persistent volume for `/data`.** It holds the database (`mincio.db` plus its `-wal` and `-shm` files) and the backups. If it is lost, the workspace is lost.
- **A domain with HTTPS** in front of port 3000. Any reverse proxy works (Caddy, nginx, Traefik, the host's own), as long as it:
  - forwards **WebSockets** (`/api/collab`, live page editing);
  - does not buffer **server-sent events** (`/api/events`, which updates other people's screens);
  - accepts request bodies of at least **5 MB** (image uploads; nginx's default is 1 MB).

  It should also send `Strict-Transport-Security: max-age=31536000` (HSTS), so browsers never try plain HTTP again. In nginx: `add_header Strict-Transport-Security "max-age=31536000" always;`; [deploy/Caddyfile](../deploy/Caddyfile) has the Caddy line.
- **Small hardware is enough:** 1–2 CPU cores and 1–2 GB of free RAM for a team of up to 10.

## Run it

Use the repository's [docker-compose.yml](../docker-compose.yml) and [.env.example](../.env.example), or the same settings in the host's own tooling:

```sh
mkdir mincio && cd mincio
curl -fsSLO https://raw.githubusercontent.com/MaRaMinden/mincio/main/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/MaRaMinden/mincio/main/.env.example -o .env
# edit .env (below), then:
docker compose up -d
```

The compose file publishes the port on the machine itself (`127.0.0.1:3000:3000` under `ports:`), so a reverse proxy on the same machine reaches mincio on `localhost:3000` and nobody gets around the proxy. A proxy on another machine, or one in a container that connects through the host's network address, cannot: change the port line to an address it can reach, or put it in the same Docker network. Docker's published ports bypass `ufw`, so restrict a published port in the provider's firewall or the `DOCKER-USER` chain.

**Sign-in rate limit and `X-Forwarded-For`.** mincio limits sign-in attempts per client address, taken from `X-Forwarded-For`. A proxy that replaces the header (Caddy's default) needs no setting. A proxy that appends to it (nginx's `$proxy_add_x_forwarded_for`) needs `TRUSTED_PROXIES`, or clients that send their own header all end up sharing one limit.

### Settings (`.env`)

| Setting | What to put |
| --- | --- |
| `PUBLIC_URL` | The HTTPS address people open, without a trailing slash, e.g. `https://mincio.example.org`. Sign-in, the AI connection and the Authentik redirect depend on it being exact. |
| `BETTER_AUTH_SECRET` | 32+ random characters: `openssl rand -base64 32`. Keep it; changing it signs everyone out and breaks AI connections. |
| `MINCIO_VERSION` | The release to run: `1.0.0` pins one exactly (recommended for a team), `1` follows the newest 1.x and never moves to a prerelease such as `1.1.0-rc.1`. Never `main` or `latest` for real work. |
| `TZ` | Optional: the time zone, e.g. `Europe/Berlin` (default UTC). It decides what "today" is in date filters such as "overdue", and when the nightly backup at 03:00 runs. |
| `TRUSTED_PROXIES` | Optional: addresses or CIDR ranges of proxies that append to `X-Forwarded-For`, comma-separated (above). For one proxy on the same machine: `127.0.0.1`; with several in a chain, list each one before the last. Never a range your users are in. |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | Optional: sign-in with Authentik or another OIDC provider (below). |
| `BACKUP_DIR`, `BACKUP_KEEP` | Optional: where nightly backups go (default `/data/backups`) and how many to keep (default 7). |

After changing `.env`: `docker compose up -d`.

### Check it runs

`https://<your domain>/health` answers `{"ok":true,"version":"1.0.0","sha":"<git commit>"}`, or status 503 with `"ok":false` when the database cannot be queried. Point an uptime monitor at it (e.g. UptimeRobot) so someone hears when it is down.

## Accounts

There is no sign-up page. Create accounts on the server; the command prints the password:

```sh
docker compose exec mincio node src/server/cli.ts user add someone@example.org "Their Name"
```

Also `user reset-password <email>` and `user remove <email>`. (Replace `mincio` with the service or container name if yours differs.)

### Sign-in with Authentik (or another OIDC provider)

1. In Authentik, create an OAuth2/OpenID provider (confidential client, scopes `openid email profile`, redirect URI `<PUBLIC_URL>/api/auth/callback/authentik`) and an application for it.
2. Put the issuer URL (e.g. `https://auth.example.org/application/o/mincio`), client ID and client secret into `.env` and restart.
3. **Bind the application to the team's group** (Applications → mincio → Policy / Group / User Bindings). Everyone Authentik lets into the application gets full access to the workspace.
4. **Turn off self-service email changes** in Authentik (System → Settings, "Allow users to change email", or remove the email field from the user settings flow). A first sign-in creates a mincio account, or links to the existing one with the same email, but only when Authentik reports that email as verified (`email_verified`); an unverified email is refused. This rule makes sure nobody can claim a teammate's address.

## Backups

**What mincio does by itself:**

- Every night at 03:00 (the container's time zone: UTC unless `TZ` is set) it writes `nightly-<time>.db` to `/data/backups/` and keeps the newest 7.
- Before an update changes the database, it writes `pre-migration-<time>-to-<migration>.db` there.
- A backup on demand, safe while mincio runs:

  ```sh
  docker compose exec mincio node src/server/cli.ts backup /data/backups/manual.db
  ```

Each file is a complete database. Don't copy `mincio.db` itself while mincio runs: it can miss or tear recent changes.

**What the host has to add:** the backups sit in the same volume as the data, so a broken disk or a deleted volume takes both. Copy `/data/backups` to somewhere else every night, after 03:00: the server's own backup system, the hosting provider's snapshots, or a tool such as [restic](https://restic.net) to a second provider ([example cron job](deploy-vps.md#6-backups-and-restore)). Find the folder on the host with `docker volume inspect <project>_mincio_data`.

### Restore

```sh
docker compose stop mincio
docker compose run --rm --no-deps --entrypoint sh mincio -c \
  'rm -f /data/mincio.db-wal /data/mincio.db-shm && cp /data/backups/<file>.db /data/mincio.db'
docker compose start mincio
```

Check that the data is there before deleting anything. **Try this once** before the team moves real work in (a restore drill), and once from the off-site copy too.

## Markdown export

`export <dir>` writes the whole workspace as Markdown files, safe while mincio runs: one file per page and row, with images and working links between the files (DS-3 in the [spec](spec/quality.md)). It is a readable copy and a way out of mincio; restoring needs a [backup](#backups). Committed to git once a week, it also shows what changed: ask an AI to summarise `git diff HEAD~1`.

**The export holds everything,** whoever wrote it and whatever it is about, also what is hidden from AI in mincio. Every person and every AI you give the folder or the git repository to can read all of it, also what was deleted from mincio later, because git keeps it. Push it only to a private repository.

Set it up once, as root, in the folder with `docker-compose.yml` (here `/opt/mincio`):

```sh
git init export
git -C export config user.name mincio
git -C export config user.email mincio@localhost
chown 1000 export    # the user mincio runs as in the container writes here
git config --global --add safe.directory "$PWD/export"
```

Make the folder visible in the container: add `- ./export:/export` under `volumes:` of the `mincio` service, then `docker compose up -d`. This job exports and commits every Monday at 05:00, if anything changed:

```sh
# /etc/cron.d/mincio-export
0 5 * * 1 root cd /opt/mincio && docker compose exec -T mincio node src/server/cli.ts export /export && cd export && git add -A && (git diff --cached --quiet || git commit -qm "Weekly export")
```

An export replaces the files of the one before and leaves everything else in the folder alone. It knows its own files from `.mincio-export`, so keep that file in the repository.

## Updates and rollback

Releases follow [SemVer](https://semver.org): patch versions fix bugs, minor versions add features (their database changes only add tables and columns), a major version may need manual steps and says so in its [release notes](https://github.com/MaRaMinden/mincio/releases).

**Update:** read the release notes, set the new `MINCIO_VERSION` in `.env`, then:

```sh
docker compose pull && docker compose up -d
```

If the update changes the database, mincio saves a `pre-migration` snapshot first. `/health` shows the version now running.

**Roll back:** set `MINCIO_VERSION` to the previous version, restore the newest `pre-migration-*` snapshot (above) and `docker compose up -d`. Without the restore, an older version refuses to start on a database a newer one has changed, and names the change; `MINCIO_ALLOW_UNKNOWN_MIGRATIONS=1` overrides that, but only use it when the release notes say the versions are compatible.

A new image does not change the server's own compose file, `.env` or proxy configuration. When the repository's examples change, make those changes by hand.

### Changes to make on a server set up before 1.0.0

- **Port line** (only if the reverse proxy runs on the same machine): `127.0.0.1:3000:3000` under `ports:`. **Check first where the proxy runs:** a proxy on another machine, or in a container that connects through the host's address, loses access ([Run it](#run-it)).
- **Log rotation:** copy the `x-logging` block and each service's `logging:` line from [docker-compose.yml](../docker-compose.yml).
- **HSTS** (if the proxy does not send it yet): add the header to the proxy ([What mincio needs](#what-mincio-needs)).
- **`TRUSTED_PROXIES`** (only if the proxy appends to `X-Forwarded-For`, as nginx does): set it in `.env` ([Run it](#run-it)). It works from the release that has this setting.
- **`TZ`** (unless the team is on UTC): set the time zone in `.env`, e.g. `TZ=Europe/Berlin`. Without it, "today" in date filters and the nightly backup at 03:00 follow UTC. If the off-site copy of the backups runs at a fixed time, check that it still runs after 03:00 in that time zone.

Then `docker compose up -d`, and restart or reload the proxy.

## Checklist for the person hosting it

- [ ] HTTPS works, and `PUBLIC_URL` is exactly that address.
- [ ] `MINCIO_VERSION` is a pinned release.
- [ ] `/data` is a persistent volume; nightly files appear in `/data/backups`.
- [ ] `/data/backups` is copied off the machine every night.
- [ ] A restore has been tried once.
- [ ] With Authentik: the application is bound to the team's group, and self-service email changes are off.
- [ ] An uptime monitor watches `/health`.
