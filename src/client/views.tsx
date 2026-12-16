// DB-6: the table's filters and sort in the URL, and saved views as tabs above the table.
// The URL format is in src/shared/views.ts. Changing a filter or the sort while a view is open only
// changes the URL; "Save view" → "Update" stores it in the view.
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { viewNameError, type Filter, type Sort, type View } from "../shared/databases.ts";
import { parseTableSearch, tableSearch, tableState, type TableState } from "../shared/views.ts";
import { uuidv7 } from "../shared/uuid.ts";
import { useViews } from "./databases.ts";
import { Menu } from "./Menu.tsx";
import { enqueue, settled } from "./mutations.ts";

/** Views this browser has just created: until the server has them, a `?view=` for one is not "missing". */
const creating = new Set<string>();

const same = (a: TableState, b: TableState) => JSON.stringify([a.filters, a.sort]) === JSON.stringify([b.filters, b.sort]);

export type TableControl = {
  databaseId: string;
  reloadViews: () => Promise<unknown>;
  filters: Filter[];
  sort: Sort | null;
  /** False while an open view's saved state is still loading, so the rows are not fetched twice. */
  ready: boolean;
  views: View[] | null;
  view: View | undefined;
  /** The URL differs from the open view's saved state. */
  dirty: boolean;
  setState: (state: TableState) => void;
  open: (viewId: string | null) => void;
};

/** The table's filters and sort, read from and written to the URL (`?view=`, `?filters=`, `?sort=`). */
export function useTableState(databaseId: string): TableControl {
  const location = useLocation();
  const navigate = useNavigate();
  const { views, reload } = useViews(databaseId);
  const parsed = useMemo(() => parseTableSearch(location.search), [location.search]);
  const view = views?.find((v) => v.id === parsed.view);
  const state = tableState(parsed, view);
  const saved: TableState | null = view ? { filters: view.filters, sort: view.sort } : null;

  // A view that does not exist (any more) is dropped from the URL, keeping the filters and sort.
  const missing = !!parsed.view && !!views && !view && !creating.has(parsed.view);
  useEffect(() => {
    if (missing) navigate({ search: tableSearch({ view: null, override: parsed.override }) }, { replace: true });
  }, [missing, views]); // eslint-disable-line react-hooks/exhaustive-deps

  function setState(next: TableState) {
    // Back to what the view stores: the URL says only which view is open.
    const override = saved && same(next, saved) ? null : next;
    const search = tableSearch({ view: parsed.view, override });
    if (search !== location.search) navigate({ search }, { replace: true });
  }
  return {
    databaseId,
    reloadViews: reload,
    ...state,
    ready: !parsed.view || !!views,
    views,
    view,
    dirty: !!saved && !same(state, saved),
    setState,
    open: (viewId) => navigate({ search: tableSearch({ view: viewId, override: null }) }),
  };
}

/** The tabs "All rows" and one per saved view, and the "Save view" button. */
export function ViewTabs({ table }: { table: TableControl }) {
  const { views, view, open } = table;
  return (
    <div className="view-bar">
      <div className="view-tabs" role="tablist" aria-label="Views">
        <button type="button" role="tab" className="view-tab" aria-selected={!view} onClick={() => open(null)}>All rows</button>
        {views?.map((v) => (
          <span key={v.id} className="view-tab-group">
            <button type="button" role="tab" className="view-tab" aria-selected={view?.id === v.id} onClick={() => open(v.id)}>{v.name}</button>
          </span>
        ))}
        <SaveView table={table} />
      </div>
      {view && <ViewOptions view={view} views={views ?? []} open={open} />}
    </div>
  );
}

/** Rename and delete for the open view. */
function ViewOptions({ view, views, open }: { view: View; views: View[]; open: (viewId: string | null) => void }) {
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  return (
    <div className="menu-anchor">
      <button type="button" className="btn-link" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>View options</button>
      {menu && (
        <Menu onClose={() => setMenu(false)}>
          <button type="button" role="menuitem" onClick={() => setRenaming(true)}>Rename</button>
          <button
            type="button"
            role="menuitem"
            className="danger"
            onClick={() => {
              if (!window.confirm(`Delete the view “${view.name}”? The rows stay.`)) return;
              if (enqueue({ type: "view.delete", id: view.id })) open(null);
            }}
          >
            Delete view
          </button>
        </Menu>
      )}
      {renaming && (
        <NamePopover
          label="View name"
          initial={view.name}
          others={views.filter((v) => v.id !== view.id)}
          onSave={(name) => {
            if (name !== view.name) enqueue({ type: "view.rename", id: view.id, name });
          }}
          onClose={() => setRenaming(false)}
        />
      )}
    </div>
  );
}

/** "+ Save view": names a new view; with unsaved changes in an open view it also offers "Update". */
function SaveView({ table }: { table: TableControl }) {
  const { view, views, filters, sort, dirty, open } = table;
  const [menu, setMenu] = useState(false);
  const [naming, setNaming] = useState(false);

  function update() {
    if (view && enqueue({ type: "view.update", id: view.id, filters, sort })) open(view.id);
  }

  return (
    <span className="menu-anchor">
      {view && dirty ? (
        <button type="button" className="view-tab view-save" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>Save view</button>
      ) : (
        <button type="button" className="view-tab view-save" onClick={() => setNaming(true)}>+ Save view</button>
      )}
      {menu && (
        <Menu onClose={() => setMenu(false)}>
          <button type="button" role="menuitem" onClick={update}>{`Update “${view?.name ?? ""}”`}</button>
          <button type="button" role="menuitem" onClick={() => setNaming(true)}>Save as new view</button>
        </Menu>
      )}
      {naming && (
        <NamePopover
          label="View name"
          initial=""
          others={views ?? []}
          onSave={(name) => {
            const id = uuidv7();
            if (!enqueue({ type: "view.create", id, databaseId: table.databaseId, name, filters, sort })) return;
            creating.add(id);
            void settled().then(() => table.reloadViews()).finally(() => creating.delete(id));
            open(id);
          }}
          onClose={() => setNaming(false)}
        />
      )}
    </span>
  );
}

/** A small popover with one name field; the name is checked here (the server checks again) before it is saved. */
function NamePopover({ label, initial, others, onSave, onClose }: { label: string; initial: string; others: View[]; onSave: (name: string) => void; onClose: () => void }) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onMouse = (e: MouseEvent) => !ref.current?.parentElement?.contains(e.target as Node) && onClose();
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onMouse);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onMouse);
    };
  }, [onClose]);

  return (
    <form
      ref={ref}
      className="menu view-name-form"
      onSubmit={(e) => {
        e.preventDefault();
        const problem = viewNameError(others, name);
        if (problem) return setError(problem);
        onSave(name.trim());
        onClose();
      }}
    >
      <label className="field">
        <span>{label}</span>
        <input value={name} autoFocus onChange={(e) => { setName(e.target.value); setError(null); }} />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary">Save</button>
    </form>
  );
}
