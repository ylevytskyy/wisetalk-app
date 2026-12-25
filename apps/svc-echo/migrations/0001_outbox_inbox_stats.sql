CREATE TABLE "echo"."echo_stats" (
	"id" bigint PRIMARY KEY DEFAULT 1 NOT NULL,
	"created_count" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "echo"."inbox" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "echo"."outbox" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"message_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"topic" text NOT NULL,
	"key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "outbox_message_id_unique" UNIQUE("message_id")
);
--> statement-breakpoint
CREATE INDEX "outbox_pending_idx" ON "echo"."outbox" USING btree ("id") WHERE published_at is null;