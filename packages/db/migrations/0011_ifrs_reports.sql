CREATE TABLE "ifrs_report_edits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_id" uuid NOT NULL,
	"actor_id" uuid,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone DEFAULT now() NOT NULL,
	"changed" text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ifrs_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"year" smallint NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"type" text NOT NULL,
	"nsrf_group" text NOT NULL,
	"first_report" boolean NOT NULL,
	"reliefs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"list_version" text NOT NULL,
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "ifrs_reports_year_check" CHECK ("ifrs_reports"."year" between 1990 and 2100),
	CONSTRAINT "ifrs_reports_type_check" CHECK ("ifrs_reports"."type" in ('starter', 's2')),
	CONSTRAINT "ifrs_reports_nsrf_group_check" CHECK ("ifrs_reports"."nsrf_group" in ('group_1', 'group_2', 'group_3', 'voluntary')),
	CONSTRAINT "ifrs_reports_period_check" CHECK ("ifrs_reports"."period_start" < "ifrs_reports"."period_end")
);
--> statement-breakpoint
CREATE TABLE "ifrs_sections" (
	"report_id" uuid NOT NULL,
	"section_id" text NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"text_version" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"assignee_id" uuid,
	"approved_at" timestamp with time zone,
	"approved_by" uuid,
	"needs_check" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "ifrs_sections_report_id_section_id_pk" PRIMARY KEY("report_id","section_id")
);
--> statement-breakpoint
ALTER TABLE "company_settings" ADD COLUMN "financial_year_end_month" smallint;--> statement-breakpoint
ALTER TABLE "ifrs_report_edits" ADD CONSTRAINT "ifrs_report_edits_report_id_ifrs_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."ifrs_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ifrs_report_edits" ADD CONSTRAINT "ifrs_report_edits_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ifrs_reports" ADD CONSTRAINT "ifrs_reports_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ifrs_reports" ADD CONSTRAINT "ifrs_reports_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ifrs_reports" ADD CONSTRAINT "ifrs_reports_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ifrs_sections" ADD CONSTRAINT "ifrs_sections_report_id_ifrs_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."ifrs_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ifrs_sections" ADD CONSTRAINT "ifrs_sections_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ifrs_sections" ADD CONSTRAINT "ifrs_sections_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ifrs_sections" ADD CONSTRAINT "ifrs_sections_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ifrs_report_edits_report_idx" ON "ifrs_report_edits" USING btree ("report_id","ended_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "ifrs_reports_company_year_unique" ON "ifrs_reports" USING btree ("organization_id","year");--> statement-breakpoint
ALTER TABLE "company_settings" ADD CONSTRAINT "company_settings_financial_year_end_month_check" CHECK ("company_settings"."financial_year_end_month" between 1 and 12);