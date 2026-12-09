CREATE TABLE "business_metric_values" (
	"metric_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"year" smallint NOT NULL,
	"value" numeric NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "business_metric_values_metric_id_year_pk" PRIMARY KEY("metric_id","year"),
	CONSTRAINT "business_metric_values_value_check" CHECK ("business_metric_values"."value" > 0),
	CONSTRAINT "business_metric_values_year_check" CHECK ("business_metric_values"."year" between 1990 and 2100)
);
--> statement-breakpoint
CREATE TABLE "business_metrics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"unit" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
CREATE TABLE "reduction_target_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"target_id" uuid,
	"action" text NOT NULL,
	"actor_id" uuid,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reduction_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"scopes" smallint[] NOT NULL,
	"kind" text NOT NULL,
	"metric_id" uuid,
	"base_year" smallint NOT NULL,
	"target_year" smallint NOT NULL,
	"reduction_percent" numeric(5, 2) NOT NULL,
	"preset" text DEFAULT 'custom' NOT NULL,
	"milestones" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"notes" text,
	"base_kg" numeric NOT NULL,
	"base_metric_value" numeric,
	"base_set_at" timestamp with time zone DEFAULT now() NOT NULL,
	"base_set_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"archived_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "reduction_targets_kind_check" CHECK ("reduction_targets"."kind" in ('absolute', 'intensity')),
	CONSTRAINT "reduction_targets_metric_check" CHECK (("reduction_targets"."kind" = 'absolute' and "reduction_targets"."metric_id" is null and "reduction_targets"."base_metric_value" is null) or ("reduction_targets"."kind" = 'intensity' and "reduction_targets"."metric_id" is not null and "reduction_targets"."base_metric_value" > 0)),
	CONSTRAINT "reduction_targets_preset_check" CHECK ("reduction_targets"."preset" in ('sbti_15', 'sme_climate_hub', 'net_zero', 'custom')),
	CONSTRAINT "reduction_targets_years_check" CHECK ("reduction_targets"."base_year" >= 1990 and "reduction_targets"."target_year" > "reduction_targets"."base_year" and "reduction_targets"."target_year" <= 2100),
	CONSTRAINT "reduction_targets_percent_check" CHECK ("reduction_targets"."reduction_percent" > 0 and "reduction_targets"."reduction_percent" <= 100),
	CONSTRAINT "reduction_targets_scopes_check" CHECK (cardinality("reduction_targets"."scopes") between 1 and 3 and "reduction_targets"."scopes" <@ array[1, 2, 3]::smallint[]),
	CONSTRAINT "reduction_targets_base_check" CHECK ("reduction_targets"."base_kg" > 0)
);
--> statement-breakpoint
ALTER TABLE "business_metric_values" ADD CONSTRAINT "business_metric_values_metric_id_business_metrics_id_fk" FOREIGN KEY ("metric_id") REFERENCES "public"."business_metrics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_metric_values" ADD CONSTRAINT "business_metric_values_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_metric_values" ADD CONSTRAINT "business_metric_values_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_metrics" ADD CONSTRAINT "business_metrics_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_metrics" ADD CONSTRAINT "business_metrics_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_metrics" ADD CONSTRAINT "business_metrics_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_target_events" ADD CONSTRAINT "reduction_target_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_target_events" ADD CONSTRAINT "reduction_target_events_target_id_reduction_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."reduction_targets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_target_events" ADD CONSTRAINT "reduction_target_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_targets" ADD CONSTRAINT "reduction_targets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_targets" ADD CONSTRAINT "reduction_targets_metric_id_business_metrics_id_fk" FOREIGN KEY ("metric_id") REFERENCES "public"."business_metrics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_targets" ADD CONSTRAINT "reduction_targets_base_set_by_users_id_fk" FOREIGN KEY ("base_set_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_targets" ADD CONSTRAINT "reduction_targets_archived_by_users_id_fk" FOREIGN KEY ("archived_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_targets" ADD CONSTRAINT "reduction_targets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_targets" ADD CONSTRAINT "reduction_targets_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "business_metric_values_company_idx" ON "business_metric_values" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "business_metrics_company_name_unique" ON "business_metrics" USING btree ("organization_id",lower("name"));--> statement-breakpoint
CREATE INDEX "reduction_target_events_company_idx" ON "reduction_target_events" USING btree ("organization_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "reduction_target_events_target_idx" ON "reduction_target_events" USING btree ("target_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "reduction_targets_company_idx" ON "reduction_targets" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "reduction_targets_metric_idx" ON "reduction_targets" USING btree ("metric_id");