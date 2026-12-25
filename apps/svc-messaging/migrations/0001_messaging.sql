CREATE TABLE "messaging"."conversation_members" (
	"conversation_id" text NOT NULL,
	"device_id" text NOT NULL,
	"account_id" text NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_members_pk" PRIMARY KEY("conversation_id","device_id")
);
--> statement-breakpoint
CREATE TABLE "messaging"."conversations" (
	"conversation_id" text PRIMARY KEY NOT NULL,
	"epoch" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "messaging"."envelope_dedup" (
	"device_id" text NOT NULL,
	"envelope_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "envelope_dedup_pk" PRIMARY KEY("device_id","envelope_id")
);
--> statement-breakpoint
CREATE TABLE "messaging"."mailbox" (
	"seq" bigserial PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"envelope_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"sender_device_id" text NOT NULL,
	"kind" text NOT NULL,
	"payload" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mailbox_device_envelope_uq" UNIQUE("device_id","envelope_id"),
	CONSTRAINT "mailbox_kind_ck" CHECK ("messaging"."mailbox"."kind" in ('application', 'commit', 'welcome'))
);
--> statement-breakpoint
ALTER TABLE "messaging"."conversation_members" ADD CONSTRAINT "conversation_members_conversation_id_conversations_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "messaging"."conversations"("conversation_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_members_account_idx" ON "messaging"."conversation_members" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "conversation_members_device_idx" ON "messaging"."conversation_members" USING btree ("device_id");--> statement-breakpoint
CREATE INDEX "envelope_dedup_expires_at_idx" ON "messaging"."envelope_dedup" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "mailbox_device_seq_idx" ON "messaging"."mailbox" USING btree ("device_id","seq");--> statement-breakpoint
CREATE INDEX "mailbox_expires_at_idx" ON "messaging"."mailbox" USING btree ("expires_at");