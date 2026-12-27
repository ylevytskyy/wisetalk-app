CREATE TABLE "messaging"."accepted_commits" (
	"conversation_id" text NOT NULL,
	"sender_device_id" text NOT NULL,
	"envelope_id" text NOT NULL,
	"request_digest" "bytea" NOT NULL,
	"result_epoch" bigint NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "accepted_commits_pk" PRIMARY KEY("conversation_id","sender_device_id","envelope_id")
);
--> statement-breakpoint
ALTER TABLE "messaging"."accepted_commits" ADD CONSTRAINT "accepted_commits_conversation_id_conversations_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "messaging"."conversations"("conversation_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accepted_commits_expires_at_idx" ON "messaging"."accepted_commits" USING btree ("expires_at");
