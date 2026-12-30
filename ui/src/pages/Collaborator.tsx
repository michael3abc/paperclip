import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type {
  CollaboratorView,
  CollaboratorProvider,
  CollaboratorTurn,
  LocalAiLoginAttempt,
  LocalAiLoginStatus,
} from "@paperclipai/shared";
import { api } from "@/api/client";
import { authApi } from "@/api/auth";
import { useParams } from "@/lib/router";
import { createUuid } from "@/lib/uuid";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";

const label = { openai: "ChatGPT / Codex", anthropic: "Claude" };
function SignIn({
  base,
  provider,
  connected,
  refresh,
}: {
  base: string;
  provider: CollaboratorProvider;
  connected: boolean;
  refresh: () => void;
}) {
  const [sessionId, setSession] = useState("");
  const [status, setStatus] = useState<LocalAiLoginStatus>();
  const [code, setCode] = useState("");
  const url = base + "/login/" + provider;
  const login = useMutation({
    retry: false,
    mutationFn: async (action: "start" | "check" | "code" | "cancel") => {
      let current = sessionId;
      if (action === "start") {
        const attempt = await api.post<LocalAiLoginAttempt>(url, { action });
        current = attempt.sessionId;
        setSession(current);
      }
      if (action === "cancel") {
        await api.post(url, { action, sessionId: current });
        setSession("");
        setStatus(undefined);
        setCode("");
        return;
      }
      if (action === "code") {
        const browserCode = code.trim();
        setCode("");
        await api.post(url, { action, sessionId: current, browserCode });
      }
      const next = await api.post<LocalAiLoginStatus>(url, { action: "check", sessionId: current });
      setStatus(next);
      if (next.status === "ready") {
        await api.post(url, { action: "complete", sessionId: current });
        setSession("");
        setStatus(undefined);
        refresh();
      }
      if (next.status === "expired") setSession("");
    },
  });
  return (
    <div className="space-y-2 py-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-medium">{label[provider]}</span>
        {connected && <span className="text-muted-foreground">Personal · Just me</span>}
        {!sessionId && (
          <Button
            variant="outline"
            size="sm"
            disabled={login.isPending}
            onClick={() => login.mutate("start")}
          >
            {connected ? "Reconnect" : "Connect subscription"}
          </Button>
        )}
      </div>
      {sessionId && (
        <div className="space-y-2">
          {status?.authorizationUrl?.startsWith("https://") && (
            <a className="block underline" target="_blank" rel="noreferrer" href={status.authorizationUrl}>
              Sign in to {label[provider]} with your company account
            </a>
          )}
          {status?.code && (
            <p>
              Enter this code only on the provider page. <code>{status.code}</code>
            </p>
          )}
          {provider === "anthropic" && (
            <Input
              aria-label="Claude login code"
              placeholder="Claude login code"
              autoComplete="off"
              type="password"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={login.isPending}
              onClick={() => login.mutate(code.trim() ? "code" : "check")}
            >
              {code.trim() ? "Submit code" : "Check sign-in"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={login.isPending}
              onClick={() => login.mutate("cancel")}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {(status?.error || login.error) && <p role="alert">{login.error?.message ?? status?.error}</p>}
    </div>
  );
}

function Workspace({ base, userId }: { base: string; userId: string }) {
  const [selected, setMain] = useState("");
  const [workerIds, setWorkers] = useState<string[]>([]);
  const [review, setReview] = useState(false);
  const [prompt, setPrompt] = useState("");
  const query = useQuery({
    queryKey: ["collaborator", userId, base, selected],
    queryFn: () => api.get<CollaboratorView>(base + "/me" + (selected ? "?mainId=" + selected : "")),
    retry: false,
    gcTime: 0,
    refetchInterval: (q) => (q.state.data?.turns.some((t) => t.status === "running") ? 2500 : false),
  });
  const data = query.data;
  const mains = data?.agents.filter((a) => a.role === "main") ?? [];
  const main = mains.find((a) => a.id === selected) ?? mains[0];
  const workers = data?.agents.filter((a) => main?.workerIds.includes(a.id)) ?? [];
  const selectedWorkers = workerIds.map((id) => workers.find((w) => w.id === id));
  const running = data?.turns.some((t) => t.status === "running");
  const send = useMutation({
    retry: false,
    mutationFn: async (retry?: CollaboratorTurn) => {
      const mainId = retry?.mainId ?? main?.id;
      if (!mainId) throw new Error("Choose a main agent.");
      await api.post(base + "/turns", {
        mainId,
        requestId: createUuid(),
        prompt: retry?.prompt ?? prompt,
        ...(retry ? { retryOf: retry.id } : workerIds.length ? { workerIds, review } : {}),
      });
      if (!retry) setPrompt("");
      await query.refetch();
    },
  });
  if (query.error) return <p role="alert">{query.error.message}</p>;
  if (!data) return <p>Loading your agents…</p>;
  const connected =
    main &&
    data.accounts.includes(main.provider) &&
    selectedWorkers.every((w) => w && data.accounts.includes(w.provider));
  return (
    <>
      <header>
        <p className="text-sm text-muted-foreground">
          {data.company} · Collaborator · {data.email}
        </p>
        <h1 className="mt-1 text-2xl font-semibold">Your agent chats</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Bookmark this page to return. Chats and delegated tasks use text only. Agents cannot open host files
          or private tools.
        </p>
      </header>
      <section className="rounded-lg border bg-card p-4 text-sm">
        <h2 className="font-semibold">Apps · Personal subscriptions</h2>
        <p className="mt-1 text-muted-foreground">
          Use your own company account. If it is unavailable, work stops.
        </p>
        {[...new Set(data.agents.map((a) => a.provider))].map((p) => (
          <SignIn
            key={p}
            provider={p}
            base={base}
            connected={data.accounts.includes(p)}
            refresh={() => void query.refetch()}
          />
        ))}
      </section>
      {!main ? (
        <p>No agents assigned. Your company owner can grant access in Members.</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {mains.map((m) => (
              <Button
                key={m.id}
                variant={main.id === m.id ? "default" : "outline"}
                aria-pressed={main.id === m.id}
                onClick={() => {
                  setMain(m.id);
                  setWorkers([]);
                  setReview(false);
                  setPrompt("");
                }}
              >
                {m.name}
              </Button>
            ))}
          </div>
          <section aria-label="Your conversation" className="space-y-4">
            {data.turns
              .filter((t) => t.mainId === main.id)
              .map((t) => (
                <article key={t.id} className="space-y-3 break-words">
                  <p className="ml-auto max-w-11/12 whitespace-pre-wrap rounded-lg bg-muted p-3">
                    {t.prompt}
                  </p>
                  {t.steps.length > (t.status === "done" ? 1 : 0) && (
                    <details>
                      <summary className="cursor-pointer text-sm text-muted-foreground">Task steps</summary>
                      {t.steps.slice(0, t.status === "done" ? -1 : undefined).map((step, index) => (
                        <div key={index} className="my-2 border-l pl-3">
                          <strong>
                            {step.kind} · {data.agents.find((a) => a.id === step.agentId)?.name}
                          </strong>
                          <p className="whitespace-pre-wrap">{step.result}</p>
                        </div>
                      ))}
                    </details>
                  )}
                  <p className="whitespace-pre-wrap" aria-live="polite">
                    {t.result ?? "Working…"}
                  </p>
                  {t.status === "failed" && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={
                        running ||
                        send.isPending ||
                        data.accounts.length === 0 ||
                        (t.steps.length === 0 && !data.accounts.includes(main.provider))
                      }
                      onClick={() => send.mutate(t)}
                    >
                      Retry this task
                    </Button>
                  )}
                </article>
              ))}
          </section>
          <form
            className="space-y-3 border-t pt-4"
            onSubmit={(e) => {
              e.preventDefault();
              send.mutate(undefined);
            }}
          >
            <Textarea
              aria-label="Message"
              placeholder={"Message " + main.name}
              value={prompt}
              maxLength={16000}
              onChange={(e) => setPrompt(e.target.value)}
            />
            <div className="flex flex-wrap items-center gap-3">
              <select
                className="max-w-full rounded-md border bg-background p-2 text-sm"
                aria-label="Delegate to worker"
                value=""
                disabled={workerIds.length >= 3}
                onChange={(e) => {
                  if (e.target.value) setWorkers([...workerIds, e.target.value]);
                  setReview(false);
                }}
              >
                <option value="">{workerIds.length ? "Add another worker" : "Main only"}</option>
                {workers
                  .filter((w) => !workerIds.includes(w.id))
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      Delegate to {w.name}
                    </option>
                  ))}
              </select>
              {selectedWorkers.map((worker, index) => (
                <Button
                  key={workerIds[index]}
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={() => {
                    setWorkers(workerIds.filter((_, i) => i !== index));
                    setReview(false);
                  }}
                >
                  {index + 1}. {worker?.name ?? "Access changed"} ×
                </Button>
              ))}
              {workerIds.length > 0 && (
                <label className="text-sm">
                  <input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} />{" "}
                  Main reviews result
                </label>
              )}
              <Button
                className="ml-auto"
                disabled={!connected || running || send.isPending || !prompt.trim()}
                type="submit"
              >
                Send
              </Button>
            </div>
            {!connected && (
              <p className="text-sm text-muted-foreground">
                Connect a personal subscription for each selected provider first.
              </p>
            )}
            {send.error && <p role="alert">{send.error.message}</p>}
          </form>
        </>
      )}
    </>
  );
}

export function CollaboratorPage() {
  const { companyId } = useParams<{ companyId: string }>();
  const base = "/collaboration/" + encodeURIComponent(companyId ?? "");
  const [token, setToken] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("invite"));
  const session = useQuery({
    queryKey: ["collaborator-login", companyId],
    queryFn: authApi.getSession,
    retry: false,
    gcTime: 0,
  });
  const accept = useMutation({
    mutationFn: () => api.post(base + "/accept", { token }),
    retry: false,
    onSuccess: () => {
      window.history.replaceState(null, "", window.location.pathname);
      setToken(null);
    },
  });
  useEffect(() => {
    document.title = "Collaborator · Paperclip";
  }, []);
  return (
    <main className="mx-auto min-h-dvh max-w-3xl space-y-6 overflow-y-auto bg-background p-5 text-foreground">
      {session.error ? (
        <p role="alert">{session.error.message}</p>
      ) : session.isPending ? (
        <p>Checking sign-in…</p>
      ) : !session.data ? (
        <div className="space-y-4">
          <h1 className="text-xl font-semibold">Join as a collaborator</h1>
          <p>Use the email on your invitation. After sign-in, return to this tab.</p>
          <a href="/auth" target="_blank" rel="noreferrer" className="mr-4 underline">
            Sign in or register
          </a>
          <Button onClick={() => void session.refetch()}>I signed in</Button>
        </div>
      ) : token ? (
        <div className="space-y-4">
          <h1 className="text-xl font-semibold">Collaborator invitation</h1>
          <p>
            Join with {session.data.user.email}. Only your assigned agents and your own work will be
            available.
          </p>
          <Button disabled={accept.isPending} onClick={() => accept.mutate()}>
            Accept invitation
          </Button>
          {accept.error && <p role="alert">{accept.error.message}</p>}
        </div>
      ) : (
        <Workspace key={base + session.data.user.id} base={base} userId={session.data.user.id} />
      )}
    </main>
  );
}
