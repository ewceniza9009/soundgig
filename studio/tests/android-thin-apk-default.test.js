import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(STUDIO_ROOT, "..");

function readRepoFile(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
}

const STARTER_BANKS = [
  "korg_acoustic_grand_piano.sgig",
  "korg_electric_piano_1.sgig",
  "eos_warmpad.sgig",
  "korg_string_ensemble_1.sgig",
  "sf_x5d_rock_organ.sgig",
];

describe("Android Thin Installer default (-PthinApk=true)", () => {
  it("defaults local and CI builds to the Thin Installer and never copies the full corpus by default", () => {
    const ps1 = readRepoFile("build-android.ps1");
    expect(ps1).toContain("param([switch]$FullBanks)");
    expect(ps1).toContain(".\\gradlew.bat assembleRelease -PthinApk=true");
    expect(ps1).toContain("if ($FullBanks) {");
    // Full robocopy must stay inside the explicit -FullBanks branch.
    const fullBranch = ps1.slice(ps1.indexOf("if ($FullBanks) {"));
    expect(fullBranch).toContain("robocopy $sourceBanksDir $androidBanksDir *.sgig");
    expect(ps1.slice(0, ps1.indexOf("if ($FullBanks) {"))).not.toContain("robocopy $sourceBanksDir");
    expect(ps1).toContain("ffe74061e9c9f35a638c04d5506575c87d0495440bb03a5502609e0284b1d05e");
    for (const bank of STARTER_BANKS) expect(ps1).toContain(`"${bank}"`);

    const gradle = readRepoFile("android/app/build.gradle.kts");
    const starterBlock = gradle.slice(
      gradle.indexOf("val coreStarterBanks = setOf("),
      gradle.indexOf(")", gradle.indexOf("val coreStarterBanks = setOf(")),
    );
    for (const bank of STARTER_BANKS) expect(starterBlock).toContain(`"${bank}"`);
    expect(gradle).toContain('providers.gradleProperty("thinApk").orNull == "true"');

    const releaseYml = readRepoFile(".github/workflows/release-windows.yml");
    expect(releaseYml).toContain("assembleRelease --no-daemon -PthinApk=true");
    const androidYml = readRepoFile(".github/workflows/android.yml");
    expect(androidYml).toContain("-PallowDebugReleaseSigning=true -PthinApk=true");
  });

  it("documents the Thin Installer default and explicit -FullBanks opt-in", () => {
    const runbook = readRepoFile("docs/runbook.md");
    const skillRef = readRepoFile(
      ".opencode/skills/soundgig-implementation/references/installers-and-release-workflow.md",
    );
    for (const doc of [runbook, skillRef]) {
      expect(doc).toContain("-PthinApk=true");
      expect(doc).toContain("-FullBanks");
      expect(doc).toMatch(/NEVER build a full/i);
    }
  });

  it("references starter bank filenames that exist in the local corpus when present", () => {
    const banksDir = path.join(REPO_ROOT, "assets", "banks");
    // assets/banks/*.sgig is gitignored; clean clones have no local corpus.
    if (!fs.existsSync(banksDir)) return;
    for (const bank of STARTER_BANKS) {
      expect(fs.existsSync(path.join(banksDir, bank)), `Missing starter bank ${bank}`).toBe(true);
    }
  });
});
