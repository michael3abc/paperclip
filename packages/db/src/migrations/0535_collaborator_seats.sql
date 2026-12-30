CREATE TABLE "collaborator_seats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"email" text NOT NULL,
	"user_id" text,
	"token_hash" text,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"agent_ids" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "collaborator_turns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"seat_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"main_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"worker_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"review" integer DEFAULT 0 NOT NULL,
	"retry_of" uuid,
	"prompt" text NOT NULL,
	"status" text NOT NULL,
	"result" text,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "collaborator_seat_company_id" ON "collaborator_seats" USING btree ("company_id","id");--> statement-breakpoint
ALTER TABLE "collaborator_seats" ADD CONSTRAINT "collaborator_seats_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collaborator_seats" ADD CONSTRAINT "collaborator_seats_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collaborator_turns" ADD CONSTRAINT "collaborator_turns_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collaborator_turns" ADD CONSTRAINT "collaborator_turns_company_id_seat_id_collaborator_seats_company_id_id_fk" FOREIGN KEY ("company_id","seat_id") REFERENCES "public"."collaborator_seats"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "collaborator_seat_token" ON "collaborator_seats" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "collaborator_seat_user" ON "collaborator_seats" USING btree ("company_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "collaborator_turn_once" ON "collaborator_turns" USING btree ("company_id","seat_id","request_id");--> statement-breakpoint
CREATE INDEX "collaborator_history" ON "collaborator_turns" USING btree ("company_id","seat_id","main_id","created_at");