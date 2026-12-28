import { writeFileSync, existsSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
const role = process.argv[2];
let input = "";
for await (const b of process.stdin) input += b;
const { stage, prompt } = JSON.parse(input);
const spec = JSON.parse(prompt.split("\n").at(-1));
const hybrid = spec.spec === "hybrid";
const swarm = spec.spec === "swarm" || hybrid;
let result;
switch (stage) {
  case "contract":
    result = {
      mode: hybrid ? "hybrid" : swarm ? "swarm" : "arena",
      core: ["server/"],
      contract: "export data",
      gpt: ["server/"],
      gemini: ["client/"],
    };
    break;
  case "cases":
    result = {
      cases: ["works"],
      program:
        "from pathlib import Path\nassert Path('server/a').read_text().startswith('hello')" +
        (swarm && spec.part !== "core" ? "\nassert Path('client/b').read_text().startswith('hello')" : ""),
      rubric: "behavior first",
    };
    break;
  case "develop": {
    const file = swarm && spec.part !== "core" && role === "gemini" ? "client/b" : "server/a";
    const text =
      spec.part === "core"
        ? "hello core"
        : spec.feedback
          ? "hello corrected"
          : role === "gemini"
            ? "hello efficient"
            : "hello standard";
    writeFileSync(file, text);
    await new Promise((ok) => setTimeout(ok, 150));
    result = "implemented";
    break;
  }
  case "review": {
    assert.equal(role, "claude");
    assert.ok(!existsSync(".git"));
    assert.throws(() => writeFileSync("server/a", "illegal"));
    assert.ok(!prompt.includes('"role":'));
    const preferred = readFileSync("server/a", "utf8").includes("efficient");
    result = { pass: true, scores: [100, 100, 80, preferred ? 95 : 70, 90], checks: [true], findings: "ok" };
    break;
  }
  case "triage":
    result = { kind: "code", reason: "missing case" };
    break;
  default:
    throw new Error("stage");
}
console.log(
  JSON.stringify({
    model: role,
    route: "fixture",
    text: typeof result === "string" ? result : JSON.stringify(result),
    usage: { input: 123 },
    costUsd: null,
  }),
);
