import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        bar: resolve(import.meta.dirname, "bar.html"),
        overlay: resolve(import.meta.dirname, "overlay.html"),
      },
    },
  },
});
