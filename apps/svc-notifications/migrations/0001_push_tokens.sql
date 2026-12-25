CREATE TABLE "notifications"."push_tokens" (
	"device_id" text NOT NULL,
	"account_id" text NOT NULL,
	"platform" text NOT NULL,
	"token_kind" text NOT NULL,
	"token" text NOT NULL,
	"bundle_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_tokens_device_id_token_kind_pk" PRIMARY KEY("device_id","token_kind"),
	CONSTRAINT "push_tokens_platform_ck" CHECK ("notifications"."push_tokens"."platform" in ('ios', 'android', 'web')),
	CONSTRAINT "push_tokens_kind_ck" CHECK ("notifications"."push_tokens"."token_kind" in ('apns_voip', 'apns_alert', 'fcm'))
);
--> statement-breakpoint
CREATE INDEX "push_tokens_account_idx" ON "notifications"."push_tokens" USING btree ("account_id");
--> statement-breakpoint
CREATE TABLE "notifications"."captured_pushes" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"token_kind" text NOT NULL,
	"payload_json" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "captured_pushes_kind_ck" CHECK ("notifications"."captured_pushes"."token_kind" in ('apns_voip', 'apns_alert', 'fcm'))
);
--> statement-breakpoint
CREATE INDEX "captured_pushes_device_idx" ON "notifications"."captured_pushes" USING btree ("device_id","id");
