import type { DB } from "./db.ts";

/** AC-1: tells whether a session is still there and has not expired, for connections that outlive the request that opened them. */
export function sessionCheck(db: DB): (sessionId: string) => boolean {
  const find = db.prepare('select 1 from "session" where "id" = ? and "expiresAt" > ?');
  return (sessionId) => find.get(sessionId, new Date().toISOString()) !== undefined;
}
