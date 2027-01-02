import react from "@vitejs/plugin-react";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";

// The client builds to dist/client, which the server serves in production.
// In development, Vite serves the client and forwards /api to the server, including
// the co-editing WebSocket at /api/collab (CO-1).
// `npm run dev` picks both ports per checkout (scripts/dev.ts); run alone, Vite uses
// 5173 and expects the server on 3000.
// /mcp and /.well-known (OAuth discovery for AI apps, AI-2) are forwarded too: in `npm run dev`
// PUBLIC_URL is the Vite URL, because the sign-in and consent pages are served here.
// The forwarded requests carry PUBLIC_URL as their origin (the server's own URL when run alone),
// so Better Auth's origin check passes without the server knowing about the dev setup.
const server = `http://localhost:${process.env.MINCIO_SERVER_PORT ?? 3000}`;
const origin = process.env.PUBLIC_URL ?? server;
const forward = { target: server, headers: { origin } };

/** PG-8: the drawing editor loads its fonts by path (src/client/editor/DrawingDialog.tsx), so the build gets a copy of them. */
const drawingFonts: Plugin = {
  name: "drawing-fonts",
  apply: "build",
  writeBundle({ dir }) {
    cpSync(join(import.meta.dirname, "node_modules/@excalidraw/excalidraw/dist/prod/fonts"), join(dir!, "excalidraw/fonts"), { recursive: true });
  },
};

export default defineConfig({
  plugins: [react(), drawingFonts],
  // PG-8: Excalidraw can turn Mermaid text into drawings, which v1 does not need; it would add several MB to the build.
  resolve: { alias: { "@excalidraw/mermaid-to-excalidraw": join(import.meta.dirname, "src/client/editor/no-mermaid.ts") } },
  build: { outDir: "dist/client", emptyOutDir: true },
  server: {
    port: Number(process.env.MINCIO_VITE_PORT ?? 5173),
    strictPort: true,
    proxy: { "/api": { ...forward, ws: true }, "/files": forward, "/mcp": forward, "/.well-known": forward },
  },
});
