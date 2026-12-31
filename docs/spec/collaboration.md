# Collaboration

Part of the [mincio spec](../../SPEC.md), which has the scope, the list of all requirements and how checks work.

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
