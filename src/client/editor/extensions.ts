import type { HocuspocusProvider } from "@hocuspocus/provider";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import Image from "@tiptap/extension-image";
import { Extension, type Extensions } from "@tiptap/react";
import { Plugin } from "@tiptap/pm/state";
import { elementExtensions } from "../../shared/elements.ts";
import { PageLinks } from "./page-links.ts";
import { IMAGE_URL } from "../../shared/files.ts";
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

/**
 * PG-5: images are only ever our own `/files/<id>` URLs. Pasted HTML with any other image
 * (another site, a data: URL) is dropped, so a page cannot load content from elsewhere (SEC-2).
 */
const PageImage = Image.extend({
  parseHTML() {
    return [
      {
        tag: "img[src]",
        getAttrs: (element) => {
          const src = (element as HTMLElement).getAttribute("src") ?? "";
          try {
            const url = new URL(src, location.origin);
            return url.origin === location.origin && IMAGE_URL.test(url.pathname) ? { src: url.pathname } : false;
          } catch {
            return false;
          }
        },
      },
    ];
  },
});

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
 * The one place where the editor's extensions are registered. Later issues add theirs
 * here: the full element list (PG-2), Markdown input (PG-3), @-links (PG-4), images (PG-5).
 */
export function editorExtensions({ provider, user, navigate }: { provider: HocuspocusProvider; user: { id: string; name: string }; navigate: (href: string) => void }): Extensions {
  return [
    // PG-2: the elements a page can hold.
    ...elementExtensions,
    // PG-4: @-links, page URLs pasted as links, and in-app navigation on /p/ links.
    PageLinks.configure({ navigate }),
    // PG-5: images.
    PageImage,
    ImageFiles,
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
