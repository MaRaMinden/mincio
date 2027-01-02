// DB-2: properties in the browser: a cell (in the table and on the row page), the column header with its
// menu, and the dialogs to add, rename and delete properties and to edit select options.
// DB-3 adds the relation cell, its link picker and the relation choice in "Add property"; DB-5 adds Move left and Move right to the header menu;
// DB-7 refines how and when a cell saves (see `Cell`).
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Link } from "react-router";
import { compareTitles, displayTitle } from "../shared/pages.ts";
import {
  CREATABLE_TYPES,
  MAX_PROPERTIES,
  parseCell,
  propertyNameError,
  type CellValue,
  type LinkedRow,
  type Property,
  type PropertyType,
} from "../shared/databases.ts";
import { uuidv7 } from "../shared/uuid.ts";
import { AiAccessItem, AiHiddenMark } from "./AiAccess.tsx";
import { useRows } from "./databases.ts";
import { Menu } from "./Menu.tsx";
import { enqueue } from "./mutations.ts";
import { moveToTrash } from "./TrashedNotice.tsx";
import { useTree } from "./tree.ts";

const TYPE_NAMES: Record<PropertyType, string> = { text: "Text", number: "Number", select: "Select", relation: "Relation", date: "Date" };

/** DB-8: a YYYY-MM-DD day in the browser's local format. Built from its parts, so no time zone shifts the day. */
export function localDay(value: string): string {
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(2000, 0, 1);
  date.setFullYear(year, month - 1, day);
  return date.toLocaleDateString();
}

/** What a row looks like to a cell: the row page and the table both have these three things. */
export type CellRow = { id: string; title: string; cells: Record<string, CellValue>; links: Record<string, LinkedRow[]> };

const show = (value: CellValue | undefined) => (value === undefined ? "" : String(value));

/** DB-8: the keys that change a date input's value. A change without one of them comes from the date picker. */
const changesDate = (key: string) => /^(\d|ArrowUp|ArrowDown|PageUp|PageDown|Home|End|Backspace|Delete)$/.test(key);

/**
 * One cell, the same in the table and on the row page. Text and number cells are inputs; a select cell is
 * a chip that turns into an input (with the options as suggestions) when clicked, or an input at once on
 * the row page. A date cell (DB-8) works like a select cell, with the browser's date picker as its input.
 * Enter or leaving the cell saves, Escape gives the change up (DB-7 refines this).
 * An entry that is not valid, such as "abc" in a number cell, stays in the cell with a message.
 */
export function Cell({ property, row, variant }: { property: Property; row: CellRow; variant: "table" | "row" }) {
  const server = row.cells[property.id];
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(variant === "row");
  const label = `${property.name} of ${displayTitle(row.title)}`;
  const inputRef = useRef<HTMLInputElement>(null);

  // Once the server's value changes, it is what the cell shows (CO-3), unless the user has typed
  // something that is not saved yet: that stays, and saving it later wins over the other change.
  const unsaved = useRef(false);
  // The value on its way to the server, so that saving it again (leaving the cell) sends nothing.
  const sent = useRef<CellValue | null>(undefined);
  useEffect(() => {
    sent.current = undefined;
    if (!unsaved.current) setDraft(null);
  }, [server]);

  // DB-8: whether the date is being typed. If not, a change comes from the picker and is saved at once.
  const typed = useRef(false);
  // Browsers fire "change" when a day is chosen in the picker, not while moving about in it (React's
  // onChange is "input"), so it is listened to directly.
  useEffect(() => {
    const input = inputRef.current;
    if (property.type !== "date" || !input) return;
    const picked = () => {
      if (!typed.current && !input.validity.badInput) save(input.value);
    };
    input.addEventListener("change", picked);
    return () => input.removeEventListener("change", picked);
  });

  // DB-8: React must not write to a date input. Firefox forgets that a date is half typed as soon as anything
  // does, and leaving the cell would then save it as empty. So the input is uncontrolled and gets its value
  // here, only while the user has not changed it.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (property.type === "date" && input && draft === null && input.value !== show(server)) input.value = show(server);
  });

  if (property.type === "relation") return <RelationCell property={property} row={row} label={label} />;

  /** Saves the draft. False when a date stays in the cell because it is incomplete. */
  function commit(input: HTMLInputElement) {
    // DB-8: a half-typed date reads as "", which must not clear the saved date.
    if (input.validity.badInput) {
      setError("Enter a complete date");
      return false;
    }
    if (draft !== null) save(draft);
    return true;
  }

  function save(value: string) {
    unsaved.current = false;
    const parsed = parseCell(property.type, value);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setError(null);
    if (parsed.value === (sent.current === undefined ? (server ?? null) : sent.current)) {
      if (sent.current === undefined) setDraft(null);
      return;
    }
    // DB-7: if the server refuses it, the cell goes back to its saved value
    const onError = () => {
      sent.current = undefined;
      setDraft(null);
    };
    if (enqueue({ type: "cell.set", rowId: row.id, propertyId: property.id, value }, { onError })) sent.current = parsed.value;
    else setDraft(null); // refused while offline: the old value stays
  }

  function finish(input: HTMLInputElement) {
    if (commit(input) && variant === "table") setEditing(false);
  }

  /** DB-8: opens the browser's date picker. It needs the click that called this, so the input is rendered at once. */
  function openPicker() {
    if (!inputRef.current) flushSync(() => setEditing(true));
    const input = inputRef.current!;
    input.focus();
    typed.current = false;
    try {
      input.showPicker();
    } catch {
      // A browser without it: the input has the focus, so the date can be typed.
    }
  }

  const date = property.type === "date";
  // DB-8: a date cell has its calendar button next to the text and next to the input, and it stays the same
  // element when one turns into the other.
  const withCalendar = (value: ReactNode) =>
    date ? (
      <span className="cell-date">
        {value}
        <button
          type="button"
          className="cell-calendar"
          aria-label={`Choose ${property.name} date of ${displayTitle(row.title)}`}
          // Keeps the focus where it is, so clicking while typing does not leave the cell.
          onMouseDown={(e) => e.preventDefault()}
          onClick={openPicker}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <rect x="2" y="3" width="12" height="11" rx="1.5" />
            <path d="M2 6.5h12M5 1.5v3M11 1.5v3" />
          </svg>
        </button>
      </span>
    ) : (
      value
    );
  // Select and date cells show their value in the table and turn into an input when clicked.
  const opens = property.type === "select" || date;
  if (opens && variant === "table" && !editing) {
    return withCalendar(
      <button type="button" className="cell-select" aria-label={label} onClick={() => setEditing(true)}>
        {server !== undefined && (date ? localDay(show(server)) : <span className="chip">{show(server)}</span>)}
      </button>,
    );
  }

  const listId = `options-${property.id}-${row.id}`;
  return withCalendar(
    // In the table the cell is as wide as its value (UI-2): the hidden copy of the text sizes it.
    // A date input has a width of its own.
    <span className={variant === "table" && !date ? "cell cell-fit" : "cell"} data-value={variant === "table" && !date ? (draft ?? show(server)) : undefined}>
      <input
        ref={inputRef}
        className="cell-input"
        type={date ? "date" : undefined}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        inputMode={property.type === "number" ? "decimal" : undefined}
        list={property.type === "select" ? listId : undefined}
        autoFocus={opens && variant === "table"}
        value={date ? undefined : (draft ?? show(server))}
        onChange={(e) => {
          unsaved.current = true;
          setDraft(e.target.value);
          // Firefox's Clear fires no "change".
          if (date && !typed.current && e.target.value === "" && !e.target.validity.badInput) save("");
        }}
        onFocus={() => (typed.current = false)}
        // A click on the input may open the browser's own picker.
        onPointerDown={() => (typed.current = false)}
        // Switching to another window also blurs the input: that is not leaving the cell, so the draft stays.
        onBlur={(e) => document.hasFocus() && finish(e.currentTarget)}
        onKeyDown={(e) => {
          // With Alt, the arrow opens the picker.
          if (!e.altKey && changesDate(e.key)) typed.current = true;
          if (e.key === "Enter") {
            e.preventDefault();
            finish(e.currentTarget);
          } else if (e.key === "Escape") {
            unsaved.current = false;
            if (date) {
              // Half-typed parts are not in the value, so React would leave them: empty the input, then restore it.
              e.currentTarget.value = "";
              e.currentTarget.value = show(server);
            }
            setDraft(null);
            setError(null);
            if (variant === "table") setEditing(false);
          }
        }}
      />
      {property.type === "select" && (
        <datalist id={listId}>
          {(property.options ?? []).map((o) => (
            <option key={o.name} value={o.name} />
          ))}
        </datalist>
      )}
      {error && <span className="cell-error error" role="alert">{error}</span>}
    </span>,
  );
}

/**
 * DB-7: the title of a row as a cell of the table: a link that opens the row page, where the title is edited.
 * A normal link, so Tab reaches it and Enter opens it.
 */
export function TitleCell({ row }: { row: { id: string; title: string } }) {
  return (
    <Link to={`/p/${row.id}`} className="title-link">
      {displayTitle(row.title)}
    </Link>
  );
}

/** DB-3: a relation cell: the linked rows' titles as links, and "Edit links" to pick other rows of the target database. */
function RelationCell({ property, row, label }: { property: Property; row: CellRow; label: string }) {
  const [picking, setPicking] = useState(false);
  const links = row.links[property.id] ?? [];
  return (
    <span className="cell cell-relation" role="group" aria-label={label}>
      <span className="relation-links">
        {links.map((l, i) => (
          // The comma belongs to the link before it, so no line starts with one.
          <span key={l.id}>
            <Link to={`/p/${l.id}`}>{displayTitle(l.title)}</Link>
            {i < links.length - 1 && ","}
          </span>
        ))}
        <button type="button" className="btn-link relation-edit" aria-label="Edit links" onClick={() => setPicking(true)}>
          {links.length === 0 ? "+ Link" : "Edit"}
        </button>
      </span>
      {picking && <LinkPicker property={property} row={row} label={label} links={links} onClose={() => setPicking(false)} />}
    </span>
  );
}

/** DB-7: the "⋯" menu of a row in the table, left of its name (the row page has no menu of its own). */
export function RowMenu({ row }: { row: { id: string; title: string } }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<CSSProperties>({});
  const button = useRef<HTMLButtonElement>(null);
  function toggle() {
    const rect = button.current?.getBoundingClientRect();
    // The table scrolls, so the menu is positioned on the screen rather than inside the cell.
    if (rect) setAt({ position: "fixed", right: "auto", left: rect.left, top: rect.bottom + 4 });
    setOpen(!open);
  }
  return (
    <div className="menu-anchor">
      <button ref={button} type="button" className="btn-link row-menu-button" aria-label={`Actions for ${displayTitle(row.title)}`} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>⋯</button>
      {open && (
        <Menu onClose={() => setOpen(false)} style={at}>
          <button type="button" role="menuitem" className="danger" onClick={() => moveToTrash(row.id, displayTitle(row.title))}>Delete</button>
        </Menu>
      )}
    </div>
  );
}


/**
 * The rows of the target database, each a checkbox: ticking links the row and unticking removes the link, from either side (DB-3).
 * The arrow keys move a highlight through the matches and Enter ticks or unticks it. When no title is exactly what was typed,
 * the list ends with an entry that creates that row and links it.
 */
function LinkPicker({ property, row, label, links, onClose }: { property: Property; row: CellRow; label: string; links: LinkedRow[]; onClose: () => void }) {
  const target = property.relation!.targetDatabaseId;
  const { data } = useRows(target);
  const [filter, setFilter] = useState("");
  const [highlight, setHighlight] = useState(0);
  // Rows created here and what was ticked a moment ago show at once; the server's rows and links replace them when they arrive.
  const [added, setAdded] = useState<{ id: string; title: string }[]>([]);
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const linked = new Set(links.map((l) => l.id));
  const linkedKey = [...linked].sort().join(" ");
  // What the server's links now say needs no longer be pending.
  useEffect(() => setPending((p) => Object.fromEntries(Object.entries(p).filter(([id, on]) => linked.has(id) !== on))), [linkedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // After "+ Create", Enter does nothing until the user types or moves again, so a double Enter cannot untick the new row.
  const created = useRef(false);
  const active = useRef<HTMLLIElement>(null);

  const name = filter.trim();
  const needle = name.toLowerCase();
  const serverRows: { id: string; title: string }[] = data?.rows ?? [];
  const all = [...serverRows, ...added.filter((a) => !serverRows.some((r) => r.id === a.id))];
  const rows = all.filter((r) => displayTitle(r.title).toLowerCase().includes(needle)).sort(compareTitles);
  const canCreate = !!data && name !== "" && !all.some((r) => displayTitle(r.title).trim().toLowerCase() === needle);
  const current = Math.min(highlight, rows.length + (canCreate ? 1 : 0) - 1);
  useEffect(() => {
    active.current?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const forget = (id: string) => setPending(({ [id]: _, ...rest }) => rest);

  function toggle(targetRowId: string, on: boolean) {
    const type = on ? "relation.link" : "relation.unlink";
    if (enqueue({ type, propertyId: property.id, rowId: row.id, targetRowId }, { onError: () => forget(targetRowId) })) setPending((p) => ({ ...p, [targetRowId]: on }));
  }

  function create() {
    const id = uuidv7();
    const newRow = { type: "row.create", id, databaseId: target, title: name } as const;
    if (!enqueue(newRow, { onError: () => setAdded((a) => a.filter((r) => r.id !== id)) })) return;
    created.current = true;
    setAdded((a) => [...a, { id, title: name }]);
    const link = { type: "relation.link", propertyId: property.id, rowId: row.id, targetRowId: id } as const;
    if (enqueue(link, { needs: newRow, onError: () => forget(id) })) setPending((p) => ({ ...p, [id]: true }));
  }

  const ticked = (id: string) => pending[id] ?? linked.has(id);

  function onKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      created.current = false;
      const last = rows.length + (canCreate ? 1 : 0) - 1;
      setHighlight(Math.max(0, Math.min(last, current + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (e.repeat || created.current) return;
      const match = rows[current];
      if (match) toggle(match.id, !ticked(match.id));
      else if (canCreate) create();
    }
  }

  const createLabel = `+ Create '${name}' in ${displayTitle(property.relation!.targetTitle)}`;
  return (
    <Dialog label={label} onClose={onClose}>
      <div className="dialog-body">
        <input
          className="dialog-filter-input"
          aria-label="Find a row"
          placeholder={`Find a row of ${property.relation!.targetTitle || "the linked database"}`}
          value={filter}
          maxLength={500}
          autoFocus
          onChange={(e) => {
            created.current = false;
            setFilter(e.target.value);
            setHighlight(0);
          }}
          onKeyDown={onKeyDown}
        />
        <ul className="link-list">
          {rows.map((r, i) => (
            <li key={r.id} ref={i === current ? active : undefined} aria-current={i === current ? "true" : undefined}>
              <label className="link-option">
                <input type="checkbox" aria-label={displayTitle(r.title)} checked={ticked(r.id)} onChange={(e) => toggle(r.id, e.target.checked)} />
                {displayTitle(r.title)}
              </label>
            </li>
          ))}
          {canCreate && (
            <li ref={current === rows.length ? active : undefined} aria-current={current === rows.length ? "true" : undefined}>
              <button type="button" className="link-create" onClick={create}>{createLabel}</button>
            </li>
          )}
        </ul>
        {/* Says to a screen reader what the arrow keys are on. */}
        <span className="visually-hidden" aria-live="polite">{filter || highlight ? (rows[current] ? displayTitle(rows[current]!.title) : canCreate ? createLabel : "") : ""}</span>
        {data && rows.length === 0 && !canCreate && <p className="muted">{needle ? "No row matches." : "This database has no rows yet."}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn btn-primary" onClick={onClose}>Close</button>
        </div>
      </div>
    </Dialog>
  );
}

/** A dialog with a title, closed by Escape, a click outside and the buttons inside it. */
function Dialog({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog dialog-form" role="dialog" aria-modal="true" aria-label={label}>
        <h2 className="dialog-title">{label}</h2>
        {children}
      </div>
    </div>
  );
}

/** "+ Add property": a name and a type, which cannot be changed afterwards. */
export function AddPropertyButton({ databaseId, properties, className }: { databaseId: string; properties: Property[]; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className ?? "btn-link"} onClick={() => setOpen(true)}>+ Add property</button>
      {open && <AddPropertyDialog databaseId={databaseId} properties={properties} onClose={() => setOpen(false)} />}
    </>
  );
}

function AddPropertyDialog({ databaseId, properties, onClose }: { databaseId: string; properties: Property[]; onClose: () => void }) {
  const [name, setName] = useState("");
  const [type, setType] = useState<(typeof CREATABLE_TYPES)[number] | "relation">("text");
  const [target, setTarget] = useState(databaseId);
  const [error, setError] = useState<string | null>(null);
  const { pages } = useTree();
  const databases = pages.filter((p) => p.kind === "database").sort(compareTitles);
  const source = displayTitle(databases.find((d) => d.id === databaseId)?.title ?? "");
  const targetTitle = displayTitle(databases.find((d) => d.id === target)?.title ?? "");

  function submit(e: FormEvent) {
    e.preventDefault();
    const problem = properties.length >= MAX_PROPERTIES ? `A database can have at most ${MAX_PROPERTIES} properties besides the title.` : propertyNameError(properties, name);
    if (problem) return setError(problem);
    const sent =
      type === "relation"
        ? enqueue({ type: "relation.create", id: uuidv7(), pairId: uuidv7(), databaseId, targetDatabaseId: target, name: name.trim() })
        : enqueue({ type: "property.create", id: uuidv7(), databaseId, name: name.trim(), propertyType: type });
    if (sent) onClose();
  }

  return (
    <Dialog label="Add property" onClose={onClose}>
      <form onSubmit={submit} className="dialog-body">
        <label className="field">
          Property name
          <input value={name} autoFocus onChange={(e) => { setName(e.target.value); setError(null); }} />
        </label>
        <label className="field">
          Type
          <select value={type} onChange={(e) => setType(e.target.value as typeof type)}>
            {[...CREATABLE_TYPES, "relation" as const].map((t) => (
              <option key={t} value={t}>{TYPE_NAMES[t]}</option>
            ))}
          </select>
        </label>
        {type === "relation" && (
          <label className="field">
            Linked database
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              {databases.map((d) => (
                <option key={d.id} value={d.id}>{displayTitle(d.title)}{d.id === databaseId ? " (this database)" : ""}</option>
              ))}
            </select>
          </label>
        )}
        <p className="muted dialog-hint">
          {type === "relation"
            ? `${targetTitle} gets a column “${source}” that shows the same links. The linked database cannot be changed later.`
            : "The type cannot be changed later."}
        </p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary">Add</button>
        </div>
      </form>
    </Dialog>
  );
}

function RenamePropertyDialog({ property, properties, onClose }: { property: Property; properties: Property[]; onClose: () => void }) {
  const [name, setName] = useState(property.name);
  const [error, setError] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    const problem = propertyNameError(properties.filter((p) => p.id !== property.id), name);
    if (problem) return setError(problem);
    if (name.trim() !== property.name) enqueue({ type: "property.rename", id: property.id, name: name.trim() });
    onClose();
  }

  return (
    <Dialog label="Rename property" onClose={onClose}>
      <form onSubmit={submit} className="dialog-body">
        <label className="field">
          Property name
          <input value={name} autoFocus onFocus={(e) => e.target.select()} onChange={(e) => { setName(e.target.value); setError(null); }} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary">Save</button>
        </div>
      </form>
    </Dialog>
  );
}

/** The options of a select property: rename on Enter or blur, delete after a confirmation that says how many rows use it. */
function OptionsDialog({ property, onClose }: { property: Property; onClose: () => void }) {
  const options = property.options ?? [];
  return (
    <Dialog label={`Options of ${property.name}`} onClose={onClose}>
      <div className="dialog-body">
        {options.length === 0 && <p className="muted">No options yet. Type a value into a cell of this column to create one.</p>}
        <ul className="option-list">
          {options.map((o) => (
            <OptionRow key={o.name} property={property} option={o} />
          ))}
        </ul>
        <div className="dialog-actions">
          <button type="button" className="btn btn-primary" onClick={onClose}>Close</button>
        </div>
      </div>
    </Dialog>
  );
}

function OptionRow({ property, option }: { property: Property; option: { name: string; rows: number } }) {
  const [name, setName] = useState(option.name);
  const [error, setError] = useState<string | null>(null);
  const sent = useRef(option.name);

  function rename() {
    const to = name.trim();
    if (to === sent.current) return setName(sent.current);
    if (to === "") {
      setName(sent.current);
      return setError("Enter a name for the option");
    }
    if ((property.options ?? []).some((o) => o.name !== option.name && o.name.toLowerCase() === to.toLowerCase())) {
      setName(sent.current);
      return setError(`An option named “${to}” already exists`);
    }
    setError(null);
    if (enqueue({ type: "select.renameOption", propertyId: property.id, from: option.name, to })) sent.current = to;
    else setName(sent.current);
  }

  function remove() {
    const n = option.rows;
    const used = n === 0 ? "No row uses it." : `${n} ${n === 1 ? "row uses" : "rows use"} it and ${n === 1 ? "its cell" : "their cells"} will be emptied.`;
    if (window.confirm(`Delete the option “${option.name}”? ${used}`)) enqueue({ type: "select.deleteOption", propertyId: property.id, name: option.name });
  }

  return (
    <li className="option-row">
      <input
        aria-label={`Option ${option.name}`}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={rename}
        onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), rename())}
      />
      <span className="muted option-count">{option.rows} {option.rows === 1 ? "row" : "rows"}</span>
      <button type="button" className="btn" aria-label={`Delete option ${option.name}`} onClick={remove}>Delete</button>
      {error && <span className="error" role="alert">{error}</span>}
    </li>
  );
}

/** A column header: the property's name, which opens its menu (rename, options, hide from AI, delete). */
export function PropertyHeader({ property, properties, databaseId }: { property: Property; properties: Property[]; databaseId: string }) {
  const [menu, setMenu] = useState(false);
  const [dialog, setDialog] = useState<"rename" | "options" | null>(null);

  function remove() {
    const message = property.relation
      ? `Delete the property “${property.name}” and its linked column “${property.relation.pairName}” in ${displayTitle(property.relation.targetTitle)}, with all their links? This cannot be undone.`
      : `Delete the property “${property.name}” and its values in all rows? This cannot be undone.`;
    if (window.confirm(message)) {
      enqueue({ type: "property.delete", id: property.id });
    }
  }

  // DB-5: swap this column's position with its neighbour's, in one mutation (the title always stays first).
  const index = properties.findIndex((p) => p.id === property.id);
  function move(by: -1 | 1) {
    const other = properties[index + by];
    if (other) enqueue({ type: "property.move", databaseId, positions: [{ id: property.id, position: other.position }, { id: other.id, position: property.position }] });
  }

  return (
    <div className="menu-anchor">
      <button type="button" className="th-button" aria-expanded={menu} aria-haspopup="menu" onClick={() => setMenu(!menu)}>
        {property.name}
      </button>
      <AiHiddenMark property={property} />
      {menu && (
        <Menu onClose={() => setMenu(false)}>
          <div className="menu-label muted">{property.name} · {property.relation ? `relation to ${displayTitle(property.relation.targetTitle)}` : TYPE_NAMES[property.type].toLowerCase()}</div>
          {index > 0 && <button type="button" role="menuitem" onClick={() => move(-1)}><span aria-hidden>← </span>Move left</button>}
          {index < properties.length - 1 && <button type="button" role="menuitem" onClick={() => move(1)}>Move right<span aria-hidden> →</span></button>}
          <button type="button" role="menuitem" onClick={() => setDialog("rename")}>Rename</button>
          {property.type === "select" && <button type="button" role="menuitem" onClick={() => setDialog("options")}>Edit options</button>}
          <AiAccessItem property={property} />
          <button type="button" role="menuitem" className="danger" onClick={remove}>Delete property</button>
        </Menu>
      )}
      {dialog === "rename" && <RenamePropertyDialog property={property} properties={properties} onClose={() => setDialog(null)} />}
      {dialog === "options" && <OptionsDialog property={property} onClose={() => setDialog(null)} />}
    </div>
  );
}
