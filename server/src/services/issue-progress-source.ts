import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { progressAbsolutePathSchema, type ProgressErrorCode } from "@paperclipai/shared";
import type { RegistryHost } from "./host-registry.js";

export class ProgressReadError extends Error {
  constructor(public readonly code: ProgressErrorCode, public readonly connectionFailure = false) { super(code); }
}
export interface ProgressSource { path: string; body: string; mtimeMs: number; size: number }
export type ProgressTransport = (host: RegistryHost, path: string, signal: AbortSignal) => Promise<ProgressSource>;

/** Apply after realpath too: a benign symlink must not expose a protected target. */
export function progressPathAllowed(path: string): boolean {
  if (!progressAbsolutePathSchema.safeParse(path).success) return false;
  const parts = path.split("/").filter(Boolean);
  if (parts.some(part => part.startsWith(".") && part !== ".lmas" && part !== ".paperclip")) return false;
  const filename = (parts.at(-1) ?? "").toLowerCase();
  return !(/^\.env|\.(pem|key)$|^id_|token|secret|credential/.test(filename));
}
function ioError(error: unknown): ProgressReadError {
  const code = (error as NodeJS.ErrnoException)?.code;
  return new ProgressReadError(code === "ENOENT" ? "not_found" : code === "ELOOP" ? "path_rejected" : "read_failed");
}
export async function readLocalProgressSource(_host: RegistryHost, path: string, signal: AbortSignal): Promise<ProgressSource> {
  let resolved: string;
  try { resolved = await realpath(path); } catch (error) { throw ioError(error); }
  if (!progressPathAllowed(resolved)) throw new ProgressReadError("path_rejected");
  try {
    const stat = await lstat(resolved);
    if (!stat.isFile()) throw new ProgressReadError("not_regular_file");
    signal.throwIfAborted();
    // NONBLOCK avoids a FIFO swap hanging open; NOFOLLOW rejects a symlink swap.
    const file = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = await file.stat();
      if (!opened.isFile()) throw new ProgressReadError("not_regular_file");
      if (opened.dev !== stat.dev || opened.ino !== stat.ino) throw new ProgressReadError("read_failed");
      signal.throwIfAborted();
      const buffer = Buffer.alloc(Math.min(opened.size, 65536));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, Math.max(0, opened.size - buffer.length));
      signal.throwIfAborted();
      return { path: resolved, body: buffer.subarray(0, bytesRead).toString("utf8"), mtimeMs: opened.mtimeMs, size: opened.size };
    } finally { await file.close(); }
  } catch (error) { if (error instanceof ProgressReadError) throw error; throw ioError(error); }
}

// Fixed program only. The path is one stdin line and is never part of SSH argv.
// The wire header carries size as JSON needs whole-file (not truncated-tail) validation.
export const PROGRESS_REMOTE_SCRIPT = `IFS= read -r source || exit 2
resolved=$(readlink -f -- "$source") || { printf 'ERROR:not_found\\0'; exit 0; }
[ -e "$resolved" ] || { printf 'ERROR:not_found\\0'; exit 0; }
[ -f "$resolved" ] && [ ! -L "$resolved" ] || { printf 'ERROR:not_regular_file\\0'; exit 0; }
mtime=$(stat -c %Y -- "$resolved") || exit 2
size=$(stat -c %s -- "$resolved") || exit 2
printf '%s\\0%s\\0%s\\0' "$resolved" "$mtime" "$size"
tail -c 65536 -- "$resolved"`;

export const readRemoteProgressSource: ProgressTransport = (host, path, signal) => new Promise((resolve, reject) => {
  const command = `sh -c '${PROGRESS_REMOTE_SCRIPT.replace(/'/g, "'\\''")}'`;
  const child = execFile("ssh", ["-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=8", host.sshAlias!, "--", command],
    { signal, timeout: 10000, maxBuffer: 73728, encoding: "buffer" }, (error, stdout) => {
      // Deliberately never retain, log or expose stderr or the transport's error text.
      if (error) {
        const timeout = signal.aborted || error.killed || (error as NodeJS.ErrnoException).code === "ABORT_ERR";
        reject(new ProgressReadError(timeout ? "timeout" : "read_failed", timeout || error.code === 255));
        return;
      }
      const first = stdout.indexOf(0);
      const resolved = stdout.subarray(0, first).toString("utf8");
      if (["ERROR:not_found", "ERROR:not_regular_file"].includes(resolved)) {
        reject(new ProgressReadError(resolved.slice(6) as ProgressErrorCode)); return;
      }
      if (first < 0 || !progressPathAllowed(resolved)) { reject(new ProgressReadError("path_rejected")); return; }
      const second = stdout.indexOf(0, first + 1);
      const third = stdout.indexOf(0, second + 1);
      const mtimeMs = Number(stdout.subarray(first + 1, second).toString()) * 1000;
      const size = Number(stdout.subarray(second + 1, third).toString());
      if (second < 0 || third < 0 || !Number.isFinite(mtimeMs) || !Number.isSafeInteger(size) || size < 0) {
        reject(new ProgressReadError("read_failed")); return;
      }
      resolve({ path: resolved, mtimeMs, size, body: stdout.subarray(third + 1).toString("utf8") });
    });
  child.stdin?.on("error", () => { /* execFile callback owns transport failure. */ });
  child.stdin?.end(`${path}\n`);
});
