import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APP_VERSION } from "../src/version.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(STUDIO_ROOT, "..");

const REQUIRED_M4_DOCS = [
  "docs/architecture.md",
  "docs/adr/001-native-audio-ownership.md",
  "docs/adr/002-webview-bridge-security.md",
  "docs/runbook.md",
  "docs/accessibility-audit.md",
  "docs/perf-baseline.md",
  "docs/ffi-invariants.md",
  "docs/rt-audit.md",
];

function walkMarkdownFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkMarkdownFiles(full));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      results.push(full);
    }
  }
  return results;
}

function stripCodeBlocksAndInlineCode(markdown) {
  // Strip fenced code blocks (``` or ~~~) first, then inline backtick spans
  const withoutFences = markdown.replace(/(^|\r?\n)([ \t]*)(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?\r?\n\2\3[ \t]*(?=\r?\n|$)/g, "\n");
  return withoutFences.replace(/`[^`\r\n]+`/g, "");
}

function extractMarkdownLinks(markdown) {
  const cleaned = stripCodeBlocksAndInlineCode(markdown);
  const links = [];
  const rx = /!?\[[^\]]*\]\((<[^>]+>|[^)]+)\)/g;
  let match;
  while ((match = rx.exec(cleaned)) !== null) {
    let rawTarget = match[1].trim();
    // Strip optional markdown link title: path "title" or path 'title'
    const titleSplit = rawTarget.match(/^(\S+)(?:\s+["'].*["'])?$/);
    if (titleSplit) {
      rawTarget = titleSplit[1];
    }
    if (rawTarget.startsWith("<") && rawTarget.endsWith(">")) {
      rawTarget = rawTarget.slice(1, -1).trim();
    }
    links.push(rawTarget);
  }
  return links;
}

describe("M-5: Version Consistency Across All 6 Release Sources", () => {
  it("matches identically across Cargo.toml, studio/package.json, studio/src/version.js, tauri.conf.json, android/app/build.gradle.kts, and README.md", () => {
    // 1. Cargo.toml ([workspace.package] version = "...")
    const cargoToml = fs.readFileSync(path.join(REPO_ROOT, "Cargo.toml"), "utf8");
    const wsPkgBlock = cargoToml.match(/\[workspace\.package\]([\s\S]*?)(?:\r?\n\[|$)/);
    expect(wsPkgBlock, "Cargo.toml must define [workspace.package]").toBeTruthy();
    const cargoVersionMatch = wsPkgBlock[1].match(/^\s*version\s*=\s*"([^"]+)"/m);
    expect(cargoVersionMatch, "Cargo.toml [workspace.package] must specify version").toBeTruthy();
    const cargoVersion = cargoVersionMatch[1];

    // 2. studio/package.json (version)
    const studioPkg = JSON.parse(
      fs.readFileSync(path.join(STUDIO_ROOT, "package.json"), "utf8"),
    );
    const studioPkgVersion = studioPkg.version;

    // 3. studio/src/version.js (APP_VERSION)
    const versionJsVersion = APP_VERSION;

    // 4. crates/soundgig-tauri/tauri.conf.json (version)
    const tauriConf = JSON.parse(
      fs.readFileSync(
        path.join(REPO_ROOT, "crates", "soundgig-tauri", "tauri.conf.json"),
        "utf8",
      ),
    );
    const tauriVersion = tauriConf.version;

    // 5. android/app/build.gradle.kts (versionName = "...")
    const gradleKts = fs.readFileSync(
      path.join(REPO_ROOT, "android", "app", "build.gradle.kts"),
      "utf8",
    );
    const gradleVersionMatch = gradleKts.match(/\bversionName\s*=\s*"([^"]+)"/);
    expect(gradleVersionMatch, "android/app/build.gradle.kts must define versionName").toBeTruthy();
    const gradleVersion = gradleVersionMatch[1];

    // 6. README.md (Version badge and Official Production Downloads heading)
    const readme = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
    const readmeBadgeMatch = readme.match(/Version:\s*v(\d+\.\d+\.\d+)/);
    const readmeDownloadsMatch = readme.match(/Official Production Downloads\s*\(`v(\d+\.\d+\.\d+)`\)/);
    expect(readmeBadgeMatch, "README.md must include Version badge vX.Y.Z").toBeTruthy();
    expect(
      readmeDownloadsMatch,
      "README.md must include Official Production Downloads (`vX.Y.Z`) heading",
    ).toBeTruthy();
    const readmeBadgeVersion = readmeBadgeMatch[1];
    const readmeDownloadsVersion = readmeDownloadsMatch[1];

    const semverRx = /^\d+\.\d+\.\d+$/;
    const versions = {
      "Cargo.toml": cargoVersion,
      "studio/package.json": studioPkgVersion,
      "studio/src/version.js": versionJsVersion,
      "crates/soundgig-tauri/tauri.conf.json": tauriVersion,
      "android/app/build.gradle.kts": gradleVersion,
      "README.md (badge)": readmeBadgeVersion,
      "README.md (downloads heading)": readmeDownloadsVersion,
    };

    for (const [source, ver] of Object.entries(versions)) {
      expect(ver, `${source} must be valid semver`).toMatch(semverRx);
      expect(ver, `${source} (${ver}) must match Cargo.toml (${cargoVersion})`).toBe(cargoVersion);
    }
  });
});

describe("M-4 & M-5: Required Documentation Presence, Link Integrity, and Hygiene", () => {
  it("ensures all required M-4 documentation files exist and are non-empty", () => {
    for (const relPath of REQUIRED_M4_DOCS) {
      const absPath = path.join(REPO_ROOT, relPath);
      expect(fs.existsSync(absPath), `Missing required doc: ${relPath}`).toBe(true);
      const content = fs.readFileSync(absPath, "utf8").trim();
      expect(content.length, `Required doc must not be empty: ${relPath}`).toBeGreaterThan(100);
    }
  });

  it("verifies every relative markdown link in README.md, SECURITY.md, agent entry points, skills, and docs/**/*.md resolves on disk", () => {
    const mdFiles = [
      path.join(REPO_ROOT, "README.md"),
      path.join(REPO_ROOT, "SECURITY.md"),
      path.join(REPO_ROOT, "AGENTS.md"),
      path.join(REPO_ROOT, "CLAUDE.md"),
      path.join(REPO_ROOT, "antigravity.md"),
      path.join(REPO_ROOT, ".github", "copilot-instructions.md"),
      ...walkMarkdownFiles(path.join(REPO_ROOT, ".opencode", "skills")),
      ...walkMarkdownFiles(path.join(REPO_ROOT, "docs")),
    ].filter((p) => fs.existsSync(p));

    const brokenLinks = [];

    for (const filePath of mdFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      const relDoc = path.relative(REPO_ROOT, filePath).replace(/\\/g, "/");
      const links = extractMarkdownLinks(content);

      for (const target of links) {
        if (
          !target ||
          target.startsWith("#") ||
          /^https?:\/\//i.test(target) ||
          /^mailto:/i.test(target)
        ) {
          continue;
        }

        const withoutAnchor = target.split("#")[0].split("?")[0];
        if (!withoutAnchor) continue;

        let decoded;
        try {
          decoded = decodeURIComponent(withoutAnchor);
        } catch {
          decoded = withoutAnchor;
        }

        const resolved = path.resolve(path.dirname(filePath), decoded);
        if (!fs.existsSync(resolved)) {
          brokenLinks.push(`${relDoc} -> ${target} (resolved: ${path.relative(REPO_ROOT, resolved)})`);
        }
      }
    }

    expect(brokenLinks, `Found broken relative markdown links:\n${brokenLinks.join("\n")}`).toEqual([]);
  });

  it("prevents tracked docs, entry points, and skills from linking to untracked/ paths or embedding hardcoded machine paths", () => {
    const mdFiles = [
      path.join(REPO_ROOT, "README.md"),
      path.join(REPO_ROOT, "SECURITY.md"),
      path.join(REPO_ROOT, "AGENTS.md"),
      path.join(REPO_ROOT, "CLAUDE.md"),
      path.join(REPO_ROOT, "antigravity.md"),
      path.join(REPO_ROOT, ".github", "copilot-instructions.md"),
      ...walkMarkdownFiles(path.join(REPO_ROOT, ".opencode", "skills")),
      ...walkMarkdownFiles(path.join(REPO_ROOT, "docs")),
    ].filter((p) => fs.existsSync(p));

    const untrackedLinkViolations = [];
    const hardcodedPathViolations = [];
    const hardcodedPathRx = /\b[a-zA-Z]:\\(?:soundgig|Users\\)/i;

    for (const filePath of mdFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      const relDoc = path.relative(REPO_ROOT, filePath).replace(/\\/g, "/");

      for (const target of extractMarkdownLinks(content)) {
        if (/(^|\/)untracked(\/|$)/i.test(target.replace(/\\/g, "/"))) {
          untrackedLinkViolations.push(`${relDoc} -> ${target}`);
        }
      }

      if (hardcodedPathRx.test(content)) {
        hardcodedPathViolations.push(relDoc);
      }
    }

    expect(
      untrackedLinkViolations,
      `Tracked docs must not contain markdown links to untracked/ paths:\n${untrackedLinkViolations.join("\n")}`,
    ).toEqual([]);
    expect(
      hardcodedPathViolations,
      `Tracked docs must not contain hardcoded machine paths:\n${hardcodedPathViolations.join("\n")}`,
    ).toEqual([]);
  });

  it("forbids exposing private licensing, operator issuer, or internal threat-model docs in tracked docs/", () => {
    expect(
      fs.existsSync(path.join(REPO_ROOT, "docs", "security")),
      "docs/security/ must remain private under untracked/docs/, never in tracked docs/",
    ).toBe(false);

    const forbiddenPatterns = [
      /untracked[\\/]license-issuer/i,
      /HMAC-SHA256\(ANDROID_ID/i,
      /window\.__SOUNDGIG_NATIVE__/,
      /ACTIVATION_HMAC_SALT|TRIAL_SALT/,
      /ed25519_signature/,
      /sglic-v1/i,
    ];

    const trackedDocs = walkMarkdownFiles(path.join(REPO_ROOT, "docs"));
    const leaks = [];
    for (const filePath of trackedDocs) {
      const content = fs.readFileSync(filePath, "utf8");
      const relDoc = path.relative(REPO_ROOT, filePath).replace(/\\/g, "/");
      for (const rx of forbiddenPatterns) {
        if (rx.test(content)) {
          leaks.push(`${relDoc} matched ${rx}`);
        }
      }
    }

    expect(
      leaks,
      `Private licensing/operator internals leaked into public tracked docs:\n${leaks.join("\n")}`,
    ).toEqual([]);
  });

  it("enforces P1/P2 repo hygiene: Cargo license-file, single-source triton_programs.json, and active nightly coverage guards", () => {
    // 1. Cargo.toml must match root LICENSE via license-file (not MIT)
    const cargoToml = fs.readFileSync(path.join(REPO_ROOT, "Cargo.toml"), "utf8");
    expect(cargoToml).toMatch(/^\s*license-file\s*=\s*"LICENSE"/m);
    expect(cargoToml).not.toMatch(/^\s*license\s*=\s*"MIT"/m);

    // 2. studio/package.json and studio/src/version.js must not contain UTF-8 mojibake
    const studioPkg = JSON.parse(
      fs.readFileSync(path.join(STUDIO_ROOT, "package.json"), "utf8"),
    );
    expect(studioPkg.description).not.toMatch(/Ã|â€/);
    const versionJsSrc = fs.readFileSync(path.join(STUDIO_ROOT, "src", "version.js"), "utf8");
    expect(versionJsSrc).not.toMatch(/Ã|â€/);

    // 2b. Canonical LLM guide and implementation skill must track APP_VERSION
    const llmGuide = fs.readFileSync(path.join(REPO_ROOT, "docs", "LLM_PROJECT_GUIDE.md"), "utf8");
    expect(llmGuide).toContain(`v${APP_VERSION}`);
    const implSkill = fs.readFileSync(
      path.join(REPO_ROOT, ".opencode", "skills", "soundgig-implementation", "SKILL.md"),
      "utf8",
    );
    expect(implSkill).toContain(`v${APP_VERSION}`);

    // 3. Single-source assets/triton_programs.json + gitignored Android copy + sync wiring
    const canonicalCatalogPath = path.join(REPO_ROOT, "assets", "triton_programs.json");
    expect(fs.existsSync(canonicalCatalogPath), "assets/triton_programs.json must exist").toBe(true);
    const catalog = JSON.parse(fs.readFileSync(canonicalCatalogPath, "utf8"));
    expect(catalog && typeof catalog === "object").toBe(true);

    const gitignore = fs.readFileSync(path.join(REPO_ROOT, ".gitignore"), "utf8");
    expect(gitignore).toContain("/android/app/src/main/assets/triton_programs.json");
    expect(gitignore).toContain("/dist-release/");

    const gradleKts = fs.readFileSync(path.join(REPO_ROOT, "android", "app", "build.gradle.kts"), "utf8");
    expect(gradleKts).toContain("syncTritonProgramsAsset");
    expect(gradleKts).toContain("assets/triton_programs.json");

    const buildAndroidPs1 = fs.readFileSync(path.join(REPO_ROOT, "build-android.ps1"), "utf8");
    expect(buildAndroidPs1).toContain("triton_programs.json");

    const androidYml = fs.readFileSync(path.join(REPO_ROOT, ".github", "workflows", "android.yml"), "utf8");
    expect(androidYml).toContain("assets/triton_programs.json");

    const releaseWinYml = fs.readFileSync(path.join(REPO_ROOT, ".github", "workflows", "release-windows.yml"), "utf8");
    expect(releaseWinYml).toContain("assets/triton_programs.json");

    // 4. Every *_BASELINE_PCT env var in nightly.yml must be consumed by the guard script (no dead env vars)
    const nightlyYml = fs.readFileSync(path.join(REPO_ROOT, ".github", "workflows", "nightly.yml"), "utf8");
    const envMatches = [...nightlyYml.matchAll(/^\s{2}([A-Z0-9_]+_BASELINE_PCT):/gm)].map((m) => m[1]);
    expect(envMatches.length).toBeGreaterThanOrEqual(4);
    for (const envName of envMatches) {
      expect(
        nightlyYml,
        `nightly.yml defines ${envName} but does not read process.env.${envName}`,
      ).toContain(`process.env.${envName}`);
    }
  });

  it("hardens canonical docs and skills against stale gain-cap drift, dead obsolete-plan pointers, and missing CI lint/typecheck gates", () => {
    const orientationDocs = [
      "AGENTS.md",
      ".github/copilot-instructions.md",
      "docs/ui-module-boundaries.md",
      "docs/LLM_PROJECT_GUIDE.md",
      ".opencode/skills/soundgig-implementation/SKILL.md",
    ];
    for (const rel of orientationDocs) {
      const text = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      expect(text, `${rel} must not contain stale 2.2 gain-cap references`).not.toMatch(/2\.2\s*(?:gain|master|ceiling|x)/i);
      expect(text, `${rel} must reference the shared 3.4 gain contract`).toContain("3.4");
    }

    const trackedGuidesAndSkills = [
      path.join(REPO_ROOT, "AGENTS.md"),
      path.join(REPO_ROOT, "CLAUDE.md"),
      path.join(REPO_ROOT, "antigravity.md"),
      path.join(REPO_ROOT, ".github", "copilot-instructions.md"),
      ...walkMarkdownFiles(path.join(REPO_ROOT, "docs")),
      ...walkMarkdownFiles(path.join(REPO_ROOT, ".opencode", "skills")),
    ].filter((p) => fs.existsSync(p));
    for (const filePath of trackedGuidesAndSkills) {
      const rel = path.relative(REPO_ROOT, filePath).replace(/\\/g, "/");
      const text = fs.readFileSync(filePath, "utf8");
      expect(text, `${rel} must not point to deleted OBSOLETE_* plans/reviews`).not.toMatch(/OBSOLETE_/);
      expect(text, `${rel} must not point to deleted untracked/plans/`).not.toMatch(/untracked\/plans\//);
    }

    const gateDocs = [
      "AGENTS.md",
      "docs/LLM_PROJECT_GUIDE.md",
      "docs/runbook.md",
      ".opencode/skills/soundgig-implementation/SKILL.md",
      ".opencode/skills/soundgig-studio-ui/SKILL.md",
    ];
    for (const rel of gateDocs) {
      const text = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      expect(text, `${rel} must document npm run lint (Biome)`).toContain("npm run lint");
      expect(text, `${rel} must document npm run typecheck (tsc)`).toContain("npm run typecheck");
    }
  });

  it("parses Istanbul coverage-summary.json total.lines.pct in the nightly T-1 guard script", () => {
    const nightlyYml = fs.readFileSync(
      path.join(REPO_ROOT, ".github", "workflows", "nightly.yml"),
      "utf8",
    );
    expect(nightlyYml).not.toMatch(/total\?\.lines\?\.percent/);

    const scriptMatch = nightlyYml.match(
      /node\s+-\s+<<'EOF'\r?\n([\s\S]*?)\r?\n[ \t]*EOF/,
    );
    expect(scriptMatch, "nightly.yml must embed the T-1 guard Node script").toBeTruthy();
    const guardScript = scriptMatch[1];

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "soundgig-t1-guard-"));
    const studioCoverageDir = path.join(tmpDir, "studio", "coverage");
    fs.mkdirSync(studioCoverageDir, { recursive: true });

    const env = {
      ...process.env,
      RUST_LINE_BASELINE_PCT: "70.0",
      STUDIO_LINE_BASELINE_PCT: "12.5",
      STUDIO_SECURITY_BRANCH_BASELINE_PCT: "48.0",
      STUDIO_UTILS_LINE_BASELINE_PCT: "60.0",
      MAX_DROP_POINTS: "5.0",
    };

    const writeFixtures = (totalLines) => {
      fs.writeFileSync(
        path.join(tmpDir, "coverage-rust.json"),
        JSON.stringify({ data: [{ totals: { lines: { percent: 72.88 } } }] }),
      );
      fs.writeFileSync(
        path.join(studioCoverageDir, "coverage-summary.json"),
        JSON.stringify({
          total: { lines: totalLines },
          "/repo/studio/src/security/license-manager.js": {
            branches: { total: 181, covered: 88, skipped: 0, pct: 48.62 },
          },
          "/repo/studio/src/utils/logger.js": {
            lines: { total: 194, covered: 127, skipped: 0, pct: 65.46 },
          },
        }),
      );
    };

    try {
      writeFixtures({ total: 10000, covered: 1296, skipped: 0, pct: 12.96 });
      const passOut = execFileSync(process.execPath, ["-e", guardScript], {
        cwd: tmpDir,
        encoding: "utf8",
        env,
      });
      expect(passOut).toContain("Studio total line coverage:    12.96%");
      expect(passOut).toContain("T-1 Coverage Drop Guard PASSED.");

      writeFixtures({ total: 10000, covered: 500, skipped: 0, pct: 5.0 });
      let dropErr;
      try {
        execFileSync(process.execPath, ["-e", guardScript], {
          cwd: tmpDir,
          encoding: "utf8",
          env,
          stdio: "pipe",
        });
      } catch (err) {
        dropErr = err;
      }
      expect(dropErr, "guard should fail when Studio total line coverage drops > 5 pts").toBeTruthy();
      expect(dropErr.status).not.toBe(0);
      expect(String(dropErr.stderr)).toContain("T-1 COVERAGE GUARD FAILED");
      expect(String(dropErr.stderr)).toContain("Studio total line coverage (5.00%)");

      writeFixtures({ total: 0, covered: 0, skipped: 0, pct: "Unknown" });
      let missingErr;
      try {
        execFileSync(process.execPath, ["-e", guardScript], {
          cwd: tmpDir,
          encoding: "utf8",
          env,
          stdio: "pipe",
        });
      } catch (err) {
        missingErr = err;
      }
      expect(missingErr, "guard should fail when Studio total line coverage is empty").toBeTruthy();
      expect(missingErr.status).not.toBe(0);
      expect(String(missingErr.stderr)).toContain(
        "Studio total line coverage is missing or empty in coverage-summary.json",
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps FFI symbol count, Android ALLOWED_COMMANDS count, and accessibility baseline version in sync with source", () => {
    // 1. FFI symbol parity against crates/soundgig-ffi/src/lib.rs
    const ffiSrc = fs.readFileSync(
      path.join(REPO_ROOT, "crates", "soundgig-ffi", "src", "lib.rs"),
      "utf8",
    );
    const ffiSymbols = [
      ...ffiSrc.matchAll(/pub\s+(?:unsafe\s+)?extern\s+"C"\s+fn\s+(\w+)/g),
    ].map((m) => m[1]);
    expect(ffiSymbols.length).toBeGreaterThan(0);

    const ffiDoc = fs.readFileSync(
      path.join(REPO_ROOT, "docs", "ffi-invariants.md"),
      "utf8",
    );
    expect(ffiDoc).toContain(
      `Exported \`extern "C"\` Symbol Audit Table (${ffiSymbols.length} Symbols)`,
    );
    const missingFfiSymbols = ffiSymbols.filter(
      (sym) => !new RegExp(`\\b${sym}\\b`).test(ffiDoc),
    );
    expect(
      missingFfiSymbols,
      `docs/ffi-invariants.md is missing exported FFI symbols: ${missingFfiSymbols.join(", ")}`,
    ).toEqual([]);

    const ffiCountDocs = [
      "docs/architecture.md",
      "docs/LLM_PROJECT_GUIDE.md",
      "AGENTS.md",
      ".opencode/skills/soundgig-implementation/SKILL.md",
    ];
    for (const rel of ffiCountDocs) {
      const text = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      expect(text, `${rel} must reference ${ffiSymbols.length} FFI symbols`).toContain(
        String(ffiSymbols.length),
      );
      expect(text, `${rel} must not contain stale 41/47-symbol C-ABI counts`).not.toMatch(
        /\b(?:41|47)[- ]symbol\b|\b47 exported symbols\b/i,
      );
    }

    // 2. Android ALLOWED_COMMANDS parity against MainActivity.kt
    const mainActivity = fs.readFileSync(
      path.join(
        REPO_ROOT,
        "android",
        "app",
        "src",
        "main",
        "java",
        "com",
        "soundgig",
        "app",
        "MainActivity.kt",
      ),
      "utf8",
    );
    const allowListMatch = mainActivity.match(
      /internal val ALLOWED_COMMANDS = setOf\(([\s\S]*?)\)/,
    );
    expect(allowListMatch, "MainActivity.kt must define ALLOWED_COMMANDS").toBeTruthy();
    const cmdCount = [...allowListMatch[1].matchAll(/"([^"]+)"/g)].length;
    expect(cmdCount).toBeGreaterThan(0);

    const llmGuide = fs.readFileSync(
      path.join(REPO_ROOT, "docs", "LLM_PROJECT_GUIDE.md"),
      "utf8",
    );
    expect(llmGuide).toContain(`\`ALLOWED_COMMANDS\` (${cmdCount} commands)`);
    expect(llmGuide).not.toMatch(
      /\b(?:38|40|50)\s+allow-listed\b|`ALLOWED_COMMANDS`\s*\(40 commands\)/i,
    );

    const agentsMd = fs.readFileSync(path.join(REPO_ROOT, "AGENTS.md"), "utf8");
    expect(agentsMd).toContain(`${cmdCount} allow-listed`);
    expect(agentsMd).not.toMatch(/\b(?:38|50)\s+allow-listed\b/i);

    // 3. Accessibility baseline version matches APP_VERSION
    const a11yDoc = fs.readFileSync(
      path.join(REPO_ROOT, "docs", "accessibility-audit.md"),
      "utf8",
    );
    expect(a11yDoc).toContain(`current repo baseline is \`v${APP_VERSION}\``);
  });
});
