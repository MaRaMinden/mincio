/**
 * Change events: one in-process bus. Each signed-in browser holds one SSE
 * stream (GET /api/events) and reloads what an event names.
 */
export type ChangeEvent = { type: "tree" } | { type: "database"; id: string };

/** "These databases changed": one event each, none twice. DB-3 names both sides of a relation: `databaseChanged(source, counterpart)`. */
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
