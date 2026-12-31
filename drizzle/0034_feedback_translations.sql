ALTER TABLE "consent_versions" ADD COLUMN "translations" jsonb;--> statement-breakpoint
ALTER TABLE "question_options" ADD COLUMN "translations" jsonb;--> statement-breakpoint
ALTER TABLE "version_questions" ADD COLUMN "translations" jsonb;