/** PG-5: images are PNG or JPEG, at most 5 MB. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export const IMAGE_LIMIT_MESSAGE = "Only PNG and JPEG images up to 5 MB can be added.";

export type ImageType = "image/png" | "image/jpeg";

/** The type of an image from its first bytes, never from its name or declared type. SVG and everything else gives null. */
export function imageType(bytes: Uint8Array): ImageType | null {
  const starts = (head: number[]) => bytes.length >= head.length && head.every((b, i) => bytes[i] === b);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  return null;
}

/** The URL of a stored image. Page bodies refer to images only by this path. */
export const IMAGE_URL = /^\/files\/([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;
