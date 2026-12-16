# Staging and production on a VPS

The maintainers' setup: one VPS runs Caddy, staging (`:main`, redeployed on every merge by `.github/workflows/deploy-staging.yml`) and production (`:latest`), from the files in `deploy/`. For a single instance, use the README instead. Accounts and OIDC sign-in work as described there, with `app-staging` or `app-production` as the service name and `staging.env` or `production.env` as the settings file.

## 1. VPS and domain

- 2 vCPUs, 4 GB RAM, Ubuntu 24.04+, German data centre (e.g. Hetzner CX23, Netcup VPS 1000), your SSH key added.
- **Switch on the provider's automatic daily backups** (DS-1).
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

Or re-run the latest "Deploy staging" workflow. Caddy fetches the certificates itself. `https://<domain>/health` answers `{"ok":true}`; point an uptime monitor (e.g. UptimeRobot) at it.

Production updates when a `vX.Y.Z` tag publishes `:latest`: `docker compose pull app-production && docker compose up -d app-production`.

Before enabling Authentik sign-in on staging or production, follow the two Authentik rules in the README (bind the application to a group; turn off self-service email changes). mincio itself links accounts only for a verified email.
