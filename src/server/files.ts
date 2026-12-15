import type { ImageType } from "../shared/files.ts";
import type { DB } from "./db.ts";

/** PG-5: stores an image. Idempotent: a second upload with the same id changes nothing (CO-4). */
export function storeFile(db: DB, id: string, bytes: Uint8Array, mime: ImageType, userId: string) {
  db.prepare("insert into files (id, data, mime, size, created_by, created_at) values (?, ?, ?, ?, ?, ?) on conflict (id) do nothing").run(
    id,
    bytes,
    mime,
    bytes.length,
    userId,
    new Date().toISOString(),
  );
}

export function readFile(db: DB, id: string): { data: Buffer; mime: string } | undefined {
  return db.prepare("select data, mime from files where id = ?").get(id) as { data: Buffer; mime: string } | undefined;
}
