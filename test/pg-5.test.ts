import assert from "node:assert/strict";
import { test } from "node:test";
import { uuidv7 } from "../src/shared/uuid.ts";
import { addUser, removeUser } from "../src/server/users.ts";
import { sessionCookie, setup, signIn } from "./helpers.ts";

const MB = 1024 * 1024;
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_HEAD = [0xff, 0xd8, 0xff, 0xe0];

/** A buffer that starts with the given magic bytes and is `size` bytes long. */
function image(head: number[], size: number): Buffer {
  const bytes = Buffer.alloc(size, 7);
  Buffer.from(head).copy(bytes);
  return bytes;
}

async function signedIn(email = "pg5@example.org") {
  const instance = setup();
  const password = await addUser(instance.auth, email, "Pia");
  const cookie = sessionCookie(await signIn(instance.app, email, password));
  const upload = (id: string, body: Buffer, type = "application/octet-stream") =>
    instance.app.request(`/api/files/${id}`, { method: "PUT", headers: { cookie, "content-type": type }, body: new Uint8Array(body) });
  const get = (id: string) => instance.app.request(`/files/${id}`, { headers: { cookie } });
  return { ...instance, cookie, upload, get, email };
}

test("PG-5: a PNG and a JPEG up to 5 MB are stored and served at /files/<id> with their type", async () => {
  const { upload, get, db } = await signedIn();
  const png = image(PNG_HEAD, 5 * MB);
  const jpeg = image(JPEG_HEAD, 1000);
  const [pngId, jpegId] = [uuidv7(), uuidv7()];
  assert.equal((await upload(pngId, png, "image/png")).status, 200);
  assert.equal((await upload(jpegId, jpeg, "image/jpeg")).status, 200);

  const servedPng = await get(pngId);
  assert.equal(servedPng.status, 200);
  assert.equal(servedPng.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await servedPng.arrayBuffer()), png);
  const servedJpeg = await get(jpegId);
  assert.equal(servedJpeg.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(Buffer.from(await servedJpeg.arrayBuffer()), jpeg);

  const row = db.prepare("select mime, size, created_by from files where id = ?").get(pngId) as { mime: string; size: number; created_by: string };
  assert.deepEqual([row.mime, row.size], ["image/png", 5 * MB]);
  assert.ok(row.created_by);
  assert.equal((await get(uuidv7())).status, 404);
});

test("PG-5: an image over 5 MB is refused with a message naming the limit", async () => {
  const { upload, db } = await signedIn();
  const id = uuidv7();
  const response = await upload(id, image(PNG_HEAD, 5 * MB + 1), "image/png");
  assert.equal(response.status, 413);
  assert.match(((await response.json()) as { error: string }).error, /5 MB/);
  assert.equal(db.prepare("select 1 from files where id = ?").get(id), undefined);
});

test("PG-5: an SVG or other file is refused by its bytes, even when labelled image/png", async () => {
  const { upload, db } = await signedIn();
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  for (const [body, type] of [
    [svg, "image/png"],
    [svg, "image/svg+xml"],
    [Buffer.from("GIF89a....."), "image/png"],
    [Buffer.from("plain text"), "image/jpeg"],
    [Buffer.alloc(0), "image/png"],
  ] as const) {
    const id = uuidv7();
    const response = await upload(id, body, type);
    assert.equal(response.status, 400);
    assert.match(((await response.json()) as { error: string }).error, /PNG and JPEG.*5 MB/);
    assert.equal(db.prepare("select 1 from files where id = ?").get(id), undefined);
  }
  // An id that is not a UUIDv7 is refused too.
  assert.equal((await upload("not-an-id", image(PNG_HEAD, 100), "image/png")).status, 400);
});

test("PG-5: uploading the same id twice changes nothing", async () => {
  const { upload, db } = await signedIn();
  const id = uuidv7();
  const first = image(PNG_HEAD, 100);
  assert.equal((await upload(id, first, "image/png")).status, 200);
  assert.equal((await upload(id, first, "image/png")).status, 200);
  assert.equal((await upload(id, image(JPEG_HEAD, 50), "image/jpeg")).status, 200);
  const rows = db.prepare("select mime, size from files where id = ?").all(id);
  assert.deepEqual(rows, [{ mime: "image/png", size: 100 }]);
});

test("PG-5: an image survives the deletion of the user who uploaded it", async () => {
  const { upload, db, auth, email } = await signedIn("gone@example.org");
  const id = uuidv7();
  assert.equal((await upload(id, image(PNG_HEAD, 100), "image/png")).status, 200);
  await removeUser(auth, email);
  const row = db.prepare("select created_by from files where id = ?").get(id) as { created_by: string | null };
  assert.equal(row.created_by, null);
  assert.equal((db.prepare("select size from files where id = ?").get(id) as { size: number } | undefined)?.size, 100);
});
