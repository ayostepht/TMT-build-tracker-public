import { eq, sql } from 'drizzle-orm';
import { MAX_PIECES } from '#lib/domain/actions.ts';
import { copiesTotal, kitRunsBySlug } from '#lib/domain/copies-total.ts';
import type { DbOrTx } from '../db';
import { templatePlateLayouts, templatePlates, templatePrintGeometry } from '../db/schema';

interface PlateRunsRow {
	runs: number;
	perPartRuns?: boolean | null;
	parts: string[];
}

/**
 * Per part: the kit's own largest number of prints of a plate that holds only that part (all layouts),
 * from plate rows already loaded (the build view has them). Feeds `copiesTotal` for the build view, the
 * print template and the arranger plan.
 */
export function kitRunsFromRows(
	plates: PlateRunsRow[],
	layouts: { plates: { runs: number; perPartRuns?: boolean | null; parts: string[] }[] }[]
): Map<string, number> {
	return kitRunsBySlug([
		...plates.map((p) => ({ runs: p.runs, perPartRuns: p.perPartRuns, parts: p.parts })),
		...layouts.flatMap((l) =>
			l.plates.map((p) => ({ runs: p.runs, perPartRuns: !!p.perPartRuns, parts: p.parts }))
		)
	]);
}

/** `kitRunsFromRows` for a template, reading only the columns it needs. */
export async function kitRunsOf(db: DbOrTx, templateId: string): Promise<Map<string, number>> {
	const [plates, layouts] = await Promise.all([
		db
			.select({
				runs: templatePlates.runs,
				perPartRuns: templatePlates.perPartRuns,
				parts: templatePlates.parts
			})
			.from(templatePlates)
			.where(eq(templatePlates.templateId, templateId)),
		db
			.select({ plates: templatePlateLayouts.plates })
			.from(templatePlateLayouts)
			.where(eq(templatePlateLayouts.templateId, templateId))
	]);
	return kitRunsFromRows(plates, layouts);
}

/**
 * Per template part: the piece count and the first piece's copies of its print footprint, and the
 * footprint's own `runs`. Only these are read from the jsonb, not the whole document; a footprint of an
 * unexpected shape yields null, never a cast error.
 */
export function geometryCopiesRows(db: DbOrTx, templateId: string) {
	return db
		.select({
			slug: templatePrintGeometry.slug,
			note: templatePrintGeometry.sourceNote,
			pieces: sql<
				number | null
			>`CASE WHEN jsonb_typeof(${templatePrintGeometry.footprint} -> 'pieces') = 'array' THEN jsonb_array_length(${templatePrintGeometry.footprint} -> 'pieces') END`,
			// The numbers come back as text (cut short) and are parsed below: a numeric cast in SQL
			// could raise "out of range" on a stored 1e400 and fail the view of every build.
			copies: sql<
				string | null
			>`CASE WHEN jsonb_typeof(${templatePrintGeometry.footprint} #> '{pieces,0,copies}') = 'number' THEN left(${templatePrintGeometry.footprint} #>> '{pieces,0,copies}', 40) END`,
			runs: sql<
				string | null
			>`CASE WHEN jsonb_typeof(${templatePrintGeometry.footprint} -> 'runs') = 'number' THEN left(${templatePrintGeometry.footprint} ->> 'runs', 40) END`
		})
		.from(templatePrintGeometry)
		.where(eq(templatePrintGeometry.templateId, templateId));
}

/**
 * Per part slug: how many copies of its single piece the whole kit has (the tires: 16), as the build
 * view counts them (`copiesTotal`); a part with several pieces, and a total below 2 or over
 * `MAX_PIECES`, is left out.
 */
export function kitTotalsFromRows(
	rows: Awaited<ReturnType<typeof geometryCopiesRows>>,
	kitRuns: Map<string, number>
): Map<string, number> {
	const out = new Map<string, number>();
	for (const r of rows) {
		if (r.pieces !== 1) continue;
		const n = copiesTotal({
			copies: Number(r.copies ?? 1),
			seed: r.note === 'seed',
			runs: r.runs == null ? null : Number(r.runs),
			kitRuns: kitRuns.get(r.slug)
		});
		if (n >= 2 && n <= MAX_PIECES) out.set(r.slug, n);
	}
	return out;
}
