import type { HocuspocusProvider } from "@hocuspocus/provider";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { Extension, type Extensions } from "@tiptap/react";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { DrawingNode, elementExtensions } from "../../shared/elements.ts";
import { Drawing } from "./Drawing.tsx";
import { MarkdownPaste } from "./markdown-paste.ts";
import { PageLinks } from "./page-links.ts";
import { uploadImage } from "../files.ts";

/** How many cursor colours tokens.css defines (--cursor-1 … --cursor-6). */
const CURSOR_SLOTS = 6;

/** The same user always gets the same cursor colour. */
export function cursorSlot(userId: string): number {
  let hash = 0;
  for (const char of userId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (hash % CURSOR_SLOTS) + 1;
}

function slotOf(user: Record<string, unknown>): string {
  const slot = Number(user.slot);
  return String(Number.isInteger(slot) && slot >= 1 && slot <= CURSOR_SLOTS ? slot : 1);
}

/** PG-5: image files pasted or dropped into the page are uploaded and inserted where they were dropped. */
const ImageFiles = Extension.create({
  name: "imageFiles",
  addProseMirrorPlugins() {
    const editor = this.editor;
    const insert = async (files: File[], at: number | null) => {
      for (const file of files) {
        const src = await uploadImage(file);
        if (!src || editor.isDestroyed) continue;
        const chain = editor.chain().focus();
        (at === null ? chain : chain.setTextSelection(Math.min(at, editor.state.doc.content.size))).setImage({ src }).run();
        at = null;
      }
    };
    return [
      new Plugin({
        props: {
          handlePaste(_view, event) {
            const files = Array.from(event.clipboardData?.files ?? []);
            if (!files.length) return false;
            event.preventDefault();
            void insert(files, null);
            return true;
          },
          handleDrop(view, event) {
            const files = Array.from(event.dataTransfer?.files ?? []);
            if (!files.length) return false;
            event.preventDefault();
            void insert(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null);
            return true;
          },
        },
      }),
    ];
  },
});

/**
 * PG-2: Android keyboards send backspace without a Backspace key, only as a `beforeinput` of type
 * `deleteContentBackward`, and leave the change to the browser. At the start of a text block the
 * browser gets it wrong: in an empty list item Firefox takes the paragraph out of the item (the
 * editor redraws it, so nothing happens), and in a task item Chrome aims at the checkbox's label
 * (the editor's own fallback then deletes a letter of the item above). There we cancel the
 * browser's change and run the editor's Backspace command, as the Backspace key would.
 */
const PhoneBackspace = Extension.create({
  name: "phoneBackspace",
  addProseMirrorPlugins() {
    const backspace = (view: EditorView) => {
      const key = new KeyboardEvent("keydown", { key: "Backspace", code: "Backspace", keyCode: 8 });
      return view.someProp("handleKeyDown", (handle) => handle(view, key)) ?? false;
    };
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            beforeinput(view, event) {
              if (event.inputType !== "deleteContentBackward" || event.isComposing || view.composing) return false;
              const { selection } = view.state;
              if (!(selection instanceof TextSelection) || !selection.$cursor || selection.$cursor.parentOffset > 0) return false;
              if (!backspace(view)) return false;
              event.preventDefault();
              return true;
            },
          },
        },
      }),
    ];
  },
});

/** PG-2: marks the paragraph of an empty body, so CSS can draw the placeholder. The document itself stays empty. */
const EmptyBody = Extension.create({
  name: "emptyBody",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          decorations({ doc }) {
            const first = doc.firstChild;
            if (doc.childCount !== 1 || first?.type.name !== "paragraph" || first.content.size > 0) return null;
            return DecorationSet.create(doc, [Decoration.node(0, first.nodeSize, { class: "is-empty" })]);
          },
        },
      }),
    ];
  },
});

/**
 * The one place where the editor's extensions are registered. Later issues add theirs
 * here: the full element list (PG-2), Markdown input (PG-3), @-links (PG-4), images (PG-5).
 */
export function editorExtensions({ provider, user, pageId, navigate, openDrawing }: { provider: HocuspocusProvider; user: { id: string; name: string }; pageId: string; navigate: (href: string) => void; openDrawing: (id: string) => void }): Extensions {
  return [
    // PG-2: the elements a page can hold.
    ...elementExtensions.filter((extension) => extension !== DrawingNode),
    // PG-8: drawings, with their view on the page and the [draw] shortcut.
    Drawing.configure({ awareness: provider.awareness, open: openDrawing }),
    // PG-4: @-links, page URLs pasted as links, and in-app navigation on /p/ links.
    PageLinks.configure({ navigate, pageId }),
    // PG-5: image files pasted or dropped are uploaded (the image node itself is in the element list).
    ImageFiles,
    // PG-3: pasted Markdown becomes elements.
    MarkdownPaste,
    // PG-2: backspace from phone keyboards at the start of a text block.
    PhoneBackspace,
    // PG-2: the placeholder of an empty body.
    EmptyBody,
    // CO-1: the page body is a Yjs document synced through Hocuspocus.
    Collaboration.configure({ document: provider.document }),
    // CO-1: named cursors. Colours come from tokens (UI-2), so the caret carries a slot, not a colour.
    CollaborationCaret.configure({
      provider,
      user: { name: user.name, slot: cursorSlot(user.id) },
      render: (u) => {
        const caret = document.createElement("span");
        caret.className = "collaboration-carets__caret";
        caret.dataset.slot = slotOf(u);
        const label = document.createElement("span");
        label.className = "collaboration-carets__label";
        label.textContent = String(u.name ?? "");
        caret.append(label);
        return caret;
      },
      selectionRender: (u) => ({ class: "collaboration-carets__selection", "data-slot": slotOf(u) }),
    }),
  ];
}
