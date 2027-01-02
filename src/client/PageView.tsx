import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { displayTitle, type PageStatus, type TreePage } from "../shared/pages.ts";
import { api, ApiError, type Me } from "./api.ts";
import { AiAccess } from "./AiAccess.tsx";
import { useOffline } from "./connection.ts";
import { Backlinks } from "./Backlinks.tsx";
import { useBodyFocus } from "./bodyFocus.ts";
import { enqueue } from "./mutations.ts";
import { onDatabaseChange } from "./databases.ts";
import { DatabaseTable } from "./DatabaseTable.tsx";
import { RowPage } from "./RowPage.tsx";
import { ancestors } from "./Sidebar.tsx";
import { useTree } from "./tree.ts";

// CO-1: the editor (Tiptap, Yjs, Hocuspocus) is a separate chunk, loaded when a page opens (NF-1).
const Editor = lazy(() => import("./editor/Editor.tsx"));

// PG-1: a page with its breadcrumb and an editable title (its actions are in the sidebar); CO-1: its body.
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
 * for good ("Page not found"). Asked again whenever the tree changes, so Restore opens the page, and for
 * a row, which is not in the tree, whenever a database changes: an open row may be trashed or restored elsewhere.
 */
function MissingPage({ id, pages, me }: { id: string; pages: TreePage[]; me: Me }) {
  const [status, setStatus] = useState<PageStatus | "gone" | "failed" | null>(null);
  const [asked, setAsked] = useState(0);
  const isRow = typeof status === "object" && status?.kind === "row";
  useEffect(() => (isRow ? onDatabaseChange(() => setAsked((n) => n + 1)) : undefined), [isRow]);
  useEffect(() => {
    let current = true;
    api<PageStatus>(`/api/pages/${id}`).then(
      (s) => current && setStatus(s),
      (error) => {
        if (!current) return;
        // Only a real 404 is "Page not found"; a 401 is handled by the sign-in screen.
        if (error instanceof ApiError) setStatus(error.status === 404 ? "gone" : error.status === 401 ? null : "failed");
        // Asking again failed (a short drop): what is open stays open.
        else setStatus((shown) => shown ?? "failed");
      },
    );
    return () => {
      current = false;
    };
  }, [id, pages, asked]);

  if (status === null) return null;
  if (status === "failed") {
    return (
      <article className="page">
        <p role="alert">This page could not be loaded. Check your connection and try again.</p>
      </article>
    );
  }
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
  const isDatabase = page.kind === "database";
  const [bodyFocus, focusBody] = useBodyFocus();
  const path = ancestors(pages, page.id).reverse();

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
      </header>
      <OfflineBanner kind={page.kind} />
      <article className={isDatabase ? "page page-database" : "page"}>
        <TitleInput page={page} autoFocus={Boolean((location.state as { focusTitle?: boolean } | null)?.focusTitle)} onEnter={isDatabase ? undefined : focusBody} />
        <AiMarker name={page.aiEditedBy} />
        <AiAccess page={page} above={ancestors(pages, page.id)} />
        {isDatabase ? (
          <DatabaseTable databaseId={page.id} />
        ) : (
          <Suspense fallback={null}>
            <Editor pageId={page.id} user={me} navigate={(href) => navigate(href)} focus={bodyFocus} />
          </Suspense>
        )}
        <Backlinks id={page.id} />
      </article>
    </>
  );
}

/** AI-6: says that an AI changed this page last, until a person changes its title, body or cells. */
export function AiMarker({ name }: { name: string | null | undefined }) {
  if (!name) return null;
  return <p className="ai-marker muted">Edited by AI ({name})</p>;
}

/** PG-1: renaming a page. Each change goes through the mutation queue; the sidebar follows as you type. */
export function TitleInput({ page, autoFocus, onEnter }: { page: { id: string; title: string }; autoFocus: boolean; onEnter?: () => void }) {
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
      onKeyDown={(e) => {
        // PG-2: Enter leaves the title for the start of the body, where there is one.
        if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.currentTarget.blur();
        onEnter?.();
      }}
      onChange={(e) => {
        // CO-2: a rename refused while offline leaves the old title.
        if (enqueue({ type: "page.rename", id: page.id, title: e.target.value })) setDraft(e.target.value);
      }}
    />
  );
}

/**
 * CO-2: while offline, page text keeps working and syncs later; titles, the page tree and
 * database edits need a connection. The banner says which applies to the open page.
 */
export function OfflineBanner({ kind }: { kind: "page" | "database" | "row" }) {
  const offline = useOffline();
  if (!offline) return null;
  return (
    <div className="banner offline" role="status">
      {kind === "database" ? "Offline – changes need a connection" : "Offline – page text will sync; other changes need a connection"}
    </div>
  );
}
