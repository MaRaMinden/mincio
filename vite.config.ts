import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The client builds to dist/client, which the server serves in production.
// In development, Vite serves the client and forwards /api to the server on port 3000,
// including the co-editing WebSocket at /api/collab (CO-1).
// The forwarded requests carry the server's own origin, so Better Auth's origin check
// passes without the server knowing about the dev setup.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist/client", emptyOutDir: true },
  server: {
    proxy: { "/api": { target: "http://localhost:3000", headers: { origin: "http://localhost:3000" }, ws: true } },
  },
});
