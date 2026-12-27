import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = fileURLToPath(new URL(".", import.meta.url));
const rootDir = resolve(here);
const docsDir = resolve(here, "../docs");

export default defineConfig({
  root: rootDir,
  base: "./",
  plugins: [react()],
  build: {
    outDir: docsDir,
    emptyOutDir: false,
    manifest: ".vite/screenforge-manifest.json",
    sourcemap: false,
    target: "es2022",
    rollupOptions: {
      input: resolve(rootDir, "index.html"),
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:4190",
    },
  },
});
