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
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, "/");
          if (norm.includes("/src/audio/demo-songs/")) return "studio-demo-songs";
          if (norm.includes("/src/triton/")) return "studio-triton-catalog";
          if (
            norm.includes("/src/audio/multisample-manifest.js") ||
            norm.includes("-pcm-data.js")
          ) {
            return "studio-pcm-manifests";
          }
          if (norm.includes("/src/components/triton-workstation-ui.js")) {
            return "studio-triton-ui";
          }
          if (norm.includes("/src/components/virtual-keyboard.js")) {
            return "studio-keyboard-ui";
          }
          if (
            norm.includes("/src/audio/native-pcm-engine.js") ||
            norm.includes("/src/audio/pcm/")
          ) {
            return "studio-pcm-engine";
          }
          return undefined;
        },
      },
    },
  },
});
