// The small fetch helper the spec mentions instead of a data-fetching library.

export type Me = { id: string; email: string; name: string };

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const sessionEndedListeners = new Set<() => void>();

/** Calls `listener` when the server says the session is gone (a 401). Returns the unsubscribe function. */
export function onSessionEnded(listener: () => void): () => void {
  sessionEndedListeners.add(listener);
  return () => sessionEndedListeners.delete(listener);
}

/** Asks the server who is signed in; a 401 shows the sign-in screen. For paths that cannot read a status (SSE, WebSocket). */
export async function checkSession(): Promise<void> {
  await api("/api/me").catch(() => {});
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
    credentials: "same-origin",
  });
  // Some Better Auth endpoints (delete-consent) answer with an empty body.
  const text = response.headers.get("content-type")?.includes("json") ? await response.text() : "";
  const body = text ? JSON.parse(text) : null;
  // A wrong password is a 401 too, but the sign-in form shows that itself.
  if (response.status === 401 && !path.startsWith("/api/auth/sign-in")) for (const listener of [...sessionEndedListeners]) listener();
  if (!response.ok) throw new ApiError(response.status, body?.message ?? body?.error ?? response.statusText);
  return body as T;
}
