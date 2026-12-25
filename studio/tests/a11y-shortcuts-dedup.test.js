import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  clampMidiNote,
  clampMidiVelocity,
  activateKeyboardNote,
  releaseKeyboardNote,
  setTextIfChanged,
  toggleClassIfChanged,
  announceStatus,
} from "../src/utils/keyboard-note-helper.js";
import {
  SHORTCUT_GROUPS,
  ShortcutsModal,
} from "../src/components/shortcuts-modal.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(STUDIO_ROOT, "..");

function readCssBundle(fullPath) {
  const raw = fs.readFileSync(fullPath, "utf8");
  const dir = path.dirname(fullPath);
  return raw.replace(/@import\s+["']([^"']+)["'];/g, (_, target) => {
    const resolved = path.resolve(dir, target);
    return fs.existsSync(resolved) ? fs.readFileSync(resolved, "utf8") : "";
  });
}

/**
 * Minimal lightweight DOM shim so modal and live-region tests run in Node without jsdom.
 */
function createMockDom() {
  const byId = new Map();
  const docListeners = new Map();
  let activeElement = null;

  function makeElement(tagName) {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const children = [];
    let _id = "";
    let _text = "";
    let _textWrites = 0;
    let _classWrites = 0;

    const el = {
      tagName: String(tagName).toUpperCase(),
      type: "",
      style: {},
      children,
      parentNode: null,
      get id() {
        return _id;
      },
      set id(v) {
        if (_id && byId.get(_id) === el) byId.delete(_id);
        _id = String(v);
        if (_id) byId.set(_id, el);
      },
      get textContent() {
        return _text;
      },
      set textContent(v) {
        _textWrites += 1;
        _text = String(v);
      },
      get className() {
        return Array.from(classes).join(" ");
      },
      set className(v) {
        classes.clear();
        for (const c of String(v).split(/\s+/).filter(Boolean)) classes.add(c);
      },
      classList: {
        add(...cls) {
          for (const c of cls) {
            if (!classes.has(c)) {
              classes.add(c);
              _classWrites += 1;
            }
          }
        },
        remove(...cls) {
          for (const c of cls) {
            if (classes.delete(c)) _classWrites += 1;
          }
        },
        toggle(c, force) {
          const want = force === undefined ? !classes.has(c) : !!force;
          if (want) {
            if (!classes.has(c)) {
              classes.add(c);
              _classWrites += 1;
            }
            return true;
          }
          if (classes.delete(c)) _classWrites += 1;
          return false;
        },
        contains(c) {
          return classes.has(c);
        },
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === "id") el.id = String(v);
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      appendChild(child) {
        if (child.parentNode) child.remove();
        child.parentNode = el;
        children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      remove() {
        const detachIds = (node) => {
          if (node.id && byId.get(node.id) === node) byId.delete(node.id);
          for (const c of node.children) detachIds(c);
        };
        detachIds(el);
        if (!el.parentNode) return;
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
        el.parentNode = null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(ev) {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
      },
      focus() {
        activeElement = el;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const c of node.children) {
            if (sel.includes("button") && c.tagName === "BUTTON") out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      _getStats() {
        return { textWrites: _textWrites, classWrites: _classWrites };
      },
    };
    return el;
  }

  const body = makeElement("body");
  const documentMock = {
    body,
    get activeElement() {
      return activeElement;
    },
    set activeElement(v) {
      activeElement = v;
    },
    createElement: (tag) => makeElement(tag),
    getElementById: (id) => byId.get(id) || null,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      for (const fn of (docListeners.get(ev.type) || []).slice()) fn(ev);
    },
  };

  return { documentMock, makeElement, byId };
}

describe("M-3: Shared keyboard-note-helper module", () => {
  let prevDocument;

  beforeEach(() => {
    prevDocument = globalThis.document;
  });

  afterEach(() => {
    globalThis.document = prevDocument;
  });

  it("clamps MIDI note numbers to [0, 127] and velocities to [1, 127]", () => {
    expect(clampMidiNote(-12)).toBe(0);
    expect(clampMidiNote(60.4)).toBe(60);
    expect(clampMidiNote(60.6)).toBe(61);
    expect(clampMidiNote(200)).toBe(127);
    expect(clampMidiNote(Number.NaN)).toBe(0);

    expect(clampMidiVelocity(0)).toBe(1);
    expect(clampMidiVelocity(-50)).toBe(1);
    expect(clampMidiVelocity(99.6)).toBe(100);
    expect(clampMidiVelocity(999)).toBe(127);
    expect(clampMidiVelocity(undefined)).toBe(95);
  });

  it("dispatches unified activateKeyboardNote & releaseKeyboardNote to engine or arpeggiator", () => {
    const engine = { noteOn: vi.fn(), noteOff: vi.fn() };
    const onVisual = vi.fn();

    const onRes = activateKeyboardNote(engine, 140, 200, "touch", { onVisual });
    expect(onRes).toEqual({
      note: 127,
      velocity: 127,
      source: "touch",
      active: true,
    });
    expect(engine.noteOn).toHaveBeenCalledWith(127, 127);
    expect(onVisual).toHaveBeenCalledWith(127, true, 127, "touch");

    const offRes = releaseKeyboardNote(engine, -3, "touch", { onVisual });
    expect(offRes).toEqual({ note: 0, source: "touch", active: false });
    expect(engine.noteOff).toHaveBeenCalledWith(0);
    expect(onVisual).toHaveBeenCalledWith(0, false, 0, "touch");

    // When arpeggiator is enabled, route through arpeggiator instead of direct engine
    const arp = {
      enabled: true,
      handleNoteOn: vi.fn(),
      handleNoteOff: vi.fn(),
    };
    engine.noteOn.mockClear();
    engine.noteOff.mockClear();

    activateKeyboardNote(engine, 60, 88, "keyboard", { arpeggiator: arp });
    releaseKeyboardNote(engine, 60, "keyboard", { arpeggiator: arp });
    expect(arp.handleNoteOn).toHaveBeenCalledWith(60, 88);
    expect(arp.handleNoteOff).toHaveBeenCalledWith(60);
    expect(engine.noteOn).not.toHaveBeenCalled();
    expect(engine.noteOff).not.toHaveBeenCalled();
  });

  it("performs diff-only DOM writes via setTextIfChanged and toggleClassIfChanged", () => {
    const { makeElement } = createMockDom();
    const el = makeElement("span");
    const objState = {};

    expect(setTextIfChanged(el, objState, "label", "Grand Piano")).toBe(true);
    expect(setTextIfChanged(el, objState, "label", "Grand Piano")).toBe(false);
    expect(el.textContent).toBe("Grand Piano");
    expect(el._getStats().textWrites).toBe(1);

    const mapState = new Map();
    expect(toggleClassIfChanged(el, mapState, "active", "is-on", true)).toBe(
      true,
    );
    expect(toggleClassIfChanged(el, mapState, "active", "is-on", true)).toBe(
      false,
    );
    expect(el.classList.contains("is-on")).toBe(true);
    expect(el._getStats().classWrites).toBe(1);

    expect(toggleClassIfChanged(el, mapState, "active", "is-on", false)).toBe(
      true,
    );
    expect(el.classList.contains("is-on")).toBe(false);
    expect(el._getStats().classWrites).toBe(2);
  });

  it("creates and reuses #sg-a11y-live-region with aria-live=polite in announceStatus", () => {
    const { documentMock } = createMockDom();
    globalThis.document = documentMock;

    const r1 = announceStatus("Preset loaded: Studio Rhodes");
    expect(r1).toBeTruthy();
    expect(r1.id).toBe("sg-a11y-live-region");
    expect(r1.getAttribute("role")).toBe("status");
    expect(r1.getAttribute("aria-live")).toBe("polite");
    expect(r1.getAttribute("aria-atomic")).toBe("true");
    expect(r1.textContent).toBe("Preset loaded: Studio Rhodes");
    expect(documentMock.body.children.length).toBe(1);

    const r2 = announceStatus("All notes released");
    expect(r2).toBe(r1);
    expect(r2.textContent).toBe("All notes released");
    expect(documentMock.body.children.length).toBe(1);
  });
});

describe("A-3: ShortcutsModal & README documentation parity", () => {
  let prevDocument;

  beforeEach(() => {
    prevDocument = globalThis.document;
  });

  afterEach(() => {
    globalThis.document = prevDocument;
  });

  it("renders accessible role=dialog with aria-modal=true, closes on Escape, and restores focus", () => {
    const { documentMock, makeElement } = createMockDom();
    globalThis.document = documentMock;

    const triggerBtn = makeElement("button");
    triggerBtn.id = "btn-hud-shortcuts";
    triggerBtn.focus();

    const modal = new ShortcutsModal();
    const dialog = modal.open(triggerBtn);

    expect(modal.isOpen).toBe(true);
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-labelledby")).toBe("sg-shortcuts-title");
    expect(documentMock.activeElement?.id).toBe("sg-shortcuts-close-btn");

    // Pressing Escape dismisses the modal and restores focus to triggerBtn
    documentMock.dispatchEvent({
      type: "keydown",
      key: "Escape",
      code: "Escape",
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });

    expect(modal.isOpen).toBe(false);
    expect(documentMock.getElementById("sg-shortcuts-dialog")).toBeNull();
    expect(documentMock.activeElement).toBe(triggerBtn);
  });

  it("uses zero innerHTML and zero inline <style> in shortcuts-modal.js", () => {
    const src = fs.readFileSync(
      path.join(STUDIO_ROOT, "src/components/shortcuts-modal.js"),
      "utf8",
    );
    expect(src).not.toMatch(/\.innerHTML\b/);
    expect(src).not.toMatch(/<style[\s>]/i);
    expect(src).toContain('import "../css/shortcuts-modal.css"');
  });

  it("styles Quick Tour footer button with dedicated .sg-shortcuts-tour-btn class instead of .sg-shortcuts-close", () => {
    const { documentMock } = createMockDom();
    globalThis.document = documentMock;

    const modal = new ShortcutsModal();
    modal.open();

    const tourBtn = documentMock.getElementById("sg-shortcuts-tour-btn");
    expect(tourBtn).toBeTruthy();
    expect(tourBtn.textContent).toBe("Quick Tour");
    expect(tourBtn.classList.contains("sg-shortcuts-tour-btn")).toBe(true);
    expect(tourBtn.classList.contains("sg-shortcuts-close")).toBe(false);

    modal.close();

    const modalCss = fs.readFileSync(
      path.join(STUDIO_ROOT, "src/css/shortcuts-modal.css"),
      "utf8",
    );
    const tourRuleMatch = modalCss.match(/\.sg-shortcuts-tour-btn\s*\{([\s\S]*?)\}/);
    expect(tourRuleMatch).toBeTruthy();
    expect(tourRuleMatch[1]).toContain("white-space: nowrap");
    expect(tourRuleMatch[1]).toContain("width: auto");
    expect(tourRuleMatch[1]).not.toContain("48px");
    expect(modalCss).toContain('[data-theme="light"] .sg-shortcuts-tour-btn');

    const lightCss = fs.readFileSync(
      path.join(STUDIO_ROOT, "src/css/light-app.css"),
      "utf8",
    );
    expect(lightCss).toContain('[data-theme="light"] .sg-shortcuts-tour-btn');
  });

  it("matches every shortcut group and key binding in SHORTCUT_GROUPS against README.md", () => {
    const readme = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
    expect(readme).toContain("## ⌨️ Keyboard Shortcuts");

    expect(SHORTCUT_GROUPS.length).toBeGreaterThanOrEqual(4);
    for (const group of SHORTCUT_GROUPS) {
      expect(readme).toContain(group.title);
      for (const item of group.items) {
        expect(readme).toContain(item.keys);
      }
    }
  });
});

describe("A-1: VirtualKeyboardUI & GigHudUI static ARIA and keyboard coverage guards", () => {
  it("verifies roving tabindex, Arrow/Home/End/Escape handlers, and ARIA roles in virtual-keyboard.js", () => {
    const vkSrc = fs.readFileSync(
      path.join(STUDIO_ROOT, "src/components/virtual-keyboard.js"),
      "utf8",
    );

    expect(vkSrc).toContain('from "../utils/keyboard-note-helper.js"');
    expect(vkSrc).toContain("activateKeyboardNote(");
    expect(vkSrc).toContain("releaseKeyboardNote(");
    expect(vkSrc).toContain('role="group"');
    expect(vkSrc).toContain('aria-label="88-Key Virtual Piano Keyboard"');
    expect(vkSrc).toContain('role="button"');
    expect(vkSrc).toContain('aria-label="Piano key ${noteName}${octave}"');
    expect(vkSrc).toContain('tabindex="${midi === this.focusedMidi ? "0" : "-1"}"');
    expect(vkSrc).toContain("setRovingFocus(");
    expect(vkSrc).toContain('e.key === "ArrowLeft"');
    expect(vkSrc).toContain('e.key === "ArrowRight"');
    expect(vkSrc).toContain('e.key === "Home"');
    expect(vkSrc).toContain('e.key === "End"');
    expect(vkSrc).toContain('e.key === "Escape"');
    expect(vkSrc).toContain('announceStatus("All notes released")');
    expect(vkSrc).toContain('setAttribute("aria-pressed"');
  });

  it("verifies ARIA roles/states, keyboard-operable pills, Escape close, and ShortcutsModal trigger in gig-hud.js", () => {
    const hudSrc = fs.readFileSync(
      path.join(STUDIO_ROOT, "src/components/gig-hud.js"),
      "utf8",
    );

    expect(hudSrc).toContain('from "../utils/keyboard-note-helper.js"');
    expect(hudSrc).toContain('from "./shortcuts-modal.js"');
    expect(hudSrc).toContain("setTextIfChanged(");
    expect(hudSrc).toContain("toggleClassIfChanged(");
    expect(hudSrc).toContain("announceStatus(");
    expect(hudSrc).toContain('id="btn-hud-shortcuts"');
    expect(hudSrc).toContain('aria-label="Keyboard Shortcuts"');
    expect(hudSrc).toContain('e.key === "?"');
    expect(hudSrc).toContain('aria-expanded=');
    expect(hudSrc).toContain('aria-controls="hud-tools-drawer"');
    expect(hudSrc).toContain('aria-pressed=');
    // Interactive latency & MIDI pills must be keyboard-reachable buttons
    expect(hudSrc).toMatch(
      /id="hud-audio-midi-pill"[^>]*role="button"[^>]*tabindex="0"/,
    );
    expect(hudSrc).toContain('if (e.key === "Enter" || e.key === " ")');
    expect(hudSrc).toContain('if (e.key === "Escape")');
  });

  it("keeps Triton sound selection keyboard-operable and announces selected sounds and panic", () => {
    const tritonSrc = fs.readFileSync(
      path.join(STUDIO_ROOT, "src/components/triton-workstation-ui.js"),
      "utf8",
    );
    const keyboardSrc = fs.readFileSync(
      path.join(STUDIO_ROOT, "src/components/virtual-keyboard.js"),
      "utf8",
    );

    expect(tritonSrc).toContain('document.createElement("button")');
    expect(tritonSrc).toContain('type="button" class="triton-prog-cell');
    expect(tritonSrc).toContain(
      'tabindex="${p.id === this.focusedProgramId ? "0" : "-1"}"',
    );
    expect(tritonSrc).toContain(
      'candidate.setAttribute("tabindex", candidate === cell ? "0" : "-1")',
    );
    expect(tritonSrc).toContain('case "ArrowLeft":');
    expect(tritonSrc).toContain('case "ArrowRight":');
    expect(tritonSrc).toContain('case "ArrowUp":');
    expect(tritonSrc).toContain('case "ArrowDown":');
    expect(tritonSrc).toContain('case "Home":');
    expect(tritonSrc).toContain('case "End":');
    expect(tritonSrc).toContain('if (e.key === "Enter")');
    expect(tritonSrc).toContain('if (e.key === " ")');
    expect(tritonSrc).toContain("if (!e.repeat) cell.click()");
    expect(tritonSrc).toContain("this._pendingSpaceProgramCell = cell");
    expect(tritonSrc).toContain("programs[0]?.id");
    expect(tritonSrc).toContain('setAttribute("aria-pressed", isActive ? "true" : "false")');
    expect(tritonSrc).toContain("announceStatus(`Sound selected: ${prog.name}`)");
    const tritonCss = readCssBundle(
      path.join(STUDIO_ROOT, "src/css/triton.css"),
    );
    expect(tritonCss).toContain(".triton-prog-cell:focus-visible");
    expect(tritonCss).toContain("grid-auto-rows: 48px");
    const panicCallback = keyboardSrc.match(
      /multiLayerEngine\.onPanicCallback = \(\) => \{([\s\S]*?)\n    \};/,
    );
    expect(panicCallback?.[1]).toContain('announceStatus("All notes released")');
  });

  it("confirms A-2 accessibility audit report exists with required sections", () => {
    const auditPath = path.join(REPO_ROOT, "docs/accessibility-audit.md");
    expect(fs.existsSync(auditPath)).toBe(true);
    const audit = fs.readFileSync(auditPath, "utf8");
    expect(audit).toContain("NVDA");
    expect(audit).toContain("TalkBack");
    expect(audit).toContain("WCAG 2.1 AA");
    expect(audit).toContain("48 dp");
    expect(audit).toContain("Dark Studio Mode");
    expect(audit).toContain("Sunlight Light Mode");
  });
});
