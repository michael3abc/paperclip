import { issueComments } from "@paperclipai/db";
import { sql } from "drizzle-orm";

/** Superseded comments remain in the readable thread but cannot carry input. */
export function commentNotSuperseded() {
  return sql`${issueComments.metadata}->>'replacedByCommentId' is null`;
}
