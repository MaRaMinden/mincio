import type { HocuspocusProvider } from "@hocuspocus/provider";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import type { Extensions } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { PageLinks } from "./page-links.ts";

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
 * The one place where the editor's extensions are registered. Later issues add theirs
 * here: the full element list (PG-2), Markdown input (PG-3), @-links (PG-4), images (PG-5).
 */
export function editorExtensions({ provider, user, navigate }: { provider: HocuspocusProvider; user: { id: string; name: string }; navigate: (href: string) => void }): Extensions {
  return [
    // Collaboration brings its own undo history. Quotes are out of scope; the
    // remaining PG-2 elements come with PG-2.
    StarterKit.configure({ undoRedo: false, blockquote: false, strike: false, underline: false, code: false, link: { openOnClick: false, autolink: true, linkOnPaste: true } }),
    // PG-4: @-links, page URLs pasted as links, and in-app navigation on /p/ links.
    PageLinks.configure({ navigate }),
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
