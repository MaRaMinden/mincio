import type { Extensions } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import StarterKit from "@tiptap/starter-kit";

/**
 * PG-2: the elements a page can contain, and nothing else. Anything pasted that is not
 * in this list is dropped by ProseMirror's parser and only its text is kept.
 * Pure schema (no DOM, no Yjs), so the server can use it too. Images come with PG-5.
 */
export const elementExtensions: Extensions = [
  // Collaboration brings its own undo history. Quotes, strike-through, underline and inline code are out of scope.
  StarterKit.configure({
    undoRedo: false,
    blockquote: false,
    strike: false,
    underline: false,
    code: false,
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
];
