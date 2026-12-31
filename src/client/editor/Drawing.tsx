import { InputRule } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { DRAWING_ALT, drawingPicture } from "../../shared/drawings.ts";
import { DrawingNode } from "../../shared/elements.ts";
import { uuidv7 } from "../../shared/uuid.ts";
import { useOffline } from "../connection.ts";
import { useOtherEditor, type Awareness } from "./drawing-lock.ts";

type DrawingOptions = { awareness: Awareness | null; open: (id: string) => void };

/** PG-8: a drawing on the page: its picture, which opens it, and who is editing it. */
function DrawingView({ node, extension }: NodeViewProps) {
  const { awareness, open } = extension.options as DrawingOptions;
  const id = String(node.attrs.id);
  const editedBy = useOtherEditor(awareness!, id);
  const offline = useOffline();
  const src = drawingPicture(node.attrs);
  return (
    // The handle makes a drag move the drawing; without it the browser drags the picture alone, which lands as a plain image.
    <NodeViewWrapper className="drawing" data-drag-handle="">
      {/* The picture has two pixels per point, so it is sharp on phones. `2w` at `1px` says so; with `2x` other screens would take `src` at twice the size. */}
      {src ? <img src={src} srcSet={`${src} 2w`} sizes="1px" alt={DRAWING_ALT} onClick={() => open(id)} /> : <div className="drawing-empty muted">Empty drawing</div>}
      <div className="drawing-actions">
        <button type="button" className="btn" disabled={editedBy !== null || offline} onClick={() => open(id)}>
          Edit drawing
        </button>
        {editedBy !== null && <span className="muted">Being edited by {editedBy}</span>}
      </div>
    </NodeViewWrapper>
  );
}

export const Drawing = DrawingNode.extend<DrawingOptions>({
  addOptions() {
    return { awareness: null, open: () => {} };
  },

  addNodeView() {
    return ReactNodeViewRenderer(DrawingView);
  },

  addInputRules() {
    return [
      // `[draw]` and a space on an empty line, where a page can hold a drawing (not as a list item's first line).
      new InputRule({
        find: /^\[draw\]\s$/i,
        handler: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          const line = $from.parent;
          const index = $from.index(-1);
          if (line.type.name !== "paragraph" || line.content.size !== range.to - range.from || !$from.node(-1).canReplaceWith(index, index + 1, this.type)) return null;
          const id = uuidv7();
          state.tr.replaceWith($from.before(), $from.after(), this.type.create({ id }));
          setTimeout(() => this.options.open(id));
        },
      }),
    ];
  },

  addProseMirrorPlugins() {
    const { type } = this;
    return [
      // A drawing copied by dragging still has the id of the original, which someone may be editing: the copy gets its own.
      // Only the browser that made the change does this, not those that receive it.
      new Plugin({
        appendTransaction(transactions, old, state) {
          if (!transactions.some((tr) => tr.docChanged && !tr.getMeta(ySyncPluginKey))) return null;
          const drawings = (doc: Node) => {
            const found: { id: unknown; pos: number }[] = [];
            doc.descendants((node, pos) => {
              if (node.type === type) found.push({ id: node.attrs.id, pos });
              return !node.isTextblock;
            });
            return found;
          };
          // Where the drawings that were there before are now.
          const before = new Map(drawings(old.doc).map(({ id, pos }) => [id, transactions.reduce((at, tr) => tr.mapping.map(at), pos)]));
          const now = drawings(state.doc);
          const { tr } = state;
          for (const { id, pos } of now) {
            const same = now.filter((other) => other.id === id);
            const original = same.find((other) => other.pos === before.get(id)) ?? same[0]!;
            if (id !== null && pos !== original.pos) tr.setNodeAttribute(pos, "id", uuidv7());
          }
          return tr.docChanged ? tr : null;
        },
      }),
    ];
  },
});
