CREATE TABLE "contacts"."directory" (
	"account_id" text PRIMARY KEY NOT NULL,
	"token_prefix" text NOT NULL,
	"token" "bytea" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "directory_token_len_ck" CHECK (octet_length("contacts"."directory"."token") = 64),
	CONSTRAINT "directory_prefix_len_ck" CHECK (char_length("contacts"."directory"."token_prefix") = 4)
);
--> statement-breakpoint
CREATE INDEX "directory_token_prefix_idx" ON "contacts"."directory" USING btree ("token_prefix");
