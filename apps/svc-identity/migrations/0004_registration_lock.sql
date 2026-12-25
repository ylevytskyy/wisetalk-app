CREATE TABLE "identity"."registration_locks" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"pin_hash" text NOT NULL,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"lock_level" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "registration_locks_attempts_ck" CHECK ("identity"."registration_locks"."failed_attempts" between 0 and 4),
	CONSTRAINT "registration_locks_level_ck" CHECK ("identity"."registration_locks"."lock_level" >= 0)
);
--> statement-breakpoint
ALTER TABLE "identity"."registration_locks" ADD CONSTRAINT "registration_locks_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "identity"."accounts"("id") ON DELETE no action ON UPDATE no action;