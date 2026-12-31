import { HocuspocusProvider } from "@hocuspocus/provider";
import { Selection } from "@tiptap/pm/state";
import { EditorContent, useEditor, type Editor as TiptapEditor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import { ELEMENTS_VERSION } from "../../shared/elements.ts";
import { checkSession } from "../api.ts";
import type { BodyFocus } from "../bodyFocus.ts";
import { isOffline, setCollabOnline } from "../connection.ts";
import { dismissError, showError } from "../tree.ts";
import { otherEditor } from "./drawing-lock.ts";
import { DrawingDialog } from "./DrawingDialog.tsx";
import { editorExtensions } from "./extensions.ts";

type User = { id: string; name: string };
type Props = { pageId: string; user: User; navigate: (href: string) => void; focus: BodyFocus | null };

/**
 * PG-2: puts the cursor at the start or end of the body at once. Tiptap's own focus command also
 * focuses a frame later, which would take the cursor back from whatever the user opened meanwhile.
 */
function placeCursor({ view }: TiptapEditor, at: "start" | "end") {
  view.focus();
  const { doc, tr } = view.state;
  view.dispatch(tr.setSelection(at === "start" ? Selection.atStart(doc) : Selection.atEnd(doc)).scrollIntoView());
}

/** CO-1: the collaborative page body. Loaded as its own chunk when a page opens (NF-1). */
export default function Editor({ pageId, user, navigate, focus }: Props) {
  const [provider, setProvider] = useState<HocuspocusProvider | null>(null);

  useEffect(() => {
    const p = new HocuspocusProvider({
      url: `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/collab?elements=${ELEMENTS_VERSION}`,
      name: pageId,
    });
    // CO-2: once connected, a dropped socket means offline; the provider reconnects by itself.
    let wasConnected = false;
    p.on("status", ({ status }: { status: string }) => {
      if (status === "connected") {
        wasConnected = true;
        setCollabOnline(true);
      } else if (status === "disconnected") {
        if (wasConnected) setCollabOnline(false);
        // A refused connection may mean the session ended: the sign-in screen takes over.
        void checkSession();
      }
    });
    setProvider(p);
    return () => {
      p.destroy();
      setCollabOnline(true);
    };
  }, [pageId]);

  return provider ? <Body provider={provider} user={user} navigate={navigate} pageId={pageId} focus={focus} /> : null;
}

function Body({ provider, user, navigate, pageId, focus }: Props & { provider: HocuspocusProvider }) {
  // The editor is not rebuilt when the router hands us a new navigate function.
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  // PG-8: the drawing this browser has open. While offline, or while someone else has it open, it stays closed.
  const [drawing, setDrawing] = useState<string | null>(null);
  const openDrawing = (id: string) => {
    if (isOffline()) return showError("Drawings cannot be opened while you are offline.");
    if (otherEditor(provider.awareness!, id)) return;
    dismissError();
    setDrawing(id);
  };
  const editor = useEditor(
    {
      extensions: editorExtensions({ provider, user, pageId, navigate: (href) => navigateRef.current(href), openDrawing }),
      editorProps: {
        attributes: { role: "textbox", "aria-label": "Page body", "aria-multiline": "true", "aria-placeholder": "Write, or type @ to link a page", class: "editor" },
      },
    },
    [provider],
  );
  // Until the body has arrived from the server, it only looks empty.
  const [synced, setSynced] = useState(provider.synced);
  useEffect(() => {
    const done = () => setSynced(true);
    if (provider.synced) done();
    provider.on("synced", done);
    return () => void provider.off("synced", done);
  }, [provider]);

  // PG-2: Enter in the title puts the cursor at the start of the body.
  useEffect(() => {
    if (!editor || !synced || !focus?.take()) return;
    placeCursor(editor, "start");
  }, [editor, synced, focus]);

  // PG-2: a click anywhere below the text puts the cursor at the end of the body.
  useEffect(() => {
    if (!editor) return;
    const onMouseDown = (e: MouseEvent) => {
      const body = editor.view.dom;
      // Only clicks on the body itself or on what surrounds it, not on anything beside or above it.
      if (e.button !== 0 || !(e.target instanceof Node) || !e.target.contains(body)) return;
      if (e.clientY <= (body.lastElementChild ?? body).getBoundingClientRect().bottom) return;
      e.preventDefault();
      placeCursor(editor, "end");
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [editor]);

  return (
    <>
      <EditorContent editor={editor} className={synced ? "editor-synced" : undefined} />
      {editor && drawing && <DrawingDialog key={drawing} id={drawing} editor={editor} provider={provider} onClose={() => setDrawing(null)} />}
    </>
  );
}
