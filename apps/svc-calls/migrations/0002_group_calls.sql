ALTER TABLE "calls"."calls" ADD COLUMN "kind" text DEFAULT 'dm' NOT NULL;
--> statement-breakpoint
ALTER TABLE "calls"."calls" ADD CONSTRAINT "calls_kind_ck" CHECK (kind IN ('dm', 'group'));
--> statement-breakpoint
ALTER TABLE "calls"."calls" ALTER COLUMN "callee_account_id" DROP NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "calls_one_active_group_call_idx" ON "calls"."calls" USING btree ("conversation_id") WHERE (kind = 'group' AND state = 'ACTIVE');
--> statement-breakpoint
CREATE TABLE "calls"."call_participants" (
	"call_id" text NOT NULL REFERENCES "calls"."calls"("call_id") ON DELETE CASCADE,
	"account_id" text NOT NULL,
	"device_id" text NOT NULL,
	"joined_at" timestamp with time zone NOT NULL,
	"last_heartbeat_at" timestamp with time zone NOT NULL,
	"left_at" timestamp with time zone,
	"leave_reason" text,
	PRIMARY KEY ("call_id", "device_id")
);
--> statement-breakpoint
CREATE INDEX "call_participants_active_idx" ON "calls"."call_participants" USING btree ("call_id") WHERE (left_at IS NULL);
--> statement-breakpoint
CREATE INDEX "call_participants_heartbeat_idx" ON "calls"."call_participants" USING btree ("last_heartbeat_at") WHERE (left_at IS NULL);
