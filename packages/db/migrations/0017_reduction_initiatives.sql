CREATE TABLE "reduction_initiative_assignees" (
	"initiative_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "reduction_initiative_assignees_initiative_id_user_id_pk" PRIMARY KEY("initiative_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "reduction_initiative_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"initiative_id" uuid,
	"action" text NOT NULL,
	"actor_id" uuid,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reduction_initiative_sources" (
	"initiative_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	CONSTRAINT "reduction_initiative_sources_initiative_id_source_id_pk" PRIMARY KEY("initiative_id","source_id")
);
--> statement-breakpoint
CREATE TABLE "reduction_initiatives" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"scope" smallint NOT NULL,
	"kg_per_year" numeric NOT NULL,
	"start_year" smallint NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"progress" smallint DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "reduction_initiatives_scope_check" CHECK ("reduction_initiatives"."scope" between 1 and 3),
	CONSTRAINT "reduction_initiatives_kg_check" CHECK ("reduction_initiatives"."kg_per_year" > 0),
	CONSTRAINT "reduction_initiatives_year_check" CHECK ("reduction_initiatives"."start_year" between 1990 and 2100),
	CONSTRAINT "reduction_initiatives_status_check" CHECK ("reduction_initiatives"."status" in ('planned', 'in_progress', 'done', 'cancelled')),
	CONSTRAINT "reduction_initiatives_progress_check" CHECK ("reduction_initiatives"."progress" between 0 and 100)
);
--> statement-breakpoint
ALTER TABLE "reduction_targets" ADD COLUMN "bau_growth_percent" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "reduction_initiative_assignees" ADD CONSTRAINT "reduction_initiative_assignees_initiative_id_reduction_initiatives_id_fk" FOREIGN KEY ("initiative_id") REFERENCES "public"."reduction_initiatives"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_initiative_assignees" ADD CONSTRAINT "reduction_initiative_assignees_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_initiative_events" ADD CONSTRAINT "reduction_initiative_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_initiative_events" ADD CONSTRAINT "reduction_initiative_events_initiative_id_reduction_initiatives_id_fk" FOREIGN KEY ("initiative_id") REFERENCES "public"."reduction_initiatives"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_initiative_events" ADD CONSTRAINT "reduction_initiative_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_initiative_sources" ADD CONSTRAINT "reduction_initiative_sources_initiative_id_reduction_initiatives_id_fk" FOREIGN KEY ("initiative_id") REFERENCES "public"."reduction_initiatives"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_initiative_sources" ADD CONSTRAINT "reduction_initiative_sources_source_id_emission_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."emission_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_initiatives" ADD CONSTRAINT "reduction_initiatives_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_initiatives" ADD CONSTRAINT "reduction_initiatives_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reduction_initiatives" ADD CONSTRAINT "reduction_initiatives_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reduction_initiative_assignees_user_idx" ON "reduction_initiative_assignees" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "reduction_initiative_events_company_idx" ON "reduction_initiative_events" USING btree ("organization_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "reduction_initiative_events_initiative_idx" ON "reduction_initiative_events" USING btree ("initiative_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "reduction_initiative_sources_source_idx" ON "reduction_initiative_sources" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "reduction_initiatives_company_idx" ON "reduction_initiatives" USING btree ("organization_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "reduction_targets" ADD CONSTRAINT "reduction_targets_growth_check" CHECK ("reduction_targets"."bau_growth_percent" between -50 and 100);