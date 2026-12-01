-- paperclip:migration-compat online_compatible: constant-default column preserves prior-release inserts in slot 1; build the replacement unique index concurrently before dropping the old identity index concurrently. NOT VALID check avoids an existing-row scan. Every statement is idempotent for top-level execution.
ALTER TABLE "issues" ADD COLUMN IF NOT EXISTS "conversation_slot" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'issues_conversation_slot_check' AND conrelid = 'issues'::regclass) THEN
    ALTER TABLE "issues" ADD CONSTRAINT "issues_conversation_slot_check" CHECK ("issues"."conversation_slot" >= 1) NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "issues_conversation_slot_identity_idx" ON "issues" USING btree ("company_id","conversation_agent_id","conversation_user_id","conversation_slot");
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "issues_conversation_identity_idx";
