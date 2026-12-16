# Staging and production on a VPS

The maintainers' setup: one VPS runs Caddy, staging (`:main`, redeployed on every merge by `.github/workflows/deploy-staging.yml`) and production (a pinned release, `MINCIO_VERSION`), from the files in `deploy/`. For a single instance, use the README instead. Accounts and OIDC sign-in work as described there, with `app-staging` or `app-production` as the service name and `staging.env` or `production.env` as the settings file.

## 1. VPS and domain

- 2 vCPUs, 4 GB RAM, Ubuntu 24.04+, German data centre (e.g. Hetzner CX23, Netcup VPS 1000), your SSH key added.
- **Switch on the provider's automatic daily backups** (DS-1). They are a second layer next to the app's own backups below.
- DNS `A` (and `AAAA`) records for the staging and production domains → the VPS.

## 2. Docker, firewall, deploy user

As root:

```sh
apt update && apt upgrade -y
curl -fsSL https://get.docker.com | sh
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
adduser --disabled-password --gecos "" deploy
usermod -aG docker deploy
mkdir -p /opt/mincio /home/deploy/.ssh && chown deploy:deploy /opt/mincio
```

On your computer, make a key for GitHub Actions and put its public half on the server:

```sh
ssh-keygen -t ed25519 -f mincio-deploy -N "" -C github-deploy
```

```sh
echo "<contents of mincio-deploy.pub>" >> /home/deploy/.ssh/authorized_keys
chown -R deploy:deploy /home/deploy/.ssh && chmod 700 /home/deploy/.ssh && chmod 600 /home/deploy/.ssh/authorized_keys
```

## 3. Deploy files

As `deploy`:

```sh
cd /opt/mincio
base=https://raw.githubusercontent.com/MaRaMinden/mincio/main/deploy
curl -fsSLO $base/docker-compose.yml
curl -fsSLO $base/Caddyfile
curl -fsSL $base/staging.env.example -o staging.env
echo "STAGING_DOMAIN=staging.mincio.example.org" > .env
```

In `staging.env`, set `PUBLIC_URL=https://staging.mincio.example.org` and `BETTER_AUTH_SECRET` (`openssl rand -base64 32`).

For production, uncomment `app-production` in `docker-compose.yml` and its block in `Caddyfile`, add `PRODUCTION_DOMAIN=…` to `.env` and `PRODUCTION_DOMAIN: ${PRODUCTION_DOMAIN}` under Caddy's `environment`, and create `production.env` the same way with its own secret.

While the image package is private, log the server in to the registry with a classic token that has only `read:packages`:

```sh
echo <token> | docker login ghcr.io -u <github user> --password-stdin
```

## 4. GitHub secrets

Repository → Settings → Secrets and variables → Actions:

| Name | Value |
| --- | --- |
| `STAGING_HOST` | the VPS's IP or domain |
| `STAGING_USER` | `deploy` |
| `STAGING_SSH_KEY` | the private key `mincio-deploy` |

Then delete the private key locally or move it to a password manager.

## 5. Start and check

```sh
cd /opt/mincio && docker compose up -d
```

Or re-run the latest "Deploy staging" workflow. Caddy fetches the certificates itself. `https://<domain>/health` answers `{"ok":true,"version":"…"}`; point an uptime monitor (e.g. UptimeRobot) at it.

**Production** runs a pinned version, never `:latest`: put `MINCIO_VERSION=1.0.0` in `/opt/mincio/.env` (compose fails without it). `/health` shows the running version.

**Release** (REL-1), from an up-to-date `main` whose CI is green:

```sh
git tag v1.2.3 && git push origin v1.2.3     # release.yml publishes :1, :1.2, :1.2.3 and :latest
gh release create v1.2.3 --generate-notes     # add --prerelease for v1.2.3-rc.1
```

A tag with a suffix (`v1.2.3-rc.1`) publishes only `:1.2.3-rc.1`, so it can run on staging first without becoming `:latest`. Migrations are additive (CLAUDE.md), so the previous release can still read the data of the new one. **Update production:** set the new `MINCIO_VERSION`, then `docker compose pull app-production && docker compose up -d app-production`. The app snapshots the database first when migrations are pending (section 6).

Before enabling Authentik sign-in on staging or production, follow the two Authentik rules in the README (bind the application to a group; turn off self-service email changes). mincio itself links accounts only for a verified email.

## 6. Backups and restore

The app writes a backup to `/data/backups/` every night (newest `BACKUP_KEEP`, default 7) and a `pre-migration-<time>-to-<migration>.db` snapshot whenever a start would run migrations. On the VPS, the volume is `<project>_staging_data` (`docker volume inspect`). Each file is a complete database.

**Restore** (replace `app-staging` with `app-production` as needed):

```sh
cd /opt/mincio
docker compose stop app-staging
docker compose run --rm --no-deps --entrypoint sh app-staging -c \
  'rm -f /data/mincio.db-wal /data/mincio.db-shm && cp /data/backups/<file>.db /data/mincio.db'
docker compose start app-staging
```

Check that the data is there before deleting anything. **Roll back a release:** set `MINCIO_VERSION` to the previous version, restore the newest `pre-migration-*` snapshot as above, and `docker compose up -d`. Without the restore the old version refuses to start on the newer database and names the migration; `MINCIO_ALLOW_UNKNOWN_MIGRATIONS=1` overrides that, but only for a release that is known to be compatible. The file name shows the migration it was taken for. Do one drill like this before real work moves in.

**Off-site copy.** The backups share a disk with the data, so copy them to a second provider from the host. With [restic](https://restic.net) to any S3-compatible bucket or SFTP target:

```sh
# one-time: restic -r <repository> init   (keep the password in a password manager)
# /etc/cron.d/mincio-offsite, as root, every night after the 03:00 backup:
30 4 * * * root RESTIC_REPOSITORY=<repository> RESTIC_PASSWORD_FILE=/root/.restic-password \
  restic backup /var/lib/docker/volumes/mincio_staging_data/_data/backups \
  && restic forget --keep-daily 14 --keep-weekly 8 --prune
```

Restore from it with `restic restore latest --target /tmp/restore`, then put a file back as above. Try a restore from the second provider once, too.
