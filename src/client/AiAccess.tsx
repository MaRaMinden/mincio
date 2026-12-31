import { Link } from "react-router";
import { displayTitle, type TreePage } from "../shared/pages.ts";
import type { Property } from "../shared/databases.ts";
import { enqueue } from "./mutations.ts";

/**
 * AI-11: the switch under the title of a page, database or row, which says whether AI can read what is on screen.
 * `above` is what it sits in, nearest first: when one of those is marked, the switch is locked and links to it. Of several
 * it is the topmost one, since the others are locked themselves.
 */
export function AiAccess({ page, above }: { page: { id: string; title: string; hiddenFromAi?: boolean }; above: TreePage[] }) {
  const parent = above.findLast((p) => p.hiddenFromAi);
  const on = Boolean(page.hiddenFromAi || parent);
  function toggle() {
    if (on && !window.confirm(`Show “${displayTitle(page.title)}” to AI again? Connected AI apps can then read it and what is under it.`)) return;
    enqueue({ type: "page.hideFromAi", id: page.id, hidden: !on });
  }
  return (
    <div className="ai-access muted" role="group" aria-label="AI access">
      <button type="button" className="switch" role="switch" aria-checked={on} aria-label="Hide from AI" disabled={Boolean(parent)} onClick={toggle}>
        <span className="switch-track" aria-hidden />
        {on ? "Hidden from AI" : "Hide from AI"}
      </button>
      {parent && (
        <span>
          {" "}because <Link to={`/p/${parent.id}`}>{displayTitle(parent.title)}</Link> is hidden
        </span>
      )}
    </div>
  );
}

/** AI-11: the entry in a column's menu that hides the column from AI, or shows it again. */
export function AiAccessItem({ property }: { property: Property }) {
  const hidden = Boolean(property.hiddenFromAi);
  function toggle() {
    if (hidden && !window.confirm(`Show the column “${property.name}” to AI again? Connected AI apps can then read its values.`)) return;
    enqueue({ type: "property.hideFromAi", id: property.id, hidden: !hidden });
  }
  return <button type="button" role="menuitem" onClick={toggle}>{hidden ? "Show to AI" : "Hide from AI"}</button>;
}

/** AI-11: marks a hidden column on its header and on row pages. */
export function AiHiddenMark({ property }: { property: Property }) {
  return property.hiddenFromAi ? <span className="ai-hidden-mark muted">Hidden from AI</span> : null;
}
