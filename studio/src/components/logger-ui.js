/**
 * SoundGig Studio - Android Performance Logger
 * Monitors memory, CPU frame time, audio latency, and crash clues.
 * Android-first: uses performance.memory where available, provider-based decoded RAM,
 * and frame timing for CPU spikes. Desktop fallback uses same metrics.
 */

import { getMemoryStats, emergencyFlushAll, forceGC } from "../audio/memory-manager.js";
import { audioCore } from "../audio/audio-core.js";
import { rustBridge } from "../audio/rust-native-bridge.js";
import { getDeviceConfig } from "../audio/device-capabilities.js";
import { synthEngine } from "../audio/synth-engine.js";
import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { sgIcon } from "../utils/icons.js";

const LOG_MAX_ROWS = 500;
const SAMPLE_INTERVAL_MS = 1000;
const FRAME_STATS_INTERVAL_MS = 250;
const PRUNE_INTERVAL_MS = 20 * 60 * 1000; // auto-clean non-critical logs every 20 min

export class LoggerUI {
  constructor(containerId, options = {}) {
    this.container = document.getElementById(containerId);
    this._onClose = typeof options?.onClose === "function" ? options.onClose : null;
    this.logs = [];
    this._nextLogId = 1;
    this._logById = new Map();
    this._rowNodes = new Map();
    this._els = {};
    this._lastStatText = {};
    this._lastFramePaintAt = 0;
    this._visible = true;
    this._rafId = null;
    this._lastFrame = performance.now();
    this._frameTimes = [];
    this._samples = [];
    this._isRunning = false;
    this._userPaused = false;
    this._interval = null;
    this.deviceConfig = getDeviceConfig();
    this._loadCrashLog();
    this.render();
    this._cacheDomRefs();
    this._renderLog();
    this.bind();
    this.start();
    this._setupTouchDiagnostics();
  }

  // Multitouch diagnostics: tracks the max simultaneous pointers the WEB layer
  // receives (capture phase — the keyboard's stopPropagation() cannot hide
  // piano touches from this). Pair with logcat tag MIDIKEY_TOUCH (native
  // dispatchTouchEvent) to locate where a 3rd finger dies:
  //   - Native sees 3+, web sees 2 → WebView/input layer eats it (fixable in app)
  //   - Native never sees 3 → Xiaomi/HyperOS system-level interception
  //     (no app API can bypass it — Game Turbo / system settings only)
  _setupTouchDiagnostics() {
    if (typeof window === "undefined" || !("ontouchstart" in window)) return;
    this._maxTouch = 0;
    window.addEventListener("touchstart", (e) => {
      const count = e.touches?.length ?? 0;
      if (count > this._maxTouch) {
        this._maxTouch = count;
        this._setStatText("maxTouch", this._els.statMaxTouch, this._maxTouch);
        if (this._maxTouch >= 3) {
          this.log(`Multitouch OK: ${this._maxTouch} simultaneous touches reached the app`, "info");
        }
      }
    }, { capture: true, passive: true });
    window.addEventListener("touchcancel", (e) => {
      const changed = e.changedTouches?.length ?? 0;
      const stillActive = e.touches?.length ?? 0;
      this.log(`Touch CANCEL: ${changed} touch(es) cancelled by system, ${stillActive} still active`, "warn");
    }, { capture: true, passive: true });
  }

  // Loads crash details persisted SYNCHRONOUSLY by the global error reporter
  // (localStorage "soundgig_crash_log"). Survives WebView kills — so on the
  // next app open the previous session's errors appear here with full
  // context (timestamp, heap MB, active sound).
  _loadCrashLog() {
    let saved = [];
    try {
      saved = JSON.parse(localStorage.getItem("soundgig_crash_log")) || [];
    } catch (e) {}
    if (Array.isArray(saved) && saved.length > 0) {
      for (const c of saved.slice(-50).reverse()) {
        const entry = {
          id: this._nextLogId++,
          ts: c.ts || "—",
          message:
            `CRASH (prev session): ${c.msg}` +
            (c.heap ? ` | heap ${c.heap}MB` : "") +
            (c.sound ? ` | sound ${c.sound}` : ""),
          level: "error",
        };
        this.logs.push(entry);
        this._logById.set(entry.id, entry);
      }
      this._hadPrevCrash = true;
    }
  }

  render() {
    if (!this.container) return;
    this.container.innerHTML = `
      <div class="logger-console">
        <div class="logger-header">
          <div class="logger-title-group">
            <span class="logger-badge">PERFORMANCE LOGGER</span>
            ${this._hadPrevCrash ? `<span class="logger-badge logger-badge-crash" title="Errors from the previous session — click CLEAR after review">${sgIcon("alert", 11)} PREV CRASH</span>` : ""}
            <span class="logger-chip" id="logger-device">${this.deviceConfig.isAndroid ? "ANDROID" : this.deviceConfig.isMobile ? "MOBILE" : "DESKTOP"}</span>
            <span class="logger-chip" id="logger-tier">${this.deviceConfig.tier.toUpperCase()}</span>
          </div>
          <div class="logger-meta">
            <button id="logger-optimize-ram" class="logger-btn logger-btn-eco" title="Flush unused sample caches without stopping the current sound">OPTIMIZE RAM</button>
            <button id="logger-copy" class="logger-btn">COPY</button>
            <button id="logger-clear" class="logger-btn">CLEAR</button>
            <button id="logger-export" class="logger-btn">EXPORT</button>
            <button id="logger-pause" class="logger-btn logger-btn-accent">PAUSE</button>
            ${this._onClose ? `<button id="logger-close" type="button" class="logger-close-btn" aria-label="Close Performance Logger" title="Close (Esc)">${sgIcon("close", 14)}<span>CLOSE</span></button>` : ""}
          </div>
        </div>

        <div class="logger-stats">
          <div class="stat-card">
            <div class="stat-label">JS HEAP</div>
            <div class="stat-value" id="stat-heap">—</div>
            <div class="stat-sub" id="stat-heap-sub">used / limit</div>
            <div class="stat-sub" id="stat-heap-split">—</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">DECODED RAM</div>
            <div class="stat-value" id="stat-decoded">—</div>
            <div class="stat-sub" id="stat-decoded-sub">PCM buffers</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">AUDIO LATENCY</div>
            <div class="stat-value" id="stat-latency">—</div>
            <div class="stat-sub">round-trip ms</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">FRAME TIME</div>
            <div class="stat-value" id="stat-frame">—</div>
            <div class="stat-sub">avg / max ms</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">FPS</div>
            <div class="stat-value" id="stat-fps">—</div>
            <div class="stat-sub">real-time</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">SPIKES</div>
            <div class="stat-value" id="stat-spikes">0</div>
            <div class="stat-sub">&gt;50ms frames</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">MAX TOUCH</div>
            <div class="stat-value" id="stat-maxtouch">0</div>
            <div class="stat-sub">simultaneous pointers</div>
          </div>
        </div>

        <div class="logger-log">
          <div class="logger-log-head">
            <span class="logger-log-title">EVENTS</span>
            <input id="logger-search" class="logger-search" placeholder="Search events, spikes, errors..." />
            <span class="logger-count-pill" id="logger-count">0</span>
          </div>
          <div class="logger-log-body" id="logger-body"></div>
        </div>

        <div class="logger-chart">
          <div class="logger-chart-legend">
            <span class="legend-dot legend-heap"></span><span>Heap (MB)</span>
            <span class="legend-dot legend-lat"></span><span>Latency (ms)</span>
          </div>
          <canvas id="logger-canvas" width="1200" height="90"></canvas>
        </div>

        <div id="logger-modal" class="logger-modal">
          <div class="logger-modal-content">
            <button type="button" class="logger-modal-close" aria-label="Close">${sgIcon("close", 14)}</button>
            <pre id="logger-modal-body"></pre>
          </div>
        </div>
      </div>
    `;
  }

  _cacheDomRefs() {
    if (!this.container) return;
    const q = (sel) => this.container.querySelector(sel);
    this._els = {
      body: q("#logger-body"),
      count: q("#logger-count"),
      search: q("#logger-search"),
      modal: q("#logger-modal"),
      modalBody: q("#logger-modal-body"),
      modalClose: q(".logger-modal-close"),
      canvas: q("#logger-canvas"),
      statFrame: q("#stat-frame"),
      statFps: q("#stat-fps"),
      statSpikes: q("#stat-spikes"),
      statHeap: q("#stat-heap"),
      statHeapSub: q("#stat-heap-sub"),
      statHeapSplit: q("#stat-heap-split"),
      statDecoded: q("#stat-decoded"),
      statDecodedSub: q("#stat-decoded-sub"),
      statLatency: q("#stat-latency"),
      statMaxTouch: q("#stat-maxtouch"),
    };
  }

  _setStatText(key, el, value) {
    const str = String(value);
    if (!el || this._lastStatText[key] === str) return;
    this._lastStatText[key] = str;
    el.textContent = str;
  }

  setVisible(visible) {
    this._visible = !!visible;
    if (!this._visible) {
      if (this._rafId) {
        cancelAnimationFrame(this._rafId);
        this._rafId = null;
      }
      if (this._interval) {
        clearInterval(this._interval);
        this._interval = null;
      }
      this._isRunning = false;
    } else if (!this._userPaused) {
      this.start();
    }
  }

  bind() {
    this.container.querySelector("#logger-close")?.addEventListener("click", () => {
      this._onClose?.();
    });
    if (this._onClose && !this._escHandler) {
      this._escHandler = (e) => {
        if (e.key === "Escape" && this._visible) {
          const modal = this._els.modal;
          if (modal?.classList.contains("open")) {
            modal.classList.remove("open");
          } else {
            this._onClose?.();
          }
        }
      };
      window.addEventListener("keydown", this._escHandler);
    }
    this.container.querySelector("#logger-optimize-ram")?.addEventListener("click", (e) => {
      this.optimizeRam(e.currentTarget);
    });
    this.container.querySelector("#logger-copy")?.addEventListener("click", () => this.copyLogs());
    this.container.querySelector("#logger-clear")?.addEventListener("click", () => {
      this.logs = [];
      this._logById.clear();
      this._rowNodes.clear();
      this._samples = [];
      try { localStorage.removeItem("soundgig_crash_log"); } catch (e) {}
      const badge = this.container.querySelector(".logger-badge-crash");
      if (badge) badge.remove();
      this._renderLog();
    });
    this.container.querySelector("#logger-export")?.addEventListener("click", () => this.exportLogs());
    this.container.querySelector("#logger-pause")?.addEventListener("click", (e) => {
      if (this._isRunning) {
        this._userPaused = true;
        this.stop();
        e.target.textContent = "RESUME";
      } else {
        this._userPaused = false;
        this.start();
        e.target.textContent = "PAUSE";
      }
    });
    const search = this._els.search;
    if (search) {
      search.addEventListener("input", (e) => {
        this._searchTerm = e.target.value.toLowerCase();
        this._renderLog();
      });
    }
    const body = this._els.body;
    if (body) {
      body.addEventListener("click", (e) => {
        const row = e.target.closest(".logger-row");
        if (!row) return;
        const id = Number(row.dataset.logId);
        const entry = this._logById.get(id);
        if (!entry) return;
        const modal = this._els.modal;
        const modalBody = this._els.modalBody;
        if (modal && modalBody) {
          modalBody.textContent = `[${entry.ts}] ${entry.level.toUpperCase()}\n\n${entry.message}`;
          modal.classList.add("open");
        }
      });
    }
    const modal = this._els.modal;
    const modalClose = this._els.modalClose;
    if (modalClose) {
      modalClose.addEventListener("click", () => modal?.classList.remove("open"));
    }
    if (modal) {
      modal.addEventListener("click", (e) => {
        if (e.target === modal) modal.classList.remove("open");
      });
    }
  }

  start() {
    if (this._isRunning) return;
    this._isRunning = true;
    this._lastFrame = performance.now();
    this._frameLoop();
    this._interval = setInterval(() => this.sample(), SAMPLE_INTERVAL_MS);
    if (!this._pruneTimer) {
      this._pruneTimer = setInterval(() => this._pruneOldLogs(), PRUNE_INTERVAL_MS);
    }
    this._setupLongTaskObserver();
    this.log("Logger started", "info");
  }

  stop() {
    this._isRunning = false;
    if (this._rafId) cancelAnimationFrame(this._rafId);
    if (this._interval) clearInterval(this._interval);
    if (this._pruneTimer) {
      clearInterval(this._pruneTimer);
      this._pruneTimer = null;
    }
    if (this._longTaskObserver) {
      this._longTaskObserver.disconnect();
      this._longTaskObserver = null;
    }
    this.log("Logger paused", "warn");
  }

  _setupLongTaskObserver() {
    if (!('PerformanceObserver' in window)) return;
    try {
      this._longTaskObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const mem = getMemoryStats();
          const heap = mem.usedMB ?? '—';
          this.log(`Long task ${entry.duration.toFixed(1)}ms @ ${entry.startTime.toFixed(1)}ms | heap ${heap}MB`, "warn");
        }
      });
      this._longTaskObserver.observe({ entryTypes: ['longtask'] });
    } catch(e) {}
  }

  _frameLoop() {
    if (!this._isRunning || !this._visible) return;
    if (typeof document !== "undefined" && document.hidden) {
      this._lastFrame = performance.now();
      this._rafId = requestAnimationFrame(() => this._frameLoop());
      return;
    }
    const now = performance.now();
    const dt = now - this._lastFrame;
    this._lastFrame = now;
    this._frameTimes.push(dt);
    if (this._frameTimes.length > 60) this._frameTimes.shift();

    // Spike detection with context
    if (dt > 50) {
      const mem = getMemoryStats();
      const latency = audioCore.measureLatency?.() || {};
      const heap = mem.usedMB ?? '—';
      const lat = latency.measuredMs ?? latency.reportedMs ?? '—';
      let soundInfo = '—';
      let voiceInfo = '—';
      let suggestion = '';
      try {
        const soundId = synthEngine?.getActiveSoundId?.() || multiLayerEngine?.layers?.[0]?.inst || '—';
        soundInfo = soundId;
        const activeVoices = synthEngine?.getActiveVoiceCount?.() ?? multiLayerEngine?.getActiveVoiceCount?.() ?? '—';
        voiceInfo = activeVoices;
        if (voiceInfo > 32) suggestion = 'High polyphony';
        else if (heap > 150) suggestion = 'Memory pressure';
        else if (lat > 30) suggestion = 'Audio buffer underrun risk';
        else suggestion = 'Long frame task';
      } catch(e){}
      const stackSnippet = (new Error().stack?.split('\n').slice(2,5).join(' | ') || '—');
      let decMB = 0, churnMB = 0;
      try {
        const provider = window.__midikeyMemoryProvider?.();
        if (provider && Number.isFinite(provider.bytes)) {
          decMB = Math.round(provider.bytes / 1024 / 1024);
          churnMB = mem.available ? Math.round(Math.max(0, mem.used - provider.bytes) / 1024 / 1024) : 0;
        }
      } catch(e){}
      this.log(`CPU spike ${dt.toFixed(1)}ms | heap ${heap}MB | decoded ${decMB}MB | churn ${churnMB}MB | latency ${lat}ms | fps ${(1000/dt).toFixed(0)} | sound ${soundInfo} | voices ${voiceInfo} | why ${suggestion} | stack ${stackSnippet}`, "warn");
    }

    if (now - this._lastFramePaintAt >= FRAME_STATS_INTERVAL_MS) {
      this._lastFramePaintAt = now;
      this._updateFrameStats();
    }
    this._rafId = requestAnimationFrame(() => this._frameLoop());
  }

  _updateFrameStats() {
    if (this._frameTimes.length === 0) return;
    const avg = this._frameTimes.reduce((a, b) => a + b, 0) / this._frameTimes.length;
    const max = Math.max(...this._frameTimes);
    const fps = 1000 / avg;
    const spikes = this._frameTimes.filter((t) => t > 50).length;

    this._setStatText("frame", this._els.statFrame, `${avg.toFixed(1)} / ${max.toFixed(1)}`);
    this._setStatText("fps", this._els.statFps, fps.toFixed(0));
    this._setStatText("spikes", this._els.statSpikes, spikes);
  }

  sample() {
    if (!this._isRunning || !this._visible || (typeof document !== "undefined" && document.hidden)) return;
    const mem = getMemoryStats();
    const latency = audioCore.measureLatency?.() || {};
    const heapUsed = mem.usedMB ?? 0;
    const heapLimit = mem.limitMB ?? 0;

    // Heap breakdown: decoded PCM (main-thread AudioBuffers + worklet catalog)
    // vs everything else ("churn" = JS objects, caches, GC overhead). A large
    // churn share is the GC-thrash signature on Android WebView; a large
    // decoded share means the sample catalog itself is filling the heap.
    let decodedBytes = 0;
    let instInfo = "";
    try {
      const provider = window.__midikeyMemoryProvider?.();
      if (provider && Number.isFinite(provider.bytes)) decodedBytes = provider.bytes;
      const stats = multiLayerEngine?.pcmEngine?.getDecodedBufferStats?.();
      if (stats) instInfo = `${stats.instCount} inst / ${stats.bufferCount} bufs / pin ${stats.pinned}`;
    } catch(e){}
    const decodedMB = decodedBytes ? Math.round(decodedBytes / 1024 / 1024) : "—";
    const churnBytes = (mem.available && decodedBytes) ? Math.max(0, mem.used - decodedBytes) : null;
    const churnTxt = churnBytes !== null ? `${Math.round(churnBytes / 1024 / 1024)}MB` : "—";

    const latencyMs = latency.measuredMs ?? latency.reportedMs ?? 0;
    const sample = {
      t: Date.now(),
      heapUsed,
      heapLimit,
      decodedMB,
      latencyMs
    };
    // Detect memory spike
    if (this._samples.length > 0) {
      const prev = this._samples[this._samples.length - 1];
      if (heapUsed - (prev.heapUsed || 0) > 20) {
        let soundInfo = '—';
        let why = 'Heap growth';
        try { soundInfo = synthEngine?.getActiveSoundId?.() || multiLayerEngine?.layers?.[0]?.inst || '—'; } catch(e){}
        if (decodedMB !== '—' && typeof decodedMB === 'number' && decodedMB > 80) why = 'Large decoded samples';
        else if (typeof churnBytes === 'number' && churnBytes > 200 * 1024 * 1024) why = 'Object churn (GC)';
        else why = 'Allocation burst';
        this.log(`Memory spike +${(heapUsed - prev.heapUsed).toFixed(0)}MB → ${heapUsed}MB | decoded ${decodedMB}MB | churn ${churnTxt} | sound ${soundInfo} | why ${why}`, "warn");
      }
      if (latencyMs && prev.latencyMs && (latencyMs - prev.latencyMs) > 10) {
        this.log(`Audio latency jump +${(latencyMs - prev.latencyMs).toFixed(1)}ms → ${latencyMs.toFixed(1)}ms | why buffer pressure`, "warn");
      }
    }
    this._samples.push(sample);
    if (this._samples.length > 200) this._samples.shift();

    this._setStatText("heap", this._els.statHeap, `${heapUsed} MB`);
    this._setStatText("heapSub", this._els.statHeapSub, heapLimit ? `/${heapLimit} MB` : "");
    this._setStatText(
      "heapSplit",
      this._els.statHeapSplit,
      `pcm ${typeof decodedMB === "number" ? decodedMB : "—"} · churn ${churnTxt}`,
    );
    this._setStatText(
      "decoded",
      this._els.statDecoded,
      typeof decodedMB === "number" ? `${decodedMB} MB` : decodedMB,
    );
    if (instInfo) {
      this._setStatText("decodedSub", this._els.statDecodedSub, instInfo);
    }
    this._setStatText("latency", this._els.statLatency, latencyMs ? `${latencyMs.toFixed(1)}` : "—");

    this._drawChart();
  }

  _drawChart() {
    const canvas = this._els.canvas;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0,0,w,h);

    // background
    ctx.fillStyle = "#0b0e14";
    ctx.fillRect(0,0,w,h);

    if (this._samples.length < 2) return;

    const maxHeap = Math.max(...this._samples.map(s=>s.heapUsed), 1);
    const maxLat = Math.max(...this._samples.map(s=>s.latencyMs), 1);

    ctx.lineWidth = 2;
    // heap line
    ctx.strokeStyle = "#ff764d";
    ctx.beginPath();
    this._samples.forEach((s,i)=>{
      const x = (i/(this._samples.length-1))*w;
      const y = h - (s.heapUsed/maxHeap)*h*0.7 - 20;
      if (i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
    });
    ctx.stroke();

    // latency line
    ctx.strokeStyle = "#22d3ee";
    ctx.beginPath();
    this._samples.forEach((s,i)=>{
      const x = (i/(this._samples.length-1))*w;
      const y = h - (s.latencyMs/maxLat)*h*0.7 - 20;
      if (i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
    });
    ctx.stroke();
  }

  _matchesSearch(entry, term) {
    if (!term) return true;
    return (
      entry.message.toLowerCase().includes(term) ||
      entry.level.toLowerCase().includes(term) ||
      entry.ts.toLowerCase().includes(term)
    );
  }

  _getOrCreateRowNode(entry) {
    let row = this._rowNodes.get(entry.id);
    if (row) return row;
    const lvl = /^[a-z]+$/.test(String(entry.level)) ? entry.level : "info";
    row = document.createElement("div");
    row.className = `logger-row logger-${lvl}`;
    row.dataset.logId = String(entry.id);
    const tsSpan = document.createElement("span");
    tsSpan.className = "logger-ts";
    tsSpan.textContent = entry.ts;
    const msgSpan = document.createElement("span");
    msgSpan.className = "logger-msg";
    msgSpan.textContent = entry.message;
    row.appendChild(tsSpan);
    row.appendChild(msgSpan);
    this._rowNodes.set(entry.id, row);
    return row;
  }

  // Auto-clean every 20 minutes: removes info/warn noise but PRESERVES all
  // critical error/crash entries (and the persisted localStorage crash log,
  // which is only wiped by the CLEAR button).
  _pruneOldLogs() {
    const kept = [];
    const keptIds = new Set();
    for (const l of this.logs) {
      if (l.level === "error") {
        kept.push(l);
        keptIds.add(l.id);
      }
    }
    for (const id of Array.from(this._logById.keys())) {
      if (!keptIds.has(id)) {
        this._logById.delete(id);
        this._rowNodes.delete(id);
      }
    }
    this.logs = kept;
    this._renderLog();
    this.log("Log auto-cleaned (20 min) — crash/error entries preserved", "info");
  }

  log(message, level = "info") {
    const ts = new Date().toLocaleTimeString();
    const entry = { id: this._nextLogId++, ts, message: String(message), level };
    this.logs.unshift(entry);
    this._logById.set(entry.id, entry);

    let evicted = null;
    if (this.logs.length > LOG_MAX_ROWS) {
      evicted = this.logs.pop();
      if (evicted) {
        this._logById.delete(evicted.id);
        const oldRow = this._rowNodes.get(evicted.id);
        if (oldRow?.parentNode) oldRow.remove();
        this._rowNodes.delete(evicted.id);
      }
    }

    const body = this._els.body;
    if (!body) return;
    const term = (this._searchTerm || "").toLowerCase();
    if (this._matchesSearch(entry, term)) {
      const row = this._getOrCreateRowNode(entry);
      body.prepend(row);
      const count = body.children.length;
      this._setStatText("count", this._els.count, count);
    } else if (evicted) {
      this._setStatText("count", this._els.count, body.children.length);
    }
  }

  _renderLog() {
    const body = this._els.body;
    if (!body) return;
    const term = (this._searchTerm || "").toLowerCase();
    const filtered = term
      ? this.logs.filter((l) => this._matchesSearch(l, term))
      : this.logs;
    const frag = document.createDocumentFragment();
    for (const entry of filtered) {
      frag.appendChild(this._getOrCreateRowNode(entry));
    }
    body.replaceChildren(frag);
    this._setStatText("count", this._els.count, filtered.length);
  }

  async optimizeRam(btnEl = null) {
    if (this._optimizingRam) return;
    this._optimizingRam = true;
    const btn = btnEl || this.container?.querySelector("#logger-optimize-ram");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "OPTIMIZING...";
    }
    const beforeNative = typeof rustBridge.telemetry?.ramMb === "number"
      ? Math.round(rustBridge.telemetry.ramMb)
      : null;
    const beforeHeap = getMemoryStats().usedMB ?? null;

    try {
      await emergencyFlushAll();
      forceGC();
      if (rustBridge.enabled) {
        await rustBridge.trimNativeCache(64);
        await rustBridge.refreshTelemetry?.();
      }
      this.sample();
      const afterNative = typeof rustBridge.telemetry?.ramMb === "number"
        ? Math.round(rustBridge.telemetry.ramMb)
        : null;
      const afterHeap = getMemoryStats().usedMB ?? null;
      let detail;
      if (beforeNative !== null && afterNative !== null) {
        detail = afterNative < beforeNative
          ? `freed ${beforeNative - afterNative}MB (${beforeNative}MB → ${afterNative}MB)`
          : afterNative === beforeNative
            ? `cache already lean (${afterNative}MB)`
            : `native cache trimmed (${beforeNative}MB → ${afterNative}MB)`;
      } else if (beforeNative !== null) {
        detail = `native cache trimmed (was ${beforeNative}MB)`;
      } else if (beforeHeap !== null) {
        detail = `JS heap ${beforeHeap}MB -> ${afterHeap ?? beforeHeap}MB`;
      } else {
        detail = "cold sample caches flushed";
      }
      this.log(`RAM optimized: ${detail} — active patch preserved`, "info");
      if (btn) btn.textContent = "OPTIMIZED ✓";
    } catch (err) {
      this.log(`RAM optimize warning: ${err?.message || "cache trim partial"}`, "warn");
      if (btn) btn.textContent = "OPTIMIZE RAM";
    } finally {
      setTimeout(() => {
        if (btn) {
          btn.disabled = false;
          btn.textContent = "OPTIMIZE RAM";
        }
        this._optimizingRam = false;
      }, 1400);
    }
  }

  copyLogs() {
    const text = this.logs.map(l => `[${l.ts}] ${l.level.toUpperCase()} ${l.message}`).join("\n");
    navigator.clipboard.writeText(text).then(() => {
      this.log("Logs copied to clipboard", "info");
    }).catch(() => {
      this.log("Copy failed", "warn");
    });
  }

  exportLogs() {
    const data = {
      device: this.deviceConfig,
      samples: this._samples,
      logs: this.logs
    };
    const blob = new Blob([JSON.stringify(data,null,2)], {type:"application/json"});
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `midikey-logger-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    this.log("Logs exported", "info");
  }
}
