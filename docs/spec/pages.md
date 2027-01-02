# Pages

Part of the [mincio spec](../../SPEC.md), which has the scope, the list of all requirements and how checks work.

**PG-1 · Page tree** (M1). The sidebar shows all pages as a tree, sorted alphabetically and case-insensitively. Database rows are not in the tree. Users create, rename and delete pages, and move a page or database under another page or to the top level with a "Move to…" picker. These actions sit in a ··· menu on each page's row in the sidebar (shown on hover, always on phones and touch screens): New sub-page, New sub-database, Move to… and Delete; pages and rows have no ··· menu of their own. Below the tree, the sidebar has "+ New page", "+ New database", Trash, Settings and "Sign out". An empty title shows as "Untitled". Tree changes reach other open browsers through change events.

- e2e: creating "beta", "Alpha" and "gamma" at the top level shows Alpha, beta, gamma.
- e2e: the "Move to…" picker never offers the page itself or its sub-pages.
- e2e: a move made in browser A appears in browser B within 1 s, without reloading.
- e2e: hovering a sidebar row shows its ··· menu with its four actions, and the page bar has none.

**PG-2 · Editor elements** (M1). The editor supports headings (levels 1–3), paragraphs, bold, italic, clickable links, bullet, numbered and task lists (the checkbox centred on the first line of text), code blocks, dividers, images and drawings (PG-8). Backspace in an empty list item turns it into a paragraph, on phone keyboards too. Enter in the title of a page or row moves the cursor to the start of its body (on a database, which has no body, it only leaves the title); if the editor is still loading, the cursor arrives once it has, unless the user has clicked or focused something else meanwhile. An empty body shows the muted placeholder "Write, or type @ to link a page", which is never part of the document. A click anywhere below the text puts the cursor at the end of the body. Any other pasted element becomes plain text. Elements are only ever added: an element, mark or attribute is never removed or renamed without a server-side migration of the stored documents, because the editor deletes what its schema does not know. For the same reason, a tab still open from before an update that added an element gets no page bodies until it is reloaded, and says that it is offline.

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

**PG-6 · Trash** (M1). Deleting a page moves it to the trash together with all its sub-pages, and for a database all its rows. The trash lists deleted pages with title and date. Restoring brings back the whole set at its old place, or at the top level if the old parent was deleted permanently; while the old parent is in the trash, it has to be restored first. Pages and rows in the trash cannot be moved or changed (title, cells, links, body) until they are restored, also not from a tab that still has them open, so a restore brings them back exactly as they were deleted. After a page, database or row is moved to the trash, a status line "'Title' moved to trash · Undo" says so, one at a time (the latest); Undo restores it. The line stays 10 s after the pointer and the focus have left it. It does not show for a delete the app refuses (offline), goes away if the server refuses the delete, and a refused Undo says why. Deleting permanently asks for confirmation and removes the set and its images; an image that a page outside the set still shows stays. The pictures that drawings had before (PG-8) count as images of their page here. Deleting a database permanently also removes its rows that were trashed before it. A sub-page trashed before its hidden parent stays hidden from AI (AI-11). Nothing leaves the trash automatically.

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

**PG-8 · Drawings** (M5). A page can contain drawings. Typing `[draw]` followed by a space on an empty line where a drawing can stand (not the first line of a list item) inserts an empty drawing and opens it; there is no slash menu. On the page, a drawing shows as its picture, a PNG; an empty one shows as a box. A click on it, or its "Edit drawing" button, opens it full screen in Excalidraw, with "Done" to save and close and "Cancel" to close without saving, which leaves a new drawing empty on the page. Leaving the page closes the drawing like Cancel; so does moving the page to the trash, and being signed out. Done uploads the new picture like an image (PG-5, PNG, up to 5 MB) and stores the drawing itself (its Excalidraw scene, up to 1 MB) in the page body, both in one step, so the picture and the drawing stay together through undo, trash and restore. If something is too large or the upload fails, the drawing stays open and a message says so. Select a drawing and press Delete to remove it, or drag it to move it, as with an image. A copy of a drawing is a drawing of its own.

The drawing editor offers shapes, arrows, lines, free drawing and text. Its image tool, frames, web embeds, links, libraries, share links, exports, Mermaid import and live collaboration are turned off; images and embeds pasted into it are dropped. It loads nothing from other sites: mincio serves its fonts, and the Content Security Policy (SEC-2) is the same as without it. It is a chunk of its own, loaded only when a drawing is opened, not with the app (NF-1) and not with the page editor.

One person edits a drawing at a time. While someone has it open, everyone else with the page open, also someone who opens the page only then, sees "Being edited by <name>" on it and cannot open it until that person saves, cancels or loses their connection (after about 30 s if it goes silently). Two tabs of the same user count as two people. If two people open it at the same moment, one of them gets a notice that someone else is already editing it, and their drawing closes before they change anything.

While offline, drawings cannot be opened (CO-2). If the connection drops while a drawing is open, it stays open, and Done says that it is not saved yet and works again once the connection is back. If someone else opened or changed the drawing meanwhile, a message says so and Done adds a second drawing below theirs instead of overwriting it; if the drawing was deleted meanwhile, Done adds it at the end of the page.

Each save stores a new picture. The one it replaced stays, so that undo can bring it back, until the page is deleted permanently (PG-6).

For Markdown and AI, a drawing is an image, `![Drawing](/files/<id>)`, in `read_page`, in `GET /api/pages/<id>.md` and in text copied from the page; one that was never saved is left out. Its text labels count as page text for search (SE-1). Markdown and AI writes (AI-6) cannot create or change drawings: `edit_page` with `replace` turns a drawing into a plain image of its last picture, which can no longer be edited as a drawing. The targeted edits (AI-8) leave the drawings they do not name as they are and can remove one; an edit that would change part of a drawing's line, or that spans one that was never saved (for `replace_section`, one anywhere in the section), is refused.

- e2e: typing `[draw]` and a space opens the drawing editor; drawing a rectangle and pressing Done shows a picture on the page that is still there after a reload; opening it again shows the rectangle, and Cancel after moving it leaves the picture as it was.
- e2e: while browser A has a drawing open, browser B (same page) shows "Being edited by <A's name>" on it within 1 s and cannot open it; after A presses Done, B sees the new picture and can open it.
- e2e: someone who opens the page while a drawing is being edited sees the note, also in a second tab of the same user; when two people open a drawing at the same moment, one gets the notice and their drawing closes.
- e2e: opening the drawing editor, writing in it and pressing Done make no request to another origin and cause no Content Security Policy errors.
- e2e: undo brings back the drawing as it was before the last Done, picture and scene together; select and Delete removes it; dragging moves it; a copy can be changed without changing the original.
- e2e: when the upload fails or the drawing is over 1 MB, it stays open and says so.
- e2e: drawings cannot be opened while offline; Done after a disconnect or after someone deleted the drawing loses neither the drawing nor someone else's change.
- unit: neither the first-load JavaScript nor the page editor's chunk contains the drawing editor, and the build contains its fonts.
- unit: a tab from before drawings existed gets no page body, so it cannot delete them.
- unit: a pasted drawing never brings a picture from another site; Markdown never creates a drawing.
- unit: replaced pictures stay until the page is deleted permanently and then go, except those another page still uses.
- mcp: `read_page` of a page with a drawing returns it as `![Drawing](/files/<id>)`, and a search for a word in one of its text labels finds the page.
- mcp: targeted edits leave the drawings they do not name unchanged, and `replace` turns a drawing into a plain image.
- e2e: at phone width, drawing with a finger works, and Done saves.
- manual: the same on a real phone.
