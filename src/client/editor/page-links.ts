import { Extension, ReactRenderer } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import Suggestion from "@tiptap/suggestion";
import { displayTitle, pageIdFromUrl, type PageStatus, type TitleHit } from "../../shared/pages.ts";
import { api } from "../api.ts";
import { PageLinkList, type PageLinkListHandle } from "./PageLinkList.tsx";

export type PageLinksOptions = {
  /** Opens an in-app path (React Router), so a click on a page link does not reload the app. */
  navigate: (href: string) => void;
  /** The page being edited, which the @-list leaves out. */
  pageId: string;
};

const MAX_LINK_TEXT = 500;

/** The /p/<id> path of a plain left click on a page link, or null for anything else. */
function pageHref(event: MouseEvent): string | null {
  const anchor = (event.target as HTMLElement | null)?.closest?.("a");
  const href = anchor?.getAttribute("href") ?? "";
  if (!href.startsWith("/p/") || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return null;
  return href;
}

/**
 * PG-4: @-links. Typing @ opens a list of pages; picking one inserts an ordinary link
 * (text: the title now, URL: /p/<id>). Pasting a mincio page URL inserts such a link too,
 * and a click on a /p/ link opens the page inside the app. There is no special node or mark.
 */
export const PageLinks = Extension.create<PageLinksOptions>({
  name: "pageLinks",
  // Before the Link extension's own paste handling, which would link the bare URL.
  priority: 1000,

  addOptions() {
    return { navigate: () => {}, pageId: "" };
  },

  addProseMirrorPlugins() {
    const { editor } = this;
    const navigate = (href: string) => this.options.navigate(href);

    return [
      Suggestion<TitleHit, TitleHit>({
        editor,
        pluginKey: new PluginKey("pageLinkSuggestion"),
        char: "@",
        allowSpaces: true,
        items: ({ query }) => api<{ hits: TitleHit[] }>(`/api/titles?q=${encodeURIComponent(query)}&exclude=${encodeURIComponent(this.options.pageId)}`).then((r) => r.hits).catch(() => []),
        command: ({ editor, range, props: hit }) => {
          editor
            .chain()
            .focus()
            .insertContentAt(range, [
              {
                type: "text",
                text: displayTitle(hit.title).slice(0, MAX_LINK_TEXT),
                marks: [{ type: "link", attrs: { href: `/p/${hit.id}` } }],
              },
              { type: "text", text: " " },
            ])
            .run();
        },
        render: () => {
          let renderer: ReactRenderer<PageLinkListHandle> | null = null;
          const place = (rect: DOMRect | null | undefined) => {
            if (!renderer || !rect) return;
            const el = renderer.element as HTMLElement;
            el.style.left = `${Math.min(rect.left, window.innerWidth - el.offsetWidth - 8)}px`;
            el.style.top = `${rect.bottom + 4}px`;
          };
          return {
            onStart(props) {
              renderer = new ReactRenderer(PageLinkList, { props: { items: props.items, command: props.command }, editor: props.editor });
              const el = renderer.element as HTMLElement;
              el.classList.add("page-link-popup");
              document.body.append(el);
              place(props.clientRect?.());
            },
            onUpdate(props) {
              renderer?.updateProps({ items: props.items, command: props.command });
              place(props.clientRect?.());
            },
            onKeyDown({ event }) {
              return renderer?.ref?.onKeyDown(event) ?? false;
            },
            onExit() {
              renderer?.destroy();
              renderer?.element.remove();
              renderer = null;
            },
          };
        },
      }),

      new Plugin({
        key: new PluginKey("pageLinkPaste"),
        props: {
          handlePaste: (view, event) => {
            const text = event.clipboardData?.getData("text/plain") ?? "";
            const id = pageIdFromUrl(text, location.origin);
            if (!id) return false;
            // The title comes from the server; if it is not found, the text is pasted as it is.
            void api<PageStatus>(`/api/pages/${id}`).then(
              (page) => {
                const link = view.state.schema.marks.link;
                if (!link) return;
                const node = view.state.schema.text(displayTitle(page.title).slice(0, MAX_LINK_TEXT), [link.create({ href: `/p/${id}` })]);
                view.dispatch(view.state.tr.replaceSelectionWith(node, false).scrollIntoView());
              },
              () => view.dispatch(view.state.tr.insertText(text)),
            );
            return true;
          },
          // ProseMirror calls this on mouseup, before Tiptap's Link opens a new tab; handling it here
          // keeps a click on a page link inside this tab (client-side routing). Other links are left alone.
          handleClick: (_view, _pos, event) => {
            const href = pageHref(event);
            if (href === null) return false;
            event.preventDefault();
            navigate(href);
            return true;
          },
          handleDOMEvents: {
            // The anchor's own default (target="_blank") must not run either.
            click: (_view, event) => {
              if (pageHref(event) === null) return false;
              event.preventDefault();
              return true;
            },
          },
        },
      }),
    ];
  },
});
