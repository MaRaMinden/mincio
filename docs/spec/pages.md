# Pages

Part of the [mincio spec](../../SPEC.md), which has the scope, the list of all requirements and how checks work.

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

**PG-6 · Trash** (M1). Deleting a page moves it to the trash together with all its sub-pages, and for a database all its rows. The trash lists deleted pages with title and date. Restoring brings back the whole set at its old place, or at the top level if the old parent was deleted permanently; while the old parent is in the trash, it has to be restored first. Pages and rows in the trash cannot be moved or changed (title, cells, links, body) until they are restored, also not from a tab that still has them open, so a restore brings them back exactly as they were deleted. After a page, database or row is moved to the trash, a status line "'Title' moved to trash · Undo" says so, one at a time (the latest); Undo restores it. The line stays 10 s after the pointer and the focus have left it. It does not show for a delete the app refuses (offline), goes away if the server refuses the delete, and a refused Undo says why. Deleting permanently asks for confirmation and removes the set and its images; an image that a page outside the set still shows stays. Deleting a database permanently also removes its rows that were trashed before it. A sub-page trashed before its hidden parent stays hidden from AI (AI-11). Nothing leaves the trash automatically.

- e2e: deleting a page with two sub-pages removes all three from the tree and from search; restoring brings all three back.
- unit: permanent deletion leaves no records of the set in `pages`, `cell_values`, `relations` or `files`.
- unit: deleting a database permanently also removes its rows that were trashed before it.
- unit: a page or row in the trash cannot be renamed, and its cells and links cannot be changed.
- unit: the body of a page in the trash cannot be changed from a tab that still has it open; after a restore it can.
- e2e: an open row page says so when someone else trashes the row, and comes back when it is restored.
- e2e: deleting a page in the sidebar or a row in the table shows the line, and Undo brings it back.
- e2e: the line stays while hovered or focused and otherwise goes away; a refused delete leaves no line, and a refused Undo shows an error.

**PG-7 · Backlinks** (M5). Every page, row and database shows "Linked from" below its body (a database, which has no body, below its table): the pages and rows whose body contains a link to it, that is an @-link or a mincio URL (PG-4), also one with a query such as a database's filters (DB-6). Each is a link with its title, followed by its parent's title ("row in <database>" for a row), and the page changed last (`updated` in AI-3) comes first. A page that links to the same target several times appears once, and a page doesn't list itself. Pages in the trash don't appear, and come back when restored. Relation cells are not included, since the row page already shows them as properties. Without backlinks the section is hidden. The list is up to date once the linking page's body is saved (about 2 s after the last change); open pages then reload it through the existing change events, as they do when a listed page or its parent is renamed, trashed or restored. An edit that changes no link sends no event, so the order in an open list can lag until the next one. Links in bodies saved before this feature existed count too. `read_page` lists the same pages (AI-3).

- unit: a page whose body gets an @-link to page B appears in B's backlinks after its body is saved; removing the link removes it; two links from the same page count once; a link to itself is ignored.
- unit: trashing the linking page removes it from B's backlinks, and restoring it brings it back; a permanently deleted linking page never comes back.
- unit: links in headings, lists and tasks and full mincio URLs count, links to other sites don't; the list names each page's parent, newest change first.
- unit: a save that changes a page's links sends one change event, and a save that doesn't sends none.
- unit: bodies saved by a version without backlinks appear after the server starts; a body that cannot be read doesn't stop the start.
- mcp: `read_page` of B lists the linking page under "Linked from:"; a page without backlinks has no such list.
- e2e: adding an @-link to B in page A shows A under "Linked from" on B, opened in a second browser, within 3 s.
- e2e: rows and databases show the section too, and an open list follows a linking row's title, trash and restore.
