import { readFileSync } from "node:fs";
import { join } from "node:path";

/** REL-1: the build's version. The Docker build writes the release tag into package.json; source checkouts say 0.0.0. */
export const VERSION: string = (
  JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "package.json"), "utf8")) as { version: string }
).version;
