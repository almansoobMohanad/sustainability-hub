CREATE TABLE "emission_summaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"year" smallint NOT NULL,
	"language" text NOT NULL,
	"paragraphs" jsonb NOT NULL,
	"missing" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"facts" jsonb NOT NULL,
	"fingerprint" text NOT NULL,
	"changed_facts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"proposal" jsonb,
	"approved_at" timestamp with time zone,
	"approved_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "emission_summaries_year_check" CHECK ("emission_summaries"."year" between 1990 and 2100),
	CONSTRAINT "emission_summaries_language_check" CHECK ("emission_summaries"."language" in ('en', 'ms'))
);
--> statement-breakpoint
CREATE TABLE "emission_summary_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"summary_id" uuid NOT NULL,
	"actor_id" uuid,
	"action" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "emission_summaries" ADD CONSTRAINT "emission_summaries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emission_summaries" ADD CONSTRAINT "emission_summaries_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emission_summaries" ADD CONSTRAINT "emission_summaries_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emission_summary_events" ADD CONSTRAINT "emission_summary_events_summary_id_emission_summaries_id_fk" FOREIGN KEY ("summary_id") REFERENCES "public"."emission_summaries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emission_summary_events" ADD CONSTRAINT "emission_summary_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "emission_summaries_company_year_unique" ON "emission_summaries" USING btree ("organization_id","year");--> statement-breakpoint
CREATE INDEX "emission_summary_events_idx" ON "emission_summary_events" USING btree ("summary_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);