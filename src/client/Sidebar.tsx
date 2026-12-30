import { useEffect, useRef, useState, type CSSProperties } from "react";
import { NavLink, useNavigate } from "react-router";
import { compareTitles, displayTitle, type TreePage } from "../shared/pages.ts";
import { uuidv7 } from "../shared/uuid.ts";
import { Menu } from "./Menu.tsx";
import { MovePicker } from "./MovePicker.tsx";
import { enqueue } from "./mutations.ts";
import { moveToTrash } from "./TrashedNotice.tsx";
import { useTree } from "./tree.ts";

/** The ids of the pages above `id`, nearest first. */
export function ancestors(pages: TreePage[], id: string | undefined): TreePage[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const result: TreePage[] = [];
  for (let p = id ? byId.get(id) : undefined; p?.parentId; ) {
    p = byId.get(p.parentId);
    if (!p || result.includes(p)) break;
    result.push(p);
  }
  return result;
}

/**
 * If the server refuses the creation (such as a 401 when the session ended), the new page will never
 * exist: go back to where the user was. Works on the browser history, because the router may be gone
 * (the sign-in screen replaced it) and reads the URL again when it returns.
 */
function backTo(previous: string, id: string) {
  if (location.pathname !== `/p/${id}`) return;
  history.replaceState(null, "", previous);
  dispatchEvent(new PopStateEvent("popstate"));
}

/** Creates an empty page under `parentId` (or at the top level) and opens it. */
export function useCreatePage() {
  const navigate = useNavigate();
  return (parentId: string | null) => {
    const id = uuidv7();
    const previous = location.pathname + location.search;
    enqueue({ type: "page.create", id, parentId, title: "" }, { onError: () => backTo(previous, id) });
    navigate(`/p/${id}`, { state: { focusTitle: true } });
  };
}

/** DB-1: creates an empty database under `parentId` (or at the top level) and opens it. */
export function useCreateDatabase() {
  const navigate = useNavigate();
  return (parentId: string | null) => {
    const id = uuidv7();
    const previous = location.pathname + location.search;
    if (!enqueue({ type: "database.create", id, parentId, title: "" }, { onError: () => backTo(previous, id) })) return;
    navigate(`/p/${id}`, { state: { focusTitle: true } });
  };
}

/**
 * PG-1: the ··· menu on a page's sidebar row (shown on hover; always on phones and touch screens):
 * new sub-page and sub-database (not for databases), move, delete. Deleting the open page, or one
 * above it, goes to the deleted page's parent; deleting any other page leaves the open page open.
 */
function PageMenu({ page, pages, currentId }: { page: TreePage; pages: TreePage[]; currentId: string | undefined }) {
  const navigate = useNavigate();
  const createPage = useCreatePage();
  const createDatabase = useCreateDatabase();
  const [open, setOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  const [at, setAt] = useState<CSSProperties>({});
  const button = useRef<HTMLButtonElement>(null);
  const title = displayTitle(page.title);

  function toggle() {
    const rect = button.current?.getBoundingClientRect();
    // The tree scrolls, so the menu is positioned on the screen rather than inside the row.
    if (rect) setAt({ position: "fixed", right: "auto", left: Math.max(8, Math.min(rect.left, window.innerWidth - 188)), top: rect.bottom + 4 });
    setOpen(!open);
  }

  return (
    <div className="menu-anchor tree-menu">
      <button ref={button} type="button" className="tree-menu-button" aria-label={`Page actions for ${title}`} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>⋯</button>
      {open && (
        <Menu onClose={() => setOpen(false)} style={at}>
          {page.kind !== "database" && <button type="button" role="menuitem" onClick={() => createPage(page.id)}>New sub-page</button>}
          {page.kind !== "database" && <button type="button" role="menuitem" onClick={() => createDatabase(page.id)}>New sub-database</button>}
          <button type="button" role="menuitem" onClick={() => setMoving(true)}>Move to…</button>
          <button
            type="button"
            role="menuitem"
            className="danger"
            onClick={() => {
              moveToTrash(page.id, title);
              if (currentId === page.id || ancestors(pages, currentId).some((p) => p.id === page.id)) navigate(page.parentId ? `/p/${page.parentId}` : "/");
            }}
          >
            Delete
          </button>
        </Menu>
      )}
      {moving && <MovePicker page={page} pages={pages} onClose={() => setMoving(false)} />}
    </div>
  );
}

type Props = { open: boolean; currentId: string | undefined; onClose: () => void; onSearch: () => void; onSignOut: () => void };

// PG-1: the sidebar shows all pages as a tree, sorted alphabetically.
export function Sidebar({ open, currentId, onClose, onSearch, onSignOut }: Props) {
  const { pages, loaded } = useTree();
  const createPage = useCreatePage();
  const createDatabase = useCreateDatabase();
  const [toggled, setToggled] = useState<Map<string, boolean>>(new Map());

  const children = new Map<string | null, TreePage[]>();
  const ids = new Set(pages.map((p) => p.id));
  for (const p of pages) {
    // A page whose parent is not in the tree shows at the top level rather than vanishing.
    const parent = p.parentId && ids.has(p.parentId) ? p.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), p]);
  }
  for (const list of children.values()) list.sort(compareTitles);

  // The open page's parents are expanded unless the user collapsed them.
  const openPath = new Set(ancestors(pages, currentId).map((p) => p.id));
  const isExpanded = (id: string) => toggled.get(id) ?? openPath.has(id);
  const toggle = (id: string) => setToggled(new Map(toggled).set(id, !isExpanded(id)));
  // Pages expanded because a page below them was opened stay expanded afterwards.
  const openPathKey = [...openPath].join(" ");
  useEffect(() => {
    if (!openPathKey) return;
    setToggled((current) => {
      const next = new Map(current);
      for (const id of openPathKey.split(" ")) next.set(id, true);
      return next;
    });
  }, [openPathKey]);

  function renderList(parentId: string | null, depth: number) {
    const list = children.get(parentId) ?? [];
    return (
      <ul className="tree" aria-label={parentId === null ? "Page tree" : undefined}>
        {list.map((page) => {
          const hasChildren = (children.get(page.id)?.length ?? 0) > 0;
          const expanded = hasChildren && isExpanded(page.id);
          const title = displayTitle(page.title);
          return (
            <li key={page.id}>
              <div className="tree-row" style={{ "--depth": depth } as CSSProperties}>
                {hasChildren ? (
                  <button
                    type="button"
                    className="tree-toggle"
                    aria-expanded={expanded}
                    aria-label={`${expanded ? "Collapse" : "Expand"} ${title}`}
                    onClick={() => toggle(page.id)}
                  >
                    {expanded ? "▾" : "▸"}
                  </button>
                ) : (
                  <span className="tree-toggle" aria-hidden="true" />
                )}
                <NavLink to={`/p/${page.id}`} className="sidebar-item tree-link">
                  {page.kind === "database" && <span aria-hidden="true">▦ </span>}
                  {title}
                </NavLink>
                <PageMenu page={page} pages={pages} currentId={currentId} />
              </div>
              {expanded && renderList(page.id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <nav id="sidebar" className={open ? "sidebar open" : "sidebar"} aria-label="Pages">
      <div className="sidebar-head">
        <NavLink to="/" className="brand brand-link">mincio</NavLink>
        <button className="btn sidebar-close" type="button" onClick={onClose}>Close</button>
      </div>
      {/* UI-1, SE-1: the search button opens the same box as Ctrl/Cmd+K. */}
      <button type="button" className="sidebar-search" aria-label="Search" onClick={onSearch}>
        <span>Search</span>
        <kbd>Ctrl K</kbd>
      </button>
      <div className="sidebar-tree">
        {loaded && pages.length === 0 ? <span className="sidebar-item muted">No pages yet</span> : renderList(null, 0)}
      </div>
      <button className="sidebar-item muted" type="button" onClick={() => createPage(null)}>+ New page</button>
      <button className="sidebar-item muted" type="button" onClick={() => createDatabase(null)}>+ New database</button>
      <NavLink to="/trash" className="sidebar-item">Trash</NavLink>
      <NavLink to="/settings" className="sidebar-item">Settings</NavLink>
      <button className="sidebar-item muted" type="button" onClick={onSignOut}>Sign out</button>
    </nav>
  );
}
