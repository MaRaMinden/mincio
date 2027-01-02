// DS-3: `cli export <dir>` writes the workspace into a folder as Markdown files, made for `git diff`:
// the same data gives the same bytes. It reads through the functions of read_page and query_database (read.ts)
// and writes everything there is, also what is hidden from AI (AI-11): whoever can run it can read the database file, too.
import type { JSONContent } from "@tiptap/core";
import { type Dirent, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { DRAWING_ALT, drawingPicture } from "../shared/drawings.ts";
import { IMAGE_URL } from "../shared/files.ts";
import { compareTitles, displayTitle } from "../shared/pages.ts";
import { linkedPageId } from "./collab.ts";
import type { DB } from "./db.ts";
import { readFile } from "./files.ts";
import { listRows } from "./pages.ts";
import { bodyMarkdown, cellLines, databaseFrontMatter, linkLine, markdownText, tableHead, tableLine } from "./read.ts";

/** The sorted list of the files an export wrote, one path per line, so the next one knows which are its own. */
const MANIFEST = ".mincio-export";

/** The longest file name Linux, macOS and Windows allow, in bytes. */
const MAX_NAME = 255;

type Page = {
  id: string;
  parent_id: string | null;
  kind: "page" | "database" | "row";
  title: string;
  created_at: string;
  updated_at: string;
  ai_edited_by: string | null;
  author: string | null;
};

/** The first 8 characters of a UUIDv7 after its time part, without the dashes: the same for few pages, unlike the first 8 of all. */
const shortId = (id: string) => id.replaceAll("-", "").slice(12, 20);

/** `<Title> (<id>)` as a file name without its ending: no character, length, start or end that some system refuses. */
function fileName(title: string, id: string): string {
  const end = ` (${id})`;
  const room = MAX_NAME - Buffer.byteLength(`${end}.md`);
  const trim = (s: string) => s.replace(/^[. ]+|[. ]+$/g, "");
  let name = trim(title.normalize("NFC").replace(/[<>:"/\\|?*\p{Cc}\p{Cs}]/gu, " ").replace(/\s+/g, " "));
  if (Buffer.byteLength(name) > room) {
    let cut = "";
    for (const { segment } of new Intl.Segmenter("en").segment(name)) {
      if (Buffer.byteLength(cut + segment) > room) break;
      cut += segment;
    }
    name = trim(cut);
  }
  return (name || "Untitled") + end;
}

/** A title as the text of a link: on one line, and without a backtick or "<" that could start something across its end. */
const linkText = (title: string) => markdownText(displayTitle(title).replace(/\s*[\r\n]+\s*/g, " ")).replace(/[`<]/g, "\\$&");

/** Whether a line of the manifest has the form of a path the export writes: never `..`, `.git` or a path outside the folder. */
function isExportPath(path: string): boolean {
  if (/^files\/[0-9a-f-]{36}\.(png|jpg)$/.test(path)) return true;
  const name = /^[^<>:"/\\|?*\p{Cc}]+ \(([0-9a-f]{8}|[0-9a-f-]{36})\)$/iu; // the API accepts ids with capital letters
  return path.endsWith(".md") && path.slice(0, -3).split("/").every((part) => name.test(part));
}

function groupBy<T, K>(items: T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}

/** The path of every page that is reached from the top level without passing the trash, without its ending. */
function pagePaths(pages: Page[]): Map<string, string> {
  const paths = new Map<string, string>();
  const children = groupBy(pages, (p) => p.parent_id);
  const place = (parentId: string | null, folder: string) => {
    const siblings = children.get(parentId) ?? [];
    const sameShortId = groupBy(siblings, (p) => shortId(p.id));
    for (const p of siblings) {
      const id = sameShortId.get(shortId(p.id))!.length > 1 ? p.id : shortId(p.id);
      const path = posix.join(folder, fileName(displayTitle(p.title), id));
      paths.set(p.id, path);
      place(p.id, path);
    }
  };
  place(null, "");
  return paths;
}

/** Percent-encodes a relative path so that every Markdown renderer resolves it. */
const encodePath = (path: string) => path.split("/").map((part) => encodeURIComponent(part).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join("/");

/** The Markdown file of every page, and the image files those pages show with the ids of their images, by path. */
function render(db: DB, origin: string): { files: Map<string, string>; images: Map<string, string> } {
  const pages = db
    .prepare(
      `select p.id, p.parent_id, p.kind, p.title, p.created_at, p.updated_at, p.ai_edited_by, u.name as author
       from pages p left join "user" u on u.id = p.created_by where p.deleted_at is null`,
    )
    .all() as Page[];
  pages.sort(compareTitles);
  const paths = pagePaths(pages);
  const exported = pages.filter((p) => paths.has(p.id));
  const children = groupBy(exported, (p) => p.parent_id);
  // Each database's rows are loaded once, for its table and for the files of the rows.
  const tables = new Map(exported.filter((p) => p.kind === "database").map((p) => [p.id, listRows(db, p.id)!]));
  const rows = new Map([...tables.values()].flatMap(({ properties, rows }) => rows.map((row) => [row.id, { ...row, properties }] as const)));
  const docOf = db.prepare("select doc from pages where id = ?").pluck();
  const mimeOf = db.prepare("select mime from files where id = ?").pluck();
  const images = new Map<string, string>();

  const markdown = (page: Page, file: string): string => {
    const relative = (path: string) => encodePath(posix.relative(posix.dirname(file), path));
    /** The relative link to a page's file, or null for a page that is not exported. */
    const pageUrl = (id: string | null) => (id !== null && paths.has(id) ? relative(`${paths.get(id)}.md`) : null);
    const link = (id: string, title: string) => `[${linkText(title)}](${pageUrl(id) ?? `/p/${id}`})`;
    /** PG-4, PG-5, PG-8: a body with its links and images made relative; what is not exported stays as it is. */
    const relink = (node: JSONContent): JSONContent => {
      const next = { ...node };
      if (node.marks) {
        next.marks = node.marks.map((m) => {
          const url = m.type === "link" ? pageUrl(linkedPageId(m.attrs?.href, origin)) : null;
          return url === null ? m : { ...m, attrs: { ...m.attrs, href: url } };
        });
      }
      // PG-8: a saved drawing is its picture.
      const src = node.type === "image" ? node.attrs?.src : node.type === "drawing" ? drawingPicture(node.attrs) : null;
      const image = src ? IMAGE_URL.exec(String(src))?.[1] : undefined;
      const mime = image && mimeOf.get(image);
      if (image && mime) {
        const path = `files/${image}.${mime === "image/png" ? "png" : "jpg"}`;
        images.set(path, image);
        const drawing = node.type === "drawing";
        next.type = "image";
        next.attrs = { ...(drawing ? { alt: DRAWING_ALT } : node.attrs), src: relative(path) };
      }
      if (node.content) next.content = node.content.map(relink);
      return next;
    };
    const readBody = () => {
      try {
        return bodyMarkdown(docOf.get(page.id) as Buffer | null, relink);
      } catch (error) {
        throw new Error(`The body of ${JSON.stringify(displayTitle(page.title))} (page ${page.id}) cannot be read, so nothing was exported: ${(error as Error).message}`, { cause: error });
      }
    };
    const front = [
      "---",
      `id: ${page.id}`,
      `title: ${JSON.stringify(displayTitle(page.title))}`,
      `kind: ${page.kind}`,
      `created_by: ${JSON.stringify(page.author)}`,
      `created: ${page.created_at}`,
      `updated: ${page.updated_at}`,
      ...(page.ai_edited_by === null ? [] : [`ai_edited_by: ${JSON.stringify(page.ai_edited_by)}`]),
      ...(page.kind === "row" ? cellLines(rows.get(page.id)!, link) : page.kind === "database" ? databaseFrontMatter(db, "person", page.id, link) : []),
      "---",
    ];
    const parts = [front.join("\n")];
    const body = readBody();
    if (body) parts.push(body);
    const table = tables.get(page.id);
    if (table) {
      const sorted = table.rows.toSorted(compareTitles);
      parts.push([...tableHead(table.properties, Infinity), ...sorted.map((row) => tableLine(table.properties, row, link, Infinity))].join("\n"));
    }
    const subPages = (children.get(page.id) ?? []).filter((p) => p.kind !== "row");
    if (subPages.length) parts.push(`Sub-pages:\n\n${subPages.map((p) => linkLine(p, link)).join("\n")}`);
    return `${parts.join("\n\n")}\n`.replace(/\r\n?/g, "\n");
  };

  const files = new Map<string, string>();
  for (const page of exported) {
    const file = `${paths.get(page.id)}.md`;
    files.set(file, markdown(page, file));
  }
  return { files, images };
}

/** Replaces the manifest in one step, on disk before anything else changes. */
function writeManifest(dir: string, paths: Iterable<string>) {
  const temporary = join(dir, `${MANIFEST}.tmp`);
  rmSync(temporary, { force: true });
  writeFileSync(temporary, [...paths].sort().map((path) => `${path}\n`).join(""), { flag: "wx", flush: true });
  renameSync(temporary, join(dir, MANIFEST));
}

/** The files an earlier export wrote. Anyone may have changed the list, so only lines that can be ours count. */
function readManifest(dir: string): Set<string> {
  try {
    return new Set(readFileSync(join(dir, MANIFEST), "utf8").split("\n").filter(isExportPath));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    throw error;
  }
}

/** The folders on the way to a path, the outermost first. */
const foldersOf = (path: string) => path.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"));

/** Whether the system refuses a path for its length. It looks at that first, so the folders need not exist yet. */
function isTooLong(path: string): boolean {
  try {
    lstatSync(path);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENAMETOOLONG";
  }
  return false;
}

/** Stops the export, before it changes anything, if one of these paths is too long; it names the page nearest to the top. */
function refuseTooLong(dir: string, paths: Iterable<string>) {
  const tooLong = [...paths].filter((path) => isTooLong(join(dir, path))).sort((a, b) => a.length - b.length)[0];
  if (tooLong) throw new Error(`The path of "${posix.basename(tooLong)}" is too long for this system; nothing was changed. Shorten its title or the titles above it, or export into a folder with a shorter path.`);
}

/**
 * Makes `dir` hold exactly `paths` of what exports wrote there. Files of an earlier export that are gone are removed;
 * nothing else is touched, no link is followed, and a file in the way that is not ours stops it before anything changes.
 * The manifest first names the old and the new files, so an export that stops half-way is finished by the next one.
 */
function writeFiles(dir: string, paths: string[], read: (path: string) => string | Buffer) {
  refuseTooLong(dir, [...paths, `${MANIFEST}.tmp`]);
  mkdirSync(dir, { recursive: true });
  // What is there, by the exact name: on a disk that ignores case, a page renamed from "a" to "A" is not in its own way.
  const listed = new Map<string, Map<string, Dirent>>();
  const entryAt = (path: string): Dirent | undefined => {
    const folder = posix.dirname(path);
    if (folder !== "." && !entryAt(folder)?.isDirectory()) return undefined;
    if (!listed.has(folder)) listed.set(folder, new Map(readdirSync(join(dir, folder), { withFileTypes: true }).map((e) => [e.name, e])));
    return listed.get(folder)!.get(posix.basename(path));
  };

  const old = readManifest(dir);
  refuseTooLong(dir, old); // written when the folder had a shorter path
  for (const path of paths) {
    const file = entryAt(path);
    const inTheWay = foldersOf(path).find((folder) => entryAt(folder)?.isDirectory() === false) ?? (file && !(file.isFile() && old.has(path)) ? path : undefined);
    if (inTheWay) throw new Error(`${join(dir, inTheWay)} is in the way and was not written by an export; nothing was changed. Move it away or export into another folder.`);
  }

  writeManifest(dir, new Set([...old, ...paths]));
  const kept = new Set(paths);
  const gone = [...old].filter((path) => !kept.has(path));
  for (const path of gone) if (entryAt(path)?.isFile()) rmSync(join(dir, path));
  for (const folder of [...new Set(gone.flatMap(foldersOf))].sort().reverse()) {
    if (!entryAt(folder)?.isDirectory()) continue;
    try {
      rmdirSync(join(dir, folder));
    } catch (error) {
      if (!["ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
  for (const path of paths) {
    const file = join(dir, path);
    const content = Buffer.from(read(path));
    if (entryAt(path)) {
      if (readFileSync(file).equals(content)) continue;
      rmSync(file);
    }
    mkdirSync(posix.dirname(file), { recursive: true });
    writeFileSync(file, content, { flag: "wx" });
  }
  writeManifest(dir, paths);
}

/**
 * DS-3: exports the workspace into `dir`. One read transaction gives a consistent snapshot while the app writes.
 * Every page is read before the folder changes; images are read one by one while they are written.
 */
export function exportWorkspace(db: DB, dir: string, publicUrl: string): { pages: number; images: number } {
  return db.transaction(() => {
    const { files, images } = render(db, new URL(publicUrl).origin);
    writeFiles(dir, [...files.keys(), ...images.keys()].sort(), (path) => files.get(path) ?? readFile(db, images.get(path)!)!.data);
    return { pages: files.size, images: images.size };
  })();
}
