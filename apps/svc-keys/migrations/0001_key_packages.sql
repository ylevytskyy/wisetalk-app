CREATE TABLE "keys"."key_packages" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"kind" text NOT NULL,
	"digest" text NOT NULL,
	"package" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone,
	CONSTRAINT "key_packages_device_digest_uq" UNIQUE("device_id","digest"),
	CONSTRAINT "key_packages_kind_ck" CHECK ("keys"."key_packages"."kind" in ('one_time', 'last_resort'))
);
--> statement-breakpoint
CREATE INDEX "key_packages_claim_idx" ON "keys"."key_packages" USING btree ("device_id","id") WHERE kind = 'one_time' and claimed_at is null;