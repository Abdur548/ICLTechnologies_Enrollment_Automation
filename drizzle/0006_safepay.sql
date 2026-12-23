CREATE TABLE "autopays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"academy_id" uuid NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"plan_id" text NOT NULL,
	"subscription_id" text,
	"first_number" integer NOT NULL,
	"count" integer NOT NULL,
	"amount_minor" integer NOT NULL,
	"trial_days" integer NOT NULL,
	"status" text NOT NULL,
	"end_reason" text,
	"safepay_status" text,
	"last_failure" text,
	"next_charge_on" date,
	"opened_at" timestamp with time zone NOT NULL,
	"stop_requested_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "autopays_plan" UNIQUE("plan_id"),
	CONSTRAINT "autopays_subscription" UNIQUE("subscription_id")
);
--> statement-breakpoint
CREATE TABLE "safepay_accounts" (
	"academy_id" uuid PRIMARY KEY NOT NULL,
	"environment" text NOT NULL,
	"public_key" text NOT NULL,
	"secret_key" text NOT NULL,
	"webhook_secret" text,
	"connected_at" timestamp with time zone NOT NULL,
	CONSTRAINT "safepay_accounts_public_key" UNIQUE("public_key")
);
--> statement-breakpoint
CREATE TABLE "safepay_payments" (
	"ref" text PRIMARY KEY NOT NULL,
	"academy_id" uuid NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"autopay_id" uuid,
	"number" integer,
	"amount_minor" integer NOT NULL,
	"status" text NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "consents" ADD COLUMN "autopay_agreed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "consents" ADD COLUMN "autopay_text" text;--> statement-breakpoint
ALTER TABLE "enrollments" ADD COLUMN "safepay_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "autopays" ADD CONSTRAINT "autopays_academy_id_academies_id_fk" FOREIGN KEY ("academy_id") REFERENCES "public"."academies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autopays" ADD CONSTRAINT "autopays_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "safepay_accounts" ADD CONSTRAINT "safepay_accounts_academy_id_academies_id_fk" FOREIGN KEY ("academy_id") REFERENCES "public"."academies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "safepay_payments" ADD CONSTRAINT "safepay_payments_academy_id_academies_id_fk" FOREIGN KEY ("academy_id") REFERENCES "public"."academies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "safepay_payments" ADD CONSTRAINT "safepay_payments_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "safepay_payments" ADD CONSTRAINT "safepay_payments_autopay_id_autopays_id_fk" FOREIGN KEY ("autopay_id") REFERENCES "public"."autopays"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "autopays_enrollment_live" ON "autopays" USING btree ("enrollment_id") WHERE "status" <> 'ended';--> statement-breakpoint
CREATE UNIQUE INDEX "safepay_payments_open" ON "safepay_payments" USING btree ("enrollment_id","number") WHERE "status" = 'open';