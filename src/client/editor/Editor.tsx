import { HocuspocusProvider } from "@hocuspocus/provider";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import { checkSession } from "../api.ts";
import { setCollabOnline } from "../connection.ts";
import { editorExtensions } from "./extensions.ts";

type User = { id: string; name: string };

/** CO-1: the collaborative page body. Loaded as its own chunk when a page opens (NF-1). */
export default function Editor({ pageId, user, navigate }: { pageId: string; user: User; navigate: (href: string) => void }) {
  const [provider, setProvider] = useState<HocuspocusProvider | null>(null);

  useEffect(() => {
    const p = new HocuspocusProvider({
      url: `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/collab`,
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

  return provider ? <Body provider={provider} user={user} navigate={navigate} pageId={pageId} /> : null;
}

function Body({ provider, user, navigate, pageId }: { provider: HocuspocusProvider; user: User; navigate: (href: string) => void; pageId: string }) {
  // The editor is not rebuilt when the router hands us a new navigate function.
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const editor = useEditor(
    {
      extensions: editorExtensions({ provider, user, pageId, navigate: (href) => navigateRef.current(href) }),
      editorProps: {
        attributes: { role: "textbox", "aria-label": "Page body", "aria-multiline": "true", class: "editor" },
      },
    },
    [provider],
  );
  return <EditorContent editor={editor} />;
}
