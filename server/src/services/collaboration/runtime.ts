import { randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import type { Policy, Target } from "./policy.js";

// The only writable storage is a fresh tmpfs. The launcher passes no host
// environment or mounts. Input and output are pipes, never command arguments.
const bootstrap = String.raw`
const fs = require("node:fs");
const {spawnSync} = require("node:child_process");
process.umask(0o077);
const input = JSON.parse(fs.readFileSync(0,"utf8"));
const dir = "/work";
const env = {HOME:dir, PATH:"/usr/local/bin:/usr/bin:/bin", TMPDIR:"/tmp", LANG:"C.UTF-8", TERM:"dumb"};
let result, answer;
if (input.provider === "openai") {
  fs.mkdirSync("/work/.codex",{mode:0o700});
  fs.writeFileSync("/work/.codex/auth.json",input.credential,{mode:0o600});
  env.CODEX_HOME = "/work/.codex";
  result = spawnSync("/usr/local/bin/codex",["exec","--skip-git-repo-check","--ephemeral","--sandbox","read-only",
    "-c",'model_provider="openai"',"-c","features.shell_tool=false","-c","features.multi_agent=false",
    "-c",'web_search="disabled"',
    "--model",input.model,"--output-last-message","/work/answer","-"],
    {env,input:input.prompt,encoding:"utf8",timeout:150000,maxBuffer:1048576});
  if(result.status === 0) answer = fs.readFileSync("/work/answer","utf8");
} else if (input.provider === "anthropic") {
  env.CLAUDE_CODE_OAUTH_TOKEN = input.credential;
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  result = spawnSync("/usr/local/bin/claude",["--print","--no-session-persistence","--tools","","--strict-mcp-config",
    "--mcp-config",'{"mcpServers":{}}',"--setting-sources","","--model",input.model,"--output-format","json"],
    {env,input:input.prompt,encoding:"utf8",timeout:150000,maxBuffer:1048576});
  if (result.status === 0) {
    const output = JSON.parse(result.stdout);
    if (output.type === "result" && output.subtype === "success" && !output.is_error) answer = output.result;
  }
}
if (typeof answer !== "string" || !answer.trim() || answer.length > 48000) process.exit(2);
process.stdout.write(answer);
`;

export function containerArgs(policy: Policy, name: string) {
  return [
    "run",
    "--rm",
    "--pull=never",
    "--name",
    name,
    "--interactive",
    "--read-only",
    "--network",
    policy.network,
    "--user",
    "65532:65532",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--memory=1g",
    "--memory-swap=1g",
    "--cpus=1",
    "--pids-limit=128",
    "--log-driver=none",
    "--tmpfs",
    "/work:rw,nosuid,nodev,noexec,size=128m,uid=65532,gid=65532,mode=0700",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,noexec,size=64m,uid=65532,gid=65532,mode=0700",
    "--workdir",
    "/work",
    "--entrypoint",
    "/usr/local/bin/node",
    policy.image,
    "-e",
    bootstrap,
  ];
}

export async function invokeContainer(policy: Policy, target: Target, credential: string, prompt: string) {
  const name = "collaborator-" + randomUUID();
  const env = { PATH: "/usr/bin:/bin", HOME: "/nonexistent" };
  const failed = () => new Error("The isolated subscription session failed. Check sign-in and quota.");
  return new Promise<string>((resolve, reject) => {
    const child = spawn("/usr/bin/docker", containerArgs(policy, name), {
      env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let stopped = false;
    const abort = () => {
      if (stopped) return;
      stopped = true;
      child.kill("SIGKILL");
      execFile("/usr/bin/docker", ["rm", "-f", name], { env, timeout: 10000 }, () => reject(failed()));
    };
    const timer = setTimeout(abort, 175000);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 192000) abort();
      else chunks.push(chunk);
    });
    child.once("error", () => {
      clearTimeout(timer);
      reject(failed());
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (stopped) return;
      const answer = Buffer.concat(chunks).toString("utf8").trim();
      if (code !== 0 || !answer || answer.includes(credential)) return reject(failed());
      if (target.provider === "openai") {
        try {
          const tokens = JSON.parse(credential).tokens;
          if (
            [tokens.access_token, tokens.refresh_token, tokens.id_token].some((t) => t && answer.includes(t))
          )
            return reject(failed());
        } catch {
          return reject(failed());
        }
      }
      resolve(answer);
    });
    child.stdin.on("error", abort);
    child.stdin.end(JSON.stringify({ provider: target.provider, model: target.model, credential, prompt }));
  });
}
