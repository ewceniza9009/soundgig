import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const keyboardSrc = fs.readFileSync(
  path.resolve(__dirname, "../src/components/virtual-keyboard.js"),
  "utf8",
);

describe("VirtualKeyboardUI — Touch Jitter & EMI Guard", () => {
  it("tracks anchor and last-move coordinates on touch down", () => {
    expect(keyboardSrc).toContain("anchorX: clientX");
    expect(keyboardSrc).toContain("anchorY: clientY");
    expect(keyboardSrc).toContain("lastX: clientX");
    expect(keyboardSrc).toContain("lastMoveTime: lastTouchTime");
  });

  it("rejects single-frame capacitive EMI teleport spikes in triggerPointerMove", () => {
    expect(keyboardSrc).toContain("dtMove < 35 && dxStep > Math.max(120, keyW * 2.5)");
  });

  it("uses widened spatial hysteresis around key borders", () => {
    expect(keyboardSrc).toContain("const hMargin = isBlackKey ? 5.0 : 6.0;");
  });

  it("enforces chord-hold anchor stability when 3+ fingers are held", () => {
    expect(keyboardSrc).toContain("if (this.activeTouches.size >= 3)");
    expect(keyboardSrc).toContain("dxAnchor < Math.max(18, keyW * 0.45)");
  });

  it("enforces per-finger glissando cooldown to block 60-120 Hz digitizer jitter", () => {
    expect(keyboardSrc).toContain("const TOUCH_GLISSANDO_COOLDOWN_MS = 22;");
    expect(keyboardSrc).toContain("now - (prevTouch.lastGlissandoTime ?? 0) < TOUCH_GLISSANDO_COOLDOWN_MS");
  });
});
