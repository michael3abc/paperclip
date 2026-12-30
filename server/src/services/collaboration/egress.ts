import { Resolver } from "node:dns/promises";
import { createServer, constants, type ServerHttp2Stream } from "node:http2";
import { connect, isIPv4, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { Duplex } from "node:stream";
import { isPublicIpAddress } from "../../lib/ip-address.js";
import type { Target } from "./policy.js";

// The trusted CLI still negotiates and verifies TLS. The container cannot select
// a destination, port, DNS server or proxy. Pin the checked literal for the turn.
export function providerHost(provider: Target["provider"]) {
  if (provider === "openai") return "chatgpt.com";
  if (provider === "anthropic") return "api.anthropic.com";
  throw new Error("Unknown subscription provider.");
}

export async function providerAddress(
  provider: Target["provider"],
  resolve: (name: string) => Promise<string[]> = (name) =>
    new Resolver({ timeout: 5000, tries: 1 }).resolve4(name),
) {
  const addresses = await resolve(providerHost(provider) + ".");
  const local = new Set(Object.values(networkInterfaces()).flat().map((item) => item?.address));
  if (!addresses.length || addresses.some((ip) => !isIPv4(ip) || !isPublicIpAddress(ip) || local.has(ip))) {
    throw new Error("Subscription endpoint unavailable.");
  }
  return addresses[0]!;
}

// HTTP/2 is only a multiplexed pipe over Docker stdio. No listening host socket.
// /turn delivers one job. Acknowledge /answer before the CLI container exits.
// Each /tls stream carries one end-to-end encrypted CLI connection.
export function serveTurn(pipe: Duplex, job: string, address: string, abort: () => void) {
  const server = createServer({
    settings: { maxConcurrentStreams: 17, maxHeaderListSize: 2048 },
    maxSessionMemory: 4,
  });
  const sockets = new Set<Socket>();
  const chunks: Buffer[] = [];
  let received = 0;
  let opened = 0;
  let started = false;
  let answering = false;
  let complete = false;
  let closed = false;
  function stop() {
    if (closed) return;
    closed = true;
    for (const socket of sockets) socket.destroy();
    pipe.destroy();
  }
  function fail() {
    if (closed || complete) return;
    stop();
    abort();
  }
  pipe.on("error", fail);
  pipe.on("end", fail);
  server.on("sessionError", fail);
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    stream.on("error", () => stream.destroy());
    if (closed || answering || headers[":method"] !== "POST") {
      stream.close(constants.NGHTTP2_REFUSED_STREAM);
      return fail();
    }
    if (!started && headers[":path"] === "/turn") {
      started = true;
      stream.respond({ ":status": 200 });
      stream.end(job);
      stream.resume();
      return;
    }
    if (started && headers[":path"] === "/answer") {
      answering = true;
      stream.on("data", (chunk: Buffer) => {
        received += chunk.length;
        if (received > 192000) fail();
        else chunks.push(chunk);
      });
      stream.on("end", () => {
        if (closed || stream.aborted || stream.rstCode) return fail();
        complete = true;
        stream.respond({ ":status": 204 });
        stream.end();
      });
      return;
    }
    if (!started || headers[":path"] !== "/tls" || ++opened > 64 || sockets.size >= 16) return fail();
    const socket = connect({ host: address, port: 443, family: 4 });
    sockets.add(socket);
    socket.setTimeout(90000, () => socket.destroy());
    socket.on("error", () => stream.close(constants.NGHTTP2_CONNECT_ERROR));
    socket.on("close", () => {
      sockets.delete(socket);
      if (!stream.writableEnded) stream.close(constants.NGHTTP2_CONNECT_ERROR);
    });
    stream.on("close", () => socket.destroy());
    stream.respond({ ":status": 200 });
    stream.pipe(socket).pipe(stream);
  });
  server.emit("connection", pipe);
  return { stop, answer: () => (complete ? Buffer.concat(chunks).toString("utf8").trim() : "") };
}
