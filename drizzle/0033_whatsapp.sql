CREATE TABLE "whatsapp_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"engagement" uuid NOT NULL,
	"actor" uuid NOT NULL,
	"recipient" text NOT NULL,
	"suffix" text NOT NULL,
	"invitation" text NOT NULL,
	"status" text NOT NULL,
	"sid" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_messages_sid_unique" UNIQUE("sid")
);
--> statement-breakpoint
CREATE TABLE "whatsapp_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	"mode" text NOT NULL,
	"actor" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "wa_invitation_idx" ON "whatsapp_messages" USING btree ("invitation");--> statement-breakpoint
CREATE INDEX "wa_history_idx" ON "whatsapp_messages" USING btree ("engagement","created_at");