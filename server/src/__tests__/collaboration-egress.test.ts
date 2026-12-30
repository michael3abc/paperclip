import { once } from "node:events";
import { connect } from "node:http2";
import { Duplex, PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { describe, expect, it, vi } from "vitest";
import { providerAddress, providerHost, serveTurn } from "../services/collaboration/egress.js";

function fixture() {
  const input = new PassThrough();
  const output = new PassThrough();
  const fail = vi.fn();
  const aborted = new Promise<void>((resolve) => fail.mockImplementation(() => resolve()));
  const service = serveTurn(Duplex.from({ readable: input, writable: output }), "job", "invalid", fail);
  const client = connect("http://control", {
    createConnection: () => Duplex.from({ readable: output, writable: input }),
  });
  client.on("error", () => client.destroy());
  const post = (path: string, data = "") => {
    const req = client.request({ ":method": "POST", ":path": path });
    req.on("error", () => req.destroy());
    req.end(data);
    return req;
  };
  const close = () => {
    service.stop();
    client.destroy();
  };
  return { service, post, close, fail, aborted };
}

describe("collaborator egress", () => {
  it("resolves only the selected subscription endpoint, without search suffixes", async () => {
    const lookup = vi.fn(async (_name: string) => [] as string[]);
    for (const provider of ["openai", "anthropic"] as const) {
      await expect(providerAddress(provider, lookup)).rejects.toThrow("unavailable");
    }
    expect(lookup.mock.calls).toEqual([["chatgpt.com."], ["api.anthropic.com."]]);
    expect(() => providerHost("shared" as never)).toThrow("Unknown");
  });

  it("fails before opening a socket for local, reserved, invalid or ambiguous DNS results", async () => {
    for (const addresses of [
      ["127.0.0.1"], ["169.254.169.254"], ["::1"], ["localhost"], ["10.0.0.1"], ["192.0.2.1", "127.0.0.1"],
    ]) {
      await expect(providerAddress("openai", async () => addresses)).rejects.toThrow("unavailable");
    }
    const failure = vi.fn(async () => { throw new Error("DNS offline"); });
    await expect(providerAddress("anthropic", failure)).rejects.toThrow("DNS offline");
    expect(failure).toHaveBeenCalledTimes(1);
  });

  it("acknowledges a complete multi-frame result before the job exits", async () => {
    const f = fixture();
    try {
      expect(await text(f.post("/turn"))).toBe("job");
      expect(f.service.answer()).toBe("");
      const answer = "字".repeat(48000);
      const [headers] = await once(f.post("/answer", answer), "response");
      expect(headers[":status"]).toBe(204);
      expect(f.service.answer()).toBe(answer);
      expect(f.fail).not.toHaveBeenCalled();
    } finally {
      f.close();
    }
  });

  it.each(["/turn", "/tls/another-destination", "/answer"])("rejects invalid or excessive %s input", async (path) => {
    const f = fixture();
    try {
      expect(await text(f.post("/turn"))).toBe("job");
      f.post(path, path === "/answer" ? "x".repeat(192001) : "");
      await f.aborted;
      expect(f.service.answer()).toBe("");
      expect(f.fail).toHaveBeenCalledTimes(1);
    } finally {
      f.close();
    }
  });
});
