import type { HocuspocusProvider } from "@hocuspocus/provider";
import { useCallback, useSyncExternalStore } from "react";

/**
 * PG-8: one person edits a drawing at a time. Who has one open says so in the page's awareness, next to the cursor
 * (CO-1), so the server keeps nothing: the claim ends with the connection, and awareness drops a silent one after 30 s.
 */
export type Awareness = NonNullable<HocuspocusProvider["awareness"]>;
type Claim = { id: string; since: number };
export type DrawingEditor = { client: number; since: number; name: string };

const FIELD = "drawing";

/** Of two people who opened a drawing at the same moment, every browser picks the same one: the earlier, then the lower client id. */
export const isBefore = (a: Omit<DrawingEditor, "name">, b: Omit<DrawingEditor, "name">) => a.since < b.since || (a.since === b.since && a.client < b.client);

function editorsOf(awareness: Awareness, id: string): DrawingEditor[] {
  const editors: DrawingEditor[] = [];
  for (const [client, state] of awareness.getStates() as Map<number, { user?: { name?: unknown }; [FIELD]?: Claim | null }>) {
    const claim = state[FIELD];
    if (claim?.id === id) editors.push({ client, since: Number(claim.since) || 0, name: String(state.user?.name ?? "Someone") });
  }
  return editors.sort((a, b) => (isBefore(a, b) ? -1 : 1));
}

/** Who else has this drawing open. Another tab of the same user counts as someone else. */
export const otherEditor = (awareness: Awareness, id: string) => editorsOf(awareness, id).find((e) => e.client !== awareness.clientID) ?? null;

export const ownClaim = (awareness: Awareness, id: string) => editorsOf(awareness, id).find((e) => e.client === awareness.clientID) ?? null;

export const claim = (awareness: Awareness, id: string) => awareness.setLocalStateField(FIELD, { id, since: Date.now() } satisfies Claim);

export function release(awareness: Awareness) {
  if (awareness.getLocalState()?.[FIELD]) awareness.setLocalStateField(FIELD, null);
}

/** The name of the person who else has this drawing open, kept up to date. */
export function useOtherEditor(awareness: Awareness, id: string): string | null {
  const subscribe = useCallback(
    (listener: () => void) => {
      awareness.on("change", listener);
      return () => awareness.off("change", listener);
    },
    [awareness],
  );
  return useSyncExternalStore(subscribe, () => otherEditor(awareness, id)?.name ?? null);
}
