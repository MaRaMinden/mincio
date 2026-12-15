import { useEffect, useImperativeHandle, useState, type Ref } from "react";
import { displayTitle, type TitleHit } from "../../shared/pages.ts";

export type PageLinkListHandle = { onKeyDown: (event: KeyboardEvent) => boolean };

/** What follows a hit's title: " · Team" for a page under Team, " · row in Contacts" for a row. */
export function hitContext(hit: TitleHit): string {
  if (!hit.parentTitle && hit.parentTitle !== "") return "";
  return hit.kind === "row" ? `row in ${displayTitle(hit.parentTitle)}` : displayTitle(hit.parentTitle);
}

/** PG-4: the popup that opens when you type @: up to 10 matching pages and rows. */
export function PageLinkList({
  items,
  command,
  ref,
}: {
  items: TitleHit[];
  command: (hit: TitleHit) => void;
  ref?: Ref<PageLinkListHandle>;
}) {
  const [selected, setSelected] = useState(0);
  useEffect(() => setSelected(0), [items]);

  useImperativeHandle(ref, () => ({
    onKeyDown(event) {
      if (items.length === 0) return false;
      if (event.key === "ArrowDown") setSelected((selected + 1) % items.length);
      else if (event.key === "ArrowUp") setSelected((selected - 1 + items.length) % items.length);
      else if (event.key === "Enter" || event.key === "Tab") command(items[selected]!);
      else return false;
      return true;
    },
  }));

  return (
    <div className="page-link-list">
      <div className="page-link-caption muted">Link to page</div>
      <ul className="picker" role="listbox" aria-label="Link to page">
        {items.map((hit, i) => {
          const context = hitContext(hit);
          return (
            <li key={hit.id} role="option" aria-selected={i === selected}>
              <button
                type="button"
                tabIndex={-1}
                className={i === selected ? "selected" : undefined}
                // Keep the editor's selection: a click on the list must not blur the editor.
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setSelected(i)}
                onClick={() => command(hit)}
              >
                {displayTitle(hit.title)}
                {context && <span className="muted"> · {context}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {items.length === 0 && <div className="muted picker-empty">No matching pages</div>}
    </div>
  );
}
