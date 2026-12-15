import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { markdownToDoc } from "../../shared/markdown.ts";

/** Does plain text look like Markdown (a block marker at a line start, or **bold**, *italic*, a link)? */
const LOOKS_LIKE_MARKDOWN = /^(#{1,6} |[-*+] |\d+\. |- \[[ xX]\] |```|---\s*$|\|.*\|)|\*\*[^*\n]+\*\*|(^|[^*])\*[^*\s][^*\n]*\*|\[[^\]\n]+\]\([^)\n]+\)/m;

/**
 * PG-3: pasting plain text that is Markdown turns it into PG-2 elements. Pastes that carry
 * HTML (from a web page or another editor) keep going through the element list's own parser.
 */
export const MarkdownPaste = Extension.create({
  name: "markdownPaste",
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        props: {
          handlePaste(_view, event) {
            const data = event.clipboardData;
            const text = data?.getData("text/plain") ?? "";
            if (!data || data.getData("text/html") || data.files.length || !LOOKS_LIKE_MARKDOWN.test(text)) return false;
            event.preventDefault();
            editor.chain().focus().insertContent(markdownToDoc(text).content ?? []).run();
            return true;
          },
        },
      }),
    ];
  },
});
