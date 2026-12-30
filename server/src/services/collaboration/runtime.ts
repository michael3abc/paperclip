import { randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { Duplex } from "node:stream";
import { providerAddress, providerHost, serveTurn } from "./egress.js";
import type { Policy, Target } from "./policy.js";

// The only writable storage is a fresh tmpfs. The launcher passes no host
// environment or mounts. Input and output are pipes, never command arguments.
const bootstrap = String.raw`
const fs = require("node:fs");
const net = require("node:net");
const http2 = require("node:http2");
const { Duplex } = require("node:stream");
const { execFile } = require("node:child_process");
process.umask(0o077);
const session = http2.connect("http://control", {
  createConnection: () => Duplex.from({readable:process.stdin, writable:process.stdout})
});
const fail = () => process.exit(2);
session.on("error", fail);
session.on("close", fail);
const request = (path) => session.request({":method":"POST",":path":path});
const turn = request("/turn");
turn.on("error", fail);
turn.end();
const server = net.createServer(socket => {
  const stream = request("/tls");
  socket.on("error", () => stream.destroy());
  socket.on("close", () => stream.destroy());
  stream.on("error", () => socket.destroy());
  stream.on("close", () => socket.destroy());
  socket.pipe(stream).pipe(socket);
});
server.on("error", fail);
let job = "";
turn.setEncoding("utf8");
turn.on("data", chunk => { job += chunk; });
turn.on("end", () => {
  const input = JSON.parse(job);
  job = "";
  server.listen(443, "127.0.0.1", () => execute(input));
});
function finish(answer) {
  const result = request("/answer");
  result.on("error", fail);
  result.on("response", headers => process.exit(headers[":status"] === 204 ? 0 : 2));
  result.end(answer);
}
function execute(input) {
  const env = {HOME:"/work", PATH:"/usr/local/bin:/usr/bin:/bin", TMPDIR:"/tmp", LANG:"C.UTF-8", TERM:"dumb"};
  let bin, args;
  if (input.provider === "openai") {
    fs.mkdirSync("/work/.codex",{mode:0o700});
    fs.writeFileSync("/work/.codex/auth.json",input.credential,{mode:0o600});
    env.CODEX_HOME = "/work/.codex";
    bin = "/usr/local/bin/codex";
    args = ["exec","--skip-git-repo-check","--ephemeral","--sandbox","read-only",
      "-c",'model_provider="openai"',"-c","features.shell_tool=false","-c","features.multi_agent=false",
      "-c",'web_search="disabled"', "--model",input.model,"--output-last-message","/work/answer","-"];
  } else if (input.provider === "anthropic") {
    env.CLAUDE_CODE_OAUTH_TOKEN = input.credential;
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
    bin = "/usr/local/bin/claude";
    args = ["--print","--no-session-persistence","--tools","","--strict-mcp-config",
      "--mcp-config",'{"mcpServers":{}}',"--setting-sources","","--model",input.model,"--output-format","json"];
  } else return fail();
  const child = execFile(bin, args, {env,encoding:"utf8",timeout:150000,maxBuffer:1048576}, (error,stdout) => {
    if (error) return fail();
    let answer;
    if (input.provider === "openai") {
      answer = fs.readFileSync("/work/answer","utf8");
    } else {
      const output = JSON.parse(stdout);
      if (output.type === "result" && output.subtype === "success" && !output.is_error) answer = output.result;
    }
    if (typeof answer !== "string" || !answer.trim() || answer.length > 48000) return fail();
    finish(answer);
  });
  child.stdin.on("error", fail);
  child.stdin.end(input.prompt);
}
`;

export function containerArgs(policy: Policy, name: string, provider: Target["provider"]) {
  return [
    "run",
    "--rm",
    "--pull=never",
    "--name",
    name,
    "--interactive",
    "--read-only",
    "--network",
    "none",
    "--add-host",
    providerHost(provider) + ":127.0.0.1",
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
  const address = await providerAddress(target.provider).catch(() => {
    throw failed();
  });
  return new Promise<string>((resolve, reject) => {
    const child = spawn("/usr/bin/docker", containerArgs(policy, name, target.provider), {
      env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let stopped = false;
    const abort = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      turn.stop();
      child.kill("SIGKILL");
      execFile("/usr/bin/docker", ["rm", "-f", name], { env, timeout: 10000 }, () => reject(failed()));
    };
    const timer = setTimeout(abort, 175000);
    const turn = serveTurn(
      Duplex.from({ readable: child.stdout, writable: child.stdin }),
      JSON.stringify({ provider: target.provider, model: target.model, credential, prompt }),
      address,
      abort,
    );
    child.once("error", abort);
    child.once("close", (code) => {
      clearTimeout(timer);
      if (stopped) return;
      turn.stop();
      const answer = turn.answer();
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
  });
}
