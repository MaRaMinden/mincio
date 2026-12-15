// The small fetch helper the spec mentions instead of a data-fetching library.

export type Me = { id: string; email: string; name: string };

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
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
  if (!response.ok) throw new ApiError(response.status, body?.message ?? body?.error ?? response.statusText);
  return body as T;
}
