// PG-6: the trash view's data. It loads while the trash view is open and
// reloads when a change event says the tree changed.
import { useSyncExternalStore } from "react";
import type { TrashedPage } from "../shared/pages.ts";
import { api } from "./api.ts";

type Snapshot = { loaded: boolean; pages: TrashedPage[] };

let snapshot: Snapshot = { loaded: false, pages: [] };
const listeners = new Set<() => void>();

function publish(next: Snapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

export async function reloadTrash() {
  const { pages } = await api<{ pages: TrashedPage[] }>("/api/trash");
  publish({ loaded: true, pages });
}

/** Hides an entry at once, before the reload confirms the change. */
export function hideTrashed(id: string) {
  publish({ ...snapshot, pages: snapshot.pages.filter((p) => p.id !== id) });
}

export function useTrash(): Snapshot {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshot,
  );
}

export function trashListening(): boolean {
  return listeners.size > 0;
}
