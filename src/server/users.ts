import { randomBytes } from "node:crypto";
import type { Auth } from "./auth.ts";

/** A random 24-character password (18 random bytes, URL-safe). */
export function generatePassword(): string {
  return randomBytes(18).toString("base64url");
}

async function context(auth: Auth) {
  return auth.$context;
}

/** AC-1: `user add <email>` creates an account and returns its generated password. */
export async function addUser(auth: Auth, email: string, name?: string): Promise<string> {
  const ctx = await context(auth);
  const normalized = email.trim().toLowerCase();
  if (await ctx.internalAdapter.findUserByEmail(normalized)) {
    throw new Error(`An account for ${normalized} already exists`);
  }
  const password = generatePassword();
  const user = await ctx.internalAdapter.createUser(
    { email: normalized, name: name ?? normalized.split("@")[0], emailVerified: true },
    { method: "admin" },
  );
  await ctx.internalAdapter.linkAccount({
    userId: user.id,
    providerId: "credential",
    accountId: user.id,
    password: await ctx.password.hash(password),
  });
  return password;
}

async function requireUser(auth: Auth, email: string) {
  const ctx = await context(auth);
  const found = await ctx.internalAdapter.findUserByEmail(email.trim().toLowerCase());
  if (!found) throw new Error(`No account for ${email}`);
  return { ctx, user: found.user };
}

/** AC-1: `user reset-password <email>` sets a new password and ends the user's sessions. */
export async function resetPassword(auth: Auth, email: string): Promise<string> {
  const { ctx, user } = await requireUser(auth, email);
  const password = generatePassword();
  const hash = await ctx.password.hash(password);
  const credential = await ctx.internalAdapter.findCredentialAccount(user.id);
  if (credential) {
    await ctx.internalAdapter.updatePassword(user.id, hash);
  } else {
    // An account that so far only signed in through OIDC gets a password too.
    await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: hash });
  }
  await ctx.internalAdapter.deleteUserSessions(user.id);
  return password;
}

/**
 * AC-1: `user remove <email>` deletes the account, its sessions and (from M1)
 * its API keys. Pages the user wrote stay: page tables must not cascade on user deletion.
 */
export async function removeUser(auth: Auth, email: string): Promise<void> {
  const { ctx, user } = await requireUser(auth, email);
  await ctx.internalAdapter.deleteUserSessions(user.id);
  await ctx.internalAdapter.deleteAccounts(user.id);
  // AI-2: the apikey table has no foreign key to the user, so its rows go here. OAuth consents
  // and tokens are deleted with the user (on delete cascade).
  await ctx.adapter.deleteMany({ model: "apikey", where: [{ field: "referenceId", value: user.id }] });
  await ctx.internalAdapter.deleteUser(user.id);
}
