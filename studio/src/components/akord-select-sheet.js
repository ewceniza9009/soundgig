// @ts-check
/**
 * Custom flat-matte Akord Dropdown Popover/Sheet replacing ugly native Android
 * WebView `<select>` spinner dialogs (and unifying dropdown look on desktop).
 *
 * Works transparently for every `<select>` across the entire app:
 *   - Keeps native `<select>` as the single source of truth for `.value`, options,
 *     accessibility, and `change`/`input` event listeners.
 *   - Skips `multiple`, `size > 1`, disabled, or `[data-native-select]` controls.
 *   - Auto-adds inline search when a select has > 12 options.
 */

import { animateModalIn } from "../utils/motion.js";

/** @type {{ backdrop: HTMLElement, panel: HTMLElement, selectEl: HTMLSelectElement, cleanup: () => void } | null} */
let activeSheet = null;
let installed = false;

function isEligibleSelect(el) {
  if (!el || el.tagName !== "SELECT") return false;
  if (el.disabled || el.multiple) return false;
  if (Number(el.size || 0) > 1) return false;
  if (el.hasAttribute("data-native-select")) return false;
  return true;
}

function getSelectLabel(selectEl) {
  const aria = selectEl.getAttribute("aria-label")?.trim();
  if (aria) return aria;
  const title = selectEl.getAttribute("title")?.trim();
  if (title) return title;
  if (selectEl.id) {
    const lbl = document.querySelector(`label[for="${CSS.escape ? CSS.escape(selectEl.id) : selectEl.id}"]`);
    const txt = lbl?.textContent?.trim();
    if (txt) return txt;
  }
  const wrappingLabel = selectEl.closest?.("label");
  if (wrappingLabel) {
    const span = wrappingLabel.querySelector(".settings-label, .sg-ui-label, span");
    const txt = span?.textContent?.trim();
    if (txt) return txt;
  }
  return "Select Option";
}

export function closeAkordSelectSheet() {
  if (!activeSheet) return;
  const cur = activeSheet;
  activeSheet = null;
  cur.cleanup();
  cur.backdrop.remove();
}

/**
 * Opens the custom Akord dropdown popover anchored to `selectEl`.
 * @param {HTMLSelectElement} selectEl
 */
export function openAkordSelectSheet(selectEl) {
  if (typeof document === "undefined" || !isEligibleSelect(selectEl)) return null;
  closeAkordSelectSheet();

  const backdrop = document.createElement("div");
  backdrop.className = "ak-select-backdrop";
  backdrop.setAttribute("role", "presentation");

  const panel = document.createElement("div");
  panel.className = "ak-select-panel";
  panel.setAttribute("role", "listbox");
  const labelText = getSelectLabel(selectEl);
  panel.setAttribute("aria-label", labelText);

  // Header
  const header = document.createElement("div");
  header.className = "ak-select-header";
  const titleEl = document.createElement("span");
  titleEl.className = "ak-select-title";
  titleEl.textContent = labelText;
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ak-select-close";
  closeBtn.setAttribute("aria-label", "Close");
  if (typeof document.createElementNS === "function") {
    const closeSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    closeSvg.setAttribute("class", "sg-svg-ico");
    closeSvg.setAttribute("width", "14");
    closeSvg.setAttribute("height", "14");
    closeSvg.setAttribute("viewBox", "0 0 24 24");
    closeSvg.setAttribute("fill", "none");
    closeSvg.setAttribute("stroke", "currentColor");
    closeSvg.setAttribute("stroke-width", "1.75");
    closeSvg.setAttribute("stroke-linecap", "round");
    closeSvg.setAttribute("stroke-linejoin", "round");
    closeSvg.setAttribute("aria-hidden", "true");
    const line1 = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line1.setAttribute("x1", "18");
    line1.setAttribute("y1", "6");
    line1.setAttribute("x2", "6");
    line1.setAttribute("y2", "18");
    const line2 = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line2.setAttribute("x1", "6");
    line2.setAttribute("y1", "6");
    line2.setAttribute("x2", "18");
    line2.setAttribute("y2", "18");
    closeSvg.append(line1, line2);
    closeBtn.appendChild(closeSvg);
  } else {
    closeBtn.textContent = "×";
  }
  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    closeAkordSelectSheet();
  });
  header.append(titleEl, closeBtn);
  panel.appendChild(header);

  const totalOptions = selectEl.options?.length || 0;
  let searchInput = null;
  if (totalOptions > 12) {
    const searchWrap = document.createElement("div");
    searchWrap.className = "ak-select-search-wrap";
    searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.className = "ak-select-search";
    searchInput.placeholder = "Filter options…";
    searchWrap.appendChild(searchInput);
    panel.appendChild(searchWrap);
  }

  const list = document.createElement("div");
  list.className = "ak-select-list";
  panel.appendChild(list);

  /** @type {HTMLButtonElement[]} */
  const optionButtons = [];
  let selectedBtn = null;

  const chooseOption = (opt) => {
    if (opt.disabled) return;
    const prevValue = selectEl.value;
    selectEl.value = opt.value;
    closeAkordSelectSheet();
    if (prevValue !== opt.value || typeof Event === "function") {
      selectEl.dispatchEvent(new Event("input", { bubbles: true }));
      selectEl.dispatchEvent(new Event("change", { bubbles: true }));
    }
  };

  const renderChild = (node, container) => {
    if (node.tagName === "OPTGROUP") {
      const grp = document.createElement("div");
      grp.className = "ak-select-group";
      grp.textContent = node.label || "";
      grp.setAttribute("data-group", "1");
      container.appendChild(grp);
      for (const child of node.children) {
        renderChild(child, container);
      }
      return;
    }
    if (node.tagName !== "OPTION") return;
    const opt = /** @type {HTMLOptionElement} */ (node);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ak-select-option";
    btn.setAttribute("role", "option");
    const isSel = opt.value === selectEl.value || opt.selected;
    btn.setAttribute("aria-selected", isSel ? "true" : "false");
    if (isSel) {
      btn.classList.add("is-selected");
      selectedBtn = btn;
    }
    if (opt.disabled) {
      btn.disabled = true;
      btn.classList.add("is-disabled");
    }

    const txt = document.createElement("span");
    txt.className = "ak-select-option-label";
    txt.textContent = opt.textContent || opt.label || opt.value;

    const check = document.createElement("span");
    check.className = "ak-select-option-check";
    check.setAttribute("aria-hidden", "true");
    check.textContent = isSel ? "✓" : "";

    btn.append(txt, check);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      chooseOption(opt);
    });
    optionButtons.push(btn);
    container.appendChild(btn);
  };

  const children = selectEl.children?.length ? Array.from(selectEl.children) : Array.from(selectEl.options || []);
  for (const child of children) {
    renderChild(child, list);
  }

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      const q = searchInput.value.trim().toLowerCase();
      for (const btn of optionButtons) {
        const match = !q || (btn.textContent || "").toLowerCase().includes(q);
        btn.style.display = match ? "" : "none";
      }
      list.querySelectorAll('.ak-select-group[data-group="1"]').forEach((grp) => {
        if (!(grp instanceof HTMLElement)) return;
        let next = grp.nextElementSibling;
        let anyVisible = false;
        while (next && !next.hasAttribute("data-group")) {
          if (next instanceof HTMLElement && next.style.display !== "none") {
            anyVisible = true;
            break;
          }
          next = next.nextElementSibling;
        }
        grp.style.display = anyVisible ? "" : "none";
      });
    });
  }

  backdrop.appendChild(panel);
  document.body.appendChild(backdrop);

  // Anchor cleanly below (or above if tighter below) trigger rect, clamped to viewport
  const positionPanel = () => {
    const vw = typeof window !== "undefined" ? window.innerWidth || 1024 : 1024;
    const vh = typeof window !== "undefined" ? window.innerHeight || 768 : 768;
    const margin = 10;
    const rect = selectEl.getBoundingClientRect?.() || {
      left: margin,
      right: 220,
      top: 100,
      bottom: 132,
      width: 200,
      height: 32,
    };
    const desiredW = Math.min(vw - margin * 2, Math.max(220, Math.min(360, rect.width + 48)));
    panel.style.width = `${Math.round(desiredW)}px`;

    const spaceBelow = vh - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const maxH = Math.min(340, Math.max(160, Math.floor(vh * 0.62)));
    panel.style.maxHeight = `${maxH}px`;

    let left = rect.left;
    if (left + desiredW > vw - margin) left = vw - margin - desiredW;
    if (left < margin) left = margin;
    panel.style.left = `${Math.round(left)}px`;

    const estH = Math.min(maxH, panel.offsetHeight || 240);
    if (spaceBelow >= Math.min(180, estH) || spaceBelow >= spaceAbove) {
      const top = Math.min(vh - margin - estH, Math.max(margin, rect.bottom + 5));
      panel.style.top = `${Math.round(top)}px`;
    } else {
      const top = Math.max(margin, rect.top - estH - 5);
      panel.style.top = `${Math.round(top)}px`;
    }
  };

  positionPanel();
  if (selectedBtn && typeof selectedBtn.scrollIntoView === "function") {
    try {
      selectedBtn.scrollIntoView({ block: "nearest" });
    } catch {}
  }
  animateModalIn(panel);

  const openedAt = Date.now();
  const stopEvent = (e) => {
    e.stopPropagation();
  };
  const onBackdropClick = (e) => {
    e.stopPropagation();
    // Ignore trailing mouseup/click synthesized from the same tap that opened the sheet
    if (Date.now() - openedAt < 260) return;
    if (e.target === backdrop) closeAkordSelectSheet();
  };
  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeAkordSelectSheet();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const visible = optionButtons.filter((b) => !b.disabled && b.style.display !== "none");
      if (!visible.length) return;
      e.preventDefault();
      const idx = visible.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
      const nextIdx =
        e.key === "ArrowDown"
          ? (idx + 1) % visible.length
          : idx <= 0
            ? visible.length - 1
            : idx - 1;
      visible[nextIdx].focus();
    }
  };
  // Reposition instead of closing on resize (Android WebView fires resize on soft-keyboard / bar shifts)
  const onResize = () => positionPanel();

  backdrop.addEventListener("pointerdown", stopEvent);
  backdrop.addEventListener("mousedown", stopEvent);
  backdrop.addEventListener("click", onBackdropClick);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("resize", onResize);

  activeSheet = {
    backdrop,
    panel,
    selectEl,
    cleanup: () => {
      backdrop.removeEventListener("pointerdown", stopEvent);
      backdrop.removeEventListener("mousedown", stopEvent);
      backdrop.removeEventListener("click", onBackdropClick);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
    },
  };

  return panel;
}

/**
 * Installs global capture interceptors so every `<select>` uses the custom Akord
 * popover instead of the stock Android WebView AlertDialog spinner.
 */
export function installAkordSelectSheets() {
  if (installed || typeof document === "undefined") return;
  installed = true;

  let touchStartX = 0;
  let touchStartY = 0;
  let touchTarget = null;
  let suppressNextMouse = false;

  document.addEventListener(
    "touchstart",
    (e) => {
      const el = e.target instanceof Element ? e.target.closest("select") : null;
      if (!isEligibleSelect(el) || e.touches.length !== 1) {
        touchTarget = null;
        return;
      }
      touchTarget = el;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    },
    { capture: true, passive: true },
  );

  document.addEventListener(
    "touchend",
    (e) => {
      if (!touchTarget) return;
      const el = touchTarget;
      touchTarget = null;
      const t = e.changedTouches?.[0];
      if (!t) return;
      if (Math.hypot(t.clientX - touchStartX, t.clientY - touchStartY) > 10) {
        return; // user was scrolling
      }
      if (!isEligibleSelect(el)) return;
      e.preventDefault();
      e.stopPropagation();
      suppressNextMouse = true;
      setTimeout(() => {
        suppressNextMouse = false;
      }, 320);
      openAkordSelectSheet(el);
    },
    { capture: true, passive: false },
  );

  document.addEventListener(
    "mousedown",
    (e) => {
      if (e.button !== 0) return;
      const el = e.target instanceof Element ? e.target.closest("select") : null;
      if (!isEligibleSelect(el)) return;
      e.preventDefault();
      e.stopPropagation();
      if (suppressNextMouse) return;
      openAkordSelectSheet(el);
    },
    { capture: true },
  );

  document.addEventListener(
    "click",
    (e) => {
      const el = e.target instanceof Element ? e.target.closest("select") : null;
      if (!isEligibleSelect(el)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true },
  );

  document.addEventListener(
    "keydown",
    (e) => {
      const el = e.target;
      if (!(el instanceof HTMLSelectElement) || !isEligibleSelect(el)) return;
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        openAkordSelectSheet(el);
      }
    },
    { capture: true },
  );
}
