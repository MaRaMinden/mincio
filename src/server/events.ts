/**
 * Change events: one in-process bus. Each signed-in browser holds one SSE
 * stream (GET /api/events) and reloads what an event names.
 */
export type ChangeEvent = { type: "tree" } | { type: "database"; id: string };

/** Change events naming each of these databases once (the same database may be named by several rows). */
export function databaseChanged(...ids: string[]): ChangeEvent[] {
  return [...new Set(ids)].map((id) => ({ type: "database", id }));
}

type Listener = (event: ChangeEvent) => void;

export function createEvents() {
  const listeners = new Set<Listener>();
  return {
    emit(event: ChangeEvent) {
      for (const listener of listeners) listener(event);
    },
    subscribe(listener: Listener): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type Events = ReturnType<typeof createEvents>;
