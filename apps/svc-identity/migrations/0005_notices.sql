CREATE TABLE "identity"."notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notices_outcome_ck" CHECK ("identity"."notices"."outcome" in ('REGISTRATION_COMPLETED', 'REGISTRATION_REFUSED_PIN_REQUIRED', 'REGISTRATION_REFUSED_INVALID_PIN', 'REGISTRATION_REFUSED_LOCKED', 'PIN_CHECKED'))
);
--> statement-breakpoint
ALTER TABLE "identity"."devices" DROP CONSTRAINT "devices_account_slot_uq";--> statement-breakpoint
ALTER TABLE "identity"."notices" ADD CONSTRAINT "notices_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "identity"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."notices" ADD CONSTRAINT "notices_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "identity"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notices_device_idx" ON "identity"."notices" USING btree ("device_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "devices_account_slot_uq" ON "identity"."devices" USING btree ("account_id","slot") WHERE revoked_at is null;