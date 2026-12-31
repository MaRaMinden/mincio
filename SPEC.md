# mincio – v1 spec and architecture

This file is the only source of truth. Change it through pull requests.

## Summary

mincio is a small, self-hosted workspace for a team of up to 10. It has Markdown pages that several people can edit at once, and simple databases that can link to each other (a CRM is the first use case). Any AI app that supports MCP, an open standard, can search and read both, whatever model it runs on; AI writes into the workspace only through a key or app its user explicitly allowed to write (AI-6), and its changes stay marked. It runs as one container with one SQLite file on a small server, AI writes and maintains it, and it is published on GitHub under AGPL-3.0.

**Why build instead of adopt:** Outline and Docmost have no databases, so CRM-style use is impossible. AFFiNE and AppFlowy have databases but are too heavy, and AppFlowy was buggy and slow in testing.

**Rules for every decision**

- **Occam's razor.** A feature, dependency or service goes in only if v1 cannot do its job without it. Function comes before looks.
- **Mainstream tech.** Pick what fits the functional and non-functional requirements best and what AI models know best, not what is newest.
- **One process, one file.** One server process and one SQLite file that holds everything, images included. The database runs in WAL mode, so copying the file while the app runs can miss recent writes; backups use SQLite's online backup (DS-1).
- **Fast.** Few dependencies, filtering on the server and a small first load (targets below).
- **Portable data.** Every page is readable as Markdown through MCP and over HTTP (AI-3, AI-5), and all data sits in one SQLite file that standard tools can read.

## Scope of v1

v1 is done when the team runs its CRM and its working docs in mincio without falling back to another tool. Everything in the right-hand column waits until real use shows it is needed.

| Area | In v1 | Out of v1 |
| --- | --- | --- |
| Pages | Page tree, collaborative Markdown editor, @-links to other pages, images, trash | Slash menu, Markdown file download, backlinks, tables inside pages, comments, page history, templates, public pages |
| Databases | Table view; text, number, select, relation and date properties; filter, sort and saved views; each row opens as a page; columns can be reordered | More property types (text fields cover URLs, emails and phones), board and calendar views, formulas, rollups, CSV import and export |
| Collaboration | Real-time co-editing of pages with named cursors; open tables reload when someone else changes the database | Working through spotty connections (only if real use shows the need; prepared by CO-4), full offline mode, showing who is editing a cell, chat |
| Accounts | Email and password (accounts created with a server command), optional Authentik sign-in (OIDC); every member can read and edit everything | Sign-up page, password reset by email, magic links, roles, guests, page permissions, multiple workspaces |
| Search | One search box (Ctrl/Cmd+K) over titles and page text | Search inside database cells, favourites, recent pages |
| Ops | One Docker image, health endpoint, in-app backups and a snapshot before each migration (DS-1) | Point-in-time restore, metrics, scaling beyond one server |
| AI access | Built-in MCP server (search and read pages and database rows), OAuth sign-in for AI apps, personal API keys, pages as Markdown over HTTP; writing for keys and apps the user allows (AI-6, AI-7, AI-8, AI-10) | AI writing without the user's permission per key or app, AI deleting permanently, built-in AI chat, semantic (embedding) search |

## Functional requirements

Every requirement has an ID, the milestone it belongs to and checks. Each check says how it is verified: **unit** (Node test against server code), **e2e** (Playwright in a real browser), **mcp** (a real MCP client against a running server) or **manual** (a person, on a local instance or on the team's instance; see “Local first” under Milestones). Every automated test names the ID it covers, for example `DB-3: deleting a row hides its links`.

### Pages

**PG-1 · Page tree** (M1). The sidebar shows all pages as a tree, sorted alphabetically and case-insensitively. Database rows are not in the tree. Users create, rename and delete pages, and move a page or database under another page or to the top level with a "Move to…" picker. These actions sit in a ··· menu on each page's row in the sidebar (shown on hover, always on phones and touch screens): New sub-page, New sub-database, Move to… and Delete; pages and rows have no ··· menu of their own. Below the tree, the sidebar has "+ New page", "+ New database", Trash, Settings and "Sign out". An empty title shows as "Untitled". Tree changes reach other open browsers through change events.

- e2e: creating "beta", "Alpha" and "gamma" at the top level shows Alpha, beta, gamma.
- e2e: the "Move to…" picker never offers the page itself or its sub-pages.
- e2e: a move made in browser A appears in browser B within 1 s, without reloading.
- e2e: hovering a sidebar row shows its ··· menu with its four actions, and the page bar has none.

**PG-2 · Editor elements** (M1). The editor supports headings (levels 1–3), paragraphs, bold, italic, clickable links, bullet, numbered and task lists (the checkbox centred on the first line of text), code blocks, dividers and images. Backspace in an empty list item turns it into a paragraph, on phone keyboards too. Enter in the title of a page or row moves the cursor to the start of its body (on a database, which has no body, it only leaves the title); if the editor is still loading, the cursor arrives once it has, unless the user has clicked or focused something else meanwhile. An empty body shows the muted placeholder "Write, or type @ to link a page", which is never part of the document. A click anywhere below the text puts the cursor at the end of the body. Any other pasted element becomes plain text. Elements are only ever added: an element, mark or attribute is never removed or renamed without a server-side migration of the stored documents, because the editor deletes what its schema does not know.

- e2e: each element can be created and is unchanged after a reload.
- e2e: a task's checkbox is vertically centred on its first line of text.
- e2e: Enter in the title moves the cursor to the start of the body, on pages and row pages, also when pressed before the editor has loaded; on a database it only leaves the title.
- e2e: an empty body shows the placeholder, which is in neither the page's Markdown nor another browser's text.
- e2e: a click below the text puts the cursor at the end of the body.
- e2e: a backspace that a phone keyboard sends only as an input event (Android keyboards do, in Firefox and Chrome) turns an empty bullet, numbered or task item into a paragraph, as the Backspace key does, and leaves the item above unchanged.
- unit: pasting HTML that contains a `<script>` tag and a table yields only plain text and allowed elements.
- unit: a stored document with every element, mark and attribute loads into the schema with nothing lost, and the test fails when an element is added without being added to that document.

**PG-3 · Markdown input** (M1). Markdown shortcuts work while typing: ` #  `, ` ##  `, ` ###  `, ` -  `, ` 1.  `, ` []  `, three backticks, `---`, `**bold**` and `*italic*`. The typed characters convert into formatting at once and disappear, as in Notion; the editor never shows Markdown syntax. Pasted Markdown turns into the elements of PG-2. In a text with thousands of `*`, `_` or `~` that are never closed, further ones stay plain text, so that converting it does not hold up the server or the browser.

- e2e: each shortcut produces its element.
- unit: a Markdown file using every supported element converts to the editor format and back to identical Markdown.
- unit: 20,000 characters with unclosed `**`, `_` or `~~`, or mixtures of them, convert in under 0.5 s and lose no text; 10,000 short paragraphs convert in under 1 s.

**PG-4 · @-links** (M1). Typing `@` opens a list of up to 10 pages and rows whose titles match the characters typed after it, except the page being edited. Picking one inserts an ordinary link: its text is the target's title at that moment, and its URL is `/p/<id>`. There is no special link type, so the text stays as it was if the target is renamed later, while the URL keeps working because it uses the ID. Pasting a mincio page URL also inserts such a link, with the target's title as its text. A link to a page in the trash opens a notice with a Restore button; a link to a permanently deleted page opens a "Page not found" notice. A click on a link to a page opens it in the same tab; links to other sites open in a new tab.

- e2e: picking a page inserts a link whose text is the title and whose URL is `/p/<id>`; `read_page` shows it as `[Title](/p/<id>)`.
- e2e: after the target is renamed, the existing link still opens it.
- e2e: a link to a trashed page opens the notice, and Restore brings the page back.
- e2e: the @ list never offers the page being edited; clicking a page link opens it in the same tab and no new tab, while an external link opens a new tab.

**PG-5 · Images** (M1). PNG and JPEG images up to 5 MB can be pasted or dropped into a page and are stored in the database. Other file types, including SVG because it can carry scripts, and larger images are rejected with a message that names the limit.

- e2e: a 4 MB PNG appears and is still there after a reload; a 6 MB PNG and an SVG are rejected with the message.

**PG-6 · Trash** (M1). Deleting a page moves it to the trash together with all its sub-pages, and for a database all its rows. The trash lists deleted pages with title and date. Restoring brings back the whole set at its old place, or at the top level if the old parent was deleted permanently; while the old parent is in the trash, it has to be restored first. Pages and rows in the trash cannot be moved or changed (title, cells, links, body) until they are restored, also not from a tab that still has them open, so a restore brings them back exactly as they were deleted. After a page, database or row is moved to the trash, a status line "'Title' moved to trash · Undo" says so, one at a time (the latest); Undo restores it. The line stays 10 s after the pointer and the focus have left it. It does not show for a delete the app refuses (offline), goes away if the server refuses the delete, and a refused Undo says why. Deleting permanently asks for confirmation and removes the set and its images; an image that a page outside the set still shows stays. Deleting a database permanently also removes its rows that were trashed before it. Nothing leaves the trash automatically.

- e2e: deleting a page with two sub-pages removes all three from the tree and from search; restoring brings all three back.
- unit: permanent deletion leaves no records of the set in `pages`, `cell_values`, `relations` or `files`.
- unit: deleting a database permanently also removes its rows that were trashed before it.
- unit: a page or row in the trash cannot be renamed, and its cells and links cannot be changed.
- unit: the body of a page in the trash cannot be changed from a tab that still has it open; after a restore it can.
- e2e: an open row page says so when someone else trashes the row, and comes back when it is restored.
- e2e: deleting a page in the sidebar or a row in the table shows the line, and Undo brings it back.
- e2e: the line stays while hovered or focused and otherwise goes away; a refused delete leaves no line, and a refused Undo shows an error.

### Databases

**DB-1 · Databases and rows** (M2). A database is a page that holds rows and shows them as a table. Each row is also a page: opening it shows its properties at the top, with "+ Add property", and a normal page body below.

- e2e: create a database, add a row, open it and write in its body; after a reload the body is there and the row's title matches the table.

**DB-2 · Property types** (M2). Every database has a title property plus up to 50 other properties. Property names have up to 100 characters and are unique within a database, ignoring case. Each column's menu has Rename, "Edit options" (select only), "Delete property", Move left and Move right (DB-5). The type is chosen when a property is created and cannot be changed later. Deleting a property asks for confirmation and deletes its values.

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

### Collaboration

**CO-1 · Co-editing** (M1). Several people can edit the same page at once. Edits merge automatically, and everyone sees the others' cursors labelled with their names.

- e2e: two browsers type into the same paragraph at the same time; within 1 s both browsers show both texts.

**CO-2 · Short disconnects** (M1). If the connection drops, the text of pages and rows stays editable and syncs once the connection is back. Titles, the page tree and database edits need a connection: while offline they fail with a message and are not queued (CO-4). A banner says which applies: "Offline – page text will sync; other changes need a connection" on pages and rows, "Offline – changes need a connection" on databases.

- e2e: with the network cut for 10 s, text typed in browser A reaches browser B after the network returns.
- e2e: renaming a page or editing a cell while offline shows an error and keeps the old value; a database page's banner promises no syncing.
- e2e: a row page shows the offline banner.

**CO-3 · Live database updates** (M2). When anyone changes a database's rows, cells or properties, every open table and row page of that database reloads within 1 s. If two people save the same cell, the later save wins, without a warning.

- e2e: a cell edited in browser A shows its new value in browser B within 1 s.

**CO-4 · Offline-ready design** (M1 for pages, M2 for databases). v1 does not work offline beyond CO-2, but it is built so that working through a spotty connection can be added later without a rewrite, if real use shows the need:

Three rules apply. First, the browser generates the IDs (UUIDv7) for new pages, rows, properties, options and views, so nothing needs the server to exist. Second, every database change in the browser goes through one mutation queue, also when online; the queue sends mutations in order and shows an error if one fails. Third, every mutation is idempotent: creates carry their client-generated ID, updates set absolute values, and moves set absolute positions, so sending the same mutation twice changes nothing. The IDs of pages deleted permanently stay known, so a create sent again cannot bring them back, and a restore or move never changes a page's place as a side effect. The one exception to the queue is the upload of an image (PG-5): its bytes are too large for a JSON mutation, so they go to `PUT /api/files/<id>` with a client-made ID, and a second upload of the same ID changes nothing.

- unit: the server accepts a client-generated ID, and a second create with the same ID changes nothing.
- unit: replaying any recorded sequence of mutations twice gives the same state as replaying it once.
- unit: the client code makes no database change outside the mutation queue (an import check in CI).

**Not now: spotty-connection support.** It is built only if real use shows the need. With CO-4 in place, it would add three things: page text stored in the browser with `y-indexeddb`, so edits survive reloads and longer gaps; a service worker that opens the app and recently viewed pages without a connection; and a mutation queue that waits and replays when the connection returns, dropping mutations whose row or property was deleted meanwhile, with a notice. Full offline work, including filtering and search on data never opened before, is not planned.

### Accounts and access

**AC-1 · Password sign-in** (M1). Users sign in with email and password. There is no sign-up page and no email sending. Server commands manage accounts:

- `user add <email>` creates an account and prints a generated password.
- `user reset-password <email>` prints a new password and ends that user's sessions.
- `user remove <email>` deletes the account, its sessions and its API keys; the user's pages stay.

Users can change their own password in settings; it must have at least 12 characters, and their other browsers and devices are signed out while this one stays signed in. "Sign out" is in the sidebar. When a session ends (it expired, or `reset-password` ended it), the next request shows the sign-in page instead of the app, and signing in returns to the same address; a change refused that way says "You were signed out. The change was not saved." Open pages end with their session too: within 10 s the server closes the live connection of a tab whose session has ended, so nothing typed there is stored any more, and it sends that tab no further change events.

- unit: each command does what it says, and a removed user's pages still exist.
- unit: after `reset-password`, `remove`, a password change on another device or expiry, the open pages of the ended session close and nothing typed there is stored; the device that changed the password stays connected.
- unit: the change-event stream of an ended session ends and sends nothing more.
- e2e: changing the password keeps this browser signed in, also when the page tree reloads at that moment.
- e2e: an open page shows the sign-in page within 15 s of its session ending, without a click.
- e2e: a user changes their password in settings; the old one stops working, and a new password under 12 characters is refused.
- e2e: when the session ends, the app shows the sign-in page and keeps the address, a refused change says it was not saved, and signing in returns to the page.
- e2e: Settings has a "Source" link to the repository that opens in a new tab (AGPL-3.0 §13).

**AC-2 · Authentik sign-in (OIDC)** (M0). Setting three environment variables (issuer URL, client ID, client secret) adds a "Sign in with Authentik" button. A first sign-in creates an account automatically; if an account with the same email exists and Authentik reports that email as verified (`email_verified: true`), the two are linked; an unverified email is never linked and the sign-in page says so. Two rules in Authentik keep this safe, and the setup docs state them: the mincio application is bound to a group, so only members of that group can sign in at all, and users cannot change their own email address (self-service email changes are off in the user settings flow), so nobody can claim a teammate's address.

- e2e, against a mock OIDC provider: a first sign-in creates an account, a sign-in with an existing email links to that account, and a sign-in whose email Authentik has not verified does not link and signs nobody in.

**AC-3 · Access** (M0). Everyone who is signed in can read and edit everything. Every HTTP, WebSocket and MCP request without a valid session, API key or OAuth token gets status 401 and no data, with these exceptions, which hold no workspace data:

- `/health` (REL-1);
- `/api/config`, which tells the sign-in page whether to show the Authentik button;
- `/api/auth/*`: sign-in and the OAuth endpoints, where Better Auth itself checks what needs a session;
- `/.well-known/*`: OAuth discovery for AI apps (AI-2);
- the files of the web app itself (HTML, scripts, styles, fonts), which any other GET outside `/api`, `/mcp` and `/files` returns.

Checks:

- unit: every route in the route list, apart from these exceptions, returns 401 without credentials.
- unit: a connection that drops while its session is checked does not stop the server.

### Search

**SE-1 · Search box** (M3). Ctrl/Cmd+K opens one search box. While typing, it lists up to 10 page and row titles that start with or contain the text, then full-text hits in titles and page text, best match first (FTS5 ranking), each with a snippet of up to 200 characters around the match. Pages in the trash never appear.

- unit: a seeded set of pages returns the expected hits in the expected order, without trashed pages.
- e2e: pressing Enter opens the selected hit.

### AI access

The tools are few and return Markdown, so they cost few tokens; their behaviour is fixed by the contract below, so any model can rely on them. mincio has no built-in AI chat.

**AI-1 · MCP endpoint** (M1). mincio serves MCP over Streamable HTTP at `/mcp`, using the official TypeScript SDK. It supports the current protocol revision (2026-07-28) and the previous one (2025-11-25). Support for 2025-11-25 is dropped once every AI app the team uses speaks 2026-07-28.

- mcp: an SDK client on each revision lists exactly the three tools below (with a read-only credential; AI-6 adds write tools).

**AI-2 · AI sign-in** (M1). AI access is read-only by default: with a key or app the user has not allowed to write (AI-6), no tool can create, change or delete anything. The AI acts as one user and sees what that user sees. Chat apps such as Claude Desktop, Cowork, claude.ai and Mistral Le Chat use OAuth: the user signs in to mincio and approves read access (and, if the app asks, write access, AI-6) on a consent page. Anyone may register an app under any name, so the consent page also shows the host the access is sent to (the host of the app's `client_id` URL for apps identified by a metadata document, otherwise the host of its redirect address), warns to allow only a connection the user just started from their AI app, and marks self-registered apps as unverified. Claude Code, apps running local models and scripts use a personal API key sent as `Authorization: Bearer <key>`. Users create keys in their settings with a name; a key is shown once and can be revoked. Revoking a key or an app's authorization takes effect on the next request. Settings has "Connect an AI app" at the top of the AI part: the MCP URL (`<origin>/mcp`) with a Copy button, the line for chat apps "Add a custom connector with this URL, then click Allow", and the command `claude mcp add --transport http mincio <url> --header "Authorization: Bearer <key>"`, which holds a new key in place of `<key>` while that key is shown. "Copied" shows only if copying worked, also over plain http. Without connected apps it says "No apps connected yet".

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
| `read_page` | `id` (optional); `offset` in characters (default 0); `max_chars` (default 8,000, at least 100, at most 32,000) | YAML front matter with `id`, `title`, `kind`, `parent`, `updated`; for a row its properties; for a database its properties with types and options, and its row count. Then the body as Markdown, then the sub-pages as links. If the body is cut off, a last line names the `offset` to continue from. Without `id`: the top-level pages as links |
| `query_database` | `database_id`; `filters`: list of `{property, op, value}` with `op` one of `contains`, `equals`, `lt`, `gt`, `before`, `after` (dates, DB-8), `any_of`, `relation_contains`, `is_empty`, `is_not_empty`; `sort`: `{property, direction}`; `limit` (at most 200; without it up to 50 rows, fewer if the answer would pass 8,000 characters, NF-5, but always at least one); at most 20 filters, and `any_of` takes up to 100 values; `offset` | A Markdown table with `id`, the title and the properties in column order; relation cells list linked titles separated by "; ". A last line such as "Rows 1–50 of 312." |

Property values in front matter: text as a string; number as a number or empty; select as the option name; date as `YYYY-MM-DD` (empty as ""); relation as a list of `[Title](/p/<id>)` links. Markdown output uses only the elements of PG-2. Links to pages appear as `/p/<id>` and images as `/files/<id>`. Errors are MCP tool errors with one sentence that says what was wrong and how to fix it, for example "Unknown property 'Stauts'. Properties: Name, Status, Revenue." Errors never contain stack traces.

Details of the output: a hit without a parent leaves out "in <parent title>", and a hit with an empty body leaves out the snippet. Every word of the query must match, also as the start of a longer word. In front matter, `parent` is a `[Title](/p/<id>)` link or `null`. Sub-pages follow the body as a "Sub-pages:" list of links. `max_chars` counts the whole answer, the last line included; that line reads "(Cut off here; call read_page with offset <n> to read on.)". In `query_database`, a table cell longer than 200 characters is cut off with "…" (`read_page` of the row shows it whole); `|` is escaped and line breaks become spaces; property names match ignoring case, and "Name" means the title (for sorting only).

- mcp: each tool's output for a seeded workspace matches a stored reference file.
- mcp: every error case named above returns its message.
- mcp: no output exceeds its size limit.

**AI-5 · Markdown over HTTP** (M1). `GET /api/pages/<id>.md` with a session or an API key returns the same Markdown as `read_page`, without a length limit, for scripts that don't use MCP.

- unit: the response is identical to the complete `read_page` output for the same page.

**AI-6 · AI writes** (M5). An AI credential can also change the workspace, but only if its user allowed it for that credential. An API key can only read unless "Allow writing" was ticked when it was created. An OAuth app that asks for the `write` scope gets it only if the user ticks "Also allow changes" on the consent page. Neither can be changed later: create a new key, or connect the app again. Credentials with write access see the seven tools below, the four of AI-7 and the one of AI-10 as well as the three of AI-3. Read-only ones, and a browser session at `/mcp`, see only the three of AI-3, and a call to a write tool fails. Writes act as the credential's user (`created_by`) and run through the same code as changes made in the app (`applyMutation` with its change events). Page bodies change through Hocuspocus, so open editors show an AI edit within 1 s and merge it with what people type. A page, database or row whose title, body or cells an AI changed last shows "Edited by AI (<key or app name>)" under its title, until a person changes its title, body or cells. Cells count wherever they change: a link changes the relation cells of both rows (DB-3), and renaming or deleting an option or deleting a property changes every cell that held a value. AI can move pages to the trash but never delete them permanently: restoring from the trash is the undo. There is no page history.

| Tool | Input | Output |
| --- | --- | --- |
| `create_page` | `title` (up to 500 characters); `parent_id` (optional: a page; without it, the top level); `markdown` (optional body, up to 100,000 characters) | `Created [Title](/p/<id>).` |
| `create_row` | `database_id`; `title`; `cells` (optional: property name → value); `markdown` (optional body) | `Created [Title](/p/<id>) in [Database](/p/<id>).` |
| `edit_page` | `id` (a page or row); `markdown` (1 to 100,000 characters, so `replace` never empties a body; may be empty with the two modes of AI-8); `mode`: `append` (default), `replace`, `replace_text` or `replace_section` (AI-8); `find` with `replace_text` and `heading` with `replace_section` | `Updated [Title](/p/<id>).` |
| `update_row` | `id` (a row); `cells`: property name → value; properties left out stay as they are | `Updated [Title](/p/<id>).` |
| `rename_page` | `id` (a page, database or row); `title` | `Renamed to [Title](/p/<id>).` |
| `move_page` | `id` (a page or database); `parent_id` (a page, or `null` for the top level) | `Moved [Title](/p/<id>) under [Parent](/p/<id>).` or `… to the top level.` |
| `trash_page` | `id` | `Moved [Title](/p/<id>) to the trash; it can be restored there.` |

Cell values: text as a string; number as a number or a numeric string; select as an option name, and a new name creates the option (as typing in a cell does, DB-2); date as `YYYY-MM-DD` (DB-8); relation as a list of row ids of the target database, which become the cell's links; `null` or `""` empties a cell; the key "Name" sets the row's title. Property names match ignoring case. Markdown becomes PG-2 elements, as pasted Markdown does (PG-3): anything else turns into plain text, images stay only as `/files/<id>` links, and AI cannot upload images. The rules of the app hold: a page moves only under a page and never under itself or its sub-pages, rows stay in their database, and pages in the trash cannot be changed. Errors follow AI-3: one sentence that says what was wrong and how to fix it.

- mcp: an API key with write access and an OAuth token with the `write` scope list the three tools of AI-3, the seven above, the four of AI-7 and the one of AI-10; a read-only key, a token without `write` and a session list only the three, and calling a write tool with them fails with an error.
- mcp: `create_page` with a parent and Markdown that uses every PG-2 element creates the page, and `read_page` returns that Markdown as its body; `edit_page` with `append` adds to the end, and with `replace` swaps the body.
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

`replace_text` works as if the Markdown were edited as text: `find` may include formatting (`**bold**`), list markers and blank lines, and span blocks; in the middle of a line `# ` stays text, and several blocks split the paragraph; inside a code block `markdown` is taken literally. The front matter and the "Sub-pages:" list are not body and never match. Outside the match the body's Markdown stays identical (a blank line may appear as `&nbsp;` or the other way round). An edit that cannot keep to that is refused, for example a `find` that starts inside bold text and ends outside it, or one that spans blocks holding text that Markdown reads as something else. Inside one paragraph, list item or heading only the replaced characters change, so typing in the same paragraph is kept as well. Where an edit joins blocks or turns one into another element, keystrokes still on their way to the server in that very block can be lost, as when a person joins them.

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

## Non-functional requirements

The targets assume a server with 2 vCPUs and 4 GB of RAM and up to 10 people working at the same time: mincio is built for small, fast-moving teams.

| ID | What | Target | Checked by |
| --- | --- | --- | --- |
| NF-1 | First load of the app (JavaScript, gzipped) | ≤ 200 KB; the editor loads separately when a page opens | unit: CI script on the build output |
| NF-2 | Filtering or sorting a database of 10,000 rows | ≤ 150 ms on the server | unit: seeded database |
| NF-3 | Opening a page | ≤ 300 ms | manual: on the team's instance |
| NF-4 | An edit appearing for others on the same page | ≤ 1 s | e2e: CO-1 |
| NF-5 | An AI tool call (search or read) | ≤ 300 ms; at most 8,000 characters (about 2,000 tokens) per result unless more is requested | mcp: seeded workspace |

**Security**

**SEC-1 · Passwords and sessions** (M0). Passwords are stored hashed, and Better Auth's default rate limiting stays on; v1 adds no account lockout of its own. Sessions use HTTP-only, SameSite cookies. Rate limiting takes the client address from `X-Forwarded-For`. Proxies that append to that header are listed in `TRUSTED_PROXIES` (comma-separated addresses or CIDR ranges); unset, only a header with a single address counts. The example `docker-compose.yml` publishes the port on `127.0.0.1` only.

- unit: the users table holds no plain-text password; the session cookie has the HttpOnly and SameSite flags.
- unit: with `TRUSTED_PROXIES`, a spoofed `X-Forwarded-For` entry does not change the address used for rate limiting.

**SEC-2 · Allowed content** (M1). Pages only ever contain the elements of PG-2, so pasted HTML cannot carry scripts. The server sends a strict Content Security Policy that forbids inline scripts.

- unit: every HTML response carries the policy header.

**SEC-3 · AI credentials** (M1). API keys are stored hashed. OAuth access tokens expire after a short time and are refreshed. Both can be revoked in the user's settings (AI-2). Page content returned to an AI is data. The tools only read, and only what the key's owner can see in the app, unless the user allowed that key or app to write (AI-6); even then an AI can only reach the workspace through the MCP tools, never through the app's own API, and cannot delete permanently.

- unit: the API key table holds no plain-text key.

**Data safety in v1**

**DS-1 · Backups** (M3). The data lives in one SQLite file in WAL mode, so backups use SQLite's online backup, which is consistent while the app runs. Each backup is one self-contained file.

- `cli backup <file>` writes a backup on demand.
- Every night at 03:00 server time the server writes `nightly-<time>.db` into `BACKUP_DIR` (default: `backups/` inside the data folder) and keeps the newest `BACKUP_KEEP` (default 7, at least 1).
- At startup, when migrations are pending on a database that already has data, the server first writes `pre-migration-<time>-to-<last migration>.db` into `BACKUP_DIR`. If that fails, the app does not migrate. Rolling a release back means the previous image tag plus this snapshot.
- Restoring: stop the app, replace `mincio.db` with a backup (delete `mincio.db-wal` and `mincio.db-shm`), start the app. The steps are in the README and docs/deploy.md.
- The host copies `BACKUP_DIR` off the machine every night (its own backup system, or for example restic to a second provider; docs/deploy.md). This is documentation only, with no app code.

- unit: a backup opens and holds the data, including writes still in the WAL.
- unit: `cli backup <file>` writes a backup.
- unit: nightly backups keep only the newest N.
- unit: a snapshot is taken before pending migrations, named with the time and the target migration.
- unit: no snapshot is taken when no migrations are pending, nor for a new database.
- manual: a restore drill works: take a backup while the app runs, stop, swap the file, start, and the data is there.
- manual (at the end of M3): on the team's instance, the host copies `BACKUP_DIR` off the machine every night.

**DS-2 · Migrations** (M0). Database migrations run at startup, in order, and the app refuses to start if one fails. A file with the line `-- foreign_keys: off` runs with foreign keys off (rebuilding a referenced table needs this) and fails if it leaves a broken reference.

- unit: a broken migration file stops startup with an error naming the file.
- unit: a marked migration rebuilds a referenced table and keeps its data and references; one that leaves a broken reference is rolled back completely; foreign keys are on again afterwards either way.
- unit: a database whose `schema_migrations` holds a migration this build does not have (it was migrated by a newer version) stops startup with an error that names it and says how to roll back; `MINCIO_ALLOW_UNKNOWN_MIGRATIONS=1` starts anyway. This check runs before the pre-migration snapshot (DS-1).
- unit: a new database, and one whose migrations are all known, start normally.

**REL-1 · Releases and rollback** (M3). A release is a Git tag `vX.Y.Z` (SemVer: a major version needs manual steps or cannot run on older data, a minor one adds features, a patch fixes bugs; a suffix such as `-rc.1` marks a prerelease). Migrations are additive: a release adds tables and columns and never drops or renames what the previous release still reads, so one version back can run on the data of the new one (expand now, remove in a later major). Tag builds publish the image as `:X`, `:X.Y` and `:X.Y.Z`, and as `:latest` only when the tag has no prerelease suffix; a prerelease publishes only its own full version. The team's instance runs a pinned version (`MINCIO_VERSION`), never `:main` or `:latest`; the README pins `:1`. The version comes from the tag into the image's `package.json`, and `/health` (`{"ok":true,"version":"1.2.3","sha":"<commit>"}`, `sha` being `null` in a source checkout) and the MCP server info report it. `/health` queries the database and answers 503 with `"ok":false` when that fails; builds of `main` report `0.0.0-main.<short sha>`. Each release gets notes with `gh release create vX.Y.Z --generate-notes` (`--prerelease` for a suffix). Rolling back means the previous tag plus the newest `pre-migration` snapshot (DS-1), as written in docs/deploy.md.

- unit: `/health` and the MCP server info report the version in `package.json`.
- unit: `/health` reports the git SHA the image was built with, and answers 503 when the database query fails.
- unit: tag `v1.2.3` gives the image tags `1`, `1.2`, `1.2.3` and `latest`; `v1.0.0-rc.1` gives only `1.0.0-rc.1`; a tag that is not a version is refused.
- manual (at the end of M3): a rollback drill on a copy of the data (locally or on a staging instance): update to a newer tag, then restore its snapshot and start the previous tag.

**Maintainability**

- TypeScript in strict mode everywhere, with types shared between client and server.
- One `CLAUDE.md` file holds the conventions, a short architecture overview and the commands for every check.
- Nothing is merged unless type checks, unit, e2e and mcp tests pass.

## User interface

The screens follow a rough design: plain, light and calm, with one blue accent. The requirements above win wherever the design and a requirement differ, and nothing is meant to be pixel-exact. The design is the screenshots in `docs/design/`.

**UI-1 · Screens** (M1–M3). Each screen is built to match its screenshot roughly.

| Screen | Shows | Requirements | Screenshot |
| --- | --- | --- | --- |
| Page | Sidebar with page tree and search button, a page with headings, lists and tasks, the @-link picker, a collaborator's named cursor | PG-1 to PG-4, CO-1 | `docs/design/page.png` |
| Database | Table with saved-view tabs, sort and filter chips, "+ New row" (also under the table), the column menu with Move left and Move right, the row count | DB-2 to DB-7 | `docs/design/database.png` |
| Row page | A row opened as a page: properties at the top, including a relation, and a normal body below | DB-1, DB-3 | `docs/design/row.png` |
| Search | The Ctrl/Cmd+K box: title hits first, then text hits with a snippet | SE-1 | `docs/design/search.png` |

Opening the app without a page (`/`) shows a welcome line with the user's name and email. At phone width (up to 640 px) the sidebar is hidden. A top bar shows the name and a **Pages** button that opens the sidebar over the whole screen; Close, Escape or opening a page hides it again.

- manual: at each milestone, every screen that milestone delivers roughly matches its screenshot on the team's instance, at desktop width and at phone width.
- e2e: at phone width the sidebar is hidden until Pages opens it, and Close hides it again; at desktop width the sidebar always shows and there is no Pages button; at tablet width (768 px) the sidebar shows beside the content, not above it.
- e2e: at phone width the sidebar rows show their ··· menu without hover.

**UI-2 · Design tokens** (M0). These values live in one CSS file of variables, and every style uses the variables. Select values show as chips in the accent tint; per-option colours are not part of v1.

| Token | Value | Used for |
| --- | --- | --- |
| Font | Inter 400, 500, 600, 700, bundled with the app (SIL Open Font License), never loaded from another site; body 15 px; page title 36 px; database title 32 px; heading 22 px | All text |
| Text | `#1f2328` | Body text |
| Muted text | `#5f636a` | Labels, breadcrumbs, secondary text |
| Border | `#e5e5e3`; light `#efefed` | Lines, table cells, inputs |
| Sidebar | Background `#f2f6fc`; border `#dfe6f1`; hover `#e9effa`; open page `#e1eaf8` | Sidebar |
| Accent | `#3b6fd4`; hover `#2c57ad` | Links, primary button, active tab, app name |
| Accent tint | `#eef3fc` | Selected search hit, menu hover, @-link highlight, select chips |
| Highlight | `#fff3a3` | The typed words in search hits |
| Filter chip | Background `#f0f5fc`; border `#c9d8ee`; text `#2b4a7a` | Filter chips |
| Table header | Background `#f3f6fb`; text `#3b4a63`; border `#dde4ef` | Table header row |
| Radius | 6 px for controls; 8 px for tables, menus and dialogs | Corners |
| Spacing | Steps of 4, 8, 12, 16, 24 and 32 px | Gaps and padding |
| Layout | Sidebar 240–260 px; page text at most 720 px wide; table columns are as wide as their widest value, at most 320 px, with longer values cut off by "…"; a wide table scrolls sideways | Page layout |
| Icons | A few inline stroke SVG icons, no icon library | Menus, search, buttons |

- e2e: a database column is as wide as its widest value and stops at 320 px.
- e2e: the last column ("+ Add property") extends to the right edge of the table; a sidebar row's ··· menu is drawn above the page content.
- unit: a CI script finds no colour value outside the tokens file.
- unit: the built app contains the Inter font file and its licence, and its styles load no font from another site.

## Tech stack

Each part below is needed for a requirement above; anything a few lines of our own code can do is not a dependency. Everything is TypeScript in one package and one server process. AI writes TypeScript best, client and server share types, and Yjs, the most mature co-editing library, is native to it.

| Part | Choice | Needed for |
| --- | --- | --- |
| Language and runtime | TypeScript (strict) on Node.js 24 LTS | Node 24 runs TypeScript directly (type stripping is stable since 24.12), so the server needs no build step |
| HTTP server | Hono | Routes for the API, sign-in, images and change events |
| Co-editing | Yjs + Hocuspocus 4, in the same process (its WebSocket attaches to the Node server through crossws) | Merging, cursors and reconnects, ready-made; MIT licence |
| Editor | Tiptap 3 with its collaboration and Markdown extensions and its suggestion utility (for the @ list) | Editing, @-links, Markdown shortcuts and paste, Markdown output for AI |
| Frontend | React 19, Vite, React Router | React has Tiptap's main bindings; Vite builds the client; the router keeps filters and sort in the URL |
| Styling | One plain CSS file | A plain look needs no styling tool |
| Database and search | SQLite via better-sqlite3, with FTS5; plain SQL and numbered `.sql` migration files | All data in one file; search built in |
| Sign-in | Better Auth: built-in email and password, plus its generic OAuth plugin for Authentik | Tested password hashing, sessions and rate limiting |
| Validation | Zod | Rejects bad API input; the client uses the same schemas |
| Tests | Node's built-in test runner, Playwright | Unit tests with no extra library; Playwright drives two browsers for the co-editing test |
| CI and running | GitHub Actions, Docker Compose | Checks every pull request; runs the app on any Docker host, behind the host's HTTPS reverse proxy (Caddy in the VPS example) |
| AI access | Official MCP TypeScript SDK; Better Auth's API Key, MCP (OAuth), JWT and CIMD plugins | The MCP endpoint, personal API keys and OAuth sign-in for AI apps, all ready-made |

**Alternatives rejected**

- **Locking blocks while someone edits instead of Yjs:** needs custom lock handling (stale locks, disconnects, handing over). Yjs + Hocuspocus is less code to own.
- **A Go backend:** Yjs servers outside JavaScript are less mature, so a Node service would be needed anyway.
- **Postgres, an ORM, Redis or object storage:** not needed at team scale. Each would add a service or a layer to maintain.
- **Further tools (a CSS framework, a data-fetching library, a virtual-scrolling library, a linter, a separate test framework):** plain CSS, a small fetch helper, loading all rows at once, TypeScript's own checks and Node's test runner cover v1.
- **Patching open tables cell by cell:** reloading the rows after a change event is simpler and fast enough at this size.
- **Magic-link sign-in:** needs an SMTP provider. Passwords set with a server command need nothing extra.

## Architecture

One container serves the app, the API and real-time sync, and keeps all data in one SQLite file.

```
Browser (React app)            AI apps (any MCP client, any model)
   | HTTPS, WebSocket, SSE        | MCP over HTTPS (OAuth or API key)
   v                              v
Reverse proxy with HTTPS (the host's; Caddy in the VPS example)
   |
   v
Node.js process (one Docker container)
   - Hono HTTP API: REST, images, sign-in (Better Auth)
   - Hocuspocus: Yjs page documents, named cursors
   - Change events: one SSE stream per browser
   - MCP server: 3 read tools, plus 12 write tools for keys and apps allowed to write
   |                                    \
   v                                     -> Authentik (optional OIDC sign-in)
SQLite database file: pages, properties, cell values, relations, views,
Yjs state, images, FTS5 index, sessions, API keys
   |
   v
nightly backups and pre-migration snapshots (BACKUP_DIR);
off-site copy by the host
```

The reverse proxy handles HTTPS. Page text syncs through Hocuspocus over a WebSocket. Page tree and database edits go through the HTTP API. Each open browser holds one server-sent event (SSE) stream, and each event names what changed (the page tree or a database), so the sidebar or open tables reload.

### How data syncs

- **Page bodies** are Yjs documents. Hocuspocus merges edits, shows cursors and saves the document to SQLite about 2 seconds after the last change. Each save also stores the page's plain text for search.
- **Database data** is plain SQL: row titles are in `pages`, values in `cell_values` and links in `relations`. Filtering and sorting run as SQL queries. Every edit is an HTTP call. After it, the server sends a "database changed" event, and open tables of that database reload their rows.

### Data model

| Table | Holds | Columns |
| --- | --- | --- |
| `pages` | Pages, databases and rows | `id`, `parent_id`, `kind` (page, database, row), `title`, `doc` (Yjs state), `plain_text`, `deleted_at`, `created_by`, `created_at`, `updated_at`, `ai_edited_by` (AI-6) |
| `properties` | A database's columns | `id`, `database_id`, `name`, `type` (text, number, select, relation, date), `position`, `options` (JSON: the select options, or for a relation the other database and the paired property) |
| `cell_values` | One value per row and property | `row_id`, `property_id`, `text_value`, `number_value`; select values and dates (`YYYY-MM-DD`) are stored as text |
| `relations` | Links between rows; each link is stored once and read from both sides | `row_id`, `property_id`, `target_row_id` |
| `views` | Saved views | `id`, `database_id`, `name`, `filters`, `sort` (JSON) |
| `files` | Images | `id`, `data` (blob), `mime`, `size`, `created_by`, `created_at` |
| `pages_fts` | Search index (FTS5), kept in step by triggers | `id`, `title`, `plain_text` |
| `pages_fts_map` | The rowid of each page in `pages_fts` | `id`, `page_id` |
| `purged_pages` | IDs of pages, databases, rows, properties and views deleted permanently, so a create sent again cannot bring them back (CO-4) | `id` |
| `schema_migrations` | Migrations already applied (DS-2) | Managed by the migration runner |
| Better Auth tables | Users, password hashes, sessions, OIDC accounts, API keys, OAuth clients and tokens | Managed by Better Auth |

Pages sort alphabetically, and rows by creation time unless a sort is set. Each column has a `position` number; "Move left" and "Move right" swap it with the neighbouring column's.

### Code layout

One package:

- `src/client`: React app
- `src/server`: Hono routes, Hocuspocus, sign-in, SQL, user commands, MCP tools
- `src/shared`: Zod schemas and types used by both
- `migrations/`: numbered `.sql` files
- `e2e/`: Playwright tests
- `deploy/`: `docker-compose.yml`, `Caddyfile` for the VPS example (docs/deploy-vps.md)

## Milestones, publishing and hosting

The core of v1 was built in four milestones, M0 to M3. Each ends with something the team could use on the real server. Work beyond that core goes into M4 · Hardening after 1.0 and M5 · Later. Despite its name, the M5 requirements in this file (DB-8, AI-6, AI-7, AI-8 and AI-10) were finished before the release and ship in 1.0.0.

| Milestone | Scope | Gate |
| --- | --- | --- |
| M0 · Foundation | Repository, CI, Docker image, deploy on merge (to a staging instance, where one exists); password sign-in, optional Authentik; `CLAUDE.md` | The team can sign in on the team's instance |
| M1 · Collaborative pages | Page tree, Tiptap editor with Yjs and Hocuspocus, named cursors; @-links, images, trash, Markdown; MCP tools, OAuth and API keys | The team writes docs together in it |
| M2 · Databases | Properties, two-sided relations, table, filter, sort, change events; saved views, column order, row pages, MCP tools for rows | CRM data entered and in use |
| M3 · Search and release 1.0 | Search box, README, public repository; version tag, deployment guide | v1.0 tagged, the team's instance runs it |
| M4 · Hardening after 1.0 | Accessibility, UX, operations and performance fixes found in use and in reviews | — |
| M5 · Later | New requirements once real use asks for them; those in this file ship in 1.0.0 | — |

A milestone starts when the previous one's automated checks pass and its manual checks are done locally.

**Local first.** v1 was built and tested locally; Authentik sign-in is tested against a mock OIDC provider (AC-2). Everything that needs a real server is checked together at the end of M3, before v1.0 is tagged, on the team's instance: sign-in with the real Authentik, the off-site copy of the backups (DS-1), the manual checks that name the team's instance, and the gates in the table above.

The editor is collaborative from the first day. Adding Yjs to a finished editor would mean rewriting how pages are stored.

### How the AI-driven build works

1. `SPEC.md` in the repository is the only source of truth. Spec changes go through pull requests, so a requirement and its tests change together.
2. Each milestone becomes GitHub issues, one per requirement ID tagged with that milestone.
3. Claude Code implements one issue per pull request, with its tests, and keeps `CLAUDE.md` up to date. Every test names the ID it covers.
4. GitHub Actions runs type checks and the unit, e2e and mcp tests. A script lists requirement IDs that have no passing test. A failing pull request is not merged.
5. Each merge to `main` builds the image (`:main`); where a staging instance exists, it is also redeployed over SSH. You test the running app (locally, or on a staging instance) and file what you find as issues.
6. A milestone is done when every automated check of its IDs passes and its manual checks are signed off; its gate, and checks that need the team's instance, are met at the end of M3 (Local first).

### Publishing

- A public GitHub repository under AGPL-3.0, with a README covering what mincio is and is not, screenshots and setup with `docker compose up`.
- Each version tag builds a Docker image and publishes it to the GitHub Container Registry (REL-1 lists the image tags).
- The repository includes an example `docker-compose.yml` and `.env.example`.

### Hosting

- mincio runs on any Docker host with HTTPS in front and a persistent volume for its data; docs/deploy.md says what the host needs and must take care of (pinned version, off-site backups, Authentik rules).
- The team's instance runs on a team member's server, with Authentik sign-in, on a pinned release (REL-1).
- A staging instance that follows `main` is optional. docs/deploy-vps.md sets one up next to production on a VPS with Caddy; `deploy-staging.yml` redeploys it once its secrets exist.
- Configuration is set through environment variables: the public URL and, if Authentik is used, the OIDC issuer URL, client ID and secret.
- An uptime monitor checks the `/health` endpoint.

## Decisions

| Topic | Decision |
| --- | --- |
| Linkable databases | Two-sided relation properties between databases; no embedded views |
| @-links | To any page, including database rows |
| Property types | Title, text, number, select, relation and date; URLs, emails and phone numbers go into text fields |
| Property type changes | Not possible; create a new property instead |
| Column order | "Move left" and "Move right" in the column menu |
| Page tree | Sorted alphabetically; pages move with a "Move to…" picker |
| CSV import and export | Not in v1; only if real use shows the need |
| Sign-in | Email and password, with accounts created by a server command; Authentik (OIDC) optional |
| Email (SMTP) | Not needed in v1 |
| Permissions | Every member can read and edit everything |
| Team size | Up to 10 people working at the same time |
| Data safety | In-app nightly backups and pre-migration snapshots, off-site copy by the host (its own backup system, or restic) |
| Licence | AGPL-3.0 |
| Code hosting | GitHub |
| Name and domain | mincio; the subdomain is decided later |
| AI access | MCP server built into mincio, usable with any MCP client and any model; read-only by default; writing only for a key or app the user allowed to write, with an "Edited by AI" marker and trash but no permanent deletion (AI-6); no built-in AI chat |
| AI authentication | OAuth sign-in for chat apps (Claude apps, Le Chat); personal API keys for Claude Code, local models and scripts |
| AI search | Keyword search (FTS5) in v1; semantic search with embeddings later, if keyword search proves too weak |
| Spec location | `SPEC.md` in the repository is the only source of truth, changed through pull requests |
| Offline | v1 handles short drops for page text only, with an offline-ready design (CO-4); spotty-connection support not now, only if real use shows the need; no full offline mode |

### Sources

- [Hocuspocus 4 release notes](https://github.com/ueberdosis/hocuspocus/releases)
- [Tiptap Markdown extension docs](https://tiptap.dev/docs/editor/markdown)
- [Better Auth Generic OAuth plugin](https://better-auth.com/docs/plugins/generic-oauth)
- [Better Auth plugin list](https://better-auth.com/docs/plugins)
- [Node.js TypeScript docs (type stripping)](https://nodejs.org/api/typescript.html)
- [MCP specification changelog (2026-07-28)](https://modelcontextprotocol.io/specification/latest/changelog)
- [Linux Foundation: Agentic AI Foundation and MCP](https://www.linuxfoundation.org/press/linux-foundation-announces-the-formation-of-the-agentic-ai-foundation)
- [Better Auth API Key plugin](https://better-auth.com/docs/plugins/api-key)
- [Better Auth MCP plugin (OAuth for MCP clients)](https://better-auth.com/docs/plugins/mcp)
