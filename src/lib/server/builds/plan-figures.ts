/**
 * Print planner, Phase 2: per-printer figures (docs/dev/plans/print-planner.md 3, 4.1-4.3). Rows of
 * `build_plate_printer_figures` are keyed by printer and plate signature (`plateSig`), read by signature
 * with the plate number as tie-break, and only for printers of the build's own workspace.
 * `setPlateTime` (typed, `plan.time`) and `writePrinterFigures` (from an upload, `plan.figures`) are the
 * two writers; both run inside `mutateBuild` and never touch plates, so no started-build guard applies.
 */
import { and, eq } from 'drizzle-orm';
import { plateSig } from '#lib/domain/plate-sig.ts';
import type { BuildView, Plate, PlatePrinterFigure } from '#lib/domain/types.ts';
import { ApiError } from '../access';
import { first, type DbOrTx } from '../db';
import { buildPlatePrinterFigures, printers } from '../db/schema';
import { matchPlanRows } from './plan';

/** Longest slice we believe (the `fileSeconds` rule): 1 second to 30 days. */
export const MAX_FIGURE_SECONDS = 30 * 86400;
export const MAX_FIGURE_GRAMS = 100000;
export const MAX_FIGURE_PLATES = 500;

type FigRow = typeof buildPlatePrinterFigures.$inferSelect;

async function ownFigureRows(
	db: DbOrTx,
	buildId: string,
	organizationId: string
): Promise<FigRow[]> {
	const rows = await db
		.select({ f: buildPlatePrinterFigures })
		.from(buildPlatePrinterFigures)
		.innerJoin(printers, eq(printers.id, buildPlatePrinterFigures.printerId))
		.where(
			and(
				eq(buildPlatePrinterFigures.buildId, buildId),
				eq(printers.organizationId, organizationId)
			)
		);
	return rows.map((r) => r.f);
}

const toFigure = (r: FigRow): PlatePrinterFigure => ({
	estSeconds: r.estSeconds ?? null,
	grams: r.grams ?? null,
	filamentGrams: r.filamentGrams ?? {},
	source: r.source === 'user' ? 'user' : 'file',
	fileName: r.fileName ?? null
});

/** Fills `printerFigures` on the view's plates (called by `loadBuildView`). Own-workspace printers only. */
export async function attachFigures(
	db: DbOrTx,
	buildId: string,
	organizationId: string,
	plates: Plate[]
): Promise<void> {
	if (!plates.length) return;
	const rows = await ownFigureRows(db, buildId, organizationId);
	if (!rows.length) return;
	const byPrinter = new Map<string, FigRow[]>();
	for (const r of rows) byPrinter.set(r.printerId, [...(byPrinter.get(r.printerId) ?? []), r]);
	const byNumber = new Map(plates.map((p) => [p.number, p]));
	for (const [printerId, list] of byPrinter)
		for (const [n, row] of matchPlanRows(plates, list)) {
			const plate = byNumber.get(n)!;
			(plate.printerFigures ??= {})[printerId] = toFigure(row);
		}
}

/** The printer's name when it belongs to the build's workspace, else 404 (never leaks a foreign name). */
export async function ownPrinterName(
	tx: DbOrTx,
	view: BuildView,
	printerId: unknown
): Promise<string> {
	if (typeof printerId !== 'string' || !printerId) throw new ApiError(400, 'printerId is required');
	const p = await first(
		tx
			.select({ name: printers.name })
			.from(printers)
			.where(
				and(eq(printers.id, printerId), eq(printers.organizationId, view.build.organizationId))
			)
	);
	if (!p) throw new ApiError(404, 'Not found');
	return p.name;
}

/** Drops stored rows of this printer that match no current plate, then returns the rest keyed by plate number. */
async function currentRows(
	tx: DbOrTx,
	view: BuildView,
	printerId: string
): Promise<Map<number, FigRow>> {
	const rows = await tx
		.select()
		.from(buildPlatePrinterFigures)
		.where(
			and(
				eq(buildPlatePrinterFigures.buildId, view.build.id),
				eq(buildPlatePrinterFigures.printerId, printerId)
			)
		);
	const matched = matchPlanRows(view.plates, rows);
	const keep = new Set(matched.values());
	for (const r of rows) if (!keep.has(r)) await deleteRow(tx, r);
	return matched;
}

async function deleteRow(tx: DbOrTx, r: FigRow): Promise<void> {
	await tx
		.delete(buildPlatePrinterFigures)
		.where(
			and(
				eq(buildPlatePrinterFigures.buildId, r.buildId),
				eq(buildPlatePrinterFigures.printerId, r.printerId),
				eq(buildPlatePrinterFigures.plateSig, r.plateSig),
				eq(buildPlatePrinterFigures.plateNumber, r.plateNumber)
			)
		);
}

/** A figure to store for one plate of the build. */
export interface FigureInput {
	plate: number;
	estSeconds: number | null;
	grams: number | null;
	filamentGrams?: Record<string, number>;
	fileName?: string | null;
}

const okSeconds = (v: number | null): v is number =>
	v !== null && Number.isFinite(v) && v >= 1 && v <= MAX_FIGURE_SECONDS;
const okGrams = (v: number | null): v is number =>
	v !== null && Number.isFinite(v) && v >= 0 && v <= MAX_FIGURE_GRAMS;

async function writeRow(
	tx: DbOrTx,
	view: BuildView,
	plate: Plate,
	printerId: string,
	f: { estSeconds: number | null; grams: number | null; filamentGrams: Record<string, number> },
	source: string,
	fileName: string | null,
	now: Date
): Promise<void> {
	const prev = (await currentRows(tx, view, printerId)).get(plate.number);
	if (prev) await deleteRow(tx, prev);
	await tx.insert(buildPlatePrinterFigures).values({
		buildId: view.build.id,
		printerId,
		plateSig: plateSig(plate),
		plateNumber: plate.number,
		estSeconds: f.estSeconds,
		grams: f.grams,
		filamentGrams: f.filamentGrams,
		source,
		fileName,
		updatedAt: now
	});
}

/**
 * Stores figures for one printer (the upload mode 'printer' of `applyUpload` calls this), replacing the
 * printer's earlier figure of each plate named. Out-of-range seconds/grams are dropped to null; a figure
 * with neither is skipped. `source` is `upload:<build_uploads.id>`. Returns the `plan.figures` payload
 * `{ fileName, printer, printerId, plates (count), unmatched }`. Throws 404 for a foreign printer.
 */
export async function writePrinterFigures(
	tx: DbOrTx,
	view: BuildView,
	printerId: string,
	figures: FigureInput[],
	source: string,
	now: Date = new Date(),
	opts: { fileName?: string | null; unmatched?: number } = {}
): Promise<{
	fileName: string | null;
	printer: string;
	printerId: string;
	plates: number;
	unmatched: number;
}> {
	const printer = await ownPrinterName(tx, view, printerId);
	if (figures.length > MAX_FIGURE_PLATES) throw new ApiError(400, 'Too many plates');
	const byNumber = new Map(view.plates.map((p) => [p.number, p]));
	let written = 0;
	for (const f of figures) {
		const plate = byNumber.get(f.plate);
		if (!plate) continue;
		const estSeconds = okSeconds(f.estSeconds) ? Math.round(f.estSeconds) : null;
		const grams = okGrams(f.grams) ? f.grams : null;
		if (estSeconds === null && grams === null) continue;
		const fg: Record<string, number> = {};
		for (const [k, v] of Object.entries(f.filamentGrams ?? {})) if (okGrams(v) && v > 0) fg[k] = v;
		await writeRow(
			tx,
			view,
			plate,
			printerId,
			{ estSeconds, grams, filamentGrams: fg },
			source,
			f.fileName ?? opts.fileName ?? null,
			now
		);
		written++;
	}
	return {
		fileName: opts.fileName ?? null,
		printer,
		printerId,
		plates: written,
		unmatched: opts.unmatched ?? 0
	};
}

/**
 * `plan.time`: a typed time (and optionally grams) of one plate on one printer; `seconds: null` clears the
 * printer's figure for that plate. Returns the activity payload, or null when nothing changes.
 */
export async function setPlateTime(
	tx: DbOrTx,
	view: BuildView,
	now: Date,
	plateNumber: number,
	body: unknown
): Promise<{
	plate: number;
	printer: string;
	printerId: string;
	seconds: number | null;
	grams?: number | null;
} | null> {
	const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
	const plate = view.plates.find((p) => p.number === plateNumber);
	if (!plate) throw new ApiError(404, 'Unknown plate');
	if (b.seconds === undefined && b.grams === undefined)
		throw new ApiError(400, 'Send seconds or grams');
	if (b.seconds !== undefined && b.seconds !== null) {
		if (typeof b.seconds !== 'number' || !Number.isInteger(b.seconds) || !okSeconds(b.seconds))
			throw new ApiError(400, 'seconds must be a whole number from 1 second to 30 days, or null');
	}
	if (b.grams !== undefined && b.grams !== null) {
		if (typeof b.grams !== 'number' || !okGrams(b.grams))
			throw new ApiError(400, `grams must be a number from 0 to ${MAX_FIGURE_GRAMS}, or null`);
	}
	const printer = await ownPrinterName(tx, view, b.printerId);
	const printerId = b.printerId as string;
	const prev = (await currentRows(tx, view, printerId)).get(plateNumber);
	const seconds =
		b.seconds === undefined ? (prev?.estSeconds ?? null) : (b.seconds as number | null);
	const grams = b.grams === undefined ? (prev?.grams ?? null) : (b.grams as number | null);
	if (prev && (prev.estSeconds ?? null) === seconds && (prev.grams ?? null) === grams) return null;
	if (!prev && seconds === null && grams === null) return null;
	if (seconds === null && grams === null) {
		if (prev) await deleteRow(tx, prev);
	} else {
		await writeRow(
			tx,
			view,
			plate,
			printerId,
			{
				estSeconds: seconds,
				grams,
				// Typed seconds alone keep the file's by-role grams; changed total grams drop them.
				filamentGrams: prev && (prev.grams ?? null) === grams ? (prev.filamentGrams ?? {}) : {}
			},
			'user',
			prev?.fileName ?? null,
			now
		);
	}
	return {
		plate: plateNumber,
		printer,
		printerId,
		seconds,
		...(b.grams !== undefined ? { grams } : {})
	};
}

/** The stored figure (own workspace) of one plate on one printer, by name match; used at log time. */
export function figureSecondsFor(
	view: BuildView,
	plateNumber: number,
	printerName: string | null
): number | null {
	if (!printerName) return null;
	const want = printerName.trim().toLowerCase();
	const p = view.planPrinters?.find((x) => x.name.trim().toLowerCase() === want);
	if (!p) return null;
	return (
		view.plates.find((x) => x.number === plateNumber)?.printerFigures?.[p.id]?.estSeconds ?? null
	);
}
