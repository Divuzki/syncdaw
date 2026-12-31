import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@syncdaw/shared": fileURLToPath(new URL("../shared/src/index.ts", import.meta.url)) } },
  build: { target: "es2022", sourcemap: true },
  server: {
    port: 5173,
    strictPort: true,
    proxy: { "/api": { target: "http://localhost:3001" }, "/socket.io": { target: "http://localhost:3001", ws: true } },
  },
});
