CREATE TABLE "media"."transfer_blobs" (
	"transfer_id" uuid PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"owner_device_id" text NOT NULL,
	"target_device_id" text NOT NULL,
	"s3_key" text NOT NULL,
	"ciphertext_size_bytes" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "transfer_blobs_expires_at_idx" ON "media"."transfer_blobs" USING btree ("expires_at");
