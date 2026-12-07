ALTER TABLE "enrollments" DROP CONSTRAINT "enrollments_form_token_hash_unique";--> statement-breakpoint
ALTER TABLE "enrollments" DROP COLUMN "source";--> statement-breakpoint
ALTER TABLE "enrollments" DROP COLUMN "lead_name";--> statement-breakpoint
ALTER TABLE "enrollments" DROP COLUMN "lead_email";--> statement-breakpoint
ALTER TABLE "enrollments" DROP COLUMN "lead_phone";--> statement-breakpoint
ALTER TABLE "enrollments" DROP COLUMN "form_token_hash";--> statement-breakpoint
ALTER TABLE "enrollments" DROP COLUMN "form_token_version";--> statement-breakpoint
ALTER TABLE "enrollments" DROP COLUMN "form_token_expires_at";