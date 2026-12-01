CREATE TABLE "company_factor_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"source_id" uuid,
	"action" text NOT NULL,
	"actor_id" uuid,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "company_factors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"unit" text NOT NULL,
	"year" smallint NOT NULL,
	"kg_co2e_per_unit" numeric NOT NULL,
	"reference" text NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "company_factors_value_check" CHECK ("company_factors"."kg_co2e_per_unit" >= 0),
	CONSTRAINT "company_factors_year_check" CHECK ("company_factors"."year" between 1990 and 2100)
);
--> statement-breakpoint
ALTER TABLE "emission_sources" ALTER COLUMN "library_code" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "company_settings" ADD COLUMN "electricity_region" text;--> statement-breakpoint
ALTER TABLE "emission_sources" ADD COLUMN "organization_id" uuid;--> statement-breakpoint
ALTER TABLE "emission_entries" ADD COLUMN "factor_origin" text DEFAULT 'uk-ghg' NOT NULL;--> statement-breakpoint
ALTER TABLE "emission_entries" ADD COLUMN "factor_reference" text;--> statement-breakpoint
ALTER TABLE "company_factor_events" ADD CONSTRAINT "company_factor_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_factor_events" ADD CONSTRAINT "company_factor_events_source_id_emission_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."emission_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_factor_events" ADD CONSTRAINT "company_factor_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_factors" ADD CONSTRAINT "company_factors_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_factors" ADD CONSTRAINT "company_factors_source_id_emission_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."emission_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_factors" ADD CONSTRAINT "company_factors_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "company_factor_events_source_idx" ON "company_factor_events" USING btree ("organization_id","source_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "company_factors_source_unit_year_unique" ON "company_factors" USING btree ("organization_id","source_id","unit","year");--> statement-breakpoint
ALTER TABLE "emission_sources" ADD CONSTRAINT "emission_sources_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "emission_sources_builtin_order_idx" ON "emission_sources" USING btree ("scope","sort_order","id") WHERE "emission_sources"."library_code" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "emission_sources_own_label_unique" ON "emission_sources" USING btree ("organization_id",lower("category"),lower("name")) WHERE "emission_sources"."organization_id" is not null;--> statement-breakpoint
CREATE INDEX "emission_entries_source_idx" ON "emission_entries" USING btree ("source_id","organization_id");--> statement-breakpoint
ALTER TABLE "company_settings" ADD CONSTRAINT "company_settings_electricity_region_check" CHECK ("company_settings"."electricity_region" in ('peninsular', 'sabah', 'sarawak', 'uk', 'other'));--> statement-breakpoint
ALTER TABLE "emission_sources" ADD CONSTRAINT "emission_sources_owner_check" CHECK (num_nonnulls("emission_sources"."library_code", "emission_sources"."organization_id") = 1);--> statement-breakpoint
ALTER TABLE "emission_entries" ADD CONSTRAINT "emission_entries_factor_origin_check" CHECK ("emission_entries"."factor_origin" in ('uk-ghg', 'my-grid', 'company'));