import { betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { apiKey } from "@better-auth/api-key";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import { jwt } from "better-auth/plugins/jwt";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import type { Config } from "./config.ts";
import type { DB } from "./db.ts";

export const OIDC_PROVIDER_ID = "authentik";
/** AI-2: every personal API key starts with this, so keys are easy to tell from OAuth tokens. */
export const API_KEY_PREFIX = "mincio_";
/** AI-6: the OAuth scope that lets an AI app change the workspace; the user may refuse it on the consent page. */
export const WRITE_SCOPE = "write";
/** AI-6: the API key permission that lets a key change the workspace. */
export const WRITE_PERMISSION = { workspace: ["read", "write"] };
const READ_PERMISSION = { workspace: ["read"] };

/** AI-2, SEC-3: OAuth access tokens for AI apps live 15 minutes; apps refresh them. */
export const ACCESS_TOKEN_SECONDS = 15 * 60;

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
      // AC-2: a first OIDC sign-in with the email of an existing account links to it, but only when
      // the provider says email_verified: true. Authentik is deliberately not a trusted provider:
      // trusting it would skip that check and let anyone who can set their email there take over an account.
      accountLinking: { enabled: true },
    },
    advanced: {
      useSecureCookies: secure,
      // SEC-1: read X-Forwarded-For from the right, past these proxies. Empty: only a single-value header counts.
      ipAddress: { trustedProxies: config.trustedProxies },
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure },
    },
    hooks: {
      // SEC-3: revoking an app (Settings, Connected apps) deletes its consent. Better Auth leaves the
      // app's refresh tokens alone, so the app could keep minting access tokens; they go too.
      // Their access-token rows go with them (on delete cascade).
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/oauth2/delete-consent") return;
        db.prepare(
          `delete from "oauthRefreshToken" where "userId" is not null and not exists (
             select 1 from "oauthConsent" c
             where c."userId" = "oauthRefreshToken"."userId" and c."clientId" = "oauthRefreshToken"."clientId")`,
        ).run();
      }),
    },
    // The OAuth provider issues the tokens itself; /token is the session-token route of the JWT plugin.
    disabledPaths: ["/token"],
    plugins: [
      ...(config.oidc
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
        : []),
      // AI-2: personal API keys. Hashed in the database (the default); the per-key rate limit is off
      // (it would cut off a script after a few calls); keys never become browser sessions.
      // AI-6: "Allow writing" sends metadata {write: true} with the create request; it decides the key's
      // permissions once. Permissions can only be set by the server, so a key's access never changes later.
      apiKey({
        defaultPrefix: API_KEY_PREFIX,
        rateLimit: { enabled: false },
        enableSessionForAPIKeys: false,
        enableMetadata: true,
        permissions: {
          defaultPermissions: (_referenceId, ctx) =>
            (ctx?.body as { metadata?: { write?: unknown } } | undefined)?.metadata?.write === true ? WRITE_PERMISSION : READ_PERMISSION,
        },
      }),
      // AI-2: OAuth for chat apps. AI-6: the `write` scope adds the write tools, if the user allows it on the consent page.
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/oauth/consent",
        resource: `${config.publicUrl}/mcp`,
        accessTokenExpiresIn: ACCESS_TOKEN_SECONDS,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        scopes: ["openid", "profile", "email", "offline_access", WRITE_SCOPE],
      }),
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
