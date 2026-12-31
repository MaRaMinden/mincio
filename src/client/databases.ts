// DB-1: a database's rows and a row in the browser. Both load from the server and reload when a
// change event names their database (CO-3 builds on this). Changes never go through here:
// they go through the mutation queue (CO-4).
import { useCallback, useEffect, useRef, useState } from "react";
import type { Filter, RowResponse, RowsResponse, Sort, View } from "../shared/databases.ts";
import { api } from "./api.ts";
import { settled } from "./mutations.ts";

const listeners = new Set<(id: string | null) => void>();

/** Called when a change event names a database (or, with null, after a reconnect: any database may have changed). */
export function notifyDatabase(id: string | null) {
  for (const listener of listeners) listener(id);
}

/** Calls `listener` whenever any database changed. Returns the unsubscribe function. */
export function onDatabaseChange(listener: () => void): () => void {
  const each = () => listener();
  listeners.add(each);
  return () => void listeners.delete(each);
}

/** Loads `path` now and again whenever a database changes. `databaseId` limits reloads to events for it. */
function useLoaded<T>(path: string | null, databaseId?: string, options: { fallback?: string; keepData?: boolean } = {}) {
  const { fallback, keepData } = options;
  const latest = useRef(0);
  const [data, setData] = useState<T | null>(null);
  const [missing, setMissing] = useState(false);

  const load = useCallback(
    () => {
      if (path === null) return Promise.resolve();
      // An answer to an older request must not replace the answer to a newer one.
      const mine = ++latest.current;
      const show = (value: T) => {
        if (mine !== latest.current) return;
        setData(value);
        setMissing(false);
      };
      return api<T>(path).then(show, () =>
        // A filter on a property that was just deleted is refused: show the unfiltered rows, whose
        // properties let the table drop that filter.
        fallback ? api<T>(fallback).then(show, () => mine === latest.current && setMissing(true)) : setMissing(true),
      );
    },
    [path, fallback],
  );

  useEffect(() => {
    let current = true;
    if (!keepData) setData(null);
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
  }, [load, databaseId, keepData]);

  return { data, missing, reload: load };
}

/**
 * DB-1: the rows of a database, in the order the server lists them; DB-4: only those matching `filters`;
 * DB-5: sorted by `sort`. While a changed filter or sort loads, the previous rows stay on screen.
 */
export function useRows(databaseId: string, filters: Filter[] = [], sort: Sort | null = null, enabled = true) {
  const base = `/api/databases/${databaseId}/rows`;
  const query = [filters.length > 0 && `filters=${encodeURIComponent(JSON.stringify(filters))}`, sort && `sort=${encodeURIComponent(JSON.stringify(sort))}`].filter(Boolean).join("&");
  // A filter or sort on a property that was just deleted is refused: show the unfiltered, unsorted rows, whose properties let the table drop it.
  return useLoaded<RowsResponse>(!enabled ? null : query ? `${base}?${query}` : base, databaseId, { fallback: query ? base : undefined, keepData: true });
}

/** DB-1: a row opened as a page. Reloads when any database changes, since the row's own database is not known before it loads. */
export function useRow(rowId: string) {
  return useLoaded<RowResponse>(`/api/rows/${rowId}`);
}

/** DB-6: the saved views of a database, reloaded when it changes (also when another browser changes them). `null` while loading. */
export function useViews(databaseId: string) {
  const { data, reload } = useLoaded<View[]>(`/api/databases/${databaseId}/views`, databaseId, { keepData: true });
  return { views: data, reload };
}
