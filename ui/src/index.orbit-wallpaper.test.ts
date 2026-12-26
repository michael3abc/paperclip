import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "vite";
import { expect, it } from "vitest";

it("bundles the original Orbit wallpaper once with the workspace and picker styles", async () => {
  const css = resolve(import.meta.dirname, "index.css");
  const result = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      assetsInlineLimit: 0,
      rolldownOptions: { input: css },
    },
  });
  const styles = [result].flat().flatMap((bundle) => {
    if (!("output" in bundle)) throw new Error("Expected a one-off CSS build");
    return bundle.output.flatMap((file) =>
      file.type === "asset" && file.fileName.endsWith(".css") ? [String(file.source)] : [],
    );
  }).join("\n");
  const embedded = Array.from(styles.matchAll(/data:image\/jpeg;base64,([A-Za-z0-9+/=]+)/g));
  const original = readFileSync(resolve(import.meta.dirname, "assets/orbit.jpg"));
  expect(embedded.filter(([, data]) => Buffer.from(data, "base64").equals(original))).toHaveLength(1);
  expect(/url\([^)]*orbit[^)]*\.jpg/i.test(styles)).toBe(false);
});
