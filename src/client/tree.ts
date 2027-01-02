// PG-1: the page tree in the browser. It loads from the server, shows queued
// changes at once, and reloads when a change event says the tree changed.
import { useSyncExternalStore } from "react";
import type { Mutation, TreePage } from "../shared/pages.ts";
import { api, checkSession } from "./api.ts";
import { notifyDatabase } from "./databases.ts";
import { pendingMutations } from "./mutations.ts";
import { reloadTrash, trashListening } from "./trash.ts";

type Snapshot = { loaded: boolean; pages: TreePage[]; error: string | null };

let serverPages: TreePage[] = [];
let snapshot: Snapshot = { loaded: false, pages: [], error: null };
const listeners = new Set<() => void>();

function publish(next: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...next };
  for (const listener of listeners) listener();
}

/** A mutation applied to a list of tree pages, as the server will apply it. */
function applyLocal(pages: TreePage[], m: Mutation): TreePage[] {
  switch (m.type) {
    case "page.create":
      return pages.some((p) => p.id === m.id) ? pages : [...pages, { id: m.id, parentId: m.parentId, kind: "page", title: m.title }];
    case "database.create":
      return pages.some((p) => p.id === m.id) ? pages : [...pages, { id: m.id, parentId: m.parentId, kind: "database", title: m.title }];
    // DB-1: rows are not in the tree; the table shows them (src/client/databases.ts).
    case "row.create":
    // DB-2: properties and cells belong to a database's table, not to the tree.
    case "property.create":
    case "property.rename":
    case "property.hideFromAi":
    case "property.delete":
    case "property.move":
    case "cell.set":
    case "relation.create":
    case "relation.link":
    case "relation.unlink":
    case "select.renameOption":
    case "select.deleteOption":
    // DB-6: saved views belong to a database's table.
    case "view.create":
    case "view.rename":
    case "view.update":
    case "view.delete":
      return pages;
    case "page.rename":
      // AI-6: a person's rename ends the AI marker.
      return pages.map((p) => (p.id === m.id ? { ...p, title: m.title, aiEditedBy: null } : p));
    // AI-11: a page or database; a row is not in the tree.
    case "page.hideFromAi":
      return pages.map((p) => (p.id === m.id ? { ...p, hiddenFromAi: m.hidden } : p));
    case "page.move":
      return pages.map((p) => (p.id === m.id ? { ...p, parentId: m.parentId } : p));
    case "page.delete": {
      const gone = new Set([m.id]);
      // Children are listed after parents only by chance, so repeat until nothing changes.
      for (let size = 0; size !== gone.size; ) {
        size = gone.size;
        for (const p of pages) if (p.parentId && gone.has(p.parentId)) gone.add(p.id);
      }
      return pages.filter((p) => !gone.has(p.id));
    }
    // PG-6: the tree only changes once the server has reloaded it.
    case "page.restore":
    case "page.purge":
      return pages;
  }
}

/** Server state plus the mutations that are still queued. */
function recompute() {
  publish({ pages: pendingMutations().reduce(applyLocal, serverPages) });
}

/** Called by the mutation queue when it accepts a mutation. */
export function showMutation(m: Mutation) {
  publish({ pages: applyLocal(snapshot.pages, m), error: null });
}

/** Drops optimistic changes: back to the server state. */
export function revert() {
  recompute();
}

export function showError(message: string) {
  publish({ error: message });
}

export function dismissError() {
  publish({ error: null });
}

export async function reloadTree() {
  const { pages } = await api<{ pages: TreePage[] }>("/api/pages");
  serverPages = pages;
  publish({ loaded: true });
  recompute();
}

const changeListeners = new Set<() => void>();

/** PG-7: calls `listener` after every change event, and after a reconnect, when some may have been missed. Returns the unsubscribe function. */
export function onServerChange(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => void changeListeners.delete(listener);
}

let source: EventSource | null = null;

/** Change events: reload the tree whenever another browser (or this one) changes it. */
export function connectEvents() {
  if (source) return () => {};
  source = new EventSource("/api/events");
  // "ready" also arrives after a reconnect, when events may have been missed.
  source.addEventListener("ready", () => {
    void reloadTree().catch(() => {});
    notifyDatabase(null);
    for (const listener of changeListeners) listener();
  });
  source.addEventListener("change", (e) => {
    const event = JSON.parse((e as MessageEvent).data) as { type: string; id?: string };
    if (event.type === "database") notifyDatabase(event.id ?? null);
    if (event.type === "tree") {
      void reloadTree().catch(() => {});
      if (trashListening()) void reloadTrash().catch(() => {});
    }
    for (const listener of changeListeners) listener();
  });
  // A 401 closes the stream for good; ask the server, which shows the sign-in screen.
  source.addEventListener("error", () => {
    if (source?.readyState === EventSource.CLOSED) void checkSession();
  });
  return () => {
    source?.close();
    source = null;
  };
}

/** The tree as it is shown now (for tests and non-React code). */
export function treeSnapshot(): Snapshot {
  return snapshot;
}

export function useTree(): Snapshot {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    treeSnapshot,
  );
}
