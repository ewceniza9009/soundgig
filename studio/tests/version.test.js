import { describe, it, expect } from "vitest";
import { APP_VERSION, BUILD_NUMBER } from "../src/version.js";

describe("Studio Version Metadata", () => {
  it("exports valid semver-like APP_VERSION and positive BUILD_NUMBER", () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+(\.\d+)?$/);
    expect(typeof BUILD_NUMBER).toBe("number");
    expect(BUILD_NUMBER).toBeGreaterThan(0);
  });
});
