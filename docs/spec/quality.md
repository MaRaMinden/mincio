# Performance, security, data and releases

Part of the [mincio spec](../../SPEC.md), which has the scope, the list of all requirements and how checks work.

## Performance

The targets assume a server with 2 vCPUs and 4 GB of RAM and up to 10 people working at the same time: mincio is built for small, fast-moving teams.

| ID | What | Target | Checked by |
| --- | --- | --- | --- |
| NF-1 | First load of the app (JavaScript, gzipped) | ≤ 200 KB; the editor loads separately when a page opens | unit: CI script on the build output |
| NF-2 | Filtering or sorting a database of 10,000 rows | ≤ 150 ms on the server | unit: seeded database |
| NF-3 | Opening a page | ≤ 300 ms | manual: on the team's instance |
| NF-4 | An edit appearing for others on the same page | ≤ 1 s | e2e: CO-1 |
| NF-5 | An AI tool call (search or read) | ≤ 300 ms; at most 8,000 characters (about 2,000 tokens) per result unless more is requested | mcp: seeded workspace |

## Security

**SEC-1 · Passwords and sessions** (M0). Passwords are stored hashed, and Better Auth's default rate limiting stays on; v1 adds no account lockout of its own. Sessions use HTTP-only, SameSite cookies. Rate limiting takes the client address from `X-Forwarded-For`. Proxies that append to that header are listed in `TRUSTED_PROXIES` (comma-separated addresses or CIDR ranges); unset, only a header with a single address counts. The example `docker-compose.yml` publishes the port on `127.0.0.1` only.

- unit: the users table holds no plain-text password; the session cookie has the HttpOnly and SameSite flags.
- unit: with `TRUSTED_PROXIES`, a spoofed `X-Forwarded-For` entry does not change the address used for rate limiting.

**SEC-2 · Allowed content** (M1). Pages only ever contain the elements of PG-2, so pasted HTML cannot carry scripts. The server sends a strict Content Security Policy that forbids inline scripts.

- unit: every HTML response carries the policy header.

**SEC-3 · AI credentials** (M1). API keys are stored hashed. OAuth access tokens expire after a short time and are refreshed. Both can be revoked in the user's settings (AI-2). Page content returned to an AI is data. The tools only read, and only what the key's owner can see in the app and nobody has hidden from AI (AI-11), unless the user allowed that key or app to write (AI-6); even then an AI can only reach the workspace through the MCP tools, never through the app's own API, and cannot delete permanently.

- unit: the API key table holds no plain-text key.

## Data safety in v1

**DS-1 · Backups** (M3). The data lives in one SQLite file in WAL mode, so backups use SQLite's online backup, which is consistent while the app runs. Each backup is one self-contained file.

- `cli backup <file>` writes a backup on demand.
- Every night at 03:00 server time the server writes `nightly-<time>.db` into `BACKUP_DIR` (default: `backups/` inside the data folder) and keeps the newest `BACKUP_KEEP` (default 7, at least 1).
- At startup, when migrations are pending on a database that already has data, the server first writes `pre-migration-<time>-to-<last migration>.db` into `BACKUP_DIR`. If that fails, the app does not migrate. Rolling a release back means the previous image tag plus this snapshot.
- Restoring: stop the app, replace `mincio.db` with a backup (delete `mincio.db-wal` and `mincio.db-shm`), start the app. The steps are in docs/deploy.md.
- The host copies `BACKUP_DIR` off the machine every night (its own backup system, or for example restic to a second provider; docs/deploy.md). This is documentation only, with no app code.

- unit: a backup opens and holds the data, including writes still in the WAL.
- unit: `cli backup <file>` writes a backup.
- unit: nightly backups keep only the newest N.
- unit: a snapshot is taken before pending migrations, named with the time and the target migration.
- unit: no snapshot is taken when no migrations are pending, nor for a new database.
- manual: a restore drill works: take a backup while the app runs, stop, swap the file, start, and the data is there.
- manual (at the end of M3): on the team's instance, the host copies `BACKUP_DIR` off the machine every night.

**DS-2 · Migrations** (M0). Database migrations run at startup, in order, and the app refuses to start if one fails. A file with the line `-- foreign_keys: off` runs with foreign keys off (rebuilding a referenced table needs this) and fails if it leaves a broken reference.

- unit: a broken migration file stops startup with an error naming the file.
- unit: a marked migration rebuilds a referenced table and keeps its data and references; one that leaves a broken reference is rolled back completely; foreign keys are on again afterwards either way.
- unit: a database whose `schema_migrations` holds a migration this build does not have (it was migrated by a newer version) stops startup with an error that names it and says how to roll back; `MINCIO_ALLOW_UNKNOWN_MIGRATIONS=1` starts anyway. This check runs before the pre-migration snapshot (DS-1).
- unit: a new database, and one whose migrations are all known, start normally.

**REL-1 · Releases and rollback** (M3). A release is a Git tag `vX.Y.Z` (SemVer: a major version needs manual steps or cannot run on older data, a minor one adds features, a patch fixes bugs; a suffix such as `-rc.1` marks a prerelease). Migrations are additive: a release adds tables and columns and never drops or renames what the previous release still reads, so one version back can run on the data of the new one (expand now, remove in a later major). Tag builds publish the image as `:X`, `:X.Y` and `:X.Y.Z`, and as `:latest` only when the tag has no prerelease suffix; a prerelease publishes only its own full version. The team's instance runs a pinned version (`MINCIO_VERSION`), never `:main` or `:latest`; the README pins `:1`. The version comes from the tag into the image's `package.json`, and `/health` (`{"ok":true,"version":"1.2.3","sha":"<commit>"}`, `sha` being `null` in a source checkout) and the MCP server info report it. `/health` queries the database and answers 503 with `"ok":false` when that fails; builds of `main` report `0.0.0-main.<short sha>`. Each release gets notes with `gh release create vX.Y.Z --generate-notes` (`--prerelease` for a suffix). Rolling back means the previous tag plus the newest `pre-migration` snapshot (DS-1), as written in docs/deploy.md.

- unit: `/health` and the MCP server info report the version in `package.json`.
- unit: `/health` reports the git SHA the image was built with, and answers 503 when the database query fails.
- unit: tag `v1.2.3` gives the image tags `1`, `1.2`, `1.2.3` and `latest`; `v1.0.0-rc.1` gives only `1.0.0-rc.1`; a tag that is not a version is refused.
- manual (at the end of M3): a rollback drill on a copy of the data (locally or on a staging instance): update to a newer tag, then restore its snapshot and start the previous tag.

## Maintainability

- TypeScript in strict mode everywhere, with types shared between client and server.
- One `CLAUDE.md` file holds the conventions, a short architecture overview and the commands for every check.
- Nothing is merged unless type checks, unit, e2e and mcp tests pass.
