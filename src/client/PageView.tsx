import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { displayTitle, moveTargets, type PageStatus, type TreePage } from "../shared/pages.ts";
import { api, type Me } from "./api.ts";
import { useOffline } from "./connection.ts";
import { enqueue } from "./mutations.ts";
import { DatabaseTable } from "./DatabaseTable.tsx";
import { RowPage } from "./RowPage.tsx";
import { ancestors, useCreateDatabase, useCreatePage } from "./Sidebar.tsx";
import { useTree } from "./tree.ts";

// CO-1: the editor (Tiptap, Yjs, Hocuspocus) is a separate chunk, loaded when a page opens (NF-1).
const Editor = lazy(() => import("./editor/Editor.tsx"));

// PG-1: a page with its breadcrumb, an editable title and the page menu; CO-1: its body.
export function PageView({ me }: { me: Me }) {
  const { id } = useParams();
  const { pages, loaded } = useTree();
  const page = pages.find((p) => p.id === id);
  if (!loaded) return null;
  if (!page && id) return <MissingPage key={id} id={id} pages={pages} me={me} />;
  if (!page) return null;
  return <PageContent key={page.id} page={page} pages={pages} me={me} />;
}

/**
 * PG-4: a page that is not in the tree is in the trash (a notice with Restore) or gone
 * for good ("Page not found"). Asked again whenever the tree changes, so Restore opens the page.
 */
function MissingPage({ id, pages, me }: { id: string; pages: TreePage[]; me: Me }) {
  const [status, setStatus] = useState<PageStatus | "gone" | null>(null);
  useEffect(() => {
    let current = true;
    api<PageStatus>(`/api/pages/${id}`).then(
      (s) => current && setStatus(s),
      () => current && setStatus("gone"),
    );
    return () => {
      current = false;
    };
  }, [id, pages]);

  if (status === null) return null;
  // DB-1: rows are not in the tree; an open row (not in the trash) is a page of its own.
  if (status !== "gone" && status.kind === "row" && !status.deletedAt) return <RowPage id={id} me={me} pages={pages} />;
  if (status === "gone" || !status.deletedAt || !status.restoreId) {
    return (
      <article className="page">
        <h1>Page not found</h1>
        <p className="muted">This page was deleted permanently or never existed.</p>
      </article>
    );
  }
  const restoreId = status.restoreId;
  return (
    <article className="page">
      <h1>{displayTitle(status.title)}</h1>
      <div className="notice" role="status">
        <span>This page is in the trash.</span>
        <button type="button" className="btn" onClick={() => enqueue({ type: "page.restore", id: restoreId })}>
          Restore
        </button>
      </div>
    </article>
  );
}

function PageContent({ page, pages, me }: { page: TreePage; pages: TreePage[]; me: Me }) {
  const navigate = useNavigate();
  const location = useLocation();
  const createPage = useCreatePage();
  const createDatabase = useCreateDatabase();
  const isDatabase = page.kind === "database";
  const [menuOpen, setMenuOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  const path = ancestors(pages, page.id).reverse();
  const offline = useOffline();

  return (
    <>
      <header className="page-bar">
        <nav className="breadcrumb" aria-label="Breadcrumb">
          {path.map((p) => (
            <span key={p.id}>
              <Link to={`/p/${p.id}`}>{displayTitle(p.title)}</Link> /{" "}
            </span>
          ))}
          <span aria-current="page">{displayTitle(page.title)}</span>
        </nav>
        <div className="menu-anchor">
          <button
            type="button"
            className="btn icon-btn"
            aria-label="Page actions"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)}
          >
            ⋯
          </button>
          {menuOpen && (
            <Menu onClose={() => setMenuOpen(false)}>
              {!isDatabase && <button type="button" role="menuitem" onClick={() => createPage(page.id)}>New sub-page</button>}
              {!isDatabase && <button type="button" role="menuitem" onClick={() => createDatabase(page.id)}>New sub-database</button>}
              <button type="button" role="menuitem" onClick={() => setMoving(true)}>Move to…</button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  enqueue({ type: "page.delete", id: page.id });
                  navigate(page.parentId ? `/p/${page.parentId}` : "/");
                }}
              >
                Delete
              </button>
            </Menu>
          )}
        </div>
      </header>
      {offline && (
        <div className="banner offline" role="status">
          Offline – changes will sync
        </div>
      )}
      <article className={isDatabase ? "page page-database" : "page"}>
        <TitleInput page={page} autoFocus={Boolean((location.state as { focusTitle?: boolean } | null)?.focusTitle)} />
        {isDatabase ? (
          <DatabaseTable databaseId={page.id} />
        ) : (
          <Suspense fallback={null}>
            <Editor pageId={page.id} user={me} navigate={(href) => navigate(href)} />
          </Suspense>
        )}
      </article>
      {moving && <MovePicker page={page} pages={pages} onClose={() => setMoving(false)} />}
    </>
  );
}

/** PG-1: renaming a page. Each change goes through the mutation queue; the sidebar follows as you type. */
export function TitleInput({ page, autoFocus }: { page: { id: string; title: string }; autoFocus: boolean }) {
  const [draft, setDraft] = useState(page.title);
  const [focused, setFocused] = useState(false);
  // While the title is not being edited, it follows changes from other browsers.
  useEffect(() => {
    if (!focused) setDraft(page.title);
  }, [page.title, focused]);

  return (
    <input
      className="page-title"
      aria-label="Page title"
      placeholder="Untitled"
      value={draft}
      autoFocus={autoFocus}
      maxLength={500}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      onChange={(e) => {
        // CO-2: a rename refused while offline leaves the old title.
        if (enqueue({ type: "page.rename", id: page.id, title: e.target.value })) setDraft(e.target.value);
      }}
    />
  );
}

/** A small popup menu that closes on Escape, on a click outside and after a choice. */
function Menu({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onClick = (e: MouseEvent) => !ref.current?.parentElement?.contains(e.target as Node) && onClose();
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClick);
    };
  }, [onClose]);
  return (
    <div ref={ref} className="menu" role="menu" onClick={onClose}>
      {children}
    </div>
  );
}

/** PG-1: "Move to…" offers the top level and every page except this one and its sub-pages. */
function MovePicker({ page, pages, onClose }: { page: TreePage; pages: TreePage[]; onClose: () => void }) {
  const [filter, setFilter] = useState("");
  const byId = new Map(pages.map((p) => [p.id, p]));
  const targets = moveTargets(pages, page.id).filter((p) =>
    displayTitle(p.title).toLowerCase().includes(filter.trim().toLowerCase()),
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function move(parentId: string | null) {
    enqueue({ type: "page.move", id: page.id, parentId });
    onClose();
  }

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="Move to…">
        <input
          className="dialog-filter"
          aria-label="Filter pages"
          placeholder={`Move “${displayTitle(page.title)}” to…`}
          value={filter}
          autoFocus
          onChange={(e) => setFilter(e.target.value)}
        />
        <ul className="picker" aria-label="Move targets">
          {page.parentId !== null && "top level".includes(filter.trim().toLowerCase()) && (
            <li>
              <button type="button" onClick={() => move(null)}>Top level</button>
            </li>
          )}
          {targets.map((t) => {
            const parent = t.parentId ? byId.get(t.parentId) : undefined;
            return (
              <li key={t.id}>
                <button type="button" onClick={() => move(t.id)}>
                  {displayTitle(t.title)}
                  {parent && <span className="muted"> · {displayTitle(parent.title)}</span>}
                </button>
              </li>
            );
          })}
          {targets.length === 0 && <li className="muted picker-empty">No matching pages</li>}
        </ul>
      </div>
    </div>
  );
}
