# Search and AI access

Part of the [mincio spec](../../SPEC.md), which has the scope, the list of all requirements and how checks work.

## Search

**SE-1 · Search box** (M3). Ctrl/Cmd+K opens one search box. While typing, it lists up to 10 page and row titles that start with or contain the text, then full-text hits in titles and page text, best match first (FTS5 ranking), each with a snippet of up to 200 characters around the match. Pages in the trash never appear.

- unit: a seeded set of pages returns the expected hits in the expected order, without trashed pages.
- e2e: pressing Enter opens the selected hit.

## AI access

The tools are few and return Markdown, so they cost few tokens; their behaviour is fixed by the contract below, so any model can rely on them. mincio has no built-in AI chat.

**AI-1 · MCP endpoint** (M1). mincio serves MCP over Streamable HTTP at `/mcp`, using the official TypeScript SDK. It supports the current protocol revision (2026-07-28) and the previous one (2025-11-25). Support for 2025-11-25 is dropped once every AI app the team uses speaks 2026-07-28.

- mcp: an SDK client on each revision lists exactly the read tools of AI-3 (with a read-only credential; AI-6 adds write tools).

**AI-2 · AI sign-in** (M1). AI access is read-only by default: with a key or app the user has not allowed to write (AI-6), no tool can create, change or delete anything. The AI acts as one user and sees what that user sees, except what is hidden from AI (AI-11). Chat apps such as Claude Desktop, Cowork, claude.ai and Mistral Le Chat use OAuth: the user signs in to mincio and approves read access (and, if the app asks, write access, AI-6) on a consent page. Anyone may register an app under any name, so the consent page also shows the host the access is sent to (the host of the app's `client_id` URL for apps identified by a metadata document, otherwise the host of its redirect address), warns to allow only a connection the user just started from their AI app, and marks self-registered apps as unverified. Claude Code, apps running local models and scripts use a personal API key sent as `Authorization: Bearer <key>`. Users create keys in their settings with a name; a key is shown once and can be revoked. Revoking a key or an app's authorization takes effect on the next request. Settings has "Connect an AI app" at the top of the AI part: the MCP URL (`<origin>/mcp`) with a Copy button, the line for chat apps "Add a custom connector with this URL, then click Allow", and the command `claude mcp add --transport http mincio <url> --header "Authorization: Bearer <key>"`, which holds a new key in place of `<key>` while that key is shown. "Copied" shows only if copying worked, also over plain http. Without connected apps it says "No apps connected yet".

- mcp: the tool list contains only `search`, `read_page` and `query_database`, for both OAuth tokens and API keys without write access.
- mcp: a revoked key gets status 401.
- e2e: settings show the MCP URL and the command with Copy buttons, the command holds a new key only while it is shown, "Copied" shows only if copying worked, and "No apps connected yet" shows without apps.
- e2e: the consent page shows the host the access is sent to, the warning, and “unverified” for a self-registered app.
- unit: the host shown is the `client_id` URL's host for an app identified by a metadata document, and the redirect address's host otherwise.
- manual: on the team's instance, connect Claude Desktop through OAuth and Claude Code with a key, then search and read a page from each.

**AI-3 · Tool contract** (M1; `query_database` in M2)

| Tool | Input | Output |
| --- | --- | --- |
| `search` | `query` (1–200 characters); `limit` (1–50, default 10); `database_id` (optional: only rows of that database) | One line per hit, best first: `- [Title](/p/<id>) · page, row or database · in <parent title>: <snippet of up to 200 characters>`. "No results." when nothing matches |
| `read_page` | `id` (optional); `offset` in characters (default 0); `max_chars` (default 8,000, at least 100, at most 32,000) | YAML front matter with `id`, `title`, `kind`, `parent`, `updated`; for a row its properties; for a database its properties with types and options, and its row count. Then the body as Markdown, then the sub-pages and the backlinks (PG-7) as links. If the body is cut off, a last line names the `offset` to continue from. Without `id`: the top-level pages as links |
| `query_database` | `database_id`; `filters`: list of `{property, op, value}` with `op` one of `contains`, `equals`, `lt`, `gt`, `before`, `after` (dates, DB-8), `any_of`, `relation_contains`, `is_empty`, `is_not_empty`; `sort`: `{property, direction}`; `limit` (at most 200; without it up to 50 rows, fewer if the answer would pass 8,000 characters, NF-5, but always at least one); at most 20 filters, and `any_of` takes up to 100 values; `offset` | A Markdown table with `id`, the title and the properties in column order; relation cells list linked titles separated by "; ". A last line such as "Rows 1–50 of 312." |

Property values in front matter: text as a string; number as a number or empty; select as the option name; date as `YYYY-MM-DD` (empty as ""); relation as a list of `[Title](/p/<id>)` links. Markdown output uses only the elements of PG-2. Links to pages appear as `/p/<id>` and images as `/files/<id>`. Errors are MCP tool errors with one sentence that says what was wrong and how to fix it, for example "Unknown property 'Stauts'. Properties: Name, Status, Revenue." Errors never contain stack traces. What is hidden from AI (AI-11) appears in no output and no error, except for the mentions listed there.

Details of the output: a hit without a parent leaves out "in <parent title>", and a hit with an empty body leaves out the snippet. Every word of the query must match, also as the start of a longer word. In front matter, `parent` is a `[Title](/p/<id>)` link or `null`. Sub-pages follow the body as a "Sub-pages:" list of links, and the pages and rows that link to the page follow them as a "Linked from:" list in the same format (PG-7); a list without entries is left out. `max_chars` counts the whole answer, the last line included; that line reads "(Cut off here; call read_page with offset <n> to read on.)". In `query_database`, a table cell longer than 200 characters is cut off with "…" (`read_page` of the row shows it whole); `|` is escaped and line breaks become spaces; property names match ignoring case, and "Name" means the title (for sorting only).

- mcp: each tool's output for a seeded workspace matches a stored reference file.
- mcp: every error case named above returns its message.
- mcp: no output exceeds its size limit.

**AI-5 · Markdown over HTTP** (M1). `GET /api/pages/<id>.md` with a session or an API key returns the same Markdown as `read_page`, without a length limit, for scripts that don't use MCP. With an API key, what is hidden from AI is left out or answered like an unknown page (AI-11); a session gets everything.

- unit: the response is identical to the complete `read_page` output for the same page (without anything hidden from AI, AI-11).

**AI-6 · AI writes** (M5). An AI credential can also change the workspace, but only if its user allowed it for that credential. An API key can only read unless "Allow writing" was ticked when it was created. An OAuth app that asks for the `write` scope gets it only if the user ticks "Also allow changes" on the consent page. Neither can be changed later: create a new key, or connect the app again. Credentials with write access see the read tools of AI-3 and all write tools (below, AI-7, AI-10). Read-only ones, and a browser session at `/mcp`, see only the read tools, and a call to a write tool fails. Writes act as the credential's user (`created_by`) and run through the same code as changes made in the app (`applyMutation` with its change events). Page bodies change through Hocuspocus, so open editors show an AI edit within 1 s and merge it with what people type. A page, database or row whose title, body or cells an AI changed last shows "Edited by AI (<key or app name>)" under its title, until a person changes its title, body or cells. Cells count wherever they change: a link changes the relation cells of both rows (DB-3), and renaming or deleting an option or deleting a property changes every cell that held a value. No write tool reaches what is hidden from AI (AI-11). AI can move pages to the trash but never delete them permanently: restoring from the trash is the undo. There is no page history.

| Tool | Input | Output |
| --- | --- | --- |
| `create_page` | `title` (up to 500 characters); `parent_id` (optional: a page; without it, the top level); `markdown` (optional body, up to 100,000 characters) | `Created [Title](/p/<id>).` |
| `create_row` | `database_id`; `title`; `cells` (optional: property name → value); `markdown` (optional body) | `Created [Title](/p/<id>) in [Database](/p/<id>).` |
| `edit_page` | `id` (a page or row); `markdown` (1 to 100,000 characters, so `replace` never empties a body; may be empty with the two modes of AI-8); `mode`: `append` (default), `replace`, `replace_text` or `replace_section` (AI-8); `find` with `replace_text` and `heading` with `replace_section` | `Updated [Title](/p/<id>).` |
| `update_row` | `id` (a row); `cells`: property name → value; properties left out stay as they are | `Updated [Title](/p/<id>).` |
| `rename_page` | `id` (a page, database or row); `title` | `Renamed to [Title](/p/<id>).` |
| `move_page` | `id` (a page or database); `parent_id` (a page, or `null` for the top level) | `Moved [Title](/p/<id>) under [Parent](/p/<id>).` or `… to the top level.` |
| `trash_page` | `id` | `Moved [Title](/p/<id>) to the trash; it can be restored there.` |

Cell values: text as a string; number as a number or a numeric string; select as an option name, and a new name creates the option (as typing in a cell does, DB-2); date as `YYYY-MM-DD` (DB-8); relation as a list of row ids of the target database, which become the cell's links; `null` or `""` empties a cell; the key "Name" sets the row's title. Property names match ignoring case. Markdown becomes PG-2 elements, as pasted Markdown does (PG-3): anything else turns into plain text, images stay only as `/files/<id>` links, and AI can neither upload images nor make or change drawings (PG-8). The rules of the app hold: a page moves only under a page and never under itself or its sub-pages, rows stay in their database, and pages in the trash cannot be changed. Errors follow AI-3: one sentence that says what was wrong and how to fix it.

- mcp: an API key with write access and an OAuth token with the `write` scope list the read tools and all write tools; a read-only key, a token without `write` and a session list only the read tools, and calling a write tool with them fails with an error.
- mcp: `create_page` with a parent and Markdown that uses every PG-2 element except a drawing creates the page, and `read_page` returns that Markdown as its body; `edit_page` with `append` adds to the end, and with `replace` swaps the body.
- mcp: Markdown that cannot be converted (for example thousands of quotes inside each other) is refused with one sentence; `create_page` leaves no page behind.
- mcp: `create_row` and `update_row` set text, number, select (creating a new option) and relation cells by property name; `update_row` leaves properties it does not name unchanged; an unknown property, a bad number and a row of another database return their one-sentence errors.
- mcp: `rename_page`, `move_page` and `trash_page` change the title, the place and the trash state; moving a page under itself is refused; the trashed page comes back with Restore, and no tool deletes permanently.
- unit: an AI write records the credential's user as `created_by`, sends the same change events as the same change made in the app, and sets the AI marker; a person's rename, cell edit or body edit clears it.
- unit: an AI link marks both linked rows; a person's unlink, option rename, option delete or property delete clears the marker of every row whose cells it changed.
- e2e: text added with `edit_page` shows within 1 s in a browser that has the page open, together with "Edited by AI (<key name>)".
- e2e: a key created in settings with "Allow writing" is listed as "can write"; the consent page of an app that asks for `write` shows an unticked "Also allow changes" box, and Allow without ticking it gives a token without `write`.
- e2e: settings (next to "Allow writing") and the consent page (next to "Also allow changes") say that an AI allowed to write can change databases and their columns, and that what it overwrites or merges cannot be restored.
- manual: on a local instance, connect Claude Code with a write key, let it create a page and a row; both show the AI marker, and the page can be trashed and restored.

**AI-7 · AI database schema** (M5). Credentials with write access (AI-6) also see the four tools below. They run through the same mutations as the app (`database.create`, `property.create`, `relation.create`, `property.rename`, `select.renameOption`) with their change events, act as the credential's user and follow the rules of DB-2 and DB-3: names unique within a database ignoring case, at most 50 properties, type fixed at creation, a relation also creates its counterpart in the target database, and renaming a select option changes every cell that uses it. As in the app, renaming an option onto another existing option (ignoring case) merges it into that one, which cannot be undone. Each call is all-or-nothing: all of its mutations run in one transaction, so if any part is invalid nothing changes and the call returns one error. Errors follow AI-3: one sentence that says what was wrong and how to fix it, with the valid names where that helps (at most 30, then "and <n> more").

| Tool | Input | Output |
| --- | --- | --- |
| `create_database` | `title`; `parent_id` (optional: a page; without it, the top level); `properties` (optional: up to 50 `{name, type}`, with `target_database_id` for a relation; `type` as for `add_property`) | `Created [Title](/p/<id>) with properties A, B.` (without properties: `Created [Title](/p/<id>).`) |
| `add_property` | `database_id`; `name`; `type`: `text`, `number`, `select`, `date` or `relation`; `target_database_id` (relation only) | `Added "Name" to [Database](/p/<id>).` For a relation: `Added "Name" to [Database](/p/<id>), with the counterpart "Database" in [Target](/p/<id>).` |
| `rename_property` | `database_id`; `name` (current name, matched ignoring case); `new_name` | `Renamed "Old" to "New" in [Database](/p/<id>).` |
| `rename_option` | `database_id`; `property` (a select property's name, matched ignoring case); `name` (current option name, matched ignoring case); `new_name` | `Renamed option "Old" to "New" in "Property"; N rows changed.` After a merge: `…in "Property", merging the two; N rows changed.` (`N` counts the cells that changed, rows in the trash included) |

The title column is not a property and is called "Name" by the tools (AI-6), so no tool creates a property of that name, renames one to it, or renames the title column; a property a person named "Name" can be renamed. For the same reason a relation is refused from a database titled "Name", whose counterpart would get that name. A relation from a new database to itself cannot be given to `create_database`, which has no id for it yet: `add_property` adds it afterwards.

A database whose schema or title an AI changed last shows "Edited by AI (<key or app name>)", until a person changes its title or schema. A schema change is adding, renaming or deleting a property (a relation changes both its databases) and renaming or deleting an option; `rename_option` marks the database as well as the rows it changes. Moving columns, saved views and an option that appears because a cell was given a new value leave the marker alone.

Not included, because each deletes data permanently, which AI-6 rules out: deleting a property, deleting a select option. Also not included: changing a property's type (DB-2), column order and saved views.

- mcp: an API key with write access lists `create_database`, `add_property`, `rename_property` and `rename_option`; a read-only key and a session don't, and calling them fails with an error.
- mcp: `create_database` under a page with text, number, select and relation properties creates the database, and `read_page` / `query_database` show those properties; `create_row` can then fill them.
- mcp: `create_database` whose third property clashes with the first (ignoring case) returns one error and creates neither the database nor any property; calling it again with the clash fixed creates exactly one database.
- mcp: `add_property` with a relation creates the counterpart in the target database (DB-3), with a number added to its name on a clash.
- mcp: `rename_option` from "Lead" to "Prospect" changes every row that had "Lead"; renaming "Lead" to "won" when "Won" exists merges them: the option "Lead" disappears and its rows show "Won"; an option or property that doesn't exist and a property that isn't a select each return their one-sentence error and change nothing.
- mcp: a duplicate name (ignoring case), a 51st property, a relation without a target and an unknown property for `rename_property` each return their one-sentence error, and nothing is created.
- unit: a schema change by an AI records the credential's user, sends the same change events as the app (and reloads the tree when the database's marker changed), and sets the AI marker on the database; a person's rename of a property clears it.
- e2e: with a database open in the browser, `add_property` shows the new column and "Edited by AI (<key name>)" within 1 s.

**AI-8 · Targeted AI edits** (M5). Two modes of `edit_page` change only the part of the body they name. The rest of the Yjs document stays untouched, so text that people type elsewhere in the page at the same time survives and merges as with `append`. The part is found, checked and changed in one step on the live document, so text typed a moment ago counts too, and an edit that fails changes nothing.

| Mode | Extra input | What it does |
| --- | --- | --- |
| `replace_text` | `find`: text as it appears in `read_page`'s Markdown (1–2,000 characters) | Replaces the one place where `find` occurs with `markdown`. `find` must occur exactly once in the body (overlapping places count each); matching is exact, including case. An empty `markdown` deletes the text. |
| `replace_section` | `heading`: the text of a heading in the body (1–2,000 characters) | Replaces everything under that heading, subsections included, up to the next heading of the same or a higher level, with `markdown`; the heading itself stays. The heading must exist exactly once. An empty `markdown` empties the section. |

`replace_text` works as if the Markdown were edited as text: `find` may include formatting (`**bold**`), list markers and blank lines, and span blocks; in the middle of a line `# ` stays text, and several blocks split the paragraph; inside a code block `markdown` is taken literally. The front matter and the "Sub-pages:" and "Linked from:" lists are not body and never match. Outside the match the body's Markdown stays identical (a blank line may appear as `&nbsp;` or the other way round). An edit that cannot keep to that is refused, for example a `find` that starts inside bold text and ends outside it, or one that spans blocks holding text that Markdown reads as something else. Inside one paragraph, list item or heading only the replaced characters change, so typing in the same paragraph is kept as well. Where an edit joins blocks or turns one into another element, keystrokes still on their way to the server in that very block can be lost, as when a person joins them.

`replace_section` compares `heading` with real headings at the top level of the body, never with lines in a code block: exactly, including case, but without spaces around it, and either as plain text or with the formatting `read_page` shows ("Open questions" and "**Open** questions" both match), without the `#` signs.

Errors follow AI-3, for example "The text you gave to find occurs 3 times; include more of the surrounding text so it occurs once." or "No heading 'Next steps' in this page. Headings: Summary, Decisions, Open questions." (at most 30 headings, then "and <n> more"). `find` and `heading` are errors with any other mode. Half a character (part of an emoji) in `find` or in the `markdown` of any tool is an error too. The AI marker (AI-6) is set as for any other AI body edit, but not when nothing changed.

- mcp: `replace_text` changes exactly the matched text and leaves the rest of the body identical in `read_page`; a `find` that occurs 0 times or more than once returns its one-sentence error and changes nothing.
- mcp: `replace_section` replaces the content between the heading and the next heading of the same or higher level, keeps the heading and the following sections, and handles the last section of the page; an unknown or duplicated heading returns its error.
- mcp: an edit that would change text around the match is refused and changes nothing.
- unit: what people type while an edit is under way, in other paragraphs and in the same one, is kept.
- e2e: while a person types in the first paragraph of a page, `replace_text` on its last paragraph shows within 1 s, and the person's typing is kept.
- unit: `replace_text` and `replace_section` set the AI marker like other AI edits; a later edit by a person clears it.

**AI-10 · Many rows at once** (M5). Credentials with write access (AI-6) also see `create_rows`, so that moving existing data into mincio takes one call instead of hundreds.

| Tool | Input | Output |
| --- | --- | --- |
| `create_rows` | `database_id`; `rows`: a list of 1–100 items, each `{title, cells (optional), markdown (optional)}` as in `create_row` | `Created N rows in [Database](/p/<id>):` followed by one `- [Title](/p/<id>)` line per row, in input order |

Each item follows the rules of `create_row` (cell values, property names ignoring case, Markdown as in PG-3). The call is all-or-nothing, like AI-7: every item is checked first, its Markdown included, and if any is invalid, nothing is created and the error names the first such item, for example "Row 37 ('Stiftung X'): unknown property 'Frist'. Properties: Name, Status, Deadline." (the title shortened to 60 characters). The rows and cells are then created in one transaction, and the bodies are written afterwards. If a body cannot be written then, its row stays: the answer says which rows have no body (and marks their lines "(no body)"), and that they must not be created again. Rows appear in the table in input order, and open tables reload once for the whole call (CO-3), not once per row; a database linked through a relation reloads once too (DB-3). A new select option used by several rows is created once, with the first spelling. Relation cells can point only to rows that existed before the call; links between rows of the same call need a second step with `update_row`, using the ids from the output. The output always lists every row, however long: the 8,000 characters of NF-5 are for reading. As for every tool, a request may be at most 4 MB; the server refuses a larger one, so long bodies go into several calls.

- mcp: an API key with write access lists `create_rows`; a read-only key and a session don't, and calling it fails with an error.
- mcp: `create_rows` with 100 rows with text, number, select (a new option) and relation cells and Markdown bodies creates them all in input order, and the output lists each with its id.
- mcp: a call whose 37th row has an unknown property returns one error naming row 37 and creates no row; a list of 0 or 101 rows is refused.
- unit: one `create_rows` call sends one change event for the database, records the credential's user on every row and sets the AI marker on each.

**AI-11 · Hidden from AI** (M5). As a data protection measure, people can mark content that connected AI apps must not read, such as personnel notes, a database of clients' personal data, or a single column with phone numbers.

What can be hidden: a page, a database, a row, or a database column (property). Hiding a page hides everything under it: sub-pages, sub-databases and their rows. Hiding a database hides all its rows. The title column is not a property and cannot be hidden by itself. Inheritance follows the current place: a page moved under a hidden page becomes hidden, and one moved out becomes visible again unless it is marked itself. When a hidden page is deleted permanently, a sub-page that was trashed before it and stays in the trash (PG-6) is marked itself, so it is still hidden when it is restored.

Any signed-in user can set it (AC-3). There is one setting per item, valid for every API key and OAuth app, and no AI credential can change it. It is changed through the mutation queue (CO-4) and reaches open browsers through change events. It does not count as a change of the content: "Edited by AI" (AI-6) and the time of the last change stay.

In the app, every page, database and row has a switch under its title, so it is visible at a glance whether AI can read what is on screen:

- Off: a muted "Hide from AI" switch.
- On: the switch is on and says "Hidden from AI".
- Inherited: the switch is on and locked, with "because <parent> is hidden" and a link to the page or database above that is marked itself, where it can be turned off. If several above are marked, it is the topmost one, since the others are locked too.

Turning hiding on takes effect at once; turning it off asks for confirmation. The switch is not in the sidebar or the row ··· menus. For a column, "Hide from AI" (and its reverse "Show to AI", with the same confirmation) is in the column's menu, and a hidden column is marked "Hidden from AI" on its header and on its property on row pages. People see and edit hidden content as before; only AI access changes.

For every AI credential, and any request to `/mcp`, hidden content behaves as if it did not exist, from the next request on:

- `search` returns no hidden pages, databases or rows and no snippets from them; a hidden `database_id` answers like an unknown one. The order of the hits does not tell which words hidden content holds: in a search for several words each word weighs the same, however many pages hold it.
- `read_page` of a hidden id returns the same error as an unknown id. Sub-page lists, the top-level list and "Linked from" (PG-7) leave hidden pages out.
- A hidden column appears in no schema, front matter or table. Filtering or sorting by it returns the "unknown property" error, and no error message lists its name.
- A hidden row appears in no `query_database` result and in no row count. Limits and paging count only what is visible.
- `GET /api/pages/<id>.md` with an API key (AI-5) applies the same rules. With a browser session it is unchanged.

Writing (AI-6, AI-7, AI-8, AI-10):

- Write tools treat hidden pages, databases, rows and columns as unknown: no edits, renames, moves, trashing, new sub-pages or new rows there. This also holds for a page that is hidden while an edit is on its way.
- `trash_page` is refused when the set it would trash contains anything hidden (a sub-page, sub-database, row or column): "This page holds content you may not change; ask a person to delete it." Trashing a single row of a visible database is allowed, even if the database has hidden columns. `move_page` is refused in the same way when a hidden sub-page, sub-database or row would move along ("…; ask a person to move it."). A hidden column does not stop a move, since it stays hidden wherever its database is.
- A new or renamed property that clashes with a hidden column's name is refused with "The name “phone” is not available; choose another name.", and a relation whose counterpart would clash with one in the target database with "The counterpart column cannot be named “Companies”, which is not available in the target database; rename this database, or ask a person to add the relation." When a database is at the limit of 50 properties only because of hidden columns, the error says "This database cannot take another property", without the number.
- `rename_option` also changes the cells of hidden rows, since the option is one for the whole column, but counts only the visible ones.

Relations (DB-3): the two columns of a relation are hidden separately. Hiding one leaves its counterpart readable, and an AI change to the counterpart still changes the shared links. A link to a hidden row stays in place whatever an AI writes to the cell, and an AI cannot add one: the row's id is answered like an unknown one. If a relation's target database is hidden, the schema leaves out `target`, an AI cannot change the column's cells ("An AI cannot change the cells of Cases; leave it out, or ask a person."), and `relation_contains` is not available on it.

Limits, decided on purpose. Mentions of hidden content inside visible content are not masked; the settings say so for the first three:

- An @-link in a visible page keeps its text (the hidden page's title) and its URL.
- A visible relation column still shows the titles of linked rows that are hidden, on their own or with their database. Hide that column too if the titles are sensitive.
- Text a person copied from a hidden page into a visible one is readable.
- A visible select column shows all its options, also one that only hidden rows use.
- The order of search hits still depends a little on the average length of all pages, hidden and trashed ones included. That says how much text there is, not what it says.

Also not covered: an AI that acts through a person's browser session (for example a browser extension driving the app), content an AI read before it was hidden, and anyone with access to the server or the database file. After a rollback to a version without AI-11 (REL-1), AI can read hidden content again until the update is back; the marks are kept.

Not included: settings per key or app, permissions between people (AC-3), and masking titles in links or relation cells.

- mcp: with a page hidden, `search`, `read_page` (of it, a sub-page, its parent and the top level) and `query_database` (of a sub-database) show nothing of it or its sub-pages; its id returns the same error as an unknown id.
- mcp: a hidden column is in no output of `read_page` or `query_database`; filtering and sorting by it return "unknown property" without listing it, and `update_row` cannot set it.
- mcp: every write tool refuses a hidden target and changes nothing; `trash_page` and `move_page` on a visible page with a hidden sub-page are refused without naming it.
- mcp: hiding one side of a relation removes only that column; the counterpart still shows the links.
- mcp: a hidden row is in no output of `search` or `query_database` and in no row count, its id returns the same error as an unknown id, and `update_row` on a linking row keeps the link to it.
- unit: `GET /api/pages/<id>.md` returns the same as for an unknown id for a hidden page with an API key, and the full page with a session.
- unit: moving a page under a hidden page hides it from AI, and moving it out makes it visible again; no AI credential can change the setting.
- mcp: every tool gives the same answers as in a workspace in which the hidden content was never made, also in the order of search hits.
- unit: people find, see and change hidden content in the app as before.
- unit: a page trashed on its own stays hidden after the hidden page above it is deleted permanently and it is restored.
- e2e: the switch under the title of a page, database and row turns hiding on, shows the locked state with a link to the parent on a sub-page, and reaches browser B within 1 s; turning it off asks for confirmation.
- e2e: "Hide from AI" in the column menu marks the column header and the property on the row page.
