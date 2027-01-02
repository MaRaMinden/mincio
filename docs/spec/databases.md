# Databases

Part of the [mincio spec](../../SPEC.md), which has the scope, the list of all requirements and how checks work.

**DB-1 · Databases and rows** (M2). A database is a page that holds rows and shows them as a table. Each row is also a page: opening it shows its properties at the top, with "+ Add property", and a normal page body below.

- e2e: create a database, add a row, open it and write in its body; after a reload the body is there and the row's title matches the table.

**DB-2 · Property types** (M2). Every database has a title property plus up to 50 other properties. Property names have up to 100 characters and are unique within a database, ignoring case. Each column's menu has Rename, "Edit options" (select only), "Hide from AI" (AI-11), "Delete property", Move left and Move right (DB-5). The type is chosen when a property is created and cannot be changed later. Deleting a property asks for confirmation and deletes its values.

| Type | Value | Rules |
| --- | --- | --- |
| Text | Plain text, up to 10,000 characters | Empty allowed |
| Number | A decimal number | Empty allowed; anything else is rejected in the cell |
| Select | One option from the property's list; an option name has up to 200 characters | Typing a new value in a cell creates the option; a value that matches an option ignoring case uses that option. Renaming an option changes every cell that uses it; renaming it to another option's name (ignoring case) merges the two. Deleting an option empties those cells, after a confirmation that says how many |
| Relation | Links to any number of rows of one chosen target database. Only rows of that database can be picked, and each link shows the linked row's title | The target is chosen when the column is created. This also adds a linked column to the target database, which shows for each of its rows the rows that link to it; editing either column changes both (DB-3) |
| Date | A calendar day without a time or time zone, stored as `YYYY-MM-DD` (DB-8) | Empty allowed; only real days |

- unit: a number cell rejects "abc" and accepts "-3.5" and empty.
- unit: a second property named "status" next to "Status" is rejected.
- unit: a select option name over 200 characters is rejected; one of 200 can be renamed and deleted.
- e2e: renaming option "Lead" to "Prospect" changes every cell that showed "Lead".

**DB-3 · Two-sided relations** (M2). Creating a relation property also creates its counterpart in the target database, named after the source database (with a number added, such as "Contacts 2", if the target database already has a property of that name); it can be renamed. Both sides show the same links, and editing either side changes both. A relation may point to its own database (for example "Parent" and "Children"). Deleting either property deletes both and all their links, after a confirmation. A row in the trash disappears from relation cells on both sides and reappears when it is restored.

A relation cell shows the linked rows as accent links, each comma staying with the link before it. In the table its "Edit" ("+ Link" when empty) shows on row hover and keyboard focus, and always on touch screens, without moving anything. It opens a picker: the arrow keys move a highlight through the matches and Enter ticks or unticks the highlighted one. When no title equals the typed text (trimmed, ignoring case), the list ends with "+ Create 'X' in <database>", which creates that row and links it; a double Enter creates one row, and if the row is refused no link is sent. If only the link is refused, the new row stays, unlinked.

- e2e: linking contact A to company X on A's row shows A in X's Contacts cell; removing it on X's row empties A's Company cell.
- e2e: trashing X empties A's Company cell; restoring X brings the link back.
- unit: deleting the relation property removes both properties and all their links.
- e2e: in the picker the arrow keys move the highlight and Enter ticks and unticks.
- e2e: "+ Create" shows only without an exact match, creates and links the row once, and sends no link when the row is refused, offline included.
- e2e: in the table, links are accent-coloured with the comma after each; "Edit" shows on row hover and keyboard focus without changing the row's size, and always on touch screens.

**DB-4 · Filters** (M2). Text: contains, ignoring case. Number: equals, less than, greater than. Select: is any of. Relation: contains a given row. Date: is, before, after (DB-8). All types: is empty, is not empty. A row is shown only if it matches all filters; there are at most 20 filters, and "is any of" takes up to 100 options. Number and date comparisons never match empty cells.

- unit: each operator on a seeded database returns exactly the expected rows.

**DB-5 · Sort and column order** (M2). Rows can be sorted by one text, number, select or date property, or the title, ascending or descending; sorting by a relation is not offered. Empty values always come last, and text compares ignoring case. Without a sort, rows appear in creation order; "Remove sort" in the Sort menu goes back to it. Columns move with "Move left" and "Move right"; the title column always stays first. In the toolbar, Sort sits left of the filter chips and "+ Filter".

- unit: sorting puts empty values last in both directions.
- e2e: "Move right" on the second column swaps it with the third, and browser B shows the new order within 1 s.
- e2e: the Sort button sits left of "+ Filter".
- e2e: the Sort and "+ Filter" buttons have the same height.

**DB-6 · URL state and saved views** (M2). The current filters and sort are part of the URL; opening that URL shows the same rows in the same order. A saved view stores filters and sort under a name that is unique within the database (ignoring case, like property names), and appears as a tab above the table, after an "All rows" tab that shows the table without a view. A database has at most 50 views, with names of up to 100 characters; "View options" renames or deletes the open view. Changing filters while a view is open changes only the URL until it is saved: "+ Save view" names a new view, and with unsaved changes in an open view, "Save view" offers "Update “<name>”" and "Save as new view". A filter or sort on a deleted property is dropped when the view opens. Renaming or merging a select option changes its name in the saved views that filter on it, too.

- e2e: opening a copied table URL in a new browser session shows the same rows in the same order.
- unit: a view whose sort property was deleted opens without a sort and without an error.
- unit: renaming a select option renames it in saved views; after a merge the name is there once.

**DB-7 · Editing rows** (M2). Cells are edited inline; Enter or leaving the cell saves (a day chosen in a date picker saves at once, DB-8). The Name cell is a link that opens the row as a page (reachable with Tab, opens with Enter), where its title is edited. Rows are added only with "+ New row", above the table and below it at the left, which adds the row at the bottom and opens it. Each row has a ··· menu (Delete) to the left of its name, shown on hover (always on touch screens); the row page has no menu of its own. Deleted rows go to the trash with their bodies (PG-6). The table loads all rows at once, with no paging; a line under the table shows the row count. The server's rows endpoint still accepts `limit` and `offset`, which `query_database` (AI-3) needs anyway, so paging can be added later in the UI alone, once databases get large.

- e2e: a database with 450 rows shows all 450 rows and the line "450 rows".
- unit: the rows endpoint returns the requested slice for a given `limit` and `offset`.
- e2e: clicking a row's name (or Tab, then Enter) opens its row page; "+ New row" under the table adds a row at the bottom and opens it; a row's ··· menu sits left of its name and appears on hover.

**DB-8 · Date property** (M5). A database can have date properties. A date is a calendar day without a time or time zone, stored as `YYYY-MM-DD`.

- **Cell:** shows the date in the browser's local format and is edited with the browser's own date picker (`<input type="date">`, no UI library). Every date cell, empty or not, also shows a calendar button, in the table and on the row page, that opens the date picker with one click; where the browser's own icon inside the input cannot be hidden (Firefox), that icon takes its place while the input is shown. A day chosen in the picker (or its Clear) is saved at once, while a typed date saves on Enter or on leaving the cell (DB-7). Empty is allowed. Leaving an incomplete date keeps the saved one.
- **Filters (DB-4):** is, before, after, is empty, is not empty. A filter value is a date or relative to today: `today`, `today+30`, `today-7`, at most 36,500 days either way. Relative values are kept as written in the URL and in saved views and evaluated when the table loads, so "due in the next 30 days" (after `today-1` and before `today+31`) and "overdue" (before `today`) stay current. Before and after never match empty cells. "Today" is the server's local date; the `TZ` setting sets its time zone (default UTC).
- **Sort (DB-5):** chronological; empty cells last.
- **MCP:** `read_page` front matter and `query_database` tables show `YYYY-MM-DD`; `create_row` and `update_row` accept `YYYY-MM-DD` and reject anything else with a one-sentence error; `query_database` has the ops `before` and `after`, and `equals` for dates, with the same relative values.
- **Not included:** times, time zones, date ranges, reminders, a calendar view, and turning an existing text property into a date property (types never change, DB-2).

- unit: a date cell accepts "2027-03-01" and empty, and rejects "1.3.2027", "2027-02-30" and "tomorrow".
- unit: before, after and is with fixed and relative values (`today`, `today+30`, `today-7`) return exactly the expected rows of a seeded database; before and after never match empty cells.
- unit: sorting by a date property orders chronologically, ascending and descending, with empty cells last.
- e2e: a saved view with "before today" shows only overdue rows, and picking a date in a cell's date picker saves it and shows it in the local format.
- mcp: `query_database` with `before: "today+30"` returns the rows due within 30 days; `update_row` with "next Friday" returns its one-sentence error.
