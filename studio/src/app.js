/**
 * SoundGig Studio - Application Orchestrator
 * Bootstraps audio engine, MIDI, QWERTY input, Ableton device rack, and UI stations.
 */

import { installLegacyEventBridge } from "./utils/storage-migration.js";
import { audioCore } from "./audio/audio-core.js";
import { synthEngine } from "./audio/synth-engine.js";
import { midiManager } from "./midi/midi-manager.js";
import { GigHudUI } from "./components/gig-hud.js";
import { VirtualKeyboardUI } from "./components/virtual-keyboard.js";
import { LicenseModalUI } from "./components/license-modal.js";
import { licenseManager } from "./security/license-manager.js";
import { TritonWorkstationUI } from "./components/triton-workstation-ui.js";
import { multiLayerEngine, registerUserBank } from "./audio/multi-layer-engine.js";
import { registerComponent } from "./components/component-registry.js";
import { initMobileDevice } from "./mobile/device.js";
import { batterySaver } from "./utils/battery-saver.js";
import { applyStoredAccent } from "./utils/accent-theme.js";
import { maybeAutoGigBackup } from "./storage/auto-gig-backup.js";
import { recordSessionEvent } from "./storage/session-timeline.js";
import { initializeGlobalHistory, stepGlobalHistory } from "./storage/global-history.js";
import { installGlobalHistoryRuntime } from "./storage/global-history-runtime.js";
import { applyStoredAccessibility } from "./utils/accessibility-settings.js";
import { CrashRecoveryModal } from "./components/crash-recovery-modal.js";
import { installAkordSelectSheets } from "./components/akord-select-sheet.js";
import { animateTabIconPop, syncSlidingTabIndicator } from "./utils/motion.js";
import { initMemoryMonitor, emergencyFlushAll, onMemoryPressure } from "./audio/memory-manager.js";
import { rustBridge } from "./audio/rust-native-bridge.js";
import { onboardingModal, shouldShowOnboarding } from "./components/onboarding-modal.js";
import {
  ensureBootFxPatchMemory,
  syncActivePatchFxMemory,
} from "./storage/fx-patch-memory-runtime.js";

class SoundGigStudioApp {
  constructor() {
    this.gigHud = null;
    this.tritonConsole = null;
    this.multiLayerConsole = null;
    this.fxRack = null;
    this.chordPads = null;
    this.looper = null;
    this.grooveStation = null;
    this.mediaPlayer = null;
    this.virtualKeyboard = null;
    this.licenseModal = null;
    this.crashRecoveryModal = new CrashRecoveryModal();
    this.unlocked = false;
  }

  installGlobalErrorReporter() {
    if (window.__midikeyErrorReporterInstalled) return;
    window.__midikeyErrorReporterInstalled = true;

    const report = (msg) => {
      if (!msg) return;
      recordSessionEvent("crash", String(msg).slice(0, 140), { msg });
      console.error("[MIDIKEY]", msg);
      // Persist crash detail SYNCHRONOUSLY to localStorage — if the crash kills
      // the WebView right after, the Performance Logger can still retrieve it
      // on the next app open (window.* dies with the WebView; disk does not).
      try {
        if (!window.__midikeyCrashLog) window.__midikeyCrashLog = [];
        const entry = {
          ts: new Date().toLocaleTimeString(),
          msg: String(msg).slice(0, 300),
          heap: (() => { try { return Math.round(performance.memory?.usedJSHeapSize / 1024 / 1024) || null; } catch (e) { return null; } })(),
          sound: (() => { try { return multiLayerEngine?.activeSingleInst || multiLayerEngine?.activeCombi?.id || null; } catch (e) { return null; } })(),
        };
        window.__midikeyCrashLog.push(entry);
        if (window.__midikeyCrashLog.length > 50) window.__midikeyCrashLog.shift();
        localStorage.setItem("soundgig_crash_log", JSON.stringify(window.__midikeyCrashLog));
      } catch (e) {}
      const now = Date.now();
      if (
        this._lastErrorMsg === msg &&
        now - (this._lastErrorAt || 0) < 5000
      ) {
        return;
      }
      this._lastErrorMsg = msg;
      this._lastErrorAt = now;
      try {
        audioCore._diagToast?.("⚠ " + String(msg).slice(0, 140));
      } catch (e) {}
    };

    window.addEventListener("error", (e) => report(e.message || "Unknown error"));
    window.addEventListener("unhandledrejection", (e) => {
      const r = e.reason;
      let msg = "";
      if (r instanceof Error) msg = r.message;
      else if (r && r.message) msg = r.message;
      else if (typeof r === "string") msg = r;
      else msg = "Unhandled promise rejection";
      report(msg);
    });
  }

  start() {
    installLegacyEventBridge(window);
    console.log("Initializing SoundGig Studio Workstation...");
    this.installGlobalErrorReporter();
    applyStoredAccessibility();
    maybeAutoGigBackup();
    window.appCore = {
      multiLayerEngine,
      audioCore,
      get fxRack() {
        return audioCore.fxRack;
      },
    };
    initMobileDevice();
    batterySaver.init();

    // Memory pressure monitor - MUST start early to catch OOM
    try { initMemoryMonitor(); } catch (e) { console.warn("Memory monitor:", e); }
    // Free cold decoded instruments on pressure so the heap never balloons
    // into GC thrash (scrolling/switching lag).
    try {
      onMemoryPressure((/* level */) => {
        const pcm = multiLayerEngine.pcmEngine;
        if (pcm && typeof pcm._maybeEvictDecodedBuffers === "function") {
          pcm._maybeEvictDecodedBuffers();
        }
      });
    } catch (e) {};

    // Clean up any stale service workers from legacy web builds (no /sw.js is shipped)
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => {
          for (const reg of regs) reg.unregister();
        })
        .catch(() => {});
    }

    // Lazy-render flags
    this._viewsRendered = new Set();

    // 0. Pre-arm AudioContext and pre-decode PCM buffers into RAM on page boot
    try {
      audioCore.init();
      multiLayerEngine.init();
    } catch (e) {
      console.warn("Pre-arm audio:", e);
    }

    // Emergency flush on unload
    window.addEventListener("pagehide", () => emergencyFlushAll());
    window.addEventListener("beforeunload", () => emergencyFlushAll());

    // 0b. Restore working session (survives accidental refresh mid-gig)
    let restoredSession = null;
    const wasCrashed = multiLayerEngine.checkCrashRecovery();
    if (wasCrashed) {
      console.warn("[App] Detected previous crash - attempting session recovery");
    }
    try {
      restoredSession = multiLayerEngine.restoreSession();
    } catch (e) {
      console.warn("Session restore:", e);
    }
    installGlobalHistoryRuntime();
    initializeGlobalHistory();
    if (!window.__soundgigGlobalHistoryKeysBound) {
      window.__soundgigGlobalHistoryKeysBound = true;
      window.addEventListener("keydown", (event) => {
        if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
        const target = event.target;
        if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
        if (event.key.toLowerCase() === "z" && !event.shiftKey) {
          event.preventDefault();
          stepGlobalHistory("undo");
        } else if (event.key.toLowerCase() === "y" || (event.key.toLowerCase() === "z" && event.shiftKey)) {
          event.preventDefault();
          stepGlobalHistory("redo");
        }
      });
    }

    // Mark clean shutdown on unload
    window.addEventListener("beforeunload", () => multiLayerEngine.markCleanShutdown());

    // 1. Immediate Audio Unlock & Auto-Close Setup
    const unlockGesture = () => {
      if (!this.unlocked) {
        try { audioCore.unlock(); } catch (e) {}
        this.unlocked = true;
        try { multiLayerEngine.init(); } catch (e) { console.warn("Engine init:", e); }
        if (this.tritonConsole && this.tritonConsole.activeProg) {
          if (!restoredSession) {
            try { this.tritonConsole.applyTritonProgram(this.tritonConsole.activeProg); } catch (e) {}
          } else {
            try { this.tritonConsole.syncActiveProgramFromEngine(); } catch(e) {}
          }
        }
        if (this.fxRack) {
          try { this.fxRack.syncWithRack({ forceRecall: true }); } catch (_e) {}
        } else if (this.tritonConsole) {
          try { syncActivePatchFxMemory({ forceRecall: true }); } catch (_e) {}
        }
        const splash = document.getElementById("audio-unlock-overlay");
        if (splash) {
          splash.classList.add("hidden");
          splash.style.display = "none";
        }
      }
    };

    // Auto-attempt unlock immediately on startup
    unlockGesture();

    // Background passive unlock on first interaction if browser requires user gesture
    window.addEventListener("pointerdown", unlockGesture, { passive: true });
    window.addEventListener("keydown", unlockGesture, { passive: true });
    window.addEventListener("touchstart", unlockGesture, { passive: true });

    const unlockBannerBtn = document.getElementById("btn-engine-unlock");
    if (unlockBannerBtn) {
      unlockBannerBtn.addEventListener("click", e => {
        e.stopPropagation();
        unlockGesture();
      });
    }

    // 2. License Modal & Floating Status Pill
    const syncFloatingLicense = () => {
      const access = licenseManager.getAccessStatus();
      const btn = document.getElementById("floating-license-btn");
      const label = document.getElementById("floating-license-label");
      if (btn && label) {
        label.textContent = access.badgeText;
        btn.className = `floating-license-pill ${access.badgeClass}`;
      }
      const toolsBtn = document.getElementById("hud-tools-license-btn");
      const toolsLabel = document.getElementById("hud-tools-license-label");
      if (toolsBtn && toolsLabel) {
        toolsLabel.textContent = access.badgeText;
        toolsBtn.className = `hud-tools-license-pill ${access.badgeClass}`;
      }
    };

    try {
      this.licenseModal = new LicenseModalUI("license-modal-mount", () => {
        if (this.gigHud) this.gigHud.refresh();
        syncFloatingLicense();
      });
      syncFloatingLicense();
      window.addEventListener("soundgig-access-changed", () => {
        syncFloatingLicense();
        if (this.gigHud) this.gigHud.refresh();
      });

      // Draggable license pill — restore saved position, distinguish drag vs click
      const pill = document.getElementById("floating-license-btn");
      if (pill) {
        const STORAGE_KEY = "soundgig_license_pill_pos";
        let hasCustomPos = false;
        const placeLeftOfMasterVol = () => {
          const drawer = document.getElementById("hud-tools-drawer");
          const isDrawerExpanded = !!drawer?.classList.contains("expanded");
          pill.classList.toggle("is-docked-in-drawer", isDrawerExpanded);
          if (isDrawerExpanded) return;
          if (hasCustomPos) return;

          const volUnit = document.querySelector(".hud-volume-unit");
          if (!volUnit) {
            pill.classList.remove("is-crowded");
            pill.style.top = "6px";
            pill.style.bottom = "auto";
            pill.style.right = "10px";
            return;
          }
          const volRect = volUnit.getBoundingClientRect();
          if (volRect.width <= 0 || volRect.left <= 0) {
            pill.classList.add("is-crowded");
            return;
          }
          const tabsEl =
            document.querySelector(".ws-tabs-bar") ||
            document.querySelector(".hud-center-group");
          const tabsRect = tabsEl?.getBoundingClientRect();
          pill.classList.remove("is-crowded");
          const pillRect = pill.getBoundingClientRect();
          const pillWidth = pillRect.width || 68;
          const gap =
            tabsRect && tabsRect.width > 0
              ? volRect.left - tabsRect.right
              : volRect.left;
          if (gap < pillWidth + 14) {
            pill.classList.add("is-crowded");
            return;
          }
          const safeRight = Math.max(
            8,
            Math.round(
              window.innerWidth - volRect.left + Math.floor((gap - pillWidth) / 2),
            ),
          );
          const safeTop = Math.max(
            4,
            Math.round(volRect.top + (volRect.height - (pillRect.height || 22)) / 2),
          );
          pill.style.bottom = "auto";
          pill.style.top = safeTop + "px";
          pill.style.right = safeRight + "px";
        };
        try {
          const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
          if (saved && typeof saved.top === "number" && typeof saved.right === "number") {
            // Reset stale saved positions that sat at the bottom over the virtual keyboard
            if (saved.top > 120) {
              placeLeftOfMasterVol();
            } else {
              hasCustomPos = true;
              const safeTop = Math.max(4, Math.min(window.innerHeight - 36, saved.top));
              const safeRight = Math.max(8, Math.min(window.innerWidth - 100, saved.right));
              pill.style.bottom = "auto";
              pill.style.top = safeTop + "px";
              pill.style.right = safeRight + "px";
            }
          } else {
            placeLeftOfMasterVol();
          }
        } catch (e) {
          placeLeftOfMasterVol();
        }
        requestAnimationFrame(placeLeftOfMasterVol);
        setTimeout(placeLeftOfMasterVol, 150);
        window.addEventListener("resize", placeLeftOfMasterVol);
        document.addEventListener("click", (ev) => {
          if (ev.target?.closest?.("#btn-hud-toggle-tools, #hud-active-rig-chip")) {
            requestAnimationFrame(placeLeftOfMasterVol);
          }
        });

        let dragStartX = 0, dragStartY = 0, startTop = 0, startRight = 0;
        let didDrag = false;

        const onPointerDown = (e) => {
          if (e.button && e.button !== 0) return;
          dragStartX = e.clientX ?? e.touches?.[0]?.clientX ?? 0;
          dragStartY = e.clientY ?? e.touches?.[0]?.clientY ?? 0;
          startTop = Math.round(pill.getBoundingClientRect().top);
          startRight = Math.max(
            8,
            Math.round(window.innerWidth - pill.getBoundingClientRect().right),
          );
          pill.style.bottom = "auto";
          didDrag = false;
          pill.classList.add("dragging");
          document.addEventListener("pointermove", onPointerMove);
          document.addEventListener("pointerup", onPointerUp);
        };

        const onPointerMove = (e) => {
          const x = e.clientX ?? e.touches?.[0]?.clientX ?? 0;
          const y = e.clientY ?? e.touches?.[0]?.clientY ?? 0;
          const dx = x - dragStartX;
          const dy = y - dragStartY;
          if (Math.abs(dx) > 3 || Math.abs(dy) > 3) didDrag = true;
          const maxTop = window.innerHeight - pill.offsetHeight - 4;
          const maxRight = window.innerWidth - pill.offsetWidth - 4;
          pill.style.top = Math.max(6, Math.min(maxTop, startTop + dy)) + "px";
          pill.style.right = Math.max(8, Math.min(maxRight, startRight - dx)) + "px";
        };

        const onPointerUp = () => {
          pill.classList.remove("dragging");
          document.removeEventListener("pointermove", onPointerMove);
          document.removeEventListener("pointerup", onPointerUp);
          if (didDrag) {
            hasCustomPos = true;
            try {
              localStorage.setItem(STORAGE_KEY, JSON.stringify({
                top: parseInt(pill.style.top, 10),
                right: parseInt(pill.style.right, 10),
              }));
            } catch (e) {}
          }
        };

        pill.addEventListener("pointerdown", onPointerDown);
        pill.addEventListener("click", () => {
          if (!didDrag) this.licenseModal?.open();
        });
      }
    } catch (e) {
      console.warn("LicenseModalUI init:", e);
    }

    // 3. Stage Gig HUD
    try {
      this.gigHud = new GigHudUI("gig-hud-mount", () => {
        this.licenseModal?.open();
      });
      registerComponent("gigHud", this.gigHud);
      if (wasCrashed) {
        this.crashRecoveryModal.open({
          restoredSession,
          wasCrashed,
        });
      }
    } catch (e) {
      console.warn("GigHudUI init:", e);
    }

    // 3b. Apply restored master volume to engine + slider UI
    try {
      const savedVolStr = localStorage.getItem("soundgig_master_volume_pct");
      const savedVol = savedVolStr !== null ? parseInt(savedVolStr, 10) : null;
      const pct = (savedVol !== null && !isNaN(savedVol))
        ? savedVol
        : (restoredSession && typeof restoredSession.masterPct === "number"
            ? restoredSession.masterPct
            : (multiLayerEngine.settings?.masterVolumePct ?? 80));
      multiLayerEngine.setMasterVolumePct(pct);
      const volSlider = document.getElementById("hud-master-vol");
      const volReadout = document.getElementById("hud-master-vol-val");
      if (volSlider) volSlider.value = pct;
      if (volReadout) volReadout.innerText = `${pct}%`;
    } catch (e) {
      console.warn("Volume restore:", e);
    }

    // 4. Korg Triton Hardware TouchView Console (render immediately - default view)
    try {
      this.tritonConsole = new TritonWorkstationUI("triton-workstation-mount", !!restoredSession);
      registerComponent("tritonConsole", this.tritonConsole);
      this._viewsRendered.add("triton");
    } catch (e) {
      console.warn("TritonWorkstationUI init:", e);
    }

    // 4b. Boot-time per-patch FX memory coordinator & facade registration so
    // saved FX auto-recalls immediately on boot and every Rig/Setlist/Split/MAIN
    // switch without needing to open the lazy-loaded FX tab first.
    try {
      ensureBootFxPatchMemory();
      registerComponent("fxRackUI", {
        get fxPatchMemory() {
          return audioCore._sharedFxPatchMemory || null;
        },
        syncWithRack(opts) {
          return syncActivePatchFxMemory({
            forceRecall: Boolean(opts?.forceRecall ?? true),
          });
        },
      });
      syncActivePatchFxMemory({ forceRecall: true });
    } catch (e) {
      console.warn("FX patch memory boot init:", e);
    }

    // Virtual Keyboard - render immediately (always visible at bottom)
    try {
      this.virtualKeyboard = new VirtualKeyboardUI("virtual-keyboard-mount");
      registerComponent("virtualKeyboard", this.virtualKeyboard);
      this._viewsRendered.add("keys");
    } catch (e) {
      console.warn("VirtualKeyboardUI init:", e);
    }

    // Other views - lazy init on first activation with dynamic imports.
    // `_lazyViewPromises` memoizes each factory so a rapid double-click on a
    // tab cannot construct the same component twice (the `_viewsRendered` guard
    // is only set AFTER the awaited import, so it cannot prevent that race).
    this._lazyViewPromises = {};
    this._lazyViews = {
      combi: async () => {
        if (this._viewsRendered.has("combi")) return;
        try {
          const { MultiLayerUI } = await import("./components/multi-layer-ui.js");
          this.multiLayerConsole = new MultiLayerUI("multi-layer-mount");
          registerComponent("multiLayerConsole", this.multiLayerConsole);
          this._viewsRendered.add("combi");
        } catch (e) { console.warn("MultiLayerUI lazy init:", e); }
      },
      split: async () => {
        if (this._viewsRendered.has("split")) return;
        try {
          const { SplitConsoleUI } = await import("./components/split-console-ui.js");
          this.splitConsole = new SplitConsoleUI("split-console-mount");
          registerComponent("splitConsole", this.splitConsole);
          this._viewsRendered.add("split");
        } catch (e) { console.warn("SplitConsoleUI lazy init:", e); }
      },
      chords: async () => {
        if (this._viewsRendered.has("chords")) return;
        try {
          const { ChordPadsUI } = await import("./components/chord-pads.js");
          const { ClipLooper } = await import("./components/looper.js");
          this.chordPads = new ChordPadsUI("chord-pads-mount");
          this.looper = new ClipLooper("looper-mount");
          this._viewsRendered.add("chords");
        } catch (e) { console.warn("ChordPads/Looper lazy init:", e); }
      },
      demo: async () => {
        if (this._viewsRendered.has("demo")) return;
        try {
          const { DemoStationUI } = await import("./components/demo-station.js");
          this.demoStation = new DemoStationUI("demo-station-mount");
          this._viewsRendered.add("demo");
        } catch (e) { console.warn("DemoStationUI lazy init:", e); }
      },
      grooves: async () => {
        if (this._viewsRendered.has("grooves")) return;
        try {
          const { GroovePlayerUI } = await import("./components/groove-player-ui.js");
          this.grooveStation = new GroovePlayerUI("groove-station-mount");
          this._viewsRendered.add("grooves");
        } catch (e) { console.error("GroovePlayerUI lazy init:", e); }
      },
      player: async () => {
        if (this._viewsRendered.has("player")) return;
        try {
          const { MediaPlayerUI } = await import("./components/media-player-ui.js");
          this.mediaPlayer = new MediaPlayerUI("media-player-mount");
          this.mediaPlayer.render();
          this._viewsRendered.add("player");
        } catch (e) { console.warn("MediaPlayerUI lazy init:", e); }
      },
      fx: async () => {
        if (this._viewsRendered.has("fx")) return;
        try {
          const { FxRackUI } = await import("./components/fx-rack-ui.js");
          this.fxRack = new FxRackUI("fx-rack-mount");
          registerComponent("fxRackUI", this.fxRack);
          this._viewsRendered.add("fx");
        } catch (e) { console.warn("FxRackUI lazy init:", e); }
      }
    };

    // 9. Non-blocking Web MIDI API Background Connect
    midiManager.init().catch(err => console.warn("MIDI init:", err));

    // 9b. Idle-prefetch the Media Player chunk so switching to PLAYER is instant
    const prefetchPlayerChunk = () => {
      import("./components/media-player-ui.js").catch(() => {});
    };
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(prefetchPlayerChunk, { timeout: 2500 });
    } else {
      setTimeout(prefetchPlayerChunk, 1500);
    }

    // 10. Apply saved theme
    document.documentElement.setAttribute("data-theme", multiLayerEngine.settings.theme);

    // 10b. Default View Mode: Triton VST Console (and clear any stale mobile-stage-keys)
    document.body.classList.remove("mobile-stage-keys");
    const appRoot = document.getElementById("app-root");
    if (appRoot) {
      appRoot.classList.add("view-triton");
    }

    // 11. Workspace View Switcher (Delegated — survives HUD re-renders)
    let activeViewId = null;
    const switchView = (view) => {
      if (!view) return;
      document.querySelectorAll(".ws-tab-btn[data-view]").forEach(b => {
        b.classList.toggle("active", b.getAttribute("data-view") === view);
      });

      const tablist = document.querySelector(".ws-tabs-buttons");
      const activeTab = tablist?.querySelector(`.ws-tab-btn[data-view="${view}"]`);
      syncSlidingTabIndicator(tablist, activeTab);
      if (activeViewId !== null && activeViewId !== view) {
        animateTabIconPop(activeTab);
      }
      activeViewId = view;

      const wsSelect = document.getElementById("hud-ws-tabs-select");
      if (wsSelect && wsSelect.value !== view) {
        wsSelect.value = view;
      }

      // Lazy-render the view on first activation (memoized — see above)
      if (this._lazyViews && this._lazyViews[view]) {
        this._lazyViewPromises[view] ||= this._lazyViews[view]();
      }

      if (appRoot) {
        appRoot.classList.remove(
          "view-all",
          "view-triton",
          "view-combi",
          "view-split",
          "view-keys",
          "view-chords",
          "view-demo",
          "view-fx",
          "view-looper",
          "view-grooves",
          "view-player"
        );
        appRoot.classList.add(`view-${view}`);
      }

      if (view === "combi") {
        multiLayerEngine.toggleCombiMode(true, { preserveActive: true });
      }

      if (view === "fx") {
        const syncFx = () => {
          try {
            this.fxRack?.syncWithRack?.({ forceRecall: false });
          } catch (_e) {}
        };
        if (this._lazyViewPromises?.fx) {
          this._lazyViewPromises.fx.then(syncFx);
        } else {
          syncFx();
        }
      }

      // Entering SPLIT tab enables Split Mode; leaving SPLIT tab preserves user's split state
      // so the performer can tweak FX, Chords, or Looper while playing their active Split rig.
      if (view === "split" && !multiLayerEngine.isSplitMode) {
        multiLayerEngine.toggleSplitMode(true);
        synthEngine.toggleSplitMode(true);
      }

      // Stop demo playback and exit interactive practice if switching away from demo tab
      if (view !== "demo" && this.demoStation) {
        try {
          if (this.demoStation.isPlaying || this.demoStation._isStarting) {
            this.demoStation.stop();
          }
          if (typeof this.demoStation.exitPractice === "function") {
            this.demoStation.exitPractice();
          }
        } catch (e) {}
      }

      // Snap smoothly to stage deck when switching stage views
      const stageDeck = document.getElementById("studio-stage-deck");
      if (stageDeck && window.scrollY > 50) {
        stageDeck.scrollIntoView({ behavior: "smooth" });
      }

      // Allow portrait orientation only on the PLAYER tab (Android native);
      // lock all performance/editing tabs back to sensorLandscape.
      rustBridge.setOrientationMode(view === "player" ? "auto" : "landscape");

      // Remember last tab for restore
      multiLayerEngine.updateSetting("lastTab", view);
    };

    // Delegated click listener on document — handles .ws-tab-btn[data-view] and #btn-toggle-fullscreen
    document.addEventListener("click", (e) => {
      const tabBtn = e.target.closest(".ws-tab-btn[data-view]");
      if (tabBtn) {
        const view = tabBtn.getAttribute("data-view");
        switchView(view);
        return;
      }

      const fullBtn = e.target.closest("#btn-toggle-fullscreen");
      if (fullBtn) {
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen?.().catch(() => {});
        } else {
          document.exitFullscreen?.().catch(() => {});
        }
      }
    });

    // Delegated dropdown change listener on document
    document.addEventListener("change", (e) => {
      if (e.target && e.target.id === "hud-ws-tabs-select") {
        switchView(e.target.value);
      }
    });

    // Restore last tab if enabled (switchView() triggers the memoized lazy init)
    if (multiLayerEngine.settings.tabRestore) {
      let lastTab = multiLayerEngine.settings.lastTab;
      if (!lastTab || lastTab === "keys") lastTab = "triton";
      switchView(lastTab);
    }

    const syncActiveTabSlider = () => {
      const tablist = document.querySelector(".ws-tabs-buttons");
      const activeTab = tablist?.querySelector(".ws-tab-btn.active");
      syncSlidingTabIndicator(tablist, activeTab);
    };
    requestAnimationFrame(syncActiveTabSlider);
    let tabSliderRaf = 0;
    const scheduleTabSliderSync = () => {
      if (tabSliderRaf) cancelAnimationFrame(tabSliderRaf);
      tabSliderRaf = requestAnimationFrame(() => {
        tabSliderRaf = 0;
        syncActiveTabSlider();
      });
    };
    window.addEventListener("resize", scheduleTabSliderSync);
    window.addEventListener("orientationchange", scheduleTabSliderSync);

    // 13. Fullscreen state sync from fullscreenchange
    const syncFullscreenState = () => {
      const fullBtn = document.getElementById("btn-toggle-fullscreen");
      if (fullBtn) {
        fullBtn.classList.toggle("active", !!document.fullscreenElement);
      }
    };
    document.addEventListener("fullscreenchange", syncFullscreenState);

    // 14. Mobile Orientation & Resize Adaptation
    window.addEventListener("orientationchange", () => {
      setTimeout(() => {
        window.dispatchEvent(new Event("resize"));
        const rollContainer = document.getElementById("piano-roll-container");
        if (rollContainer) {
          const middleC = document.getElementById("key-midi-60");
          if (middleC) {
            rollContainer.scrollTo({
              left: Math.max(0, middleC.offsetLeft - (rollContainer.clientWidth / 2) + (middleC.offsetWidth / 2)),
              behavior: "smooth"
            });
          }
        }
      }, 150);
    });

    console.log(
      rustBridge.enabled
        ? "SoundGig Studio Ready. Native Rust audio engine armed."
        : "SoundGig Studio Ready. Web Audio engine armed.",
    );

    if (rustBridge.enabled) {
      rustBridge.startTelemetryLoop(multiLayerEngine);
      rustBridge.listUserBanks().then((banks) => {
        if (Array.isArray(banks)) {
          banks.forEach((b) => registerUserBank(b));
        }
      });
      rustBridge.syncPatchNow(multiLayerEngine);
      if (audioCore.fxRack) rustBridge.syncFxNow(audioCore.fxRack);
      rustBridge.setMasterVolumePct(multiLayerEngine.settings?.masterVolumePct ?? 80);

      // Forward live FX Rack knob/slider/toggle adjustments straight to Rust DSP (bubble phase after handlers!)
      const fxMount = document.getElementById("fx-rack-mount");
      if (fxMount) {
        const pushFx = () => {
          if (audioCore.fxRack) rustBridge.queueFxSync(audioCore.fxRack);
        };
        fxMount.addEventListener("input", pushFx, false);
        fxMount.addEventListener("change", pushFx, false);
        fxMount.addEventListener("click", pushFx, false);
      }
    }

    // Background suspend/resume for Android/iOS (Keep native Rust audio active on Desktop)
    if (!rustBridge.enabled) {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          audioCore.suspend();
          if (multiLayerEngine.looper) multiLayerEngine.looper.stopAllPlayback();
        } else {
          audioCore.resume();
        }
      });
      window.addEventListener("pagehide", () => audioCore.suspend());
      window.addEventListener("pageshow", () => audioCore.resume());
    }

    // Reveal native maximized window immediately after UI paints so boot reveal renders cleanly
    if (rustBridge.enabled) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          Promise.resolve(rustBridge._invoke("sg_show_window")).finally(() => {
            requestAnimationFrame(() => {
              window.dispatchEvent(new Event("resize"));
            });
          });
        });
      });
    }

    // Choreographed Akord Hardware Boot Reveal (~2.75s + 260ms fade, tap anywhere to skip, zero post-boot overhead)
    let dismissedByUser = false;
    const loader = document.getElementById("app-startup-loader");
    if (loader) {
      let dismissed = false;
      let revealTimer = null;
      const statusEl = document.getElementById("loader-status-text");
      const reduceMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      const dismissLoader = (instant = false) => {
        if (dismissed) return;
        dismissed = true;
        if (instant) dismissedByUser = true;
        if (revealTimer !== null) {
          clearTimeout(revealTimer);
          revealTimer = null;
        }
        if (statusEl) statusEl.textContent = "STAGE CONSOLE · ARMED";
        loader.classList.add("fade-out");
        setTimeout(() => loader.remove(), instant || reduceMotion ? 60 : 260);
      };

      loader.addEventListener("pointerdown", () => dismissLoader(true), { once: true });
      loader.addEventListener("click", () => dismissLoader(true), { once: true });

      if (reduceMotion) {
        dismissLoader(false);
      } else {
        // Start choreography only after double-rAF paint so the full ~2.75s reveal is visible & fluid
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (dismissed) return;
            loader.classList.add("is-animating");
            if (statusEl) {
              setTimeout(() => {
                if (!dismissed && statusEl) statusEl.textContent = "STAGE CONSOLE · READY";
              }, 2150);
            }
            revealTimer = setTimeout(() => dismissLoader(false), 2750);
          });
        });
      }
    }

    // Show skippable Quick-Start Tour once on first launch (unless user skipped splash to play immediately)
    if (shouldShowOnboarding()) {
      setTimeout(() => {
        if (!dismissedByUser && shouldShowOnboarding() && !onboardingModal.isOpen) {
          onboardingModal.open();
        }
      }, 3200);
    }
  }
}

// Immediate execution supporting both loaded and loading states
function bootstrap() {
  const app = new SoundGigStudioApp();
  applyStoredAccent();
  installAkordSelectSheets();
  app.start();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
