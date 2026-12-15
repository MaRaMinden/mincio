// DB-1: a database's rows and a row in the browser. Both load from the server and reload when a
// change event names their database (CO-3 builds on this). Changes never go through here:
// they go through the mutation queue (CO-4).
import { useCallback, useEffect, useRef, useState } from "react";
import type { RowResponse, RowsResponse } from "../shared/databases.ts";
import { api } from "./api.ts";
import { settled } from "./mutations.ts";

const listeners = new Set<(id: string | null) => void>();

/** Called when a change event names a database (or, with null, after a reconnect: any database may have changed). */
export function notifyDatabase(id: string | null) {
  for (const listener of listeners) listener(id);
}

/** Loads `path` now and again whenever a database changes. `databaseId` limits reloads to events for it. */
function useLoaded<T>(path: string | null, databaseId?: string) {
  const [data, setData] = useState<T | null>(null);
  const [missing, setMissing] = useState(false);

  // CO-3: only the newest request may set the data, so a slow older answer never replaces a newer one.
  const latest = useRef(0);
  const load = useCallback(() => {
    if (path === null) return Promise.resolve();
    const mine = ++latest.current;
    return api<T>(path).then(
      (value) => {
        if (mine !== latest.current) return;
        setData(value);
        setMissing(false);
      },
      () => {
        if (mine === latest.current) setMissing(true);
      },
    );
  }, [path]);

  useEffect(() => {
    let current = true;
    setData(null);
    setMissing(false);
    // A row or database created a moment ago may still be in the queue: ask once the server has it.
    void settled().then(() => { if (current) void load(); });
    const onChange = (id: string | null) => {
      if (current && (id === null || databaseId === undefined || id === databaseId)) void load();
    };
    listeners.add(onChange);
    return () => {
      current = false;
      listeners.delete(onChange);
    };
  }, [load, databaseId]);

  return { data, missing, reload: load };
}

/** DB-1: the rows of a database, in the order the server lists them. */
export function useRows(databaseId: string) {
  return useLoaded<RowsResponse>(`/api/databases/${databaseId}/rows`, databaseId);
}

/** DB-1: a row opened as a page. Reloads when any database changes, since the row's own database is not known before it loads. */
export function useRow(rowId: string) {
  return useLoaded<RowResponse>(`/api/rows/${rowId}`);
}
