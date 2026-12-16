import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { SORTABLE_TYPES, type Property, type RowSummary, type Sort } from "../shared/databases.ts";
import { uuidv7 } from "../shared/uuid.ts";
import { useRows } from "./databases.ts";
import { FilterBar } from "./filters.tsx";
import { useTableState, ViewTabs } from "./views.tsx";
import { Menu } from "./Menu.tsx";
import { enqueue } from "./mutations.ts";
import { AddPropertyButton, Cell, PropertyHeader, RowMenu, TitleCell } from "./properties.tsx";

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
// DB-7: cells are edited in the table; the Name cell links to the row page; "+ New row" above and below the table adds rows.
export function DatabaseTable({ databaseId }: { databaseId: string }) {
  const navigate = useNavigate();
  // DB-4, DB-5, DB-6: the filters and sort live in the URL (and in the open saved view); only complete filters are kept.
  const table = useTableState(databaseId);
  const { filters, sort, setState } = table;
  const { data } = useRows(databaseId, filters, sort, table.ready);
  const properties = data?.properties ?? [];
  const shown = data ? filters.filter((f) => properties.some((p) => p.id === f.property)) : filters;
  const sortGone = !!sort && !!data && sort.property !== "title" && !properties.some((p) => p.id === sort.property);
  // A filter or sort on a deleted property is dropped (DB-6).
  useEffect(() => {
    if (shown.length !== filters.length || sortGone) setState({ filters: shown, sort: sortGone ? null : sort });
  }, [shown.length, filters.length, sortGone]); // eslint-disable-line react-hooks/exhaustive-deps
  const columns = [TITLE_COLUMN, ...properties.map((p) => propertyColumn(p, databaseId))];

  function addRow() {
    const id = uuidv7();
    if (enqueue({ type: "row.create", id, databaseId, title: "" })) navigate(`/p/${id}`, { state: { focusTitle: true } });
  }

  return (
    <section aria-label="Table">
      <ViewTabs table={table} />
      <div className="table-bar">
        <div className="table-tools">
          <SortButton properties={properties} sort={sortGone ? null : sort} onChange={(next) => setState({ filters: shown, sort: next })} />
          <FilterBar properties={properties} filters={shown} onChange={(next) => setState({ filters: next, sort: sortGone ? null : sort })} />
        </div>
        <div className="table-actions">
          <button type="button" className="btn btn-primary" onClick={addRow}>+ New row</button>
        </div>
      </div>
      <div className="table-wrap">
        <table className="table" aria-label="Rows">
          <thead>
            <tr>
              <th scope="col" className="th-menu" />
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
                <td className="td-menu"><RowMenu row={row} /></td>
                {columns.map((c) => (
                  <td key={c.id}>{c.cell(row)}</td>
                ))}
                <td />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data && <button type="button" className="btn table-add-row" onClick={addRow}>+ New row</button>}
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
