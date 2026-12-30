// CO-4: the one mutation queue. Every database change the browser makes goes
// through `enqueue`, also when online. The queue sends mutations one at a time,
// in order, and shows an error if one fails. Mutations are idempotent, so a
// later version can resend them after a lost connection.
import type { Mutation } from "../shared/pages.ts";
import { api, ApiError } from "./api.ts";
import { isOffline } from "./connection.ts";
import { reloadTrash, trashListening } from "./trash.ts";
import { reloadTree, revert, showError, showMutation } from "./tree.ts";

const SIGNED_OUT_MESSAGE = "You were signed out. The change was not saved.";
const OFFLINE_MESSAGE = "You are offline. The change was not saved.";

const queue: Mutation[] = [];
let sending = false;
let idle: (() => void)[] = [];

/** Resolves once every queued mutation has been answered by the server (or refused). */
export function settled(): Promise<void> {
  return queue.length === 0 && !sending ? Promise.resolve() : new Promise((resolve) => idle.push(resolve));
}

/** Mutations not yet confirmed by the server, oldest first. */
export function pendingMutations(): readonly Mutation[] {
  return queue;
}

/** DB-7: what to do when the server refuses a mutation, such as dropping a cell's unsaved text. */
const onRefused = new WeakMap<Mutation, () => void>();
/** DB-3: the mutation that another one needs, such as the new row a link points to. */
const needed = new WeakMap<Mutation, Mutation>();

/**
 * CO-2: while offline, changes are refused, not queued. Returns whether the mutation was accepted.
 * DB-7: `onError` runs if the server later refuses it, so a cell can go back to its saved value.

 * DB-3: a mutation that `needs` an earlier one is never sent if that one fails.
 */
export function enqueue(m: Mutation, options: { onError?: () => void; needs?: Mutation } = {}): boolean {
  if (isOffline()) {
    showError(OFFLINE_MESSAGE);
    return false;
  }
  showMutation(m);
  if (options.onError) onRefused.set(m, options.onError);
  if (options.needs) needed.set(m, options.needs);
  // While typing a title, an unsent rename of the same page is replaced, so a
  // burst of keystrokes becomes one request per round trip.
  const last = queue.length - 1;
  const lastIsUnsent = last > 0 || (last === 0 && !sending);
  if (m.type === "page.rename" && lastIsUnsent && queue[last].type === "page.rename" && queue[last].id === m.id) {
    queue[last] = m;
  } else {
    queue.push(m);
  }
  void flush();
  return true;
}

async function flush() {
  if (sending) return;
  sending = true;
  while (queue.length) {
    try {
      await api("/api/mutations", { method: "POST", body: JSON.stringify(queue[0]) });
      queue.shift();
    } catch (error) {
      const refused = queue.shift();
      if (refused) onRefused.get(refused)?.();
      for (let i = queue.length - 1; i >= 0; i--) {
        if (needed.get(queue[i]!) !== refused) continue;
        const [dropped] = queue.splice(i, 1);
        onRefused.get(dropped!)?.();
      }
      showError(
        error instanceof ApiError
          ? error.status === 401
            ? SIGNED_OUT_MESSAGE
            : error.status < 500
            ? error.message
            : "The change could not be saved. Check your connection and try again."
          : OFFLINE_MESSAGE,
      );
      revert();
      await reloadTree().catch(() => {});
      // The trash hides an entry at once (hideTrashed); a refused restore or purge brings it back.
      if (trashListening()) await reloadTrash().catch(() => {});
    }
  }
  sending = false;
  for (const resolve of idle.splice(0)) resolve();
}
