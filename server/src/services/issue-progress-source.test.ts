import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ exec: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: mocks.exec }));
import { readRemoteProgressSource } from "./issue-progress-source.js";
const host = { id: "remote", label: "Remote", sshAlias: "owned-stub" };
function stub(output: string, error: unknown = null) {
  const stdin = new PassThrough(); let input = ""; stdin.on("data", value => { input += value.toString(); });
  mocks.exec.mockImplementation((_cmd, _args, _options, callback) => { queueMicrotask(() => callback(error, Buffer.from(output), Buffer.from("NEVER_RETURN_SSH_SECRET"))); return { stdin }; });
  return () => input;
}
describe("SSH progress transport", () => {
  it("uses fixed argv, strict host checks and stdin paths while retaining only source data", async () => {
    const input = stub("/tmp/train.log\0" + "1796036400\0" + "12\0train 1/5\n");
    const signal = new AbortController().signal;
    expect(await readRemoteProgressSource(host, "/tmp/train.log", signal)).toMatchObject({ path: "/tmp/train.log", body: "train 1/5\n", mtimeMs: 1796036400000, size: 12 });
    expect(input()).toBe("/tmp/train.log\n");
    const [command, args, options] = mocks.exec.mock.calls.at(-1)!;
    expect(command).toBe("ssh"); expect(args.slice(0, -1)).toEqual(["-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=8", "owned-stub", "--"]);
    expect(args.at(-1)).not.toContain("/tmp/train.log"); expect(options).toMatchObject({ signal, timeout: 10000 });
  });
  it.each(["/tmp/.env", "/tmp/.private/log", "/tmp/allowed.log\n123\n456", "/tmp/a/../log"])("discards the entire response for resolved path %s", async path => {
    stub(`${path}\0` + "1796036400\0" + "12\0NEVER_RETURN_CONTENT");
    await expect(readRemoteProgressSource(host, "/tmp/alias.log", new AbortController().signal)).rejects.toMatchObject({ code: "path_rejected" });
  });
  it("maps file errors without poisoning the connection breaker and discards SSH diagnostics", async () => {
    stub("ERROR:not_found\0");
    await expect(readRemoteProgressSource(host, "/tmp/missing", new AbortController().signal)).rejects.toMatchObject({ code: "not_found", connectionFailure: false });
    stub("", Object.assign(new Error("NEVER_RETURN_SSH_SECRET"), { code: 255 }));
    await expect(readRemoteProgressSource(host, "/tmp/log", new AbortController().signal)).rejects.toMatchObject({ message: "read_failed", connectionFailure: true });
    stub("", { killed: true });
    await expect(readRemoteProgressSource(host, "/tmp/log", new AbortController().signal)).rejects.toMatchObject({ code: "timeout", connectionFailure: true });
  });
});
