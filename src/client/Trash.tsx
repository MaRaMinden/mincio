import { useEffect } from "react";
import { displayTitle } from "../shared/pages.ts";
import { enqueue } from "./mutations.ts";
import { hideTrashed, reloadTrash, useTrash } from "./trash.ts";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

// PG-6: deleted pages with their date; restore the whole set or delete it permanently.
export function Trash() {
  const { pages, loaded } = useTrash();
  useEffect(() => {
    void reloadTrash().catch(() => {});
  }, []);

  return (
    <article className="page">
      <h1>Trash</h1>
      {loaded && pages.length === 0 && <p className="muted">The trash is empty.</p>}
      <ul className="trash-list" aria-label="Trashed pages">
        {pages.map((p) => {
          const title = displayTitle(p.title);
          return (
            <li key={p.id} className="trash-item">
              <div className="trash-info">
                <span className="trash-title">{title}</span>
                <time className="muted" dateTime={p.deletedAt}>{dateFormat.format(new Date(p.deletedAt))}</time>
              </div>
              <button
                type="button"
                className="btn"
                aria-label={`Restore ${title}`}
                onClick={() => {
                  hideTrashed(p.id);
                  enqueue({ type: "page.restore", id: p.id });
                }}
              >
                Restore
              </button>
              <button
                type="button"
                className="btn"
                aria-label={`Delete ${title} permanently`}
                onClick={() => {
                  if (!window.confirm(`Delete “${title}” and its sub-pages permanently? This cannot be undone.`)) return;
                  hideTrashed(p.id);
                  enqueue({ type: "page.purge", id: p.id });
                }}
              >
                Delete permanently
              </button>
            </li>
          );
        })}
      </ul>
    </article>
  );
}
