import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type BlockerModule = typeof import("../../services/execution-blocker.js");

/**
 * HOM-1560: loads `execution-blocker.ts` as it was at another commit, beside
 * the current one, so a test can run old and new code on the same database.
 * The copy sits in `services/` because its imports are relative to that
 * directory; `dispose` removes it. Only this one module is old: everything it
 * imports is the current code, which the fix does not touch.
 */
export async function loadBaselineBlocker(commit: string): Promise<{ module: BlockerModule; dispose: () => void }> {
  const services = join(dirname(fileURLToPath(import.meta.url)), "../../services");
  const file = join(services, `execution-blocker.baseline-${commit.slice(0, 10)}.generated.ts`);
  const source = execFileSync("git", ["show", `${commit}:server/src/services/execution-blocker.ts`], {
    cwd: services, maxBuffer: 16 * 1024 * 1024, encoding: "utf8",
  });
  writeFileSync(file, source);
  const module = await import(/* @vite-ignore */ file) as BlockerModule;
  return { module, dispose: () => rmSync(file, { force: true }) };
}
