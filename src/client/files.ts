// PG-5: uploading an image. The bytes go to PUT /api/files/<id> (a raw body, not the mutation
// queue, see CO-4 in SPEC.md); the client makes the id, so a repeated upload changes nothing.
import { IMAGE_LIMIT_MESSAGE, imageType, MAX_IMAGE_BYTES } from "../shared/files.ts";
import { uuidv7 } from "../shared/uuid.ts";
import { checkSession } from "./api.ts";
import { showError } from "./tree.ts";

/**
 * Checks the file (type from its bytes, size), uploads it and returns the URL to show it at.
 * On a refusal it shows the message and returns null.
 */
export async function uploadImage(file: File): Promise<string | null> {
  if (file.size > MAX_IMAGE_BYTES) return refuse(IMAGE_LIMIT_MESSAGE);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!imageType(bytes)) return refuse(IMAGE_LIMIT_MESSAGE);
  const id = uuidv7();
  try {
    const response = await fetch(`/api/files/${id}`, {
      method: "PUT",
      headers: { "content-type": file.type || "application/octet-stream" },
      body: bytes,
      credentials: "same-origin",
    });
    if (!response.ok) {
      if (response.status === 401) {
        await checkSession();
        return refuse("You were signed out. The image was not saved.");
      }
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      return refuse(response.status < 500 && body?.error ? body.error : "The image could not be saved. Check your connection and try again.");
    }
  } catch {
    return refuse("The image could not be saved. Check your connection and try again.");
  }
  return `/files/${id}`;
}

function refuse(message: string): null {
  showError(message);
  return null;
}
