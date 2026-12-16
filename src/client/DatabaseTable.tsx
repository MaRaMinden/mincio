import { useNavigate } from "react-router";
import type { Property, RowSummary } from "../shared/databases.ts";
import { uuidv7 } from "../shared/uuid.ts";
import { useRows } from "./databases.ts";
import { enqueue } from "./mutations.ts";
import { AddPropertyButton, Cell, NewRowInput, PropertyHeader, RowMenu, TitleCell } from "./properties.tsx";

/** One column of the table: the title, then a column per property (DB-2). DB-5 reorders them. */
type Column = { id: string; header: (properties: Property[]) => React.ReactNode; cell: (row: RowSummary) => React.ReactNode };

const TITLE_COLUMN: Column = {
  id: "title",
  header: () => "Name",
  cell: (row) => <TitleCell row={row} />,
};

function propertyColumn(property: Property): Column {
  return {
    id: property.id,
    header: (properties) => <PropertyHeader property={property} properties={properties} />,
    cell: (row) => <Cell property={property} row={row} variant="table" />,
  };
}

// DB-1: a database shows its rows as a table with a title column, and "+ New row" adds one and opens it.
// DB-7: cells and titles are edited in the table; a "New row…" line at the bottom adds rows inline.
export function DatabaseTable({ databaseId }: { databaseId: string }) {
  const navigate = useNavigate();
  const { data } = useRows(databaseId);
  const properties = data?.properties ?? [];
  const columns = [TITLE_COLUMN, ...properties.map(propertyColumn)];

  function addRow() {
    const id = uuidv7();
    if (enqueue({ type: "row.create", id, databaseId, title: "" })) navigate(`/p/${id}`, { state: { focusTitle: true } });
  }

  return (
    <section aria-label="Table">
      <div className="table-bar">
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
