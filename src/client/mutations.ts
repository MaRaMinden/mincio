// CO-4: the one mutation queue. Every database change the browser makes goes
// through `enqueue`, also when online. The queue sends mutations one at a time,
// in order, and shows an error if one fails. Mutations are idempotent, so a
// later version can resend them after a lost connection.
import type { Mutation } from "../shared/pages.ts";
import { api, ApiError } from "./api.ts";
import { reloadTree, showError, showMutation } from "./tree.ts";

const queue: Mutation[] = [];
let sending = false;

/** Mutations not yet confirmed by the server, oldest first. */
export function pendingMutations(): readonly Mutation[] {
  return queue;
}

export function enqueue(m: Mutation) {
  showMutation(m);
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
}

async function flush() {
  if (sending) return;
  sending = true;
  while (queue.length) {
    try {
      await api("/api/mutations", { method: "POST", body: JSON.stringify(queue[0]) });
      queue.shift();
    } catch (error) {
      queue.shift();
      showError(
        error instanceof ApiError && error.status < 500
          ? error.message
          : "The change could not be saved. Check your connection and try again.",
      );
      await reloadTree().catch(() => {});
    }
  }
  sending = false;
}
