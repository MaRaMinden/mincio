import { HocuspocusProvider } from "@hocuspocus/provider";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useState } from "react";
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
    setProvider(p);
    return () => p.destroy();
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
