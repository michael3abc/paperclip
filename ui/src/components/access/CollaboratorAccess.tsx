import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { CollaboratorAdmin, CollaboratorAgent } from "@paperclipai/shared";
import { api } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";

function Grants({
  agents,
  value,
  change,
}: {
  agents: CollaboratorAgent[];
  value: string[];
  change: (v: string[]) => void;
}) {
  const visible = agents.filter(
    (a) => a.role === "main" || agents.some((m) => value.includes(m.id) && m.workerIds.includes(a.id)),
  );
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Agent access</legend>
      {!agents.length && <p className="text-sm text-muted-foreground">No isolated agents configured.</p>}
      {(["main", "worker"] as const).map((role) =>
        visible
          .filter((a) => a.role === role)
          .map((a) => (
            <label key={a.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={value.includes(a.id)}
                onChange={(event) => {
                  const next = event.target.checked ? [...value, a.id] : value.filter((id) => id !== a.id);
                  change(
                    next.filter((id) =>
                      agents.some(
                        (t) =>
                          t.id === id &&
                          (t.role === "main" ||
                            agents.some((m) => next.includes(m.id) && m.workerIds.includes(id))),
                      ),
                    ),
                  );
                }}
              />
              {a.name} <Badge variant="secondary">{role === "main" ? "Main" : "Worker"}</Badge>
            </label>
          )),
      )}
      <p className="text-xs text-muted-foreground">
        Start with no access. Select a main to see its eligible workers. Each person uses their own company
        subscription.
      </p>
    </fieldset>
  );
}

function EditSeat({
  seat,
  agents,
  base,
  refresh,
}: {
  seat: CollaboratorAdmin["seats"][number];
  agents: CollaboratorAgent[];
  base: string;
  refresh: () => void;
}) {
  const [ids, setIds] = useState(seat.agentIds.filter((id) => agents.some((a) => a.id === id)));
  const save = useMutation({
    mutationFn: (revoke: boolean) =>
      api.patch(base + "/" + seat.id, {
        revision: seat.revision,
        ...(revoke ? { revoke: true } : { agentIds: ids }),
      }),
    onSuccess: refresh,
  });
  return (
    <details className="border-t py-3">
      <summary className="cursor-pointer break-words text-sm">
        {seat.email} · {seat.status} · {seat.agentIds.length} agents
      </summary>
      <div className="mt-3 space-y-3">
        <Grants agents={agents} value={ids} change={setIds} />
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={save.isPending} onClick={() => save.mutate(false)}>
            Save access
          </Button>
          <Button
            variant="destructive"
            disabled={save.isPending}
            onClick={() => {
              if (window.confirm("Revoke this invitation or stop all new work for this collaborator?"))
                save.mutate(true);
            }}
          >
            Revoke
          </Button>
        </div>
        {save.error && <p role="alert">{save.error.message}</p>}
      </div>
    </details>
  );
}

export function CollaboratorAccess({ companyId, invite = false }: { companyId: string; invite?: boolean }) {
  const base = "/collaboration/" + companyId + "/manage";
  const query = useQuery({
    queryKey: ["collaborators", companyId],
    queryFn: () => api.get<CollaboratorAdmin | null>(base),
    retry: false,
  });
  const [ids, setIds] = useState<string[]>([]);
  const [email, setEmail] = useState("");
  const [link, setLink] = useState("");
  const create = useMutation({
    mutationFn: () => api.post<{ path: string }>(base, { email, agentIds: ids }),
    onSuccess: ({ path }) => {
      setLink(window.location.origin + path);
      setIds([]);
      setEmail("");
      void query.refetch();
    },
  });
  if (query.error) return <p role="alert">Collaborator access unavailable. {query.error.message}</p>;
  if (!query.data) return null;
  const { agents, seats } = query.data;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setLink("");
    create.mutate();
  };
  return (
    <section className="mb-6 space-y-3 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">{invite ? "Invite a collaborator" : "Collaborators"}</h2>
      {invite ? (
        <form className="space-y-4" onSubmit={submit}>
          <label className="block text-sm">
            Company email
            <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <Grants agents={agents} value={ids} change={setIds} />
          <Button disabled={create.isPending} type="submit">
            Create restricted invite
          </Button>
          {create.error && <p role="alert">{create.error.message}</p>}
          {link && (
            <label className="block text-sm">
              Copy this private link. It works once for 72 hours.
              <Input readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
            </label>
          )}
        </form>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Access is limited to assigned agents, personal chats and delegated tasks.
          </p>
          {seats.map((seat) => (
            <EditSeat
              key={seat.id + "-" + seat.revision}
              seat={seat}
              agents={agents}
              base={base}
              refresh={() => void query.refetch()}
            />
          ))}
          {!seats.length && <p className="text-sm text-muted-foreground">No collaborators yet.</p>}
        </>
      )}
    </section>
  );
}
