CREATE TABLE "build_plate_plans" (
	"build_id" text NOT NULL,
	"plate_sig" text NOT NULL,
	"plate_number" integer NOT NULL,
	"printer_id" text NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone,
	CONSTRAINT "build_plate_plans_build_id_plate_sig_plate_number_pk" PRIMARY KEY("build_id","plate_sig","plate_number")
);
--> statement-breakpoint
CREATE TABLE "build_plate_printer_figures" (
	"build_id" text NOT NULL,
	"printer_id" text NOT NULL,
	"plate_sig" text NOT NULL,
	"plate_number" integer NOT NULL,
	"est_seconds" integer,
	"grams" double precision,
	"filament_grams" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source" text NOT NULL,
	"file_name" text,
	"updated_at" timestamp with time zone,
	CONSTRAINT "build_plate_printer_figures_pk" PRIMARY KEY("build_id","printer_id","plate_sig","plate_number")
);
--> statement-breakpoint
ALTER TABLE "build_filaments" ADD COLUMN "not_on_hand" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "build_filaments" ADD COLUMN "back_on" text;--> statement-breakpoint
ALTER TABLE "build_plate_plans" ADD CONSTRAINT "build_plate_plans_build_id_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."builds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "build_plate_plans" ADD CONSTRAINT "build_plate_plans_printer_id_printers_id_fk" FOREIGN KEY ("printer_id") REFERENCES "public"."printers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "build_plate_plans" ADD CONSTRAINT "build_plate_plans_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "build_plate_printer_figures" ADD CONSTRAINT "build_plate_printer_figures_build_id_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."builds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "build_plate_printer_figures" ADD CONSTRAINT "build_plate_printer_figures_printer_id_printers_id_fk" FOREIGN KEY ("printer_id") REFERENCES "public"."printers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "build_plate_plans_printer_idx" ON "build_plate_plans" USING btree ("printer_id");--> statement-breakpoint
CREATE INDEX "build_plate_printer_figures_printer_idx" ON "build_plate_printer_figures" USING btree ("printer_id");