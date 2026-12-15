export type PropertyType = "text" | "number" | "select" | "relation";

/** DB-2: the types `property.create` makes. A relation (DB-3) has its own mutation: it needs a target and a counterpart. */
export const CREATABLE_TYPES = ["text", "number", "select"] as const;

/** DB-2: a database has its title plus at most this many properties. */
export const MAX_PROPERTIES = 50;
export const MAX_PROPERTY_NAME = 100;
export const MAX_TEXT = 10_000;

/** DB-2: a select option and how many rows (not in the trash) use it. */
export type SelectOption = { name: string; rows: number };

/**
 * DB-2: a column of a database. The title is not a property: every row has a title of its own.
 * `options` lists the options of a select property (with `rows`); it is `null` for other types.
 * `relation` (DB-3) says which database a relation property links to and which property is its counterpart there.
 */
export type Property = {
  id: string;
  name: string;
  type: PropertyType;
  position: number;
  options: SelectOption[] | null;
  relation: RelationInfo | null;
};

/** DB-3: the target database of a relation property and its counterpart there (which may be in the same database). */
export type RelationInfo = { targetDatabaseId: string; targetTitle: string; pairId: string; pairName: string };

/** DB-3: a row a relation cell links to. Rows in the trash are never listed. */
export type LinkedRow = { id: string; title: string };

/** DB-2: a cell's value; an empty cell has no entry in `cells`. */
export type CellValue = string | number;

/** DB-1: one row as the table lists it; `cells` maps a property ID to its value (DB-2). */
export type RowSummary = {
  id: string;
  title: string;
  cells: Record<string, CellValue>;
  /** DB-3: the links of each relation property that has any, by property ID. */
  links: Record<string, LinkedRow[]>;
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
  cells: Record<string, CellValue>;
  links: Record<string, LinkedRow[]>;
};

/** DB-2: what typing `input` into a cell of `type` means: the value to store (null for empty), or why it is refused. */
export function parseCell(type: PropertyType, input: string): { ok: true; value: CellValue | null } | { ok: false; error: string } {
  const text = input.trim();
  switch (type) {
    case "number":
      if (text === "") return { ok: true, value: null };
      if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text) || !Number.isFinite(Number(text))) return { ok: false, error: "Enter a number" };
      return { ok: true, value: Number(text) };
    case "text":
      if (input.length > MAX_TEXT) return { ok: false, error: `Text can have at most ${MAX_TEXT.toLocaleString("en")} characters` };
      return { ok: true, value: input === "" ? null : input };
    case "select":
      return { ok: true, value: text === "" ? null : text };
    case "relation":
      return { ok: false, error: "Links are edited in the relation column" };
  }
}

/** DB-2: why `name` cannot be a property name next to `others` (ignoring case), or null if it can. */
export function propertyNameError(others: { name: string }[], name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === "") return "Enter a name";
  if (trimmed.length > MAX_PROPERTY_NAME) return `A name can have at most ${MAX_PROPERTY_NAME} characters`;
  if (others.some((p) => p.name.trim().toLowerCase() === trimmed.toLowerCase())) return `A property named “${trimmed}” already exists`;
  return null;
}
