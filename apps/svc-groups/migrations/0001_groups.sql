CREATE TABLE "groups"."commit_idempotency" (
	"envelope_id" text PRIMARY KEY NOT NULL,
	"conversation_id" text NOT NULL,
	"result_epoch" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "groups"."groups" (
	"conversation_id" text PRIMARY KEY NOT NULL,
	"encrypted_metadata" "bytea" NOT NULL,
	"meta_version" integer DEFAULT 1 NOT NULL,
	"current_epoch" bigint DEFAULT 0 NOT NULL,
	"group_info" "bytea" NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "groups"."invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"created_by_account_id" text NOT NULL,
	"expires_at" timestamp with time zone,
	"max_uses" integer,
	"use_count" integer DEFAULT 0 NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invites_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "groups"."members" (
	"conversation_id" text NOT NULL,
	"account_id" text NOT NULL,
	"role" text NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "members_pk" PRIMARY KEY("conversation_id","account_id"),
	CONSTRAINT "members_role_ck" CHECK ("groups"."members"."role" in ('ADMIN', 'MEMBER'))
);
--> statement-breakpoint
ALTER TABLE "groups"."commit_idempotency" ADD CONSTRAINT "commit_idempotency_conversation_id_groups_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "groups"."groups"("conversation_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups"."invites" ADD CONSTRAINT "invites_conversation_id_groups_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "groups"."groups"("conversation_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups"."members" ADD CONSTRAINT "members_conversation_id_groups_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "groups"."groups"("conversation_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invites_conv_active_idx" ON "groups"."invites" USING btree ("conversation_id") WHERE revoked_at is null;--> statement-breakpoint
CREATE INDEX "members_account_active_idx" ON "groups"."members" USING btree ("account_id") WHERE removed_at is null;--> statement-breakpoint
CREATE INDEX "members_conv_active_idx" ON "groups"."members" USING btree ("conversation_id","joined_at") WHERE removed_at is null;