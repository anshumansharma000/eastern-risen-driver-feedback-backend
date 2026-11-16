ALTER TABLE "feedback_submissions" ALTER COLUMN "respondent_name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "feedback_submissions" ALTER COLUMN "respondent_email_ciphertext" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "feedback_submissions" ALTER COLUMN "respondent_booking_reference" DROP NOT NULL;