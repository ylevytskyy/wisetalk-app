ALTER TABLE "groups"."commit_idempotency" ADD COLUMN "request_digest" "bytea" DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "groups"."commit_idempotency" DROP CONSTRAINT "commit_idempotency_pkey";--> statement-breakpoint
ALTER TABLE "groups"."commit_idempotency" ADD CONSTRAINT "commit_idempotency_pk" PRIMARY KEY("envelope_id","request_digest");
