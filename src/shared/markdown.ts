import { getSchema, type JSONContent, type MarkdownLexerConfiguration, type MarkdownToken } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { DRAWING_ALT, drawingPicture } from "./drawings.ts";
import { elementExtensions } from "./elements.ts";
import { IMAGE_URL } from "./files.ts";

/**
 * Tiptap offers every block to the task list, which splits all the text that is left into lines before it
 * looks at the first one: seconds for thousands of paragraphs. This looks at the first one before.
 */
const startsWithTask = /^\s*[-+*]\s+\[[ xX]\]\s/;
const extensions = elementExtensions.map((extension) => {
  const tokenizer = extension.name === "taskList" ? extension.config.markdownTokenizer : undefined;
  if (!tokenizer) return extension;
  const tokenize = (src: string, tokens: MarkdownToken[], lexer: MarkdownLexerConfiguration) => (startsWithTask.test(src) ? tokenizer.tokenize(src, tokens, lexer) : undefined);
  return extension.extend({ markdownTokenizer: { ...tokenizer, tokenize } });
});

/**
 * PG-3: Markdown <-> the editor format (Tiptap JSON), for the editor's paste and for the
 * server (AI-3 `read_page`, AI-5), so nothing here needs a DOM or Yjs.
 * Only the PG-2 elements exist: whatever else Markdown can say becomes plain text.
 */
const manager = new MarkdownManager({ extensions });
const schema = getSchema(elementExtensions);

/**
 * For each opening `*`, `_` or `~` the parser searches the rest of the paragraph for the closing one, so
 * text with thousands of unclosed ones takes seconds. This caps the characters searched per conversion:
 * beyond it, markers stay plain text. Ordinary text of the largest allowed size stays far below.
 */
const MAX_SEARCHED = 1_000_000;
let searched = 0;

type Tokenizer = InstanceType<typeof manager.instance.Tokenizer>;
const { emStrong, del } = manager.instance.Tokenizer.prototype;
const capped = (find: typeof emStrong): typeof emStrong =>
  function (this: Tokenizer, src, masked, before = "") {
    // Not an opening marker: followed by a space, or an underscore inside a word.
    if (!/^([*_~])\1*(?!\1)\S/.test(src) || (src[0] === "_" && /[\p{L}\p{N}]$/u.test(before))) return find.call(this, src, masked, before);
    if (searched > MAX_SEARCHED) return undefined;
    searched += src.length;
    const token = find.call(this, src, masked, before);
    if (token) searched -= src.length - token.raw.length;
    return token;
  };
manager.instance.use({ tokenizer: { emStrong: capped(emStrong), del: capped(del as typeof emStrong) as typeof del } });

const textOf = (node: JSONContent): string =>
  node.type === "text" ? (node.text ?? "") : node.type === "image" ? String(node.attrs?.alt ?? "") : (node.content ?? []).map(textOf).join(node.content?.every((c) => c.type === "text") ? "" : " ");

const isInline = (node: JSONContent) => node.type === "text" || node.type === "hardBreak" || node.type === "image";

/** Replaces a node by the nodes the page can hold: itself if allowed, otherwise its text. */
function restrict(node: JSONContent): JSONContent[] {
  if (node.type === "text") {
    if (!node.text) return [];
    const marks = (node.marks ?? []).filter((m) => schema.marks[m.type]);
    return [marks.length ? { ...node, marks } : { type: "text", text: node.text }];
  }
  const allowed = Boolean(node.type && schema.nodes[node.type]);
  if (node.type === "image") {
    const src = String(node.attrs?.src ?? "");
    if (IMAGE_URL.test(src)) return [node];
    const alt = String(node.attrs?.alt ?? "");
    return alt ? [{ type: "text", text: alt }] : [];
  }
  // PG-8: HTML inside Markdown is read in a browser, but Markdown never creates a drawing.
  if (node.type === "drawing") return restrict({ type: "image", attrs: { src: drawingPicture(node.attrs), alt: DRAWING_ALT } });
  if (allowed) {
    if (!node.content) return [node];
    return [{ ...node, content: node.content.flatMap(restrict) }];
  }
  // Not an element of ours: keep the text, one paragraph per block it contained.
  const children = node.content ?? [];
  if (children.length && children.every(isInline)) {
    const content = children.flatMap(restrict);
    return content.length ? [{ type: "paragraph", content }] : [];
  }
  if (children.length) return children.flatMap(restrict);
  const text = textOf(node) || String((node as { raw?: unknown }).raw ?? "");
  return text.trim() ? [{ type: "paragraph", content: [{ type: "text", text: text.trim() }] }] : [];
}

/**
 * Writes what the parser would lose as plain text first: table rows become one line of
 * cell text each and inline `code` loses its backticks. Fenced code blocks stay as they are.
 */
function plainTextUnsupported(markdown: string): string {
  let fenced = false;
  const out: string[] = [];
  for (const line of markdown.split("\n")) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      out.push(line);
    } else if (fenced) {
      out.push(line);
    } else if (/^\s*\|.*\|\s*$/.test(line)) {
      if (/^[\s|:-]+$/.test(line) && line.includes("-")) continue;
      const cells = line.split("|").map((c) => c.trim()).filter(Boolean);
      out.push(cells.join(" ").replace(/`([^`\n]+)`/g, "$1"), "");
    } else {
      out.push(line.replace(/`([^`\n]+)`/g, "$1"));
    }
  }
  return out.join("\n");
}

/** Markdown text -> a document of PG-2 elements. */
export function markdownToDoc(markdown: string): JSONContent {
  searched = 0;
  const parsed = manager.parse(plainTextUnsupported(markdown));
  const content = (parsed.content ?? []).flatMap(restrict);
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

/** A document of PG-2 elements -> Markdown (`# `, `- `, `1. `, `- [ ] `, fences, `---`, `**`, `*`, links, `![](/files/<id>)`). */
export function docToMarkdown(doc: JSONContent): string {
  return manager.serialize(doc);
}
