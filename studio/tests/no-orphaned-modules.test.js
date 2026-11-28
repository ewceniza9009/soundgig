import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const studioRoot = path.resolve(__dirname, "..");
const srcDir = path.join(studioRoot, "src");

function walkJs(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkJs(full));
    } else if (entry.isFile() && full.endsWith(".js")) {
      results.push(full);
    }
  }
  return results;
}

describe("Module Graph Integrity (M-1)", () => {
  it("contains no orphaned/unreferenced JS modules under studio/src", () => {
    const allModules = walkJs(srcDir);

    const entrypoints = [
      path.join(srcDir, "app.js"),
      path.join(srcDir, "shims", "desktop-stubs.js"),
    ];

    const visited = new Set();
    const queue = [...entrypoints];

    const importRe =
      /(?:import\s+(?:[\s\S]*?\s+from\s+)?|export\s+[\s\S]*?\s+from\s+|import\s*\(|new\s+URL\s*\(|addModule\s*\(|new\s+Worker\s*\()\s*['"]([^'"]+)['"]/g;
    const pathLiteralRe =
      /['"]((?:\.\.?\/|\/src\/)[^'"]+\.js(?:\?[^'"]*)?)['"]/g;

    while (queue.length > 0) {
      const current = queue.shift();
      if (visited.has(current) || !fs.existsSync(current)) continue;
      visited.add(current);

      const content = fs.readFileSync(current, "utf8");
      for (const re of [importRe, pathLiteralRe]) {
        re.lastIndex = 0;
        let match;
        while ((match = re.exec(content)) !== null) {
          const spec = match[1].split("?")[0];
          if (!spec.startsWith(".") && !spec.startsWith("/src/")) continue;
          const resolvedBase = spec.startsWith("/src/")
            ? path.join(studioRoot, spec.slice(1))
            : path.resolve(path.dirname(current), spec);
          const candidates = [
            resolvedBase,
            `${resolvedBase}.js`,
            path.join(resolvedBase, "index.js"),
          ];
          for (const candidate of candidates) {
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
              queue.push(candidate);
              break;
            }
          }
        }
      }
    }

    const orphaned = allModules
      .filter((file) => !visited.has(file))
      .map((file) => path.relative(studioRoot, file).replace(/\\/g, "/"))
      .sort();

    expect(orphaned).toEqual([]);
  });
});
