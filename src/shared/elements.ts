import { textblockTypeInputRule, type Extensions } from "@tiptap/core";
import CodeBlock from "@tiptap/extension-code-block";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import StarterKit from "@tiptap/starter-kit";
import { IMAGE_URL } from "./files.ts";

/** PG-3: three backticks make a code block at once (Tiptap's own rule also wants a space after them). */
const PageCodeBlock = CodeBlock.extend({
  addInputRules() {
    return [...(this.parent?.() ?? []), textblockTypeInputRule({ find: /^```$/, type: this.type })];
  },
});

/**
 * PG-5: images are only ever our own `/files/<id>` URLs. Pasted HTML with any other image
 * (another site, a data: URL) is dropped, so a page cannot load content from elsewhere (SEC-2).
 * In the browser an absolute URL must be on this origin; on the server only paths count.
 */
export const PageImage = Image.extend({
  parseHTML() {
    return [
      {
        tag: "img[src]",
        getAttrs: (element) => {
          const src = (element as HTMLElement).getAttribute("src") ?? "";
          const origin = globalThis.location?.origin ?? "http://localhost";
          try {
            const url = new URL(src, origin);
            return url.origin === origin && IMAGE_URL.test(url.pathname) ? { src: url.pathname } : false;
          } catch {
            return false;
          }
        },
      },
    ];
  },
});

/**
 * PG-2: the elements a page can contain, and nothing else. Anything pasted that is not
 * in this list is dropped by ProseMirror's parser and only its text is kept.
 * Pure schema (no DOM, no Yjs), so the server can use it too. Images are PG-5, code blocks and Markdown PG-3.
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
];
