import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { createRequire } from "node:module";
import type { WebSocket as Socket, RawData } from "ws";
import type { Db } from "@paperclipai/db";
import type { BetterAuthSessionResult } from "../auth/better-auth.js";
import type { TaskBrowser } from "../services/task-browser.js";
import { taskBrowserAdmin, taskBrowserIssue, taskBrowserMember } from "../services/task-browser-access.js";
import { hostTerminalOriginAllowed } from "./host-terminal-ws.js";

const { WebSocket, WebSocketServer } = createRequire(import.meta.url)("ws") as typeof import("ws");
const PATH = /^\/api\/issues\/([0-9a-f-]{36})\/browser-session\/vnc$/i;
const MAX_BUFFER = 8 * 1024 * 1024;

export function setupTaskBrowserWebSocketServer(server: Server, db: Db, browser: TaskBrowser, options: {
  publicUrl?: string;
  resolveSessionFromHeaders?: (headers: Headers) => Promise<BetterAuthSessionResult | null>;
  keepaliveMs?: number;
}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BUFFER, perMessageDeflate: false });
  let stopped = false;
  function reject(socket: Duplex, status = "403 Forbidden") {
    if (socket.destroyed || socket.writableEnded) return;
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
  }
  const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const match = PATH.exec((req.url ?? "").split("?")[0]!);
    if (!match) return;
    (req as IncomingMessage & { paperclipWebSocketHandled: boolean }).paperclipWebSocketHandled = true;
    socket.on("error", () => {});
    if (stopped || !browser.configured || req.headers.authorization || !hostTerminalOriginAllowed(req, options.publicUrl)) { reject(socket); return; }
    const deadline = setTimeout(() => reject(socket), 10_000);
    void (async () => {
      const headers = new Headers();
      if (req.headers.cookie) headers.set("cookie", req.headers.cookie);
      const auth = await options.resolveSessionFromHeaders?.(headers);
      const userId = auth?.user?.id;
      if (!userId || !await taskBrowserAdmin(db, userId)) { reject(socket); return; }
      const issue = await taskBrowserIssue(db, match[1]!);
      if (!issue || !await taskBrowserMember(db, userId, issue.companyId)) { reject(socket); return; }
      const scope = { issueId: issue.id, companyId: issue.companyId };
      const ticket = browser.consume(new URL(req.url!, "http://localhost").searchParams.get("ticket") ?? "", scope, userId);
      if (!ticket) { reject(socket); return; }
      const session = await browser.readySession(scope);
      if (session.id !== ticket.sessionId) { reject(socket); return; }
      const upstream = await browser.upstreamSocket(session.id, userId);
      if (stopped || socket.destroyed || socket.writableEnded) return;
      wss.handleUpgrade(req, socket, head, ws => attach(ws, upstream, browser.viewerOpened(session.id, userId, ticket.viewerId)));
    })().catch(() => reject(socket)).finally(() => clearTimeout(deadline));
  };
  server.on("upgrade", upgrade);

  /** `unregister` ends this connection's viewer registration (HOM-1173 automatic release). */
  function attach(client: Socket, upstream: { url: string; headers: Record<string, string> }, unregister: () => void) {
    const remote = new WebSocket(upstream.url, { headers: upstream.headers, handshakeTimeout: 10_000,
      maxPayload: MAX_BUFFER, perMessageDeflate: false, followRedirects: false });
    let ended = false, clientAlive = true, remoteAlive = true;
    const pending: RawData[] = [];
    let pendingBytes = 0;
    const close = () => {
      if (ended) return;
      ended = true; clearInterval(keepalive);
      unregister();
      client.close(1011, "Browser viewer disconnected");
      if (remote.readyState === WebSocket.CONNECTING) remote.terminate(); else remote.close();
      const timer = setTimeout(() => { client.terminate(); remote.terminate(); }, 1000);
      timer.unref();
      if (client.readyState === WebSocket.CLOSED && remote.readyState === WebSocket.CLOSED) clearTimeout(timer);
    };
    function send(target: Socket, data: RawData) {
      if (ended) return;
      if (target.readyState !== WebSocket.OPEN || target.bufferedAmount > MAX_BUFFER) { close(); return; }
      target.send(data, { binary: true }, error => { if (error) close(); });
    }
    const keepalive = setInterval(() => {
      if (!clientAlive || !remoteAlive) { close(); return; }
      clientAlive = false;
      client.ping();
      if (remote.readyState === WebSocket.OPEN) { remoteAlive = false; remote.ping(); }
    }, options.keepaliveMs ?? 30_000);
    keepalive.unref();
    client.on("pong", () => { clientAlive = true; });
    remote.on("pong", () => { remoteAlive = true; });
    client.on("message", (data, binary) => {
      if (!binary) { close(); return; }
      if (remote.readyState === WebSocket.CONNECTING) {
        pendingBytes += Buffer.byteLength(data as Buffer);
        if (pendingBytes > MAX_BUFFER) { close(); return; }
        pending.push(data);
      } else send(remote, data);
    });
    remote.on("open", () => { for (const data of pending) send(remote, data); pending.length = 0; });
    remote.on("message", (data, binary) => { if (!binary) close(); else send(client, data); });
    remote.on("error", close); remote.on("close", close);
    client.on("error", close); client.on("close", close);
    wss.emit("connection", client);
  }
  const close = () => {
    if (stopped) return;
    stopped = true; server.off("upgrade", upgrade);
    for (const client of wss.clients) client.terminate();
    wss.close();
  };
  server.once("close", close);
  return { close };
}
