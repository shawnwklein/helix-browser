// Bundles a TypeScript script (default scripts/providers.test.ts) with esbuild and runs it in Node.
// Usage: node scripts/test-providers.mjs [scripts/other.ts] [args…]
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const [entry = "scripts/providers.test.ts", ...args] = process.argv.slice(2);
// The bundle must sit inside the repo so its external imports resolve from node_modules.
const cache = path.join(root, "node_modules", ".cache");
mkdirSync(cache, { recursive: true });
const dir = mkdtempSync(path.join(cache, "helix-providers-"));
const out = path.join(dir, "providers.test.mjs");
const configDir = mkdtempSync(path.join(tmpdir(), "helix-config-"));
try {
  await build({
    entryPoints: [path.join(root, entry)],
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    outfile: out,
    logLevel: "error",
  });
  const r = spawnSync(process.execPath, [out, ...args], {
    stdio: "inherit",
    cwd: root,
    env: { ...process.env, HELIX_CONFIG_DIR: configDir },
  });
  process.exitCode = r.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
  rmSync(configDir, { recursive: true, force: true });
}
