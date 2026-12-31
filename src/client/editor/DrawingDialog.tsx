import type { HocuspocusProvider } from "@hocuspocus/provider";
import { NodeSelection, Selection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MAX_SCENE_BYTES, sceneBytes } from "../../shared/drawings.ts";
import { MAX_IMAGE_BYTES } from "../../shared/files.ts";
import { uuidv7 } from "../../shared/uuid.ts";
import { isOffline, useOffline } from "../connection.ts";
import { uploadImage } from "../files.ts";
import { dismissError, showError, useTree } from "../tree.ts";
import type { DrawingCanvasHandle } from "./DrawingCanvas.tsx";
import { claim, isBefore, otherEditor, ownClaim, release } from "./drawing-lock.ts";

class OwnFontFace extends FontFace {
  constructor(family: string, source: string | BufferSource, descriptors?: FontFaceDescriptors) {
    const own = (part: string) => !/^url\("?https?:/.test(part) || part.includes(`(${location.origin}/`);
    super(family, typeof source === "string" ? source.split(", ").filter(own).join(", ") : source, descriptors);
  }
}

/**
 * Excalidraw is a chunk of its own, loaded when a drawing is opened (NF-1). Its fonts come from here; it also names a
 * CDN for each of them, which the browser would refuse (SEC-2) with an error per font, so those sources are left out.
 */
function loadCanvas() {
  (window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = import.meta.env.DEV ? "/node_modules/@excalidraw/excalidraw/dist/prod/" : "/excalidraw/";
  window.FontFace = OwnFontFace;
  return import("./DrawingCanvas.tsx");
}

/** The drawing with this id, wherever it is in the page now. */
function findDrawing({ state }: Editor, id: string) {
  let found: { pos: number; end: number; src: string | null; scene: string | null } | null = null;
  state.doc.descendants((node, pos) => {
    if (node.type.name === "drawing" && node.attrs.id === id) found ??= { pos, end: pos + node.nodeSize, src: node.attrs.src, scene: node.attrs.scene };
    return !found && !node.isTextblock;
  });
  return found as { pos: number; end: number; src: string | null; scene: string | null } | null;
}

type Props = { id: string; editor: Editor; provider: HocuspocusProvider; onClose: () => void };

/** PG-8: a drawing, open full screen. While it is open, the others see who edits it (drawing-lock.ts). */
export function DrawingDialog({ id, editor, provider, onClose }: Props) {
  const awareness = provider.awareness!;
  const offline = useOffline();
  const { error } = useTree();
  const [opened] = useState(() => findDrawing(editor, id));
  const [Canvas, setCanvas] = useState<(typeof import("./DrawingCanvas.tsx"))["default"] | null>(null);
  const [saving, setSaving] = useState(false);
  const canvas = useRef<DrawingCanvasHandle>(null);
  // Nothing is lost before the first click or key.
  const touched = useRef(false);
  const warned = useRef(false);
  const closed = useRef(false);

  // The app behind is out of reach meanwhile, for the keyboard and screen readers too.
  useLayoutEffect(() => {
    const root = document.getElementById("root")!;
    root.inert = true;
    return () => void (root.inert = false);
  }, []);

  useEffect(() => {
    closed.current = false;
    loadCanvas().then(
      (module) => !closed.current && setCanvas(() => module.default),
      () => !closed.current && close("The drawing editor could not be loaded. Check your connection and try again."),
    );
    return () => void (closed.current = true);
  }, []);

  /** Closes the drawing editor and shows the message, if any, on the page. */
  function close(message?: string) {
    onClose();
    if (message) showError(message);
    else dismissError();
  }

  /** Back in the page: with the cursor behind the drawing after Done, with the drawing selected (for Delete) after Cancel. */
  function backToPage(at: "after" | "drawing", drawing = id) {
    setTimeout(() => {
      if (editor.isDestroyed) return;
      const { view, state } = editor;
      const found = findDrawing(editor, drawing);
      const selection = found && (at === "after" ? Selection.findFrom(state.doc.resolve(found.end), 1, true) : NodeSelection.create(state.doc, found.pos));
      view.focus();
      if (selection) view.dispatch(state.tr.setSelection(selection));
    });
  }

  // The claim on the drawing. It is given up with the connection and made anew after it, so whoever took over keeps it.
  useEffect(() => {
    const settle = () => {
      if (isOffline() || !provider.synced) return release(awareness);
      const other = otherEditor(awareness, id);
      const mine = ownClaim(awareness, id);
      if (!other || (mine && isBefore(mine, other))) {
        if (!mine) claim(awareness, id);
        if (!other && warned.current) dismissError();
        if (!other) warned.current = false;
      } else if (!touched.current) {
        release(awareness);
        close(`${other.name} is already editing this drawing.`);
      } else {
        release(awareness);
        if (!warned.current) showError(`${other.name} is editing this drawing too. Done adds yours as a new drawing below it.`);
        warned.current = true;
      }
    };
    settle();
    awareness.on("change", settle);
    provider.on("synced", settle);
    return () => {
      awareness.off("change", settle);
      provider.off("synced", settle);
      release(awareness);
    };
  }, [awareness, provider, id, offline]);

  async function done() {
    if (!canvas.current || !touched.current) return cancel();
    const refuse = (message: string) => {
      showError(`${message} The drawing is still open.`);
      setSaving(false);
    };
    const offlineNow = () => isOffline() || !provider.synced;
    const OFFLINE = "You are offline, so it was not saved. Press Done again once the connection is back.";
    if (offlineNow()) return refuse(OFFLINE);
    dismissError();
    setSaving(true);
    let saved: { src: string | null; scene: string | null } = { src: null, scene: null };
    try {
      const result = await canvas.current.export();
      // Nothing changed. A new picture for the same scene would come apart from it when someone undoes an earlier change.
      if (result && opened?.src && result.scene === opened.scene) return cancel();
      if (result) {
        if (sceneBytes(result.scene) > MAX_SCENE_BYTES) return refuse("This drawing is over 1 MB, so it was not saved. Remove something from it.");
        if (result.png.size > MAX_IMAGE_BYTES) return refuse("The picture of this drawing is over 5 MB, so it was not saved. Remove something from it.");
        const src = await uploadImage(new File([result.png], "drawing.png", { type: "image/png" }));
        // uploadImage() has said why.
        if (!src) return setSaving(false);
        saved = { src, scene: result.scene };
      }
    } catch (e) {
      console.error(e);
      return refuse("The picture of this drawing could not be made, so it was not saved.");
    }
    // Closed meanwhile (the page was left), or the connection went during the upload.
    if (closed.current || editor.isDestroyed) return;
    if (offlineNow()) return refuse(OFFLINE);
    save(saved);
  }

  /** Puts the drawing into the page, in one undo step. It never overwrites what someone else did to it meanwhile. */
  function save(attrs: { src: string | null; scene: string | null }) {
    const { state, view, schema } = editor;
    const now = findDrawing(editor, id);
    const [other, mine] = [otherEditor(awareness, id), ownClaim(awareness, id)];
    const ours = now && now.src === opened?.src && now.scene === opened.scene && (!other || (mine && isBefore(mine, other)));
    // Nothing is left of a drawing that was emptied, so there is nothing to add next to theirs.
    if (!ours && !attrs.src) return cancel();
    const newId = uuidv7();
    const { undoManager } = yUndoPluginKey.getState(state) ?? {};
    undoManager?.stopCapturing();
    if (ours) view.dispatch(state.tr.setNodeMarkup(now.pos, undefined, { id, ...attrs }));
    else view.dispatch(state.tr.insert(now?.end ?? state.doc.content.size, schema.nodes.drawing!.create({ id: newId, ...attrs })));
    undoManager?.stopCapturing();
    if (ours) close();
    else if (now) close("Someone else changed this drawing meanwhile, so yours was added below it.");
    else close("This drawing was deleted meanwhile, so yours was added at the end of the page.");
    backToPage("after", ours ? id : newId);
  }

  function cancel() {
    close();
    backToPage("drawing");
  }

  return createPortal(
    <div className="drawing-dialog" role="dialog" aria-modal="true" aria-label="Edit drawing">
      <div className="drawing-dialog-bar">
        {error && <p className="error" role="alert">{error}</p>}
        <button type="button" className="btn" onClick={cancel} disabled={saving}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void done()} disabled={saving || !Canvas}>
          Done
        </button>
      </div>
      <div
        className="drawing-dialog-canvas"
        inert={saving}
        onPointerDownCapture={() => void (touched.current = true)}
        onKeyDownCapture={() => void (touched.current = true)}
      >
        {Canvas ? <Canvas ref={canvas} scene={opened?.scene ?? null} /> : <p className="muted">Loading…</p>}
      </div>
    </div>,
    document.body,
  );
}
