// Synthetic API + static server for the chat-switch latency study (HOM-1531).
// Everything is fabricated: no production data, no network beyond loopback.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

export const CO = "c0000000-0000-4000-8000-000000000001";
const NOW = Date.parse("2026-12-15T12:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const mime = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };
const uuid = (ns, n) => `${ns}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Request categories reported in the study. First matching rule wins. */
export const CATEGORY_RULES = [
  // HOM-1534: the four supplementary reads that used to gate the first reveal.
  ["meta-pending-questions", /\/issues\/[^/]+\/pending-questions$/],
  ["meta-decision-receipts", /\/issues\/[^/]+\/decision-receipts$/],
  ["meta-chat-handoffs", /\/issues\/[^/]+\/chat-handoffs$/],
  ["lookup", /^\/api\/companies\/[^/]+\/chats\/[^/]+(\/\d+)?$/],
  ["bootstrap", /\/issues\/chat-bootstrap$|\/issues\/[^/]+\/chat-bootstrap$/],
  ["comments", /\/issues\/[^/]+\/(recent-comments|comments)(\/|$)/],
  ["related-runs", /\/issues\/[^/]+\/(live-runs|active-run|runs)$|\/issues\/[^/]+\/activity$/],
  ["interactions", /\/issues\/[^/]+\/(interactions|queued-comments)$|\/questions|\/decisions|\/chat-handoffs|\/handoffs?|\/attention\//],
  ["history", /\/heartbeat-runs\/[^/]+\/(events|log|transcript|native|stream)|\/runs\/[^/]+\/(events|transcript|native)/],
  ["detail", /\/issues\/[^/]+$|\/issues\/[^/]+\/(continuation|resume|context-usage|workspace|runner-goal|watchdog|documents|work-products|approvals|tree-holds|privacy-constraints|access-grants|recovery|progress|attachments|feedback-votes)/],
  ["list", /\/issues$|\/recent-tasks|\/chats$/],
];
export function categorize(pathname, search = "") {
  if (/^\/api\/issues\/[^/]+\/runs$/.test(pathname) && new URLSearchParams(search).has("runIds")) return "meta-comment-runs";
  for (const [name, re] of CATEGORY_RULES) if (re.test(pathname)) return name;
  return "other";
}

/**
 * Build the fixture: two agents; Alpha has two Chat slots; every chat carries a
 * recent comment window, several completed history turns and Beta/Alpha-1 have
 * pending questions.
 */
export function buildFixture({ recent = 24, history = 40 } = {}) {
  const agents = [
    { key: "alpha", name: "Alpha", id: uuid("a", 1) },
    { key: "beta", name: "Beta", id: uuid("b", 1) },
  ].map((a) => ({
    id: a.id, companyId: CO, name: a.name, urlKey: a.key, role: "engineer", title: null, status: "idle",
    adapterType: "ccpocket_bridge", adapterConfig: { role: "main" }, runtimeConfig: { heartbeat: { maxConcurrentRuns: a.key === "alpha" ? 2 : 1 } }, capabilities: null, reportsTo: null, icon: null,
    metadata: null, budgetMonthlyCents: 0, spentMonthlyCents: 0, permissions: {}, lastHeartbeatAt: null,
    createdAt: iso(NOW - 864e5 * 40), updatedAt: iso(NOW - 864e5 * 40),
  }));
  const chats = [];
  const slots = [["alpha", 1], ["alpha", 2], ["beta", 1]];
  slots.forEach(([key, slot], index) => {
    const agent = agents.find((a) => a.urlKey === key);
    const id = uuid("e", index + 1);
    const number = 100 + index;
    const comments = [];
    const runs = [];
    const total = recent + history;
    for (let i = 0; i < total; i++) {
      const human = i % 2 === 0;
      const at = NOW - (total - i) * 120_000;
      const cid = uuid("d", index * 1000 + i + 1);
      const runId = human ? null : uuid("f", index * 1000 + i + 1);
      const body = human
        ? `${agent.name}/${slot} request ${i}: please check the saved evidence.`
        : `${agent.name}/${slot} answer ${i}.\n\n- Checked the saved evidence.\n- Verified the result.\n\n${"Saved findings and verification details. ".repeat((i % 5) + 2)}`;
      comments.push({
        id: cid, companyId: CO, issueId: id, authorType: human ? "user" : "agent", authorAgentId: human ? null : agent.id,
        authorUserId: human ? "u1" : null, createdByRunId: runId, body, presentation: null, metadata: null,
        createdAt: iso(at), updatedAt: iso(at), conversationSessionGeneration: i === 0 ? 1 : null,
      });
      if (runId) runs.push({ runId, id: runId, companyId: CO, agentId: agent.id, adapterType: "process", issueId: id, status: "succeeded", invocationSource: "on_demand", triggerDetail: "chat", startedAt: iso(at - 8000), finishedAt: iso(at), createdAt: iso(at - 9000), runtimeMode: "native", commentId: cid, usageJson: null, resultJson: { summary: "Synthetic completed run." }, logBytes: 2048, error: null, errorCode: null });
    }
    const issue = {
      id, companyId: CO, projectId: null, projectWorkspaceId: null, goalId: null, parentId: null, title: `${agent.name} chat ${slot}`,
      description: null, status: "in_review", scope: "chat", workMode: "standard", priority: "medium", reviewPolicy: null,
      assigneeAgentId: agent.id, assigneeUserId: null, checkoutRunId: null, executionRunId: null, executionAgentNameKey: null,
      executionLockedAt: null, createdByAgentId: null, createdByUserId: "u1", responsibleUserId: "u1", issueNumber: number,
      identifier: `HOM-${number}`, originKind: "agent_conversation", originId: null, originRunId: null, requestDepth: 0, billingCode: null,
      assigneeAdapterOverrides: null, executionWorkspaceId: null, executionWorkspacePreference: null, executionWorkspaceSettings: null,
      startedAt: iso(NOW - 864e5), completedAt: null, cancelledAt: null, hiddenAt: null, createdAt: iso(NOW - 864e5 * 30), updatedAt: iso(NOW),
      conversationAgentId: agent.id, conversationUserId: "u1", conversationSlot: slot, conversationSessionGeneration: 1,
      conversationBoundaryCommentId: null, conversationState: "idle", visibility: "company",
    };
    // Pending question on Alpha/1 and Beta/1.
    const withQuestion = !(key === "alpha" && slot === 2);
    const interactions = withQuestion ? [{
      id: uuid("9", index + 1), companyId: CO, issueId: id, kind: "ask_user_questions", status: "pending", continuationPolicy: "wake_assignee",
      createdByAgentId: agent.id, createdByUserId: null, resolvedByAgentId: null, resolvedByUserId: null, createdAt: iso(NOW - 60_000), updatedAt: iso(NOW - 60_000), resolvedAt: null,
      payload: { version: 1, title: "Which result should be kept?", questions: [{ id: "q1", prompt: "Keep the saved result?", selectionMode: "single", options: [{ id: "yes", label: "Keep" }, { id: "no", label: "Drop" }] }] },
      result: null,
    }] : [];
    chats.push({ key, slot, agent, issue, comments, runs, interactions });
  });
  return { agents, chats };
}

export function startMock({ dist, fixture = buildFixture(), port = 0 } = {}) {
  const t0 = process.hrtime.bigint();
  const nowMs = () => Number(process.hrtime.bigint() - t0) / 1e6;
  const state = {
    delays: {}, // category -> ms (extra delay applied before the response)
    cards: new Map(), // issueId -> { receipts: DecisionHistoryItem[], handoffs: ConversationTaskHandoff[] } (HOM-1534 late cards)
    log: [],
    unhandled: [],
    marks: [],
    latestCommentExtra: new Map(), // issueId -> extra comments appended by simulated events
  };
  const byIssue = (ref) => fixture.chats.find((c) => c.issue.id === ref || c.issue.identifier === ref);
  const chatFor = (ref, slot = 1) => fixture.chats.find((c) => (c.agent.id === ref || c.agent.urlKey === ref) && c.slot === Number(slot));
  const J = (res, body, status = 200) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };

  const comments = (chat) => [...chat.comments, ...(state.latestCommentExtra.get(chat.issue.id) ?? [])];
  const bootstrapItem = (chat) => {
    const all = comments(chat);
    const recent = all.slice(-24);
    return {
      ref: chat.issue.id, issue: { ...chat.issue, planDocument: null, workProducts: [], documentSummaries: [], legacyPlanDocument: null },
      recentComments: { latestCommentId: recent.at(-1)?.id ?? null, oldestCommentId: recent[0]?.id ?? null, comments: recent, hasMore: all.length > recent.length },
      commentInputFacts: [], recentActivity: [], recentRuns: chat.runs.slice(-2).reverse(), interactions: chat.interactions, attachments: [], liveRuns: [], activeRun: null,
    };
  };

  function route(req, res, u) {
    const p = u.pathname;
    const q = u.searchParams;
    let m;
    if (p === "/api/auth/get-session") return J(res, { session: { id: "s1", userId: "u1" }, user: { id: "u1", email: "u@example.test", name: "Tester", image: null }, sentryDsn: null });
    if (p === "/api/health") return J(res, { status: "ok", deploymentMode: "local_trusted", deploymentExposure: "private", authReady: true, bootstrapStatus: "ready" });
    if (p === "/api/instance/settings/experimental") return J(res, { enableAgentChat: true });
    if (p === "/api/companies") return J(res, [{ id: CO, name: "Perf Co", issuePrefix: "HOM", status: "active", urlKey: "HOM" }]);
    if (p === `/api/companies/${CO}/agents`) return J(res, fixture.agents);
    if (p === "/api/workspace-preferences/me") return J(res, { userId: "u1", coordinatorWorkspaceEnabled: true, timeZone: "UTC", updatedAt: null });
    if (p === "/api/plugins/ui-contributions" || p === "/api/announcements/current") return J(res, p.includes("plugins") ? [] : null);
    if (p === "/api/cli-auth/me") return J(res, { user: { id: "u1", email: "u@example.test", name: "Tester", image: null }, userId: "u1", isInstanceAdmin: false, companyIds: [CO], memberships: [{ companyId: CO, membershipRole: "owner", status: "active" }], source: "session", keyId: null });
    if (p === "/api/sidebar-preferences/me" || p === `/api/companies/${CO}/sidebar-preferences/me`) return J(res, { orderedIds: [], updatedAt: null });
    if (p === `/api/companies/${CO}/attention/summary`) return J(res, { companyId: CO, generatedAt: iso(NOW), totalCount: 0, deskBadgeCount: 0, viewCounts: { mine: 0, unassigned: 0, company: 0 }, nextCursor: null, countsBySourceKind: {} });
    if (p === `/api/companies/${CO}/sidebar-badges`) return J(res, { inbox: 0, approvals: 0, failedRuns: 0, joinRequests: 0, unreadIssueIds: [] });
    if (p === `/api/companies/${CO}/attention`) return J(res, { companyId: CO, generatedAt: iso(NOW), totalCount: 0, deskBadgeCount: 0, viewCounts: { mine: 0, unassigned: 0, company: 0 }, nextCursor: null, countsBySourceKind: {}, items: [], receipts: [] });
    if (p === `/api/companies/${CO}/projects` || p === `/api/companies/${CO}/live-runs`) return J(res, []);
    if (p === `/api/companies/${CO}/resource-memberships/me`) return J(res, { projectMemberships: {}, agentMemberships: {}, agentChatPins: {}, starredDocumentIds: [] });
    if (p === `/api/companies/${CO}/primary-agent/me`) return J(res, { companyId: CO, userId: "u1", primaryAgentId: null, initialized: true });
    if (p === `/api/companies/${CO}/recent-tasks/me`) return J(res, { entries: [] });
    if (p === `/api/companies/${CO}/issues`) return J(res, []);
    if ((m = p.match(/^\/api\/issues\/([^/]+)\/(.+)$/)) && req.method === "GET") {
      const [, , sub] = m;
      const chat = byIssue(m[1]);
      if (sub === "chat-binding" || sub === "context-usage" || sub === "watchdog") return J(res, null);
      if (sub.startsWith("runner-goal")) return J(res, { issueId: m[1], agentId: chat?.agent.id ?? null, adapterType: "process", sessionId: null, capability: { supported: false }, goal: null, workingNow: false, activeRunId: null });
      if (sub === "tree-control/state") return J(res, { activeHold: null, holds: [], preview: null, canPause: false });
      if (sub.startsWith("tree-holds") || sub === "browsers" || sub === "work-products" || sub === "feedback-votes" || sub === "documents" || sub === "attachments" || sub === "approvals" || sub === "live-runs") return J(res, []);
      if (sub === "progress") return J(res, { tracks: [] });
      if (sub.startsWith("documents/")) return J(res, { error: "not found" }, 404);
      if (sub === "pending-questions") return J(res, []);
      if (sub.startsWith("decision-receipts")) return J(res, { items: state.cards.get(m[1])?.receipts ?? [], nextCursor: null });
      if (sub.startsWith("chat-handoffs")) return J(res, { items: state.cards.get(m[1])?.handoffs ?? [], nextCursor: null });
      if (sub === "active-run") return J(res, null);
    }
    if ((m = p.match(/^\/api\/issues\/([^/]+)\/runs$/))) {
      const chat = byIssue(m[1]); if (!chat) return J(res, []);
      const ids = q.get("runIds");
      if (ids) { const set = new Set(ids.split(",")); return J(res, chat.runs.filter((r) => set.has(r.runId))); }
      return J(res, q.get("view") === "recent" ? chat.runs.slice(-2).reverse() : chat.runs);
    }
    if ((m = p.match(/^\/api\/issues\/([^/]+)\/queued-comments$/))) return J(res, { issueId: m[1], queueId: null, state: null, targetRunId: null, revision: "0", protocol: "paperclip_runner_v1", steeringDisposition: "unsupported", entries: [] });
    if ((m = p.match(/^\/api\/heartbeat-runs\/([^/]+)\/events$/))) {
      const runId = m[1]; const run = fixture.chats.flatMap((c) => c.runs).find((r) => r.runId === runId);
      const after = Number(q.get("afterSeq") ?? 0);
      if (!run || after > 0) return J(res, []);
      const ev = (seq, eventType, message, payload = null) => ({ id: seq, companyId: CO, runId, agentId: run.agentId, seq, eventType, stream: "stdout", level: "info", color: null, message, payload, createdAt: run.finishedAt });
      return J(res, [ev(1, "adapter.invoke", "started"), ev(2, "assistant", "Synthetic assistant text for the completed turn.", { text: "Synthetic assistant text for the completed turn." }), ev(3, "lifecycle", "completed")]);
    }
    if ((m = p.match(/^\/api\/heartbeat-runs\/([^/]+)\/log$/))) return J(res, { runId: m[1], store: "local_file", logRef: "synthetic", content: "", nextOffset: 0 });
    if (/\/mcp-app-views$/.test(p) || p === `/api/companies/${CO}/skills` || p === `/api/companies/${CO}/routines`) return J(res, []);
    if ((m = p.match(/^\/api\/issues\/([^/]+)\/read$/)) && req.method === "POST") { state.marks.push({ at: nowMs(), issueId: m[1] }); return J(res, { ok: true }); }
    if (p === `/api/companies/${CO}/tool-icons`) return J(res, { icons: {} });
    if (p === "/api/instance/settings/general") return J(res, { censorUsernameInLogs: false, keyboardShortcuts: true });
    if ((m = p.match(/^\/api\/companies\/[^/]+\/email\/tasks\/[^/]+$/))) return J(res, null);
    if (p === `/api/companies/${CO}/user-directory`) return J(res, { users: [{ principalId: "u1", status: "active", user: { id: "u1", name: "Tester", email: "u@example.test", image: null } }] });
    if (p === `/api/companies/${CO}/local-voice/status`) return J(res, { companyId: CO, enabled: false, relayConfigured: false });
    if ((m = p.match(/^\/api\/agents\/([^/]+)$/))) { const a = fixture.agents.find((x) => x.id === m[1]); return a ? J(res, a) : J(res, { error: "nf" }, 404); }
    if (p === `/api/companies/${CO}/heartbeat-runs`) return J(res, []);
    if (p.startsWith("/api/agent-avatars/")) { res.writeHead(404); return res.end(); }
    if ((m = p.match(/^\/api\/companies\/[^/]+\/chats\/([^/]+)(?:\/(\d+))?$/)) && req.method === "GET") {
      const chat = chatFor(m[1], m[2] ?? 1);
      return chat ? J(res, chat.issue) : J(res, null);
    }
    if (p === `/api/companies/${CO}/chats`) return J(res, fixture.chats.map((c) => c.issue));
    if (p === `/api/companies/${CO}/issues/chat-bootstrap`) {
      const ids = (q.get("ids") ?? "").split(",").filter(Boolean);
      return J(res, { items: ids.map((id) => byIssue(id)).filter(Boolean).map(bootstrapItem) });
    }
    if ((m = p.match(/^\/api\/issues\/([^/]+)\/recent-comments$/))) {
      const chat = byIssue(m[1]); if (!chat) return J(res, { error: "not found" }, 404);
      return J(res, bootstrapItem(chat).recentComments);
    }
    if ((m = p.match(/^\/api\/issues\/([^/]+)\/interactions$/))) {
      const chat = byIssue(m[1]); return J(res, chat ? chat.interactions : []);
    }
    if ((m = p.match(/^\/api\/issues\/([^/]+)$/))) {
      const chat = byIssue(m[1]); return chat ? J(res, chat.issue) : J(res, { error: "not found" }, 404);
    }
    return null;
  }

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const p = u.pathname;
    if (!p.startsWith("/api/")) {
      let f = path.join(dist, p);
      if (!f.startsWith(dist) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(dist, "index.html");
      res.writeHead(200, { "content-type": mime[path.extname(f)] || "application/octet-stream", "cache-control": f.includes("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" });
      fs.createReadStream(f).pipe(res);
      return;
    }
    const category = categorize(p, u.search);
    const entry = { id: state.log.length, method: req.method, path: p + u.search, category, start: nowMs(), end: null, delay: 0, status: 0 };
    state.log.push(entry);
    // Optional finer-grained keys used only by follow-up groups: "detail:documents" / "detail:other".
    const sub = category === "detail" ? (/\/documents(\/|$)/.test(p) ? "detail:documents" : "detail:other") : null;
    const delay = state.delays[category] ?? (sub ? state.delays[sub] : undefined) ?? 0;
    const respond = () => {
      const origEnd = res.end.bind(res);
      res.end = (...a) => { entry.end = nowMs(); entry.status = res.statusCode; return origEnd(...a); };
      const handled = route(req, res, u);
      if (handled === null) {
        state.unhandled.push(`${req.method} ${p}${u.search}`);
        J(res, req.method === "GET" ? [] : { ok: true });
      }
    };
    if (delay > 0) { entry.delay = delay; setTimeout(respond, delay); } else respond();
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      resolve({ server, port: server.address().port, state, fixture, nowMs, close: () => new Promise((r) => server.close(r)) });
    });
  });
}
