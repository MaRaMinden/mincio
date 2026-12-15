// `npm run dev`: the server (restarts when its files change) and Vite (reloads the
// browser when client files change) in one terminal. Ctrl+C stops both.
// Each checkout gets its own two ports, taken from its path, so dev servers in
// parallel worktrees don't collide; DEV_PORT=<n> uses n for the server and n+1 for Vite.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const serverPort =
  Number(process.env.DEV_PORT) || 5000 + 2 * (createHash("sha256").update(root).digest().readUInt16BE(0) % 900);
const vitePort = serverPort + 1;

const env = {
  ...process.env,
  PORT: String(serverPort),
  // AI apps open the sign-in and consent pages at PUBLIC_URL (AI-2), and Vite serves those, so it is the Vite URL.
  PUBLIC_URL: `http://localhost:${vitePort}`,
  SUCTION_SERVER_PORT: String(serverPort),
  SUCTION_VITE_PORT: String(vitePort),
};
const children = [
  spawn("node", ["--watch", "src/server/main.ts"], { stdio: "inherit", env }),
  // Vite runs directly, not through npx, so stopping dev stops Vite too.
  spawn("node", [join(root, "node_modules", "vite", "bin", "vite.js")], { stdio: "inherit", env }),
];
console.log(`\nsuction dev: open http://localhost:${vitePort} (server on ${serverPort})\n`);
const stop = () => {
  for (const child of children) child.kill("SIGTERM");
  process.exit();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const child of children) child.on("exit", stop);
