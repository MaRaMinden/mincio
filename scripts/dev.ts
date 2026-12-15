// `npm run dev`: the server (restarts when its files change) and Vite (reloads the
// browser when client files change) in one terminal. Ctrl+C stops both.
import { spawn } from "node:child_process";

const children = [
  spawn("node", ["--watch", "src/server/main.ts"], { stdio: "inherit" }),
  spawn("npx", ["vite"], { stdio: "inherit" }),
];
const stop = () => {
  for (const child of children) child.kill("SIGTERM");
  process.exit();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const child of children) child.on("exit", stop);
