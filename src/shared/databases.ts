import { z } from "zod";

export type PropertyType = "text" | "number" | "select" | "relation" | "date";

/** DB-2: the types `property.create` makes. A relation (DB-3) has its own mutation: it needs a target and a counterpart. */
export const CREATABLE_TYPES = ["text", "number", "select", "date"] as const;

/** DB-2: a database has its title plus at most this many properties. */
export const MAX_PROPERTIES = 50;
export const MAX_PROPERTY_NAME = 100;
export const MAX_TEXT = 10_000;
/** DB-2: the longest select option name, the same limit as renaming or deleting an option. */
export const MAX_OPTION = 200;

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
  /** AI-11: hidden from AI; left out when not. */
  hiddenFromAi?: boolean;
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

/** DB-1: `GET /api/databases/<id>/rows`. DB-7: `limit` and `offset` return a slice; DB-4 and DB-5 add filters and sort. `total` counts all matching rows, not just the slice. */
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
  /** AI-6: the key or app that changed the row last, while no person has changed it since; left out when none. */
  aiEditedBy?: string;
  /** AI-11: the row itself is marked "Hide from AI"; left out when not. */
  hiddenFromAi?: boolean;
};

/** DB-8: whether `text` is a real calendar day as YYYY-MM-DD (so not 2027-02-30). */
export function isDay(text: string): boolean {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  // Date moves an impossible day into the next month, so it does not come back as written.
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

/** DB-8: a date filter's value: a day, or relative to today (`today`, `today+30`, `today-7`), at most 100 years away. */
const MAX_DAYS = 36_500;
const RELATIVE = /^today(?:([+-])(\d{1,5}))?$/;

export function isDateValue(value: string): boolean {
  const relative = RELATIVE.exec(value);
  return relative ? Number(relative[2] ?? 0) <= MAX_DAYS : isDay(value);
}

/** DB-8: a date value as the day it means at `now`. "Today" is the local date of this process (the server, TZ). */
export function resolveDate(value: string, now = new Date()): string {
  const relative = RELATIVE.exec(value);
  if (!relative) return value;
  const days = Number(relative[2] ?? 0) * (relative[1] === "-" ? -1 : 1);
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  return `${String(day.getFullYear()).padStart(4, "0")}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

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
      if (text.length > MAX_OPTION) return { ok: false, error: `An option can have at most ${MAX_OPTION} characters` };
      return { ok: true, value: text === "" ? null : text };
    case "relation":
      return { ok: false, error: "Links are edited in the relation column" };
    case "date":
      if (text !== "" && !isDay(text)) return { ok: false, error: "Enter a date as YYYY-MM-DD" };
      return { ok: true, value: text === "" ? null : text };
  }
}

/** Why `name` cannot be the name of a `noun` (property, view) next to `others` (ignoring case), or null if it can. DB-2 and DB-6 share it. */
export function nameError(others: { name: string }[], name: string, noun: string): string | null {
  const trimmed = name.trim();
  if (trimmed === "") return "Enter a name";
  if (trimmed.length > MAX_PROPERTY_NAME) return `A name can have at most ${MAX_PROPERTY_NAME} characters`;
  if (others.some((p) => p.name.trim().toLowerCase() === trimmed.toLowerCase())) return `A ${noun} named “${trimmed}” already exists`;
  return null;
}

/** DB-2: why `name` cannot be a property name next to `others` (ignoring case), or null if it can. */
export function propertyNameError(others: { name: string }[], name: string): string | null {
  return nameError(others, name, "property");
}

/**
 * DB-4: one filter, in the shape AI-3's `query_database` takes. `property` is a property ID.
 * Only complete filters exist: a draft without its value stays in the editor and is never sent.
 * DB-6 stores a list of these in the URL and in saved views.
 */
export const FilterSchema = z.union([
  z.object({ property: z.string(), op: z.literal("contains"), value: z.string().min(1).max(MAX_TEXT) }),
  z.object({ property: z.string(), op: z.enum(["equals", "lt", "gt"]), value: z.number().finite() }),
  // DB-8: "equals" ("is") also takes a date; which value fits depends on the property's type (filterError).
  z.object({ property: z.string(), op: z.enum(["equals", "before", "after"]), value: z.string().refine(isDateValue) }),
  z.object({ property: z.string(), op: z.literal("any_of"), value: z.array(z.string()).min(1).max(100) }),
  z.object({ property: z.string(), op: z.literal("relation_contains"), value: z.string().min(1) }), // a row ID
  z.object({ property: z.string(), op: z.enum(["is_empty", "is_not_empty"]) }),
]);
export const FiltersSchema = z.array(FilterSchema).max(20);
export type Filter = z.infer<typeof FilterSchema>;
export type FilterOp = Filter["op"];

/** DB-4: the operators that fit each property type, in the order the editor lists them. */
export function opsFor(type: PropertyType): FilterOp[] {
  switch (type) {
    case "text": return ["contains", "is_empty", "is_not_empty"];
    case "number": return ["equals", "lt", "gt", "is_empty", "is_not_empty"];
    case "select": return ["any_of", "is_empty", "is_not_empty"];
    case "relation": return ["relation_contains", "is_empty", "is_not_empty"];
    case "date": return ["equals", "before", "after", "is_empty", "is_not_empty"];
  }
}

/** DB-4: why `filter` cannot be applied to a database with `properties`, or null if it can. */
export function filterError(properties: Pick<Property, "id" | "name" | "type">[], filter: Filter): string | null {
  const property = properties.find((p) => p.id === filter.property);
  if (!property) return `Unknown property '${filter.property}'.`;
  if (!opsFor(property.type).includes(filter.op)) return `The filter '${filter.op}' does not fit the ${property.type} property '${property.name}'.`;
  // DB-8: "equals" takes a number or a date, as the property's type says.
  if (filter.op === "equals" && (typeof filter.value === "number") !== (property.type === "number")) {
    return `The filter 'equals' on '${property.name}' needs a ${property.type === "number" ? "number" : "date"}.`;
  }
  return null;
}

/**
 * DB-5: how a table is sorted. `property` is a property ID, or "title" for the row titles.
 * DB-6 stores this in the URL and in saved views.
 */
export const SortSchema = z.object({ property: z.string().min(1), direction: z.enum(["asc", "desc"]) });
export type Sort = z.infer<typeof SortSchema>;

/** DB-5: relations cannot be sorted. */
export const SORTABLE_TYPES: PropertyType[] = ["text", "number", "select", "date"];

/** DB-5: why a database with `properties` cannot be sorted by `sort`, or null if it can. */
export function sortError(properties: Pick<Property, "id" | "name" | "type">[], sort: Sort): string | null {
  if (sort.property === "title") return null;
  const property = properties.find((p) => p.id === sort.property);
  if (!property) return `Unknown property '${sort.property}'.`;
  if (!SORTABLE_TYPES.includes(property.type)) return `The ${property.type} property '${property.name}' cannot be sorted.`;
  return null;
}

/**
 * DB-6: a saved view: a name with the filters and sort to apply. `filters` and `sort` only ever
 * refer to properties that exist: the server drops the others when it lists the view.
 */
export type View = { id: string; name: string; filters: Filter[]; sort: Sort | null };

/** DB-6: a view's name is unique within its database, ignoring case, like property names. */
export function viewNameError(others: { name: string }[], name: string): string | null {
  return nameError(others, name, "view");
}

/** DB-6: `filters` and `sort` without what no longer fits `properties` (a deleted property, an operator of another type). */
export function cleanViewState(
  properties: Pick<Property, "id" | "name" | "type">[],
  state: { filters: Filter[]; sort: Sort | null },
): { filters: Filter[]; sort: Sort | null } {
  return {
    filters: state.filters.filter((f) => filterError(properties, f) === null),
    sort: state.sort && sortError(properties, state.sort) === null ? state.sort : null,
  };
}
