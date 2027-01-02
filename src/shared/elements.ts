import { Node, textblockTypeInputRule, type Extensions } from "@tiptap/core";
import CodeBlock from "@tiptap/extension-code-block";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import StarterKit from "@tiptap/starter-kit";
import { DRAWING_ALT, drawingPicture, isScene } from "./drawings.ts";
import { IMAGE_URL } from "./files.ts";
import { uuidv7 } from "./uuid.ts";

/**
 * PG-2: an editor deletes the elements it does not know from the pages it opens, for everyone. So the editor names this
 * number when it connects, and the server closes the connection of a tab that is older. Raise it with every new
 * element, mark or attribute. 1: drawings (PG-8).
 */
export const ELEMENTS_VERSION = 1;

/** PG-3: three backticks make a code block at once (Tiptap's own rule also wants a space after them). */
const PageCodeBlock = CodeBlock.extend({
  addInputRules() {
    return [...(this.parent?.() ?? []), textblockTypeInputRule({ find: /^```$/, type: this.type })];
  },
});

/** The `/files/<id>` path of an image URL, or null. In the browser an absolute URL must be on this origin; on the server only paths count. */
function ownImage(src: string | null): string | null {
  const origin = globalThis.location?.origin ?? "http://localhost";
  try {
    const url = new URL(src ?? "", origin);
    return url.origin === origin && IMAGE_URL.test(url.pathname) ? url.pathname : null;
  } catch {
    return null;
  }
}

/**
 * PG-5: images are only ever our own `/files/<id>` URLs. Pasted HTML with any other image
 * (another site, a data: URL) is dropped, so a page cannot load content from elsewhere (SEC-2).
 */
export const PageImage = Image.extend({
  parseHTML() {
    return [
      {
        tag: "img[src]",
        getAttrs: (element) => {
          const src = ownImage((element as HTMLElement).getAttribute("src"));
          return src ? { src } : false;
        },
      },
    ];
  },
});

/**
 * PG-8: a drawing: its picture (`src`, a stored image like PG-5's) and what it is made of (`scene`,
 * src/shared/drawings.ts), both null until it is saved. `id` names it while someone edits it; HTML is only
 * read on a paste, so what is read from there gets an id of its own. In Markdown it is an image, and Markdown never
 * creates one.
 */
export const DrawingNode = Node.create({
  name: "drawing",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    return { id: { default: null }, src: { default: null }, scene: { default: null } };
  },
  parseHTML() {
    return [
      {
        tag: 'div[data-type="drawing"]',
        getAttrs: (element) => {
          const [picture, scene] = ["data-src", "data-scene"].map((name) => (element as HTMLElement).getAttribute(name));
          const src = ownImage(picture);
          if ((picture && !src) || (scene && !isScene(scene))) return false;
          return { id: uuidv7(), src, scene: scene || null };
        },
      },
    ];
  },
  renderHTML({ node }) {
    const src = drawingPicture(node.attrs);
    // Pasted into another app, it is its picture.
    return ["div", { "data-type": "drawing", "data-src": src, "data-scene": node.attrs.scene }, ...(src ? [["img", { src, alt: DRAWING_ALT }] as const] : [])];
  },
  renderText: ({ node }) => drawingMarkdown(node.attrs),
  renderMarkdown: (node) => drawingMarkdown(node.attrs),
});

function drawingMarkdown(attrs: Record<string, unknown> | undefined): string {
  const src = drawingPicture(attrs);
  return src ? `![${DRAWING_ALT}](${src})` : "";
}

/**
 * PG-2: the elements a page can contain, and nothing else. Anything pasted that is not
 * in this list is dropped by ProseMirror's parser and only its text is kept.
 * Pure schema (no DOM, no Yjs), so the server can use it too. Images are PG-5, drawings PG-8, code blocks and Markdown PG-3.
 */
export const elementExtensions: Extensions = [
  // Collaboration brings its own undo history. Quotes, strike-through, underline and inline code are out of scope.
  StarterKit.configure({
    undoRedo: false,
    blockquote: false,
    strike: false,
    underline: false,
    code: false,
    codeBlock: false,
    heading: { levels: [1, 2, 3] },
    link: {
      openOnClick: true,
      autolink: true,
      linkOnPaste: true,
      defaultProtocol: "https",
      HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
    },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  PageCodeBlock,
  PageImage,
  DrawingNode,
];
