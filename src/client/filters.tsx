// DB-4: filter chips above the table. A chip reads like "Status is any of: Lead, Contacted"; clicking it opens
// its editor, "+ Filter" adds one, × removes it. The filters are a plain list of `Filter` (src/shared/databases.ts)
// kept by the table, so DB-6 can put the same list in the URL; this file only edits it.
import { useEffect, useRef, useState } from "react";
import { opsFor, type Filter, type FilterOp, type Property } from "../shared/databases.ts";
import { Menu } from "./Menu.tsx";

const OP_LABELS: Record<FilterOp, string> = {
  contains: "contains",
  equals: "equals",
  lt: "is less than",
  gt: "is greater than",
  any_of: "is any of",
  relation_contains: "contains row",
  is_empty: "is empty",
  is_not_empty: "is not empty",
};

/** The operators the editor offers. "Contains row" needs a row picker, which comes with the relation column (DB-3). */
function editorOps(property: Property): FilterOp[] {
  return opsFor(property.type).filter((op) => op !== "relation_contains");
}

/** "Status is any of: Lead, Contacted": the text of a chip. */
export function filterLabel(property: Property, filter: Filter): string {
  const op = OP_LABELS[filter.op];
  switch (filter.op) {
    case "contains": return `${property.name} ${op} “${filter.value}”`;
    case "equals":
    case "lt":
    case "gt": return `${property.name} ${op} ${filter.value}`;
    case "any_of": return `${property.name} ${op}: ${filter.value.join(", ")}`;
    case "relation_contains": return `${property.name} ${op}`;
    default: return `${property.name} ${op}`;
  }
}

/** What the editor holds while a filter is being typed; only a complete draft becomes a `Filter`. */
type Draft = { op: FilterOp; text: string; selected: string[] };

function draftOf(property: Property, filter?: Filter): Draft {
  if (!filter) return { op: editorOps(property)[0]!, text: "", selected: [] };
  return {
    op: filter.op,
    text: filter.op === "contains" || filter.op === "equals" || filter.op === "lt" || filter.op === "gt" ? String(filter.value) : "",
    selected: filter.op === "any_of" ? filter.value : [],
  };
}

function filterOf(property: Property, d: Draft): Filter | null {
  const base = { property: property.id };
  switch (d.op) {
    case "contains": return d.text === "" ? null : { ...base, op: d.op, value: d.text };
    case "equals":
    case "lt":
    case "gt": return d.text.trim() === "" || !Number.isFinite(Number(d.text)) ? null : { ...base, op: d.op, value: Number(d.text) };
    case "any_of": return d.selected.length === 0 ? null : { ...base, op: d.op, value: d.selected };
    case "relation_contains": return null;
    case "is_empty":
    case "is_not_empty": return { ...base, op: d.op };
  }
}

/** The editor of one filter. It applies the filter as soon as it is complete; closing keeps what is applied. */
function FilterEditor({ property, filter, onChange, onClose }: { property: Property; filter?: Filter; onChange: (f: Filter) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(() => draftOf(property, filter));
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onMouse = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.(".filter-chip") && onClose();
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onMouse);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onMouse);
    };
  }, [onClose]);

  function update(next: Draft) {
    setDraft(next);
    const f = filterOf(property, next);
    if (f) onChange(f);
  }

  const options = property.options ?? [];
  return (
    <div ref={ref} className="menu filter-editor" role="dialog" aria-label={`Filter ${property.name}`}>
      <label className="field">
        <span>Operator</span>
        <select value={draft.op} onChange={(e) => update({ ...draft, op: e.target.value as FilterOp })}>
          {editorOps(property).map((op) => (
            <option key={op} value={op}>{OP_LABELS[op]}</option>
          ))}
        </select>
      </label>
      {(draft.op === "contains" || draft.op === "equals" || draft.op === "lt" || draft.op === "gt") && (
        <label className="field">
          <span>Value</span>
          <input
            value={draft.text}
            autoFocus
            inputMode={draft.op === "contains" ? "text" : "decimal"}
            onChange={(e) => update({ ...draft, text: e.target.value })}
          />
        </label>
      )}
      {draft.op === "any_of" && (
        <fieldset className="filter-options">
          <legend className="muted">Options</legend>
          {options.length === 0 && <p className="muted">This property has no options yet.</p>}
          {options.map((o) => (
            <label key={o.name} className="filter-option">
              <input
                type="checkbox"
                checked={draft.selected.includes(o.name)}
                onChange={(e) => update({ ...draft, selected: e.target.checked ? [...draft.selected, o.name] : draft.selected.filter((n) => n !== o.name) })}
              />
              {o.name}
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}

/** The chips, "+ Filter" and the open editor. `filters` only ever holds complete filters. */
export function FilterBar({ properties, filters, onChange }: { properties: Property[]; filters: Filter[]; onChange: (filters: Filter[]) => void }) {
  const [menu, setMenu] = useState(false);
  // `index` is the chip being edited, or null while a new filter has not been applied yet; `session` restarts the editor.
  const [editing, setEditing] = useState<{ session: number; propertyId: string; index: number | null } | null>(null);
  const sessions = useRef(0);
  const property = editing && properties.find((p) => p.id === editing.propertyId);

  function open(propertyId: string, index: number | null) {
    setEditing({ session: ++sessions.current, propertyId, index });
  }

  function apply(f: Filter) {
    if (!editing) return;
    if (editing.index === null) {
      onChange([...filters, f]);
      setEditing({ ...editing, index: filters.length });
    } else {
      onChange(filters.map((old, i) => (i === editing.index ? f : old)));
    }
  }

  return (
    <div className="filter-bar" role="group" aria-label="Filters">
      {filters.map((f, i) => {
        const p = properties.find((q) => q.id === f.property);
        if (!p) return null;
        const label = filterLabel(p, f);
        return (
          <span key={i} className="filter-chip">
            <button type="button" className="filter-chip-label" aria-haspopup="dialog" onClick={() => open(p.id, i)}>{label}</button>
            <button
              type="button"
              className="filter-chip-remove"
              aria-label={`Remove filter ${label}`}
              onClick={() => {
                setEditing(null);
                onChange(filters.filter((_, j) => j !== i));
              }}
            >
              ×
            </button>
          </span>
        );
      })}
      <div className="menu-anchor">
        <button type="button" className="filter-add" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>+ Filter</button>
        {menu && (
          <Menu onClose={() => setMenu(false)}>
            <div className="menu-label muted">Filter by</div>
            {properties.map((p) => (
              <button key={p.id} type="button" role="menuitem" onClick={() => open(p.id, null)}>{p.name}</button>
            ))}
            {properties.length === 0 && <div className="menu-label muted">Add a property first.</div>}
          </Menu>
        )}
      </div>
      {editing && property && (
        <FilterEditor
          key={editing.session}
          property={property}
          filter={editing.index === null ? undefined : filters[editing.index]}
          onChange={apply}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
