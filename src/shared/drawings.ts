import { IMAGE_URL } from "./files.ts";

/** PG-8: what a drawing is made of is stored with it, up to 1 MB. */
export const MAX_SCENE_BYTES = 1024 * 1024;

/** A drawing's scene is JSON: `elements` in Excalidraw's format and `background`, the colour of its canvas. */
export type Scene = { elements: Record<string, unknown>[]; background?: string };

/** Reads a stored scene, or gives null when it is not one. */
export function parseScene(scene: unknown): Scene | null {
  if (typeof scene !== "string") return null;
  try {
    const { elements, background } = JSON.parse(scene) as { elements?: unknown; background?: unknown };
    if (!Array.isArray(elements)) return null;
    return { elements: elements.filter((e) => typeof e === "object" && e !== null), ...(typeof background === "string" ? { background } : {}) };
  } catch {
    return null;
  }
}

/** The bytes a scene takes up. */
export const sceneBytes = (scene: string) => new TextEncoder().encode(scene).length;

/** Can this be stored as a drawing's scene: well-formed and at most 1 MB? */
export function isScene(scene: string): boolean {
  return sceneBytes(scene) <= MAX_SCENE_BYTES && parseScene(scene) !== null;
}

/** SE-1: the text labels of a drawing, as they were typed (`text` also has the line breaks of the box around it). */
export function sceneLabels(scene: unknown): string[] {
  return (parseScene(scene)?.elements ?? [])
    .filter((e) => e.type === "text" && !e.isDeleted)
    .map((e) => e.originalText ?? e.text)
    .filter((text): text is string => typeof text === "string" && text.trim() !== "");
}

export const DRAWING_ALT = "Drawing";

/** The URL of a drawing's picture, or null when it was never saved. */
export function drawingPicture(attrs: Record<string, unknown> | undefined): string | null {
  const src = attrs?.src;
  return typeof src === "string" && IMAGE_URL.test(src) ? src : null;
}
