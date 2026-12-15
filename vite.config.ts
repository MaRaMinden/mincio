import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The client builds to dist/client, which the server serves in production.
// In development, Vite serves the client and forwards /api to the server on port 3000.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist/client", emptyOutDir: true },
  server: { proxy: { "/api": "http://localhost:3000" } },
});
