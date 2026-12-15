import { Link, useNavigate } from "react-router";
import { displayTitle } from "../shared/pages.ts";
import type { RowSummary } from "../shared/databases.ts";
import { uuidv7 } from "../shared/uuid.ts";
import { useRows } from "./databases.ts";
import { enqueue } from "./mutations.ts";

/** One column of the table. DB-2 adds a column per property and DB-5 reorders them. */
type Column = { id: string; header: string; cell: (row: RowSummary) => React.ReactNode };

const TITLE_COLUMN: Column = {
  id: "title",
  header: "Name",
  cell: (row) => <Link to={`/p/${row.id}`}>{displayTitle(row.title)}</Link>,
};

// DB-1: a database shows its rows as a table with a title column, and "+ New row" adds one.
export function DatabaseTable({ databaseId }: { databaseId: string }) {
  const navigate = useNavigate();
  const { data } = useRows(databaseId);
  const columns = [TITLE_COLUMN];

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
                <th key={c.id} scope="col">{c.header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data?.rows.map((row) => (
              <tr key={row.id}>
                {columns.map((c) => (
                  <td key={c.id}>{c.cell(row)}</td>
                ))}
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
