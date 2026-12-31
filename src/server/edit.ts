import { getSchema } from "@tiptap/core";
import { Fragment, Mark, Node, Slice } from "@tiptap/pm/model";
import { updateYFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { DRAWING_ALT, drawingPicture } from "../shared/drawings.ts";
import { elementExtensions } from "../shared/elements.ts";
import { docToMarkdown, markdownToDoc } from "../shared/markdown.ts";
import { MutationError } from "./pages.ts";

/**
 * AI-8: edits of one part of a page body. `replaceText` and `replaceSection` only work out which
 * top-level blocks change into what, and throw a one-sentence MutationError otherwise;
 * `applyEdit` then changes those blocks in the Yjs document and nothing else.
 */
export type BlockEdit = { from: number; to: number; blocks: Node[] };

const schema = getSchema(elementExtensions);
const paragraph = (text: string) => schema.node("paragraph", null, schema.text(text));

/** The top-level blocks of a page body. */
export function readBlocks(body: Y.XmlFragment): Node[] {
  return (yXmlFragmentToProsemirrorJSON(body) as { content: unknown[] }).content.map((block) => Node.fromJSON(schema, block));
}

const isEmptyParagraph = (block: Node | undefined) => block?.type.name === "paragraph" && block.childCount === 0;
const parse = (markdown: string) => (markdownToDoc(markdown).content ?? []).map((block) => Node.fromJSON(schema, block));
const sameBlocks = (a: Node[], b: Node[]) => a.length === b.length && a.every((block, i) => block.eq(b[i]!));

/** Blocks as `read_page` writes them. A paragraph goes in front, so an empty first block keeps its blank line. */
const render = (blocks: Node[]) => docToMarkdown({ type: "doc", content: [paragraph("x"), ...blocks].map((block) => block.toJSON()) }).slice(3);

/** The blocks a piece of a body's Markdown stands for, or null when it does not end where it should (an open code fence). */
function parsePiece(markdown: string): Node[] | null {
  const edge = paragraph("x");
  const blocks = parse(`x\n\n${markdown}\n\nx`);
  return blocks.length >= 2 && blocks[0]!.eq(edge) && blocks.at(-1)!.eq(edge) ? blocks.slice(1, -1) : null;
}

/** False for blocks an editor would drop, such as an image inside a list item. */
function isValid(blocks: Node[]): boolean {
  try {
    for (const block of blocks) block.check();
    return blocks.every((block) => block.isBlock);
  } catch {
    return false;
  }
}

/** PG-8: Markdown shows a drawing as the image this returns; other blocks stay as they are. */
const asImage = (block: Node) => {
  const src = block.type.name === "drawing" ? drawingPicture(block.attrs) : null;
  return src ? schema.node("image", { src, alt: DRAWING_ALT }) : block;
};

/** PG-8: puts the drawings of `old` back where new Markdown still has their line, so they stay drawings. */
function keepDrawings(old: Node[], blocks: Node[]): Node[] {
  const drawings = old.filter((block) => block.type.name === "drawing");
  return blocks.map((block) => {
    const index = block.type.name === "image" ? drawings.findIndex((drawing) => asImage(drawing).eq(block)) : -1;
    return index < 0 ? block : drawings.splice(index, 1)[0]!;
  });
}

const DRAWING = "A drawing cannot be changed, only removed; choose a find that leaves drawings out, or one that covers the whole ![Drawing](…) line.";

/** `read_page` writes the second empty paragraph in a row as &nbsp;; for comparing, both are blank lines. */
const blankLines = (markdown: string) => markdown.replace(/^&nbsp;$/gm, "");

const AROUND =
  "Replacing exactly this text would also change text around it; choose a find that starts and ends in plain text of one paragraph, or one that covers whole paragraphs or list items.";

/** `replace_text`: puts `markdown` in the one place where `find` occurs in the body's Markdown. */
export function replaceText(blocks: Node[], find: string, markdown: string): BlockEdit {
  const pieces = blocks.map((block, i) => (isEmptyParagraph(block) && isEmptyParagraph(blocks[i - 1]) ? "&nbsp;" : render([block])));
  const whole = pieces.join("\n\n");
  // read_page leaves out white space around the body, so find cannot mean it.
  const lead = whole.length - whole.trimStart().length;
  const body = whole.trim();

  let count = 0;
  for (let at = body.indexOf(find); at >= 0; at = body.indexOf(find, at + 1)) count += 1;
  if (count === 0) {
    throw new MutationError(400, "The text you gave to find does not occur in the body of this page; copy it exactly as read_page shows it, including case and Markdown.");
  }
  if (count > 1) throw new MutationError(400, `The text you gave to find occurs ${count} times; include more of the surrounding text so it occurs once.`);

  // The blocks the match touches; a match in the blank line between two blocks touches both.
  let start = lead + body.indexOf(find);
  let from = 0;
  while (start > pieces[from]!.length + 1) start -= pieces[from++]!.length + 2;
  let to = from + 1;
  let length = pieces[from]!.length;
  while (length < start + find.length) length += 2 + pieces[to++]!.length;
  const old = blocks.slice(from, to);
  const source = pieces.slice(from, to).join("\n\n");
  const before = source.slice(0, start);
  const after = source.slice(start + find.length);
  // PG-8: a drawing is only ever inside or outside the match. One that was never saved is not in the Markdown, so nobody meant it.
  let offset = 0;
  old.forEach((block, i) => {
    const [left, right] = [offset, offset + pieces[from + i]!.length];
    offset = right + 2;
    if (block.type.name !== "drawing") return;
    const [inside, outside] = [start <= left && right <= start + find.length, right <= start || start + find.length <= left];
    if (left === right || !(inside || outside)) throw new MutationError(400, DRAWING);
  });

  // The text outside the match must stay as it is; of two ways to do that, the one that gives exactly `markdown` wins.
  const wanted = blankLines(before + markdown + after);
  const [head, tail] = [blankLines(before), blankLines(after)];
  const result = (candidate: Node[] | null) => {
    if (!candidate || !isValid(candidate)) return null;
    const text = blankLines(render(candidate));
    const keepsRest = text.startsWith(head) && text.endsWith(tail) && text.length >= head.length + tail.length;
    return keepsRest ? { blocks: candidate, exact: text === wanted } : null;
  };
  const inline = result(old.length === 1 ? replaceInline(old[0]!, source, start, start + find.length, markdown) : null);
  if (inline?.exact) return { from, to, blocks: inline.blocks };
  // Reading the blocks again as Markdown is only safe if that alone changes nothing.
  const unchanged = parsePiece(source);
  const parsed = unchanged && sameBlocks(unchanged, old.map(asImage)) ? parsePiece(before + markdown + after) : null;
  const reread = result(parsed && keepDrawings(old, parsed));
  const best = reread?.exact ? reread : (inline ?? reread);
  if (!best) throw new MutationError(400, AROUND);
  return { from, to, blocks: best.blocks };
}

/** A character that is in no page: it shows where a place in a block ends up in the block's Markdown. */
const PROBE = "\uE000";

/**
 * Replaces `start`–`end` of a block's Markdown (`source`) inside one paragraph, heading or code block,
 * so everything else in the block stays untouched, also what Markdown cannot say (a space at the end).
 * Null when the match is not inside one text, cuts through formatting, or `markdown` is more than inline text.
 */
function replaceInline(block: Node, source: string, start: number, end: number, markdown: string): Node[] | null {
  if (source.includes(PROBE)) return null;
  if (block.type.name.endsWith("List") && block.childCount > 1) {
    // Only the item with the match is worked on, so a list of thousands of items does not block the server.
    const only = (i: number) => block.type.create(block.attrs.start ? { ...block.attrs, start: (block.attrs.start as number) + i } : block.attrs, block.child(i));
    const items = Array.from({ length: block.childCount }, (_, i) => render([only(i)]));
    let offset = 0;
    const index = items.findIndex((item) => start < offset + item.length + 1 || ((offset += item.length + 1), false));
    if (items.join("\n") === source) {
      const list = index >= 0 && end <= offset + items[index]!.length ? replaceInline(only(index), items[index]!, start - offset, end - offset, markdown) : null;
      return list && [block.copy(block.content.replaceChild(index, list[0]!.child(0)))];
    }
  }
  const doc = schema.node("doc", null, [block]);
  const places: number[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    for (let i = 0; i <= node.content.size; i += 1) places.push(pos + 1 + i);
    return false;
  });
  const probe = (pos: number, marks: readonly Mark[]) => {
    const text = render(doc.replace(pos, pos, new Slice(Fragment.from(schema.text(PROBE, marks)), 0, 0)).content.content.slice());
    return { offset: text.indexOf(PROBE), clean: text.replace(PROBE, "") === source };
  };
  /** The places, with the formatting text there would get, that are at `offset` in the Markdown. */
  const at = (offset: number) => {
    let low = 0;
    let high = places.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (probe(places[middle]!, doc.resolve(places[middle]!).marks()).offset < offset) low = middle + 1;
      else high = middle;
    }
    return places.slice(Math.max(0, low - 1), low + 2).flatMap((pos) => {
      const $pos = doc.resolve(pos);
      const [left, right] = [$pos.nodeBefore?.marks ?? [], $pos.nodeAfter?.marks ?? []];
      return [left, right, left.filter((mark) => mark.isInSet(right)), []]
        .filter((marks, i, all) => all.findIndex((other) => Mark.sameSet(other, marks)) === i)
        .filter((marks) => {
          const { offset: found, clean } = probe(pos, marks);
          return clean && found === offset;
        })
        .map((marks) => ({ $pos, marks }));
    });
  };
  const ends = at(end);
  for (const a of at(start)) {
    const b = ends.find((e) => e.$pos.sameParent(a.$pos) && e.$pos.pos >= a.$pos.pos && Mark.sameSet(e.marks, a.marks));
    if (!b) continue;
    const content = a.$pos.parent.type.spec.code ? (markdown ? [schema.text(markdown)] : []) : parseInline(markdown, a.$pos.parentOffset === 0);
    if (!content) return null;
    const marked = content.map((node) => node.mark(node.marks.reduce((set, mark) => mark.addToSet(set), a.marks)));
    return doc.replace(a.$pos.pos, b.$pos.pos, new Slice(Fragment.from(marked), 0, 0)).content.content.slice();
  }
  return null;
}

/** Markdown as the inside of a line, or null when it is more than that. At the start of a block, "# " and "- " count as such. */
function parseInline(markdown: string, atStart: boolean): Node[] | null {
  const [, lead, core, trail] = markdown.match(/^([ \t]*)([^]*?)([ \t]*)$/)!;
  const space = (text: string | undefined) => (text ? [schema.text(text)] : []);
  if (!core) return space(lead);
  const front = atStart ? "" : "x ";
  const parsed = parse(front + core);
  if (parsed.length !== 1 || parsed[0]!.type.name !== "paragraph") return null;
  return [...space(lead), ...parsed[0]!.content.cut(front.length).content, ...space(trail)];
}

const MAX_HEADINGS = 30;
const short = (text: string) => (text.length > 80 ? `${text.slice(0, 79)}…` : text);

/** `replace_section`: puts `markdown` between a heading and the next heading of the same or a higher level. */
export function replaceSection(blocks: Node[], heading: string, markdown: string): BlockEdit {
  const wanted = heading.trim();
  const headings = blocks.flatMap((block, index) =>
    block.type.name === "heading"
      ? [{ index, level: block.attrs.level as number, text: block.textBetween(0, block.content.size, "", " ").trim(), markdown: render([block]).replace(/^#+/, "").trim() }]
      : [],
  );
  const found = headings.filter((h) => h.text === wanted || h.markdown === wanted);
  if (!headings.length) throw new MutationError(400, "This page has no headings; use replace_text or append.");
  if (!found.length) {
    const names = headings.slice(0, MAX_HEADINGS).map((h) => short(h.text)).join(", ");
    const more = headings.length > MAX_HEADINGS ? ` and ${headings.length - MAX_HEADINGS} more` : "";
    throw new MutationError(400, `No heading '${short(wanted)}' in this page. Headings: ${names}${more}.`);
  }
  if (found.length > 1) {
    throw new MutationError(400, `The heading '${short(wanted)}' occurs ${found.length} times in this page; use replace_text for this change, or rename one of them first.`);
  }
  const { index, level } = found[0]!;
  const to = headings.find((h) => h.index > index && h.level <= level)?.index ?? blocks.length;
  const old = blocks.slice(index + 1, to);
  // PG-8: a drawing that was never saved is not in the Markdown, so nobody meant to remove it.
  const hidden = (node: Node): boolean => (node.type.name === "drawing" ? !drawingPicture(node.attrs) : node.children.some(hidden));
  if (old.some(hidden)) throw new MutationError(400, "This section has a drawing that was never saved, which read_page does not show; use replace_text for the text around it.");
  const added = keepDrawings(old, parse(markdown).filter((block) => !isEmptyParagraph(block)));
  if (!isValid(added)) throw new MutationError(400, "The markdown has an element where a page cannot hold it, such as an image inside a list; put it in a paragraph of its own.");
  return { from: index + 1, to, blocks: added };
}

/**
 * Gives the texts of an element that has the same structure as `node` their new characters; updateYFragment then
 * only has the formatting left to do. New text goes in behind the first character it replaces, not before or after
 * all of them: what a person types at the same moment right before or after the replaced text then keeps its place.
 */
function updateTexts(element: Y.XmlElement, node: Node) {
  const parts: (string | Node)[] = [];
  node.forEach((child) => {
    if (child.isText && typeof parts.at(-1) === "string") parts.push(`${parts.pop() as string}${child.text}`);
    else parts.push(child.isText ? child.text! : child);
  });
  const children = element.toArray();
  if (children.length !== parts.length) return;
  children.forEach((child, i) => {
    const part = parts[i]!;
    if (child instanceof Y.XmlElement && typeof part !== "string" && child.nodeName === part.type.name) updateTexts(child, part);
    if (!(child instanceof Y.XmlText) || typeof part !== "string") return;
    // Whole characters, so an emoji is never cut in half.
    const old = Array.from((child.toDelta() as { insert: string }[]).map((d) => d.insert).join(""));
    const now = Array.from(part);
    const shared = Math.min(old.length, now.length);
    let left = 0;
    while (left < shared && old[left] === now[left]) left += 1;
    let right = 0;
    while (right < shared - left && old[old.length - 1 - right] === now[now.length - 1 - right]) right += 1;
    const removed = old.slice(left, old.length - right);
    const added = now.slice(left, now.length - right).join("");
    const index = old.slice(0, left).join("").length;
    const first = removed[0]?.length ?? 0;
    if (added) child.insert(index + first, added);
    if (removed.length > 1) child.delete(index + first + added.length, removed.slice(1).join("").length);
    if (first) child.delete(index, first);
  });
}

/**
 * Makes an edit in the page body. Blocks outside it keep their Yjs identity, so what people type in
 * them merges; a changed block is updated in place, so only the part of its text that differs changes.
 * Returns false when the edit leaves everything as it was.
 */
export function applyEdit(body: Y.XmlFragment, old: Node[], edit: BlockEdit): boolean {
  let { from, to, blocks } = edit;
  while (from < to && blocks.length && old[from]!.eq(blocks[0]!)) {
    from += 1;
    blocks = blocks.slice(1);
  }
  while (from < to && blocks.length && old[to - 1]!.eq(blocks.at(-1)!)) {
    to -= 1;
    blocks = blocks.slice(0, -1);
  }
  if (from === to && !blocks.length) return false;
  const meta = { mapping: new Map(), isOMark: new Map() };
  blocks.forEach((block, i) => {
    const index = from + i;
    let element = index < to ? (body.get(index) as Y.XmlElement) : null;
    if (element?.nodeName !== block.type.name) {
      if (element) body.delete(index, 1);
      element = new Y.XmlElement(block.type.name);
      body.insert(index, [element]);
    }
    updateTexts(element!, block);
    updateYFragment(body.doc!, element!, block, meta);
  });
  const extra = to - from - blocks.length;
  if (extra > 0) body.delete(from + blocks.length, extra);
  if (!body.length) body.insert(0, [new Y.XmlElement("paragraph")]); // a body has at least one block
  return true;
}
