// CO-2: is the browser connected? Offline means the browser reports it, or the
// page-body WebSocket (Hocuspocus) was connected once and has dropped.
import { useSyncExternalStore } from "react";

let browserOnline = typeof navigator === "undefined" ? true : navigator.onLine;
let collabOnline = true;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => {
    browserOnline = true;
    notify();
  });
  window.addEventListener("offline", () => {
    browserOnline = false;
    notify();
  });
}

/** Called by the editor with the state of its WebSocket. */
export function setCollabOnline(value: boolean) {
  if (collabOnline === value) return;
  collabOnline = value;
  notify();
}

export function isOffline(): boolean {
  return !browserOnline || !collabOnline;
}

export function useOffline(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isOffline,
  );
}
