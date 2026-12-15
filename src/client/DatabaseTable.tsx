import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { displayTitle } from "../shared/pages.ts";
import type { Filter, Property, RowSummary } from "../shared/databases.ts";
import { uuidv7 } from "../shared/uuid.ts";
import { useRows } from "./databases.ts";
import { FilterBar } from "./filters.tsx";
import { enqueue } from "./mutations.ts";
import { AddPropertyButton, Cell, PropertyHeader } from "./properties.tsx";

/** One column of the table: the title, then a column per property (DB-2). DB-5 reorders them. */
type Column = { id: string; header: (properties: Property[]) => React.ReactNode; cell: (row: RowSummary) => React.ReactNode };

const TITLE_COLUMN: Column = {
  id: "title",
  header: () => "Name",
  cell: (row) => <Link to={`/p/${row.id}`}>{displayTitle(row.title)}</Link>,
};

function propertyColumn(property: Property): Column {
  return {
    id: property.id,
    header: (properties) => <PropertyHeader property={property} properties={properties} />,
    cell: (row) => <Cell property={property} row={row} variant="table" />,
  };
}

// DB-1: a database shows its rows as a table with a title column, and "+ New row" adds one.
export function DatabaseTable({ databaseId }: { databaseId: string }) {
  const navigate = useNavigate();
  // DB-4: only complete filters live here, in the shape DB-6 will put in the URL.
  const [filters, setFilters] = useState<Filter[]>([]);
  const { data } = useRows(databaseId, filters);
  const properties = data?.properties ?? [];
  const shown = data ? filters.filter((f) => properties.some((p) => p.id === f.property)) : filters;
  // A filter on a deleted property is dropped (DB-6).
  useEffect(() => {
    if (shown.length !== filters.length) setFilters(shown);
  }, [shown.length, filters.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const columns = [TITLE_COLUMN, ...properties.map(propertyColumn)];

  function addRow() {
    const id = uuidv7();
    if (enqueue({ type: "row.create", id, databaseId, title: "" })) navigate(`/p/${id}`, { state: { focusTitle: true } });
  }

  return (
    <section aria-label="Table">
      <div className="table-bar">
        <FilterBar properties={properties} filters={shown} onChange={setFilters} />
        <button type="button" className="btn btn-primary" onClick={addRow}>+ New row</button>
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
                <td />
              </tr>
            ))}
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
