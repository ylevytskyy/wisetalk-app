-- Schema "echo" and role svc_echo come from provisionServiceSchema (admin step); the service role has no CREATE on the database.
CREATE TABLE "echo"."echo" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
