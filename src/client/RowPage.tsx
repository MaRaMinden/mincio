import { lazy, Suspense } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { displayTitle, type TreePage } from "../shared/pages.ts";
import type { Me } from "./api.ts";
import { AiAccess, AiHiddenMark } from "./AiAccess.tsx";
import { Backlinks } from "./Backlinks.tsx";
import { useRow } from "./databases.ts";
import { useBodyFocus } from "./bodyFocus.ts";
import { ancestors } from "./Sidebar.tsx";
import { AiMarker, OfflineBanner, TitleInput } from "./PageView.tsx";
import { AddPropertyButton, Cell } from "./properties.tsx";

const Editor = lazy(() => import("./editor/Editor.tsx"));

// DB-1: a row opened as a page: its properties at the top (DB-2) and a normal body below.
export function RowPage({ id, me, pages }: { id: string; me: Me; pages: TreePage[] }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { data: row } = useRow(id);
  const [bodyFocus, focusBody] = useBodyFocus();
  if (!row) return null;
  const database = pages.find((p) => p.id === row.database.id);
  const path = [...ancestors(pages, row.database.id).reverse(), { id: row.database.id, title: database?.title ?? row.database.title }];

  return (
    <>
      <header className="page-bar">
        <nav className="breadcrumb" aria-label="Breadcrumb">
          {path.map((p) => (
            <span key={p.id}>
              <Link to={`/p/${p.id}`}>{displayTitle(p.title)}</Link> /{" "}
            </span>
          ))}
          <span aria-current="page">{displayTitle(row.title)}</span>
        </nav>
      </header>
      <OfflineBanner kind="row" />
      <article className="page">
        <TitleInput page={row} autoFocus={Boolean((location.state as { focusTitle?: boolean } | null)?.focusTitle)} onEnter={focusBody} />
        <AiMarker name={row.aiEditedBy} />
        <AiAccess page={row} above={[...(database ? [database] : []), ...ancestors(pages, row.database.id)]} />
        <section className="properties" aria-label="Properties">
          {row.properties.map((p) => (
            <div className="property-row" key={p.id}>
              <span className="property-label muted">
                {p.name}
                <AiHiddenMark property={p} />
              </span>
              <Cell property={p} row={row} variant="row" />
            </div>
          ))}
          <AddPropertyButton databaseId={row.database.id} properties={row.properties} />
        </section>
        <hr className="properties-divider" />
        <Suspense fallback={null}>
          <Editor pageId={row.id} user={me} navigate={(href) => navigate(href)} focus={bodyFocus} />
        </Suspense>
        <Backlinks id={row.id} />
      </article>
    </>
  );
}
