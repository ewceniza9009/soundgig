// Lightweight desktop stubs for Android-only Capacitor plugins & unused Soundfont fallback.
// SoundGig Studio runs 100% native Rust audio & MIDI via Tauri v2 IPC.

export const Capacitor = {
  isNativePlatform: () => false,
  getPlatform: () => "web",
  isPluginAvailable: () => false,
};

export function registerPlugin() {
  return new Proxy(
    {},
    {
      get: () => async () => ({}),
    },
  );
}

export const App = {
  addListener: async () => ({ remove: async () => {} }),
  exitApp: async () => {},
};

export const KeepAwake = {
  keepAwake: async () => {},
  allowSleep: async () => {},
};

export const Directory = {
  Documents: "DOCUMENTS",
  Data: "DATA",
  Cache: "CACHE",
};

export const Encoding = {
  UTF8: "utf8",
};

export const Filesystem = {
  readFile: async () => ({ data: "" }),
  writeFile: async () => ({ uri: "" }),
  mkdir: async () => {},
  getUri: async () => ({ uri: "" }),
};

export const Share = {
  share: async () => {},
};

const Soundfont = {
  instrument: async () => ({
    play: () => ({ stop: () => {} }),
    stop: () => {},
  }),
};

export default Soundfont;
