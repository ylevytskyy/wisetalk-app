CREATE TABLE "calls"."calls" (
	"call_id" text PRIMARY KEY NOT NULL,
	"conversation_id" text NOT NULL,
	"caller_account_id" text NOT NULL,
	"caller_device_id" text NOT NULL,
	"callee_account_id" text NOT NULL,
	"callee_device_ids" text[] NOT NULL,
	"accepted_device_id" text,
	"call_type" text NOT NULL,
	"mls_epoch" integer NOT NULL,
	"room_name" text NOT NULL,
	"state" text NOT NULL,
	"end_reason" text,
	"started_at" timestamp with time zone NOT NULL,
	"answered_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "calls_type_ck" CHECK ("calls"."calls"."call_type" in ('audio', 'video')),
	CONSTRAINT "calls_state_ck" CHECK ("calls"."calls"."state" in ('RINGING', 'ACTIVE', 'ENDED')),
	CONSTRAINT "calls_end_reason_ck" CHECK ("calls"."calls"."end_reason" is null or "calls"."calls"."end_reason" in ('completed', 'declined', 'cancelled', 'missed')),
	CONSTRAINT "calls_mls_epoch_ck" CHECK ("calls"."calls"."mls_epoch" >= 0)
);
--> statement-breakpoint
CREATE INDEX "calls_ringing_expires_idx" ON "calls"."calls" USING btree ("expires_at") WHERE state = 'RINGING';
--> statement-breakpoint
CREATE INDEX "calls_conversation_idx" ON "calls"."calls" USING btree ("conversation_id");
