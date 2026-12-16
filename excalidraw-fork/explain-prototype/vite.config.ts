import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  publicDir: fileURLToPath(new URL("../public", import.meta.url)),
  resolve: { conditions: ["excalidraw-source"] },
  css: { preprocessorOptions: { scss: { api: "modern-compiler" } } },
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5179, strictPort: true },
});
