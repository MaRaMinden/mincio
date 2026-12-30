// PG-6: after something is moved to the trash, a line says so and offers Undo. One at a time: the latest.
import { useEffect, useState, useSyncExternalStore } from "react";
import { enqueue } from "./mutations.ts";

/** How long the line stays, once neither the pointer nor the focus is on it. */
const STAYS_MS = 10_000;

type Trashed = { id: string; title: string };

let trashed: Trashed | null = null;
const listeners = new Set<() => void>();

function show(next: Trashed | null) {
  trashed = next;
  for (const listener of listeners) listener();
}

const drop = (id: string) => trashed?.id === id && show(null);

/** Deletes a page, database or row, and offers to undo it if the delete was accepted. */
export function moveToTrash(id: string, title: string) {
  // A delete the server refuses takes its line away; the error banner says why.
  if (enqueue({ type: "page.delete", id }, { onError: () => drop(id) })) show({ id, title });
}

export function TrashedNotice() {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => trashed,
  );
  // Gone with the app (signing out), so it does not come back with the next sign-in.
  useEffect(() => () => show(null), []);
  // The wrapper is always there, so screen readers announce a line that appears in it.
  return <div className="trashed-notice" aria-live="polite">{current && <Line key={current.id} {...current} />}</div>;
}

function Line({ id, title }: Trashed) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (hovered || focused) return;
    const timer = setTimeout(() => drop(id), STAYS_MS);
    return () => clearTimeout(timer);
  }, [id, hovered, focused]);

  return (
    <p
      role="status"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <span>'{title}' moved to trash</span> ·{" "}
      <button type="button" className="btn-link" onClick={() => enqueue({ type: "page.restore", id }) && drop(id)}>
        Undo
      </button>
    </p>
  );
}
