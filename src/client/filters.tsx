// DB-4: filter chips above the table. A chip reads like "Status is any of: Lead, Contacted"; clicking it opens
// its editor, "+ Filter" adds one, × removes it. The filters are a plain list of `Filter` (src/shared/databases.ts)
// kept by the table, so DB-6 can put the same list in the URL; this file only edits it.
import { useEffect, useRef, useState } from "react";
import { isDateValue, opsFor, type Filter, type FilterOp, type Property, type RowsResponse } from "../shared/databases.ts";
import { displayTitle } from "../shared/pages.ts";
import { api } from "./api.ts";
import { useRows } from "./databases.ts";
import { Menu } from "./Menu.tsx";
import { localDay } from "./properties.tsx";

const OP_LABELS: Record<FilterOp, string> = {
  contains: "contains",
  equals: "equals",
  lt: "is less than",
  gt: "is greater than",
  before: "before",
  after: "after",
  any_of: "is any of",
  relation_contains: "contains row",
  is_empty: "is empty",
  is_not_empty: "is not empty",
};

/** DB-8: "equals" reads "is" for a date. */
const opLabel = (property: Property, op: FilterOp) => (property.type === "date" && op === "equals" ? "is" : OP_LABELS[op]);

/** DB-8: how a date filter's value is chosen: a day, today, or a number of days before or after today. */
type When = "date" | "today" | "ahead" | "ago";
const WHEN_LABELS: Record<When, string> = { date: "a date", today: "today", ahead: "days from today", ago: "days ago" };

function whenOf(value: string): { when: When; text: string } {
  const relative = /^today(?:([+-])(\d+))?$/.exec(value);
  if (!relative) return { when: "date", text: value };
  if (!relative[1]) return { when: "today", text: "" };
  return { when: relative[1] === "+" ? "ahead" : "ago", text: relative[2]! };
}

/** The filter value of what was chosen, or null while it is incomplete. */
function dateValueOf(when: When, text: string): string | null {
  if (when === "today") return "today";
  const value = when === "date" ? text : /^\d+$/.test(text) ? `today${when === "ahead" ? "+" : "-"}${Number(text)}` : "";
  return isDateValue(value) ? value : null;
}

/** "today", "30 days from today", "1 day ago" or the day itself. */
function dateText(value: string): string {
  const { when, text } = whenOf(value);
  if (when === "date") return localDay(value);
  if (when === "today") return "today";
  return `${text} ${text === "1" ? "day" : "days"} ${when === "ahead" ? "from today" : "ago"}`;
}

function editorOps(property: Property): FilterOp[] {
  return opsFor(property.type);
}

/** The titles of the rows that relation filters name (a filter holds only the row's ID), by row ID. */
function useRowTitles(properties: Property[], filters: Filter[]): Record<string, string> {
  const [titles, setTitles] = useState<Record<string, string>>({});
  const targets = new Set<string>();
  for (const f of filters) {
    const target = f.op === "relation_contains" ? properties.find((p) => p.id === f.property)?.relation?.targetDatabaseId : undefined;
    if (target) targets.add(target);
  }
  const key = [...targets].sort().join(",");
  // Rows added or renamed meanwhile show up the next time the filters change; the chip is a label, not a live view.
  useEffect(() => {
    let current = true;
    for (const target of key === "" ? [] : key.split(",")) {
      void api<RowsResponse>(`/api/databases/${target}/rows`).then(
        (data) => current && setTitles((old) => ({ ...old, ...Object.fromEntries(data.rows.map((r) => [r.id, displayTitle(r.title)])) })),
        () => undefined,
      );
    }
    return () => {
      current = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return titles;
}

/** "Status is any of: Lead, Contacted": the text of a chip. */
export function filterLabel(property: Property, filter: Filter, rowTitles: Record<string, string> = {}): string {
  const op = opLabel(property, filter.op);
  switch (filter.op) {
    case "contains": return `${property.name} ${op} “${filter.value}”`;
    case "equals":
    case "lt":
    case "gt":
    case "before":
    case "after": return `${property.name} ${op} ${property.type === "date" ? dateText(String(filter.value)) : filter.value}`;
    case "any_of": return `${property.name} ${op}: ${filter.value.join(", ")}`;
    case "relation_contains": return `${property.name} contains ${rowTitles[filter.value] ?? "a row"}`;
    default: return `${property.name} ${op}`;
  }
}

/** What the editor holds while a filter is being typed; only a complete draft becomes a `Filter`. */
type Draft = { op: FilterOp; text: string; selected: string[]; row: string; when: When };

function draftOf(property: Property, filter?: Filter): Draft {
  const empty = { text: "", selected: [], row: "", when: "date" as const };
  if (!filter) return { ...empty, op: editorOps(property)[0]! };
  if (property.type === "date" && "value" in filter) return { ...empty, op: filter.op, ...whenOf(String(filter.value)) };
  return {
    ...empty,
    op: filter.op,
    text: filter.op === "contains" || filter.op === "equals" || filter.op === "lt" || filter.op === "gt" ? String(filter.value) : "",
    selected: filter.op === "any_of" ? filter.value : [],
    row: filter.op === "relation_contains" ? filter.value : "",
  };
}

function filterOf(property: Property, d: Draft): Filter | null {
  const base = { property: property.id };
  switch (d.op) {
    case "contains": return d.text === "" ? null : { ...base, op: d.op, value: d.text };
    case "before":
    case "after":
    case "equals":
    case "lt":
    case "gt": {
      if (property.type === "date") {
        const value = dateValueOf(d.when, d.text);
        return value === null ? null : { ...base, op: d.op as "equals" | "before" | "after", value };
      }
      return d.text.trim() === "" || !Number.isFinite(Number(d.text)) ? null : { ...base, op: d.op as "equals" | "lt" | "gt", value: Number(d.text) };
    }
    case "any_of": return d.selected.length === 0 ? null : { ...base, op: d.op, value: d.selected };
    case "relation_contains": return d.row === "" ? null : { ...base, op: d.op, value: d.row };
    case "is_empty":
    case "is_not_empty": return { ...base, op: d.op };
  }
}

/** A choice of one row of the relation's target database. */
function RowSelect({ target, value, onChange }: { target: string; value: string; onChange: (id: string) => void }) {
  const { data } = useRows(target);
  return (
    <label className="field">
      <span>Row</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose a row</option>
        {data?.rows.map((r) => (
          <option key={r.id} value={r.id}>{displayTitle(r.title)}</option>
        ))}
      </select>
    </label>
  );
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
  const relation = property.relation;
  return (
    <div ref={ref} className="menu filter-editor" role="dialog" aria-label={`Filter ${property.name}`}>
      <label className="field">
        <span>Operator</span>
        <select value={draft.op} onChange={(e) => update({ ...draft, op: e.target.value as FilterOp })}>
          {editorOps(property).map((op) => (
            <option key={op} value={op}>{opLabel(property, op)}</option>
          ))}
        </select>
      </label>
      {property.type === "date" && (draft.op === "equals" || draft.op === "before" || draft.op === "after") && (
        <>
          <label className="field">
            <span>Value</span>
            <select value={draft.when} onChange={(e) => update({ ...draft, when: e.target.value as When, text: "" })}>
              {Object.entries(WHEN_LABELS).map(([when, label]) => (
                <option key={when} value={when}>{label}</option>
              ))}
            </select>
          </label>
          {draft.when !== "today" && (
            <label className="field">
              <span>{draft.when === "date" ? "Date" : "Days"}</span>
              <input
                key={draft.when === "date" ? "date" : "days"}
                type={draft.when === "date" ? "date" : "text"}
                inputMode={draft.when === "date" ? undefined : "numeric"}
                value={draft.text}
                onChange={(e) => update({ ...draft, text: e.target.value })}
              />
            </label>
          )}
        </>
      )}
      {property.type !== "date" && (draft.op === "contains" || draft.op === "equals" || draft.op === "lt" || draft.op === "gt") && (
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
      {draft.op === "relation_contains" && relation && (
        <RowSelect target={relation.targetDatabaseId} value={draft.row} onChange={(row) => update({ ...draft, row })} />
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
  const rowTitles = useRowTitles(properties, filters);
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
        const label = filterLabel(p, f, rowTitles);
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
