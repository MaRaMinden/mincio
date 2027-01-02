import { Excalidraw, exportToBlob, MainMenu } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { useImperativeHandle, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type Ref } from "react";
import { parseScene, type Scene } from "../../shared/drawings.ts";
import { showError } from "../tree.ts";

/** What Done saves: the scene as it is stored and its picture, or null for a drawing with nothing in it. */
export type DrawingCanvasHandle = { export: () => Promise<{ scene: string; png: Blob } | null> };

/** The parts of Excalidraw's own types used here: its package has them in a form our TypeScript settings read as `any`. */
type Api = { getSceneElements: () => Scene["elements"]; getAppState: () => { viewBackgroundColor: string } };
type Pasted = { elements?: Scene["elements"]; files?: unknown };

/** What a drawing can hold: no images and nothing that loads another site. */
const ELEMENTS = new Set<unknown>(["rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "text", "frame"]);
const allowed = (elements: Scene["elements"]) => elements.filter((e) => ELEMENTS.has(e.type)).map((e) => (e.link ? { ...e, link: null } : e));

/** The longest side of a picture in pixels; phones cannot draw much larger ones. */
const MAX_SIDE = 4096;

const UI_OPTIONS = {
  tools: { image: false },
  canvasActions: { export: false, loadScene: false, saveToActiveFile: false, saveAsImage: false, toggleTheme: false },
} as const;

/** Files are not dropped into a drawing, and a browser must not open them instead. */
function refuseDrop(event: DragEvent) {
  event.preventDefault();
  event.stopPropagation();
}

/** Excalidraw refuses images as well, but its message cannot be closed with the keyboard. */
function refuseImages(event: ClipboardEvent) {
  if (!event.clipboardData.files.length) return;
  event.preventDefault();
  event.stopPropagation();
  showError("A drawing cannot hold images, so nothing was pasted.");
}

/** The frame tool is hidden in app.css, but its key would still pick it. */
function refuseFrames(event: KeyboardEvent) {
  if (event.key.toLowerCase() !== "f" || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  if (!(event.target as Element).matches("input, textarea")) event.stopPropagation();
}

/**
 * PG-8: Excalidraw with what a page's drawing needs: shapes, arrows, lines, free drawing and text. What it has no
 * option for (library, embeds, links to its own sites) is hidden in app.css.
 */
export default function DrawingCanvas({ scene, ref }: { scene: string | null; ref: Ref<DrawingCanvasHandle> }) {
  const api = useRef<Api>(null);
  const [initialData] = useState(() => {
    const stored = parseScene(scene);
    return {
      elements: allowed(stored?.elements ?? []),
      appState: stored?.background ? { viewBackgroundColor: stored.background } : {},
      scrollToContent: true,
    };
  });

  useImperativeHandle(ref, () => ({
    async export() {
      const elements = allowed(api.current!.getSceneElements());
      if (!elements.length) return null;
      const { viewBackgroundColor } = api.current!.getAppState();
      const png = await exportToBlob({
        elements,
        appState: { exportBackground: true, viewBackgroundColor },
        files: null,
        getDimensions: (width: number, height: number) => {
          const scale = Math.min(2, MAX_SIDE / Math.max(width, height));
          return { width: width * scale, height: height * scale, scale };
        },
      });
      return { scene: JSON.stringify({ elements, background: viewBackgroundColor }), png };
    },
  }));

  return (
    <div className="drawing-canvas" onDragOverCapture={refuseDrop} onDropCapture={refuseDrop} onPasteCapture={refuseImages} onKeyDownCapture={refuseFrames}>
      <Excalidraw
        excalidrawAPI={(value: Api) => void (api.current = value)}
        initialData={initialData}
        UIOptions={UI_OPTIONS}
        langCode="en"
        theme="light"
        autoFocus
        aiEnabled={false}
        validateEmbeddable={false}
        onPaste={(data: Pasted) => {
          delete data.files;
          if (!data.elements) return true;
          data.elements = allowed(data.elements);
          return data.elements.length > 0;
        }}
      >
        <MainMenu>
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.DefaultItems.Help />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
      </Excalidraw>
    </div>
  );
}
