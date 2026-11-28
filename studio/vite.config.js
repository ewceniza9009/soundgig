import { defineConfig } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopStub = path.resolve(__dirname, "src/shims/desktop-stubs.js");

export default defineConfig({
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 3000,
    strictPort: true,
  },
  resolve: {
    alias: {
      "@capacitor/core": desktopStub,
      "@capacitor/app": desktopStub,
      "@capacitor-community/keep-awake": desktopStub,
      "@capacitor/filesystem": desktopStub,
      "@capacitor/share": desktopStub,
      "soundfont-player": desktopStub,
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
  },
});
