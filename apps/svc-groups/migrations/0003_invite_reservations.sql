CREATE TABLE "groups"."invite_reservations" (
	"invite_id" uuid NOT NULL,
	"request_digest" "bytea" NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "invite_reservations_pk" PRIMARY KEY("invite_id","request_digest")
);
--> statement-breakpoint
ALTER TABLE "groups"."invite_reservations" ADD CONSTRAINT "invite_reservations_invite_id_invites_id_fk" FOREIGN KEY ("invite_id") REFERENCES "groups"."invites"("id") ON DELETE cascade ON UPDATE no action;
