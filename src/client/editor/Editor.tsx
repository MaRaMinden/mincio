import { HocuspocusProvider } from "@hocuspocus/provider";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useState } from "react";
import { setCollabOnline } from "../connection.ts";
import { editorExtensions } from "./extensions.ts";

type User = { id: string; name: string };

/** CO-1: the collaborative page body. Loaded as its own chunk when a page opens (NF-1). */
export default function Editor({ pageId, user }: { pageId: string; user: User }) {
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
      } else if (status === "disconnected" && wasConnected) setCollabOnline(false);
    });
    setProvider(p);
    return () => {
      p.destroy();
      setCollabOnline(true);
    };
  }, [pageId]);

  return provider ? <Body provider={provider} user={user} /> : null;
}

function Body({ provider, user }: { provider: HocuspocusProvider; user: User }) {
  const editor = useEditor(
    {
      extensions: editorExtensions({ provider, user }),
      editorProps: {
        attributes: { role: "textbox", "aria-label": "Page body", "aria-multiline": "true", class: "editor" },
      },
    },
    [provider],
  );
  return <EditorContent editor={editor} />;
}
