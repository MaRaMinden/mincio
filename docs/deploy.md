# Setting up the server

This sets up staging on one VPS. Production is added in M3 the same way (see the comments in `deploy/docker-compose.yml`). Allow about an hour.

## 1. Rent the VPS

- 2 vCPUs, 4 GB RAM, Ubuntu 24.04 or newer, in a German data centre (for example Hetzner CX23 or Netcup VPS 1000).
- **Switch on the provider's automatic daily backups** (DS-1).
- Add your SSH key while ordering.

## 2. Point a domain at it

Create a DNS `A` record (and `AAAA` if the VPS has IPv6), for example `staging.suction.example.org` → the VPS's IP address.

## 3. Install Docker

Log in as root and run:

```sh
apt update && apt upgrade -y
curl -fsSL https://get.docker.com | sh
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
```

## 4. Create a deploy user for GitHub

GitHub Actions logs in as this user to pull the new image and restart staging.

```sh
adduser --disabled-password --gecos "" deploy
usermod -aG docker deploy
mkdir -p /opt/suction && chown deploy:deploy /opt/suction
```

On your own computer, make a key pair just for deploys:

```sh
ssh-keygen -t ed25519 -f suction-deploy -N "" -C "github-deploy"
```

Put the **public** key on the server:

```sh
mkdir -p /home/deploy/.ssh
echo "<contents of suction-deploy.pub>" >> /home/deploy/.ssh/authorized_keys
chown -R deploy:deploy /home/deploy/.ssh && chmod 700 /home/deploy/.ssh && chmod 600 /home/deploy/.ssh/authorized_keys
```

## 5. Copy the deploy files

As the `deploy` user, put `deploy/docker-compose.yml` and `deploy/Caddyfile` from the repository into `/opt/suction`, then create the settings:

```sh
cd /opt/suction
curl -fsSLO https://raw.githubusercontent.com/MaRaMinden/suction/main/deploy/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/MaRaMinden/suction/main/deploy/Caddyfile
curl -fsSL https://raw.githubusercontent.com/MaRaMinden/suction/main/deploy/staging.env.example -o staging.env
echo "STAGING_DOMAIN=staging.suction.example.org" > .env
```

Edit `staging.env`: set `PUBLIC_URL=https://staging.suction.example.org` and `BETTER_AUTH_SECRET` to the output of `openssl rand -base64 32`.

## 6. Let the server pull the image

The image is in the GitHub Container Registry. While the repository is private, the server needs a token to pull it:

1. On GitHub: Settings → Developer settings → Personal access tokens → Tokens (classic) → new token with only `read:packages`.
2. On the server, as `deploy`: `echo <token> | docker login ghcr.io -u <your GitHub username> --password-stdin`

Once the repository and package are public (M3), this step is no longer needed.

## 7. Add the secrets on GitHub

In the repository: Settings → Secrets and variables → Actions → New repository secret:

| Name | Value |
| --- | --- |
| `STAGING_HOST` | the VPS's IP address or domain |
| `STAGING_USER` | `deploy` |
| `STAGING_SSH_KEY` | the contents of the **private** key file `suction-deploy` |

Then delete the private key from your computer, or keep it in a password manager.

## 8. Start it

Re-run the latest "Deploy staging" workflow on GitHub (Actions tab), or on the server:

```sh
cd /opt/suction && docker compose up -d
```

Caddy gets the HTTPS certificate by itself. Check `https://staging.suction.example.org/health`: it should answer `{"ok":true}`.

## 9. Create accounts

```sh
cd /opt/suction
docker compose exec app-staging node src/server/cli.ts user add anna@example.org "Anna"
```

The command prints the password; pass it on safely. Also `user reset-password <email>` and `user remove <email>`.

## 10. Optional: sign-in with Authentik

In Authentik, create an OAuth2/OpenID provider and application:

- Client type: confidential.
- Redirect URI: `https://staging.suction.example.org/api/auth/callback/authentik`
- Scopes: `openid`, `email`, `profile`.

Put the issuer URL (for example `https://auth.example.org/application/o/suction`), client ID and secret into `staging.env` as `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`, then `docker compose up -d`. The sign-in page now shows "Sign in with Authentik". A first sign-in through Authentik creates the account; if an account with the same email already exists (made with `user add`), the two are linked (AC-2). So everyone who can sign in to this Authentik application can get in: limit who may use it in Authentik.

## 11. Uptime monitor

Point a free monitor (for example UptimeRobot or Better Stack) at `https://staging.suction.example.org/health`.
