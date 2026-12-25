CREATE TABLE "media"."media_blobs" (
	"blob_id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" text NOT NULL,
	"owner_account_id" text NOT NULL,
	"owner_device_id" text NOT NULL,
	"s3_key" text NOT NULL,
	"media_class" text NOT NULL,
	"upload_mode" text NOT NULL,
	"upload_state" text NOT NULL,
	"declared_size_bytes" bigint NOT NULL,
	"actual_size_bytes" bigint,
	"s3_upload_id" text,
	"part_size_bytes" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "media_blobs_class_ck" CHECK ("media"."media_blobs"."media_class" in ('small', 'large')),
	CONSTRAINT "media_blobs_mode_ck" CHECK ("media"."media_blobs"."upload_mode" in ('single', 'multipart')),
	CONSTRAINT "media_blobs_state_ck" CHECK ("media"."media_blobs"."upload_state" in ('uploading', 'ready', 'aborted', 'failed'))
);
--> statement-breakpoint
CREATE INDEX "media_blobs_expires_at_idx" ON "media"."media_blobs" USING btree ("expires_at");
--> statement-breakpoint
CREATE INDEX "media_blobs_conversation_idx" ON "media"."media_blobs" USING btree ("conversation_id");
