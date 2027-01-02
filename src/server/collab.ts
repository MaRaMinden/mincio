import { Hocuspocus, type WebSocketLike } from "@hocuspocus/server";
import crossws from "crossws/adapters/node";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import * as Y from "yjs";
import { sceneLabels } from "../shared/drawings.ts";
import { ELEMENTS_VERSION } from "../shared/elements.ts";
import { IMAGE_URL } from "../shared/files.ts";
import { pageIdFromUrl } from "../shared/pages.ts";
import type { Auth } from "./auth.ts";
import type { Config } from "./config.ts";
import type { DB } from "./db.ts";
import { databaseChanged, type ChangeEvent } from "./events.ts";
import { sessionCheck } from "./sessions.ts";

/** AI-6: the Hocuspocus context of an AI's body write: the key or app name for the AI marker. */
export type AiContext = { ai: string };

type Events = { emit(event: ChangeEvent): void };

/** The WebSocket path page bodies sync through. */
export const COLLAB_PATH = "/api/collab";

/** Carries the session id from the checked upgrade request to the open connection; a value the browser sends is overwritten. */
const SESSION_HEADER = "x-mincio-session";

/** The Yjs field Tiptap's Collaboration extension keeps the page body in. */
export const BODY_FIELD = "default";

/** The text of a page body for search (SE-1): one line per block and per text label of a drawing (PG-8), formatting dropped. */
export function plainText(doc: Y.Doc): string {
  const lines: string[] = [];
  // Text blocks hold only inline content, so pushing a block's text after visiting it keeps document order.
  const walk = (node: Y.XmlElement | Y.XmlFragment) => {
    if (node instanceof Y.XmlElement && node.nodeName === "drawing") lines.push(...sceneLabels(node.getAttribute("scene")));
    let text: string | null = null;
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText) {
        text = (text ?? "") + (child.toDelta() as { insert: unknown }[]).map((d) => (typeof d.insert === "string" ? d.insert : "")).join("");
      } else if (child instanceof Y.XmlElement) {
        walk(child);
      }
    }
    if (text) lines.push(text);
  };
  walk(doc.getXmlFragment(BODY_FIELD));
  return lines.join("\n");
}

const imageId = (src: unknown) => IMAGE_URL.exec(String(src ?? ""))?.[1];

/** The ids of the images a page body shows, from the `src` of its images (PG-5) and drawings (PG-8). */
export function imageIds(doc: Y.Doc, elements = ["image", "drawing"]): string[] {
  const ids: string[] = [];
  const walk = (node: Y.XmlElement | Y.XmlFragment) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const id = elements.includes(child.nodeName) ? imageId(child.getAttribute("src")) : undefined;
      if (id) ids.push(id);
      walk(child);
    }
  };
  walk(doc.getXmlFragment(BODY_FIELD));
  return ids;
}

/**
 * PG-7: the id of the page a link leads to: `/p/<id>` (PG-4) or a full URL on this instance's own
 * `origin`, also with a query, such as the filters of a database. Null for any other link.
 */
export function linkedPageId(href: unknown, origin: string): string | null {
  const url = typeof href === "string" ? URL.parse(href, origin) : null;
  return url && pageIdFromUrl(url.origin + url.pathname, origin);
}

/** PG-7: the ids of the pages a page body links to, each once. */
function linkedPageIds(doc: Y.Doc, origin: string): Set<string> {
  const ids = new Set<string>();
  const walk = (node: Y.XmlElement | Y.XmlFragment) => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlElement) walk(child);
      if (!(child instanceof Y.XmlText)) continue;
      for (const { attributes } of child.toDelta() as { attributes?: { link?: { href?: unknown } } }[]) {
        const id = linkedPageId(attributes?.link?.href, origin);
        if (id) ids.add(id);
      }
    }
  };
  walk(doc.getXmlFragment(BODY_FIELD));
  return ids;
}

/** PG-7: records which pages a body links to, as of the page's `updatedAt`. Returns whether that changed. */
function storeLinks(db: DB, id: string, doc: Y.Doc, origin: string, updatedAt: string): boolean {
  const linked = linkedPageIds(doc, origin);
  linked.delete(id);
  // A page deleted permanently never comes back, so a link to it is no record worth keeping (PG-6).
  const targets = db
    .prepare("select value from json_each(?) where value not in (select id from purged_pages) order by value")
    .pluck()
    .all(JSON.stringify([...linked])) as string[];
  const before = db.prepare("select target_id from page_links where source_id = ? order by target_id").pluck().all(id) as string[];
  const changed = JSON.stringify(targets) !== JSON.stringify(before);
  if (changed) {
    db.prepare("delete from page_links where source_id = ?").run(id);
    db.prepare("insert into page_links (source_id, target_id) select ?, value from json_each(?)").run(id, JSON.stringify(targets));
  }
  db.prepare("insert into page_links_read (page_id, updated_at) values (?, ?) on conflict (page_id) do update set updated_at = excluded.updated_at").run(id, updatedAt);
  return changed;
}

/**
 * PG-7: at startup, reads the links of every body saved without them: before backlinks existed, or by an
 * older version since (0011_page_links.sql). A body that cannot be read is named in the log and skipped.
 */
export function catchUpLinks(db: DB, publicUrl: string) {
  const { origin } = new URL(publicUrl);
  const behind = db
    .prepare(
      `select p.id from pages p left join page_links_read r on r.page_id = p.id
       where p.updated_at is not r.updated_at and p.doc is not null`,
    )
    .pluck()
    .all() as string[];
  const load = db.prepare("select doc, updated_at from pages where id = ?");
  db.transaction(() => {
    for (const id of behind) {
      const { doc, updated_at } = load.get(id) as { doc: Buffer; updated_at: string };
      try {
        const ydoc = new Y.Doc();
        Y.applyUpdate(ydoc, doc);
        storeLinks(db, id, ydoc, origin, updated_at);
      } catch (error) {
        console.error(`The links of page ${id} could not be read: ${(error as Error).message}`);
      }
    }
  })();
}

function unauthorized(socket: Duplex, status: 401 | 403, message: string) {
  const body = JSON.stringify({ error: message });
  socket.end(
    `HTTP/1.1 ${status} ${status === 401 ? "Unauthorized" : "Forbidden"}\r\n` +
      `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
}

/**
 * CO-1: co-editing of page bodies with Hocuspocus, in the same process as the HTTP server.
 * Each page body is a Yjs document named by the page id, saved to pages.doc about 2 s after
 * the last change, together with its plain text.
 */
export function createCollab(db: DB, auth: Auth, config: Config, events?: Events) {
  const clearMark = db.prepare("update pages set ai_edited_by = null where id = ? and ai_edited_by is not null");
  const trashed = db.prepare("select 1 from pages where id = ? and deleted_at is not null");
  const kindOf = db.prepare("select kind, parent_id from pages where id = ?");
  // Documents with changes that are not saved. Closing a server-side connection always asks for a save;
  // without a change (AI-8: a refused edit) the page and its "updated" time stay as they are.
  const unsaved = new WeakSet<Y.Doc>();
  const origin = new URL(config.publicUrl).origin;
  // PG-7: open pages reload "Linked from" with the tree. One event for the saves of a moment, so that
  // writing many bodies in a row (AI-10) does not make every browser reload once per body.
  let linksChanged: NodeJS.Timeout | undefined;
  const emitLinksChanged = () => {
    linksChanged ??= setTimeout(() => {
      linksChanged = undefined;
      events?.emit({ type: "tree" });
    }, 200).unref();
  };
  // PG-8: the pictures drawings got or had replaced since the last save; the body itself only says what they show then.
  const newPictures = new WeakMap<Y.Doc, Set<string>>();
  const notePicture = db.prepare("insert into drawing_pictures (page_id, file_id) values (?, ?) on conflict do nothing");
  const hocuspocus = new Hocuspocus({
    quiet: true,
    debounce: 2000,
    maxDebounce: 10_000,
    async onLoadDocument({ documentName, document }) {
      const row = db.prepare("select doc from pages where id = ?").get(documentName) as { doc: Buffer | null } | undefined;
      if (!row) throw new Error(`Page ${documentName} does not exist.`);
      if (row.doc) Y.applyUpdate(document, row.doc);
      document.on("update", () => unsaved.add(document));
      const pictures = new Set<string>();
      newPictures.set(document, pictures);
      document.getXmlFragment(BODY_FIELD).observeDeep((events) => {
        for (const { target, keys } of events) {
          const src = target instanceof Y.XmlElement && target.nodeName === "drawing" ? keys.get("src") : undefined;
          if (src) for (const url of [src.oldValue, (target as Y.XmlElement).getAttribute("src")]) if (imageId(url)) pictures.add(imageId(url)!);
        }
      });
    },
    // PG-6: a page in the trash keeps its body: edits from a tab that still has it open, or comes back online, are dropped.
    async beforeHandleMessage({ documentName, connection }) {
      connection.readOnly = trashed.get(documentName) !== undefined;
    },
    // AI-6: a body change that does not come from an AI (a person in an editor) ends the AI marker.
    async onChange({ documentName, context }) {
      if (typeof (context as Partial<AiContext> | undefined)?.ai === "string") return;
      if (clearMark.run(documentName).changes === 0) return;
      const page = kindOf.get(documentName) as { kind: string; parent_id: string | null } | undefined;
      if (!page || !events) return;
      for (const event of page.kind === "row" && page.parent_id ? databaseChanged(page.parent_id) : [{ type: "tree" } as ChangeEvent]) events.emit(event);
    },
    async onStoreDocument({ documentName, document }) {
      if (!unsaved.has(document)) return;
      const now = new Date().toISOString();
      const pictures = newPictures.get(document);
      const linksDiffer = db.transaction(() => {
        const saved = db
          .prepare("update pages set doc = ?, plain_text = ?, updated_at = ? where id = ?")
          .run(Buffer.from(Y.encodeStateAsUpdate(document)), plainText(document), now, documentName);
        // The page may have been deleted permanently while it was open.
        if (!saved.changes) return false;
        for (const id of new Set([...imageIds(document, ["drawing"]), ...(pictures ?? [])])) notePicture.run(documentName, id);
        return storeLinks(db, documentName, document, origin, now);
      })();
      pictures?.clear();
      unsaved.delete(document);
      if (linksDiffer) emitLinksChanged();
    },
  });

  // AC-1: the open connections and the session each was opened with.
  const sessionIsLive = sessionCheck(db);
  const open = new Map<{ close(code?: number, reason?: string): void }, string>();

  type Peer = { collab?: ReturnType<typeof hocuspocus.handleConnection> };
  // Hands accepted WebSockets to Hocuspocus, as @hocuspocus/server's own Server does.
  const ws = crossws({
    hooks: {
      open(peer) {
        // PG-2: a tab from before an element existed would delete it. Closed only now, so that the tab says it is offline.
        const version = Number(new URL(peer.request.url, origin).searchParams.get("elements"));
        if (!(version >= ELEMENTS_VERSION)) return peer.close(1008, "Reload this tab: mincio was updated");
        const connection = hocuspocus.handleConnection(peer.websocket as unknown as WebSocketLike, peer.request as Request);
        (peer as unknown as Peer).collab = connection;
        open.set(peer, peer.request.headers.get(SESSION_HEADER) ?? "");
        (peer.websocket as unknown as { on?: (event: string, listener: () => void) => void }).on?.("pong", () => connection.touch());
      },
      message(peer, message) {
        (peer as unknown as Peer).collab?.handleMessage(message.uint8Array());
      },
      close(peer, event) {
        open.delete(peer);
        (peer as unknown as Peer).collab?.handleClose({
          code: event.code ?? 1000,
          reason: event.reason ?? "",
        });
      },
    },
  });

  /** The HTTP server's "upgrade" listener. AC-3: no WebSocket without a valid session. */
  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    // A browser may drop the connection while its session is checked; without a handler that error stops the server.
    socket.on("error", () => socket.destroy());
    try {
      if (new URL(req.url ?? "/", "http://localhost").pathname !== COLLAB_PATH) return void socket.destroy();
      // Cookies would also travel with a WebSocket opened by another site, so the origin must be ours.
      if (req.headers.origin !== origin) return unauthorized(socket, 403, "Wrong origin");
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (typeof value === "string") headers.set(name, value);
        else if (Array.isArray(value)) headers.set(name, value.join(", "));
      }
      const session = await auth.api.getSession({ headers });
      if (!session) return unauthorized(socket, 401, "Not signed in");
      req.headers[SESSION_HEADER] = session.session.id;
      await ws.handleUpgrade(req, socket, head);
    } catch (error) {
      console.error(error);
      socket.destroy();
    }
  }

  /**
   * AC-1: closes the connections whose session has ended (password reset, account removed, signed out
   * elsewhere, expired). main.ts calls it every few seconds: the account commands run in another process.
   */
  function closeEndedSessions() {
    for (const [peer, sessionId] of open) if (!sessionIsLive(sessionId)) peer.close(1008, "Session ended");
  }

  /** Closes every connection and waits (up to 5 s) until all changed page bodies are saved. */
  async function close() {
    hocuspocus.isShuttingDown = true;
    hocuspocus.closeConnections();
    hocuspocus.flushPendingStores();
    const until = Date.now() + 5000;
    while (hocuspocus.getDocumentsCount() > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  }

  return { hocuspocus, upgrade, closeEndedSessions, close };
}
