/** DB-2: a column of a database. The title is not a property: every row has a title of its own. */
export type Property = {
  id: string;
  name: string;
  type: "text" | "number" | "select" | "relation";
  position: number;
  options: unknown;
};

/** DB-1: one row as the table lists it. Later requirements add `cells` (DB-2). */
export type RowSummary = {
  id: string;
  title: string;
};

/** DB-1: `GET /api/databases/<id>/rows`. DB-4, DB-5 and DB-7 add filters, sort, `limit` and `offset`; `total` counts all matching rows. */
export type RowsResponse = {
  database: { id: string; title: string };
  properties: Property[];
  rows: RowSummary[];
  total: number;
};

/** DB-1: `GET /api/rows/<id>`: a row opened as a page. `cells` maps a property ID to its value (DB-2). */
export type RowResponse = {
  id: string;
  title: string;
  database: { id: string; title: string; parentId: string | null };
  properties: Property[];
  cells: Record<string, unknown>;
};
