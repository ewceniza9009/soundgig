import { escapeHtml } from "../utils/escape-html.js";
import { animateModalIn } from "../utils/motion.js";

export class CustomModal {
  static createOverlay() {
    const existing = document.getElementById("custom-modal-overlay");
    if (existing) existing.remove();

    const overlay = document.createElement("div");
    overlay.id = "custom-modal-overlay";
    overlay.className = "custom-modal-overlay";
    document.body.appendChild(overlay);
    return overlay;
  }

  static close() {
    const overlay = document.getElementById("custom-modal-overlay");
    if (overlay) overlay.remove();
  }

  static prompt(title, message, placeholder = "", defaultValue = "") {
    return new Promise((resolve) => {
      const overlay = this.createOverlay();
      
      overlay.innerHTML = `
        <div class="custom-modal-card">
          <h3 class="custom-modal-title">${escapeHtml(title)}</h3>
          <p class="custom-modal-message">${escapeHtml(message)}</p>
          <input type="text" id="custom-modal-input" class="custom-modal-input" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml(defaultValue)}" autocomplete="off" spellcheck="false" />
          <div class="custom-modal-actions">
            <button class="custom-modal-btn secondary" id="custom-modal-cancel">CANCEL</button>
            <button class="custom-modal-btn primary" id="custom-modal-ok">OK</button>
          </div>
        </div>
      `;
      animateModalIn(overlay.querySelector(".custom-modal-card"));

      const input = overlay.querySelector("#custom-modal-input");
      const cancelBtn = overlay.querySelector("#custom-modal-cancel");
      const okBtn = overlay.querySelector("#custom-modal-ok");

      setTimeout(() => input.focus(), 50);

      const submit = () => {
        const val = input.value.trim();
        this.close();
        resolve(val.length > 0 ? val : null);
      };

      const cancel = () => {
        this.close();
        resolve(null);
      };

      okBtn.addEventListener("click", submit);
      cancelBtn.addEventListener("click", cancel);
      
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") submit();
        if (e.key === "Escape") cancel();
      });
    });
  }

  static confirm(title, message, options = {}) {
    const confirmLabel = typeof options?.confirmLabel === "string" && options.confirmLabel.trim()
      ? options.confirmLabel.trim()
      : "CONFIRM";
    const cancelLabel = typeof options?.cancelLabel === "string" && options.cancelLabel.trim()
      ? options.cancelLabel.trim()
      : "CANCEL";
    return new Promise((resolve) => {
      const overlay = this.createOverlay();
      
      overlay.innerHTML = `
        <div class="custom-modal-card" role="dialog" aria-modal="true">
          <h3 class="custom-modal-title">${escapeHtml(title)}</h3>
          <p class="custom-modal-message">${escapeHtml(message)}</p>
          <div class="custom-modal-actions">
            <button class="custom-modal-btn secondary" id="custom-modal-cancel">${escapeHtml(cancelLabel)}</button>
            <button class="custom-modal-btn danger" id="custom-modal-ok">${escapeHtml(confirmLabel)}</button>
          </div>
        </div>
      `;
      animateModalIn(overlay.querySelector(".custom-modal-card"));

      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        window.removeEventListener("keydown", onKeyDown);
        this.close();
        resolve(result);
      };
      const onKeyDown = (e) => {
        if (e.key === "Escape") done(false);
      };
      window.addEventListener("keydown", onKeyDown);

      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) done(false);
      });
      overlay.querySelector("#custom-modal-ok").addEventListener("click", () => done(true));
      overlay.querySelector("#custom-modal-cancel").addEventListener("click", () => done(false));
    });
  }

  static alert(title, message) {
    return new Promise((resolve) => {
      const overlay = this.createOverlay();
      
      overlay.innerHTML = `
        <div class="custom-modal-card">
          <h3 class="custom-modal-title">${escapeHtml(title)}</h3>
          <p class="custom-modal-message">${escapeHtml(message)}</p>
          <div class="custom-modal-actions">
            <button class="custom-modal-btn primary" id="custom-modal-ok">OK</button>
          </div>
        </div>
      `;

      overlay.querySelector("#custom-modal-ok").addEventListener("click", () => {
        this.close();
        resolve();
      });
    });
  }
}
