import { describe, it, expect } from "vitest";
import { APP_VERSION, BUILD_NUMBER, getFullVersionString } from "../src/version.js";

describe("Studio Version Metadata", () => {
  it("exports valid semver-like APP_VERSION and positive BUILD_NUMBER", () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+(\.\d+)?$/);
    expect(typeof BUILD_NUMBER).toBe("number");
    expect(BUILD_NUMBER).toBeGreaterThan(0);
  });

  it("formats getFullVersionString() without UTF-8 mojibake", () => {
    const full = getFullVersionString();
    expect(full).toContain(`v${APP_VERSION}`);
    expect(full).toContain(`Build ${BUILD_NUMBER}`);
    expect(full).toContain("•");
    expect(full).not.toMatch(/Ã|â€/);
  });
});
