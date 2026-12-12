import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { requestWithTotalTimeout } from "./long-request.mjs";

async function server(handler) {
  const srv = http.createServer(handler);
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  return { srv, url: path => new URL(path, `http://127.0.0.1:${srv.address().port}`) };
}

test("waits for a slow response and returns its status and body", async t => {
  let received;
  const { srv, url } = await server((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      received = { method: req.method, cookie: req.headers.cookie, body, connection: req.headers.connection };
      setTimeout(() => res.writeHead(201, { "content-type": "application/json" }).end('{"backupFile":"x.sql.gz"}'), 1200);
    });
  });
  t.after(() => srv.close());
  const result = await requestWithTotalTimeout(url("/api/instance/database-backups"),
    { method: "POST", headers: { cookie: "c=1", "content-type": "application/json" }, body: "{}" }, 5000);
  assert.deepEqual(result, { status: 201, text: '{"backupFile":"x.sql.gz"}' });
  assert.deepEqual(received, { method: "POST", cookie: "c=1", body: "{}", connection: "close" });
});

test("enforces only the total deadline and closes the request", async t => {
  let closed;
  const { srv, url } = await server((req) => { closed = once(req.socket, "close"); });
  t.after(() => srv.close());
  const started = Date.now();
  await assert.rejects(requestWithTotalTimeout(url("/slow"), { method: "POST", headers: {}, body: "{}" }, 300),
    /POST \/slow: no complete response within 0\.3 s/);
  assert.ok(Date.now() - started < 2000);
  await closed;
});

test("returns non-2xx and redirect statuses without following them", async t => {
  const { srv, url } = await server((req, res) => {
    if (req.url === "/moved") return res.writeHead(302, { location: "/elsewhere" }).end();
    res.writeHead(403).end("secret-bearing provider error");
  });
  t.after(() => srv.close());
  assert.equal((await requestWithTotalTimeout(url("/moved"), { method: "GET", headers: {} }, 2000)).status, 302);
  assert.equal((await requestWithTotalTimeout(url("/denied"), { method: "POST", headers: {}, body: "{}" }, 2000)).status, 403);
});

test("rejects a truncated response body", async t => {
  const { srv, url } = await server((req, res) => {
    res.writeHead(201, { "content-length": "100" });
    res.write("partial");
    setTimeout(() => res.socket.destroy(), 50);
  });
  t.after(() => srv.close());
  await assert.rejects(requestWithTotalTimeout(url("/cut"), { method: "POST", headers: {}, body: "{}" }, 2000));
});

test("rejects invalid deadlines and non-HTTP URLs before sending", () => {
  assert.throws(() => requestWithTotalTimeout(new URL("http://127.0.0.1:1/"), { method: "GET" }, 0), /positive integer/);
  assert.throws(() => requestWithTotalTimeout(new URL("file:///etc/hosts"), { method: "GET" }, 1000), /HTTP/);
});
