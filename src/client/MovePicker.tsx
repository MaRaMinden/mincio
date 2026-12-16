import { useEffect, useState } from "react";
import { displayTitle, moveTargets, type TreePage } from "../shared/pages.ts";
import { enqueue } from "./mutations.ts";

/** PG-1: "Move to…" offers the top level and every page except this one and its sub-pages. */
export function MovePicker({ page, pages, onClose }: { page: TreePage; pages: TreePage[]; onClose: () => void }) {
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
