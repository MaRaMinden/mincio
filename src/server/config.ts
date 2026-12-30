import { join } from "node:path";

// All configuration comes from environment variables (see .env.example).

export type Config = {
  port: number;
  dataDir: string;
  backupDir: string;
  backupKeep: number;
  /** DS-2: start even if the database holds migrations this build does not know. */
  allowUnknownMigrations: boolean;
  publicUrl: string;
  /** SEC-1: addresses of reverse proxies that append to X-Forwarded-For. */
  trustedProxies: string[];
  authSecret: string;
  oidc: { issuer: string; clientId: string; clientSecret: string } | null;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const publicUrl = env.PUBLIC_URL ?? "http://localhost:3000";
  const authSecret = env.BETTER_AUTH_SECRET ?? "";
  if (authSecret.length < 32 && env.NODE_ENV === "production") {
    throw new Error("BETTER_AUTH_SECRET must be set to at least 32 random characters");
  }
  const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET } = env;
  const oidc =
    OIDC_ISSUER && OIDC_CLIENT_ID && OIDC_CLIENT_SECRET
      ? { issuer: OIDC_ISSUER.replace(/\/$/, ""), clientId: OIDC_CLIENT_ID, clientSecret: OIDC_CLIENT_SECRET }
      : null;
  const dataDir = env.DATA_DIR ?? "./data";
  return {
    backupDir: env.BACKUP_DIR ?? join(dataDir, "backups"),
    backupKeep: Math.max(1, Number(env.BACKUP_KEEP ?? 7) || 7),
    allowUnknownMigrations: env.MINCIO_ALLOW_UNKNOWN_MIGRATIONS === "1",
    port: Number(env.PORT ?? 3000),
    dataDir,
    publicUrl,
    trustedProxies: (env.TRUSTED_PROXIES ?? "").split(",").map((p) => p.trim()).filter(Boolean),
    authSecret: authSecret || "dev-secret-change-me-dev-secret-change-me",
    oidc,
  };
}
