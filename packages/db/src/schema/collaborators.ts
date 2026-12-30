import {
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
  integer,
  foreignKey,
} from "drizzle-orm/pg-core";
import { companies } from "./companies.js";
import { authUsers } from "./auth.js";

// An invitation becomes a restricted seat, never a general board membership.
// In particular an older server must not interpret an unknown role as Operator.
export const collaboratorSeats = pgTable(
  "collaborator_seats",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    userId: text("user_id").references(() => authUsers.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    agentIds: jsonb("agent_ids").$type<string[]>().notNull(),
    revision: integer("revision").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("collaborator_seat_company_id").on(t.companyId, t.id),
    uniqueIndex("collaborator_seat_token").on(t.tokenHash),
    index("collaborator_seat_user").on(t.companyId, t.userId),
  ],
);

export const collaboratorTurns = pgTable(
  "collaborator_turns",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    seatId: uuid("seat_id").notNull(),
    userId: text("user_id").notNull(),
    mainId: uuid("main_id").notNull(),
    requestId: uuid("request_id").notNull(),
    revision: integer("revision").notNull(),
    workerIds: jsonb("worker_ids").$type<string[]>().notNull().default([]),
    review: integer("review").notNull().default(0),
    retryOf: uuid("retry_of"),
    prompt: text("prompt").notNull(),
    status: text("status").notNull(),
    result: text("result"),
    steps: jsonb("steps")
      .$type<{ agentId: string; provider: string; kind: string; result: string }[]>()
      .notNull()
      .default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.companyId, t.seatId],
      foreignColumns: [collaboratorSeats.companyId, collaboratorSeats.id],
    }).onDelete("cascade"),
    uniqueIndex("collaborator_turn_once").on(t.companyId, t.seatId, t.requestId),
    index("collaborator_history").on(t.companyId, t.seatId, t.mainId, t.createdAt),
  ],
);
