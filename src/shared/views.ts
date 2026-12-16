// DB-6: the table's filters and sort live in the URL: `/p/<database>?view=<id>&filters=<json>&sort=<json>`.
// `filters` and `sort` are the JSON the rows endpoint takes (DB-4, DB-5). When either is in the URL, the URL is
// the whole state (a missing one means none), so a copied URL shows the same rows whatever the saved view says
// later. Without them, an open view shows its saved filters and sort.
import { FiltersSchema, SortSchema, type Filter, type Sort, type View } from "./databases.ts";

export type TableState = { filters: Filter[]; sort: Sort | null };

/** What a table URL says: the open view (if any) and, when the URL has filters or sort, those. */
export type TableSearch = { view: string | null; override: TableState | null };

function json(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Reads a URL's search string; malformed values count as empty rather than breaking the page. */
export function parseTableSearch(search: string): TableSearch {
  const params = new URLSearchParams(search);
  const rawFilters = params.get("filters");
  const rawSort = params.get("sort");
  const filters = FiltersSchema.safeParse(json(rawFilters));
  const sort = SortSchema.safeParse(json(rawSort));
  return {
    view: params.get("view") || null,
    override: rawFilters === null && rawSort === null ? null : { filters: filters.success ? filters.data : [], sort: sort.success ? sort.data : null },
  };
}

/** The search string (with its "?", or "" for none) for a table state. With an open view, "no filters and no sort" is still written, so it overrides the view. */
export function tableSearch({ view, override }: TableSearch): string {
  const params = new URLSearchParams();
  if (view) params.set("view", view);
  if (override) {
    if (override.filters.length > 0 || (view && !override.sort)) params.set("filters", JSON.stringify(override.filters));
    if (override.sort) params.set("sort", JSON.stringify(override.sort));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** The filters and sort to apply: the URL's if it has any, else the open view's. */
export function tableState(search: TableSearch, view: Pick<View, "filters" | "sort"> | undefined): TableState {
  if (search.override) return search.override;
  return view ? { filters: view.filters, sort: view.sort } : { filters: [], sort: null };
}
