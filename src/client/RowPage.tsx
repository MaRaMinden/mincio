import { lazy, Suspense, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { displayTitle, type TreePage } from "../shared/pages.ts";
import type { Me } from "./api.ts";
import { useRow } from "./databases.ts";
import { Menu } from "./Menu.tsx";
import { enqueue } from "./mutations.ts";
import { ancestors } from "./Sidebar.tsx";
import { TitleInput } from "./PageView.tsx";
import { AddPropertyButton, Cell } from "./properties.tsx";

const Editor = lazy(() => import("./editor/Editor.tsx"));

// DB-1: a row opened as a page: its properties at the top (DB-2) and a normal body below.
export function RowPage({ id, me, pages }: { id: string; me: Me; pages: TreePage[] }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { data: row } = useRow(id);
  const [menuOpen, setMenuOpen] = useState(false);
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
        <div className="menu-anchor">
          <button type="button" className="btn icon-btn" aria-label="Page actions" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>⋯</button>
          {menuOpen && (
            <Menu onClose={() => setMenuOpen(false)}>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  // DB-7: the row goes to the trash with its body; back to the table.
                  enqueue({ type: "page.delete", id: row.id });
                  navigate(`/p/${row.database.id}`);
                }}
              >
                Delete
              </button>
            </Menu>
          )}
        </div>
      </header>
      <article className="page">
        <TitleInput page={row} autoFocus={Boolean((location.state as { focusTitle?: boolean } | null)?.focusTitle)} />
        <section className="properties" aria-label="Properties">
          {row.properties.map((p) => (
            <div className="property-row" key={p.id}>
              <span className="property-label muted">{p.name}</span>
              <Cell property={p} row={row} variant="row" />
            </div>
          ))}
          <AddPropertyButton databaseId={row.database.id} properties={row.properties} />
        </section>
        <hr className="properties-divider" />
        <Suspense fallback={null}>
          <Editor pageId={row.id} user={me} navigate={(href) => navigate(href)} />
        </Suspense>
      </article>
    </>
  );
}
