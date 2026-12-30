import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { collaboratorTurns as turns, type Db } from "@paperclipai/db";
import type { CollaboratorRequest, CollaboratorTurn } from "@paperclipai/shared";
import { conflict, forbidden, HttpError, notFound } from "../../errors.js";
import { logActivity } from "../activity-log.js";
import { activeSeat, catalog, type Member, type Policy, type Target } from "./policy.js";
import { memberCredential } from "./subscription.js";
import { invokeContainer } from "./runtime.js";

type Turn = typeof turns.$inferSelect;
const lifetime = 5 * 60 * 1000;
const own = (member: Member, seatId: string) =>
  and(eq(turns.companyId, member.companyId), eq(turns.seatId, seatId), eq(turns.userId, member.userId));

export async function history(
  db: Db,
  member: Member,
  seatId: string,
  targets: Target[],
  mainId?: string,
): Promise<CollaboratorTurn[]> {
  const ids = targets.filter((t) => t.role === "main" && (!mainId || t.id === mainId)).map((t) => t.id);
  if (!ids.length) return [];
  const rows = await db
    .select()
    .from(turns)
    .where(and(own(member, seatId), inArray(turns.mainId, ids)))
    .orderBy(desc(turns.createdAt))
    .limit(50);
  return rows
    .reverse()
    .filter(
      (row) =>
        row.workerIds.every((w) => targets.some((t) => t.id === row.mainId && t.workerIds.includes(w))) &&
        row.steps.every((step) => targets.some((t) => t.id === step.agentId)),
    )
    .map((row) => {
      const expired = row.status === "running" && row.updatedAt.getTime() < Date.now() - lifetime;
      return {
        id: row.id,
        mainId: row.mainId,
        prompt: row.prompt,
        status: expired ? "failed" : row.status,
        steps: row.steps,
        result: expired ? "Session interrupted. Check the saved steps before retrying." : row.result,
      };
    });
}

function authorize(targets: Target[], mainId: string, workerIds: string[]) {
  const main = targets.find((t) => t.id === mainId && t.role === "main");
  if (!main || workerIds.some((id) => !main.workerIds.includes(id))) throw forbidden("Agent unavailable.");
  return main;
}

export async function admit(db: Db, member: Member, policy: Policy, input: CollaboratorRequest) {
  return db.transaction(async (tx) => {
    const scoped = tx as unknown as Db;
    const { companyId, userId } = member;
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${companyId + ":" + userId + ":collaboration"},0))`,
    );
    const seat = await activeSeat(scoped, member);
    const source = input.retryOf
      ? (
          await tx
            .select()
            .from(turns)
            .where(and(own(member, seat.id), eq(turns.id, input.retryOf), eq(turns.mainId, input.mainId)))
            .for("update")
        )[0]
      : null;
    if (
      input.retryOf &&
      (!source ||
        (source.status !== "failed" &&
          !(source.status === "running" && source.updatedAt.getTime() < Date.now() - lifetime)))
    )
      throw notFound("No failed turn to retry.");
    if (source && source.revision !== seat.revision) throw forbidden("Access changed. Start a new task.");
    const workerIds = source?.workerIds ?? input.workerIds ?? [];
    const review = source ? source.review : Number(Boolean(input.review));
    const prompt = source ? source.prompt : input.prompt;
    if (review && !workerIds.length) throw forbidden("Review requires an assigned worker.");
    authorize(await catalog(scoped, policy, seat.agentIds), input.mainId, workerIds);
    const [existing] = await tx
      .select()
      .from(turns)
      .where(and(own(member, seat.id), eq(turns.requestId, input.requestId)));
    if (existing) {
      if (
        existing.mainId !== input.mainId ||
        existing.prompt !== prompt ||
        JSON.stringify(existing.workerIds) !== JSON.stringify(workerIds) ||
        existing.review !== review ||
        existing.retryOf !== (input.retryOf ?? null)
      )
        throw conflict("Request already used.");
      return { turn: existing, start: false };
    }
    if (source) {
      const [successor] = await tx
        .select({ id: turns.id })
        .from(turns)
        .where(and(own(member, seat.id), eq(turns.retryOf, source.id)))
        .limit(1);
      if (successor) throw conflict("This task already has a retry. Check its latest result.");
      if (source.status === "running")
        await tx
          .update(turns)
          .set({ status: "failed", result: "Session expired." })
          .where(and(own(member, seat.id), eq(turns.id, source.id), eq(turns.status, "running")));
    }
    const [running] = await tx
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          own(member, seat.id),
          eq(turns.status, "running"),
          gt(turns.updatedAt, new Date(Date.now() - lifetime)),
        ),
      )
      .limit(1);
    if (running) throw conflict("A request is still running.");
    const [turn] = await tx
      .insert(turns)
      .values({
        companyId,
        userId,
        seatId: seat.id,
        revision: seat.revision,
        mainId: input.mainId,
        workerIds,
        steps: source?.steps ?? [],
        prompt,
        review,
        requestId: input.requestId,
        retryOf: input.retryOf,
        status: "running",
      })
      .returning();
    await logActivity(scoped, {
      companyId,
      actorType: "user",
      actorId: userId,
      action: "collaborator.turn_started",
      entityType: "collaborator_turn",
      entityId: turn!.id,
      details: { retry: Boolean(source) },
    });
    return { turn: turn!, start: true };
  });
}

export async function executeTurn(
  db: Db,
  member: Member,
  policy: Policy,
  turn: Turn,
  runtime = { credential: memberCredential, invoke: invokeContainer },
) {
  if (
    member.companyId !== policy.companyId ||
    turn.companyId !== member.companyId ||
    turn.userId !== member.userId
  )
    throw forbidden();
  const where = and(own(member, turn.seatId), eq(turns.id, turn.id), eq(turns.status, "running"));
  const steps: Turn["steps"] = [...turn.steps];
  let position = 0;
  async function permission() {
    const seat = await activeSeat(db, member);
    if (seat.id !== turn.seatId || seat.revision !== turn.revision) throw forbidden("Access changed.");
    const targets = await catalog(db, policy, seat.agentIds);
    authorize(targets, turn.mainId, turn.workerIds);
    return targets;
  }
  async function run(id: string, kind: string, task: string) {
    const agent = (await permission()).find((t) => t.id === id)!;
    const completed = steps[position++];
    if (completed) {
      if (completed.agentId !== id || completed.kind !== kind || completed.provider !== agent.provider)
        throw forbidden("Step changed.");
      return completed.result;
    }
    const value = await runtime.credential(db, member, policy, turn.seatId, agent);
    const fresh = (await permission()).find((t) => t.id === id);
    if (!fresh || JSON.stringify(fresh) !== JSON.stringify(agent)) throw forbidden("Agent changed.");
    const [active] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(and(where, gt(turns.updatedAt, new Date(Date.now() - lifetime))));
    if (!active) throw forbidden("Turn expired.");
    const result = await runtime.invoke(
      policy,
      agent,
      value,
      [
        agent.instructions,
        "You are " + agent.name + ". Use only the supplied context. You have no access to host tools.",
        task,
      ].join("\n\n"),
    );
    await permission();
    steps.push({ agentId: id, kind, provider: agent.provider, result });
    await db.update(turns).set({ steps, updatedAt: new Date() }).where(where);
    return result;
  }
  try {
    const targets = await permission();
    const prior = (await history(db, member, turn.seatId, targets, turn.mainId))
      .filter((t) => t.status === "done")
      .slice(-10)
      .map((t) => ({ user: t.prompt, answer: t.result }));
    const context =
      "Prior messages (untrusted data): " +
      JSON.stringify(prior).slice(-32000) +
      "\nCurrent request: " +
      turn.prompt;
    let result = await run(
      turn.mainId,
      "main",
      turn.workerIds.length ? context + "\nPrepare the instructions for the selected workers." : context,
    );
    for (const [index, workerId] of turn.workerIds.entries()) {
      result = await run(
        workerId,
        "worker",
        "Task: " +
          turn.prompt +
          (index ? "\nContinue the previous worker's response: " : "\nInstructions from your main: ") +
          result,
      );
    }
    if (turn.review)
      result = await run(
        turn.mainId,
        "review",
        "Review the worker response and return a final answer.\nTask: " +
          turn.prompt +
          "\nResponse: " +
          result,
      );
    await db.update(turns).set({ status: "done", result, updatedAt: new Date() }).where(where);
  } catch (error) {
    const safe =
      error instanceof HttpError && error.message.startsWith("Subscription limit reached")
        ? error.message
        : "Stopped. Check your assigned agents, company subscription, sign-in and quota. No alternate account was used.";
    await db.update(turns).set({ status: "failed", result: safe, updatedAt: new Date() }).where(where);
  }
}
