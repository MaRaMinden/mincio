import { betterAuth } from "better-auth";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import type { Config } from "./config.ts";
import type { DB } from "./db.ts";

export const OIDC_PROVIDER_ID = "authentik";

/**
 * AC-1, AC-2, SEC-1: email and password sign-in without a sign-up page,
 * plus optional OIDC (Authentik) when its three variables are set.
 * Accounts are created with the server commands in cli.ts.
 */
export function createAuth(db: DB, config: Config) {
  const secure = config.publicUrl.startsWith("https://");
  return betterAuth({
    database: db,
    baseURL: config.publicUrl,
    secret: config.authSecret,
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
    account: {
      // AC-2: a first OIDC sign-in with the email of an existing account links to it.
      accountLinking: { enabled: true, trustedProviders: [OIDC_PROVIDER_ID] },
    },
    advanced: {
      useSecureCookies: secure,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure },
    },
    plugins: config.oidc
      ? [
          genericOAuth({
            config: [
              {
                providerId: OIDC_PROVIDER_ID,
                discoveryUrl: `${config.oidc.issuer}/.well-known/openid-configuration`,
                clientId: config.oidc.clientId,
                clientSecret: config.oidc.clientSecret,
                scopes: ["openid", "email", "profile"],
              },
            ],
          }),
        ]
      : [],
  });
}

export type Auth = ReturnType<typeof createAuth>;
