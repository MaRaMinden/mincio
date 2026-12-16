import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { SORTABLE_TYPES, type Filter, type Property, type RowSummary, type Sort } from "../shared/databases.ts";
import { uuidv7 } from "../shared/uuid.ts";
import { useRows } from "./databases.ts";
import { FilterBar } from "./filters.tsx";
import { Menu } from "./Menu.tsx";
import { enqueue } from "./mutations.ts";
import { AddPropertyButton, Cell, NewRowInput, PropertyHeader, RowMenu, TitleCell } from "./properties.tsx";

/** One column of the table: the title, then a column per property (DB-2). DB-5 reorders them. */
type Column = { id: string; header: (properties: Property[]) => React.ReactNode; cell: (row: RowSummary) => React.ReactNode };

const TITLE_COLUMN: Column = {
  id: "title",
  header: () => "Name",
  cell: (row) => <TitleCell row={row} />,
};

function propertyColumn(property: Property, databaseId: string): Column {
  return {
    id: property.id,
    header: (properties) => <PropertyHeader property={property} properties={properties} databaseId={databaseId} />,
    cell: (row) => <Cell property={property} row={row} variant="table" />,
  };
}

// DB-1: a database shows its rows as a table with a title column, and "+ New row" adds one and opens it.
// DB-7: cells and titles are edited in the table; a "New row…" line at the bottom adds rows inline.
export function DatabaseTable({ databaseId }: { databaseId: string }) {
  const navigate = useNavigate();
  // DB-4: only complete filters live here, DB-5: and the sort, in the shape DB-6 will put in the URL.
  const [filters, setFilters] = useState<Filter[]>([]);
  const [sort, setSort] = useState<Sort | null>(null);
  const { data } = useRows(databaseId, filters, sort);
  const properties = data?.properties ?? [];
  const shown = data ? filters.filter((f) => properties.some((p) => p.id === f.property)) : filters;
  // A filter or sort on a deleted property is dropped (DB-6).
  useEffect(() => {
    if (shown.length !== filters.length) setFilters(shown);
  }, [shown.length, filters.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const sortGone = !!sort && !!data && sort.property !== "title" && !properties.some((p) => p.id === sort.property);
  useEffect(() => {
    if (sortGone) setSort(null);
  }, [sortGone]);
  const columns = [TITLE_COLUMN, ...properties.map((p) => propertyColumn(p, databaseId))];

  function addRow() {
    const id = uuidv7();
    if (enqueue({ type: "row.create", id, databaseId, title: "" })) navigate(`/p/${id}`, { state: { focusTitle: true } });
  }

  return (
    <section aria-label="Table">
      <div className="table-bar">
        <FilterBar properties={properties} filters={shown} onChange={setFilters} />
        <div className="table-actions">
          <SortButton properties={properties} sort={sortGone ? null : sort} onChange={setSort} />
          <button type="button" className="btn btn-primary" onClick={addRow}>+ New row</button>
        </div>
      </div>
      <div className="table-wrap">
        <table className="table" aria-label="Rows">
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.id} scope="col">{c.header(properties)}</th>
              ))}
              {data && (
                <th scope="col" className="th-add">
                  <AddPropertyButton databaseId={databaseId} properties={properties} className="th-button" />
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {data?.rows.map((row) => (
              <tr key={row.id}>
                {columns.map((c) => (
                  <td key={c.id}>{c.cell(row)}</td>
                ))}
                <td className="td-menu"><RowMenu row={row} /></td>
              </tr>
            ))}
            {data && (
              <tr>
                <td><NewRowInput databaseId={databaseId} /></td>
                {columns.slice(1).map((c) => <td key={c.id} />)}
                <td />
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {data && (
        <p className="muted table-count">
          {data.total} {data.total === 1 ? "row" : "rows"}
        </p>
      )}
    </section>
  );
}

/** DB-5: the "Sort" button and its menu: the column to sort by (not relations), the direction, and removing the sort. */
function SortButton({ properties, sort, onChange }: { properties: Property[]; sort: Sort | null; onChange: (sort: Sort | null) => void }) {
  const [open, setOpen] = useState(false);
  const options = [{ id: "title", name: "Name" }, ...properties.filter((p) => SORTABLE_TYPES.includes(p.type))];
  const current = sort ? options.find((o) => o.id === sort.property) : undefined;
  return (
    <div className="menu-anchor">
      <button type="button" className="btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {current && sort ? `Sort: ${current.name} ${sort.direction === "asc" ? "↑" : "↓"}` : "Sort"}
      </button>
      {open && (
        <Menu onClose={() => setOpen(false)}>
          {options.map((o) => (
            <button key={o.id} type="button" role="menuitemradio" aria-checked={sort?.property === o.id} onClick={() => onChange({ property: o.id, direction: sort?.direction ?? "asc" })}>
              {o.name}
            </button>
          ))}
          <div className="menu-separator" role="separator" />
          {(["asc", "desc"] as const).map((direction) => (
            <button key={direction} type="button" role="menuitemradio" aria-checked={sort?.direction === direction} onClick={() => onChange({ property: sort?.property ?? "title", direction })}>
              {direction === "asc" ? "Ascending" : "Descending"}
            </button>
          ))}
          {sort && <button type="button" role="menuitem" onClick={() => onChange(null)}>Remove sort</button>}
        </Menu>
      )}
    </div>
  );
}
