// Live check against real providers (spends real usage). See scripts/live-check.ts.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const r = spawnSync(process.execPath, [path.join(here, "test-providers.mjs"), "scripts/live-check.ts", ...process.argv.slice(2)], { stdio: "inherit" });
process.exitCode = r.status ?? 1;
