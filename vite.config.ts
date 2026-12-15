import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The client builds to dist/client, which the server serves in production.
// In development, Vite serves the client and forwards /api to the server, including
// the co-editing WebSocket at /api/collab (CO-1).
// `npm run dev` picks both ports per checkout (scripts/dev.ts); run alone, Vite uses
// 5173 and expects the server on 3000.
// The forwarded requests carry the server's own origin, so Better Auth's origin check
// passes without the server knowing about the dev setup.
const server = `http://localhost:${process.env.SUCTION_SERVER_PORT ?? 3000}`;

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist/client", emptyOutDir: true },
  server: {
    port: Number(process.env.SUCTION_VITE_PORT ?? 5173),
    strictPort: true,
    proxy: {
      "/api": { target: server, headers: { origin: server }, ws: true },
      "/files": { target: server, headers: { origin: server } },
    },
  },
});
