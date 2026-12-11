/**
 * Print planner, Phase 1: the printer a plate is planned for (docs/dev/plans/print-planner.md 4.1-4.3).
 * Rows in `build_plate_plans` are keyed by a plate signature (`plateSig`), so a re-arrange that yields
 * the same plate keeps its plan. A row that matches no current plate is ignored on read and pruned on
 * the next write. Only printers of the build's own workspace are ever read or written.
 */
import { and, eq } from 'drizzle-orm';
import { plateSig } from '#lib/domain/plate-sig.ts';
import type { BuildView, Plate, PlanPrinter } from '#lib/domain/types.ts';
import { ApiError } from '../access';
import { first, type DbOrTx } from '../db';
import { buildPlatePlans, printers } from '../db/schema';

export const MAX_PLAN_PLATES = 100;
/** Most assignments one `plan.apply` may carry (a build has far fewer plates). */
export const MAX_PLAN_APPLY = 500;

/** The workspace's printers, manual ones included, by name. */
export async function workspacePrinters(
	db: DbOrTx,
	organizationId: string
): Promise<PlanPrinter[]> {
	return (
		await db
			.select({
				id: printers.id,
				name: printers.name,
				catalogId: printers.catalogId,
				kind: printers.kind
			})
			.from(printers)
			.where(eq(printers.organizationId, organizationId))
	)
		.map((p) => ({ id: p.id, name: p.name, catalogId: p.catalogId, manual: p.kind === 'manual' }))
		.sort((a, b) => a.name.localeCompare(b.name));
}

type PlanRow = { plateSig: string; plateNumber: number; printerId: string; pinned: boolean };
type SigRow = { plateSig: string; plateNumber: number };

/**
 * Which stored row belongs to which current plate: the row with the plate's own number wins, then
 * leftover rows of the same signature in number order. Returns plate number -> row.
 */
export function matchPlanRows<R extends SigRow = PlanRow>(
	plates: Pick<Plate, 'number' | 'parts' | 'runs' | 'perPartRuns' | 'partPieces'>[],
	rows: R[]
): Map<number, R> {
	const out = new Map<number, R>();
	const used = new Set<R>();
	const sigOf = new Map(plates.map((p) => [p.number, plateSig(p)]));
	for (const p of plates) {
		const row = rows.find((r) => r.plateSig === sigOf.get(p.number) && r.plateNumber === p.number);
		if (row) {
			out.set(p.number, row);
			used.add(row);
		}
	}
	const sorted = [...plates].sort((a, b) => a.number - b.number);
	for (const p of sorted) {
		if (out.has(p.number)) continue;
		const row = rows
			.filter((r) => !used.has(r) && r.plateSig === sigOf.get(p.number))
			.sort((a, b) => a.plateNumber - b.plateNumber)[0];
		if (row) {
			out.set(p.number, row);
			used.add(row);
		}
	}
	return out;
}

async function ownRows(db: DbOrTx, buildId: string, organizationId: string): Promise<PlanRow[]> {
	return db
		.select({
			plateSig: buildPlatePlans.plateSig,
			plateNumber: buildPlatePlans.plateNumber,
			printerId: buildPlatePlans.printerId,
			pinned: buildPlatePlans.pinned
		})
		.from(buildPlatePlans)
		.innerJoin(printers, eq(printers.id, buildPlatePlans.printerId))
		.where(and(eq(buildPlatePlans.buildId, buildId), eq(printers.organizationId, organizationId)));
}

/** Replaces all of the build's plan rows with `next` (the caller holds the build's `mutateBuild` lock). */
async function replaceRows(
	tx: DbOrTx,
	buildId: string,
	next: PlanRow[],
	userId: string,
	now: Date
): Promise<void> {
	await tx.delete(buildPlatePlans).where(eq(buildPlatePlans.buildId, buildId));
	if (next.length)
		await tx.insert(buildPlatePlans).values(
			next.map((r) => ({
				buildId,
				plateSig: r.plateSig,
				plateNumber: r.plateNumber,
				printerId: r.printerId,
				pinned: r.pinned,
				updatedBy: userId,
				updatedAt: now
			}))
		);
}

/** Fills `plannedPrinterId` / `plannedPinned` on the view's plates (called by `loadBuildView`). */
export async function attachPlan(
	db: DbOrTx,
	buildId: string,
	organizationId: string,
	plates: Plate[]
): Promise<void> {
	if (!plates.length) return;
	const rows = await ownRows(db, buildId, organizationId);
	if (!rows.length) return;
	const matched = matchPlanRows(plates, rows);
	for (const p of plates) {
		const row = matched.get(p.number);
		if (row) {
			p.plannedPrinterId = row.printerId;
			p.plannedPinned = row.pinned;
		}
	}
}

/**
 * `plan.assign`: set (or with `printerId: null` clear) the planned printer of some plates. Runs inside
 * `mutateBuild`. Prunes rows that match no current plate. Returns the activity payload, or null when
 * nothing changes.
 */
export async function assignPlan(
	tx: DbOrTx,
	view: BuildView,
	userId: string,
	now: Date,
	body: unknown
): Promise<{
	plates: number[];
	printer: string | null;
	printerId: string | null;
	cleared: boolean;
	pinned: boolean;
} | null> {
	const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
	if (!Array.isArray(b.plates) || b.plates.length === 0)
		throw new ApiError(400, 'plates must be a non-empty array');
	if (b.plates.length > MAX_PLAN_PLATES)
		throw new ApiError(400, `At most ${MAX_PLAN_PLATES} plates at once`);
	const have = new Set(view.plates.map((p) => p.number));
	for (const n of b.plates)
		if (typeof n !== 'number' || !Number.isInteger(n) || !have.has(n))
			throw new ApiError(400, 'Unknown plate');
	const numbers = [...new Set(b.plates as number[])].sort((a, c) => a - c);
	if (b.printerId !== null && typeof b.printerId !== 'string')
		throw new ApiError(400, 'printerId must be text or null');
	if (b.pinned !== undefined && typeof b.pinned !== 'boolean')
		throw new ApiError(400, 'pinned must be true or false');
	let printerName: string | null = null;
	if (typeof b.printerId === 'string') {
		const p = await first(
			tx
				.select({ id: printers.id, name: printers.name })
				.from(printers)
				.where(
					and(eq(printers.id, b.printerId), eq(printers.organizationId, view.build.organizationId))
				)
		);
		if (!p) throw new ApiError(404, 'Not found');
		printerName = p.name;
	}
	const printerId = (b.printerId as string | null) ?? null;
	const pinned = printerId ? b.pinned === true : false;

	const rows = await ownRows(tx, view.build.id, view.build.organizationId);
	const matched = matchPlanRows(view.plates, rows);
	const touched = new Set(numbers);
	// Keep the rows of untouched plates, drop everything else (touched plates, rows matching no plate).
	const keep: PlanRow[] = [];
	for (const p of view.plates) {
		const row = matched.get(p.number);
		if (row && !touched.has(p.number)) keep.push({ ...row, plateNumber: p.number });
	}
	const next: PlanRow[] = [...keep];
	if (printerId)
		for (const n of numbers) {
			const plate = view.plates.find((p) => p.number === n)!;
			next.push({ plateSig: plateSig(plate), plateNumber: n, printerId, pinned });
		}
	// Nothing to change?
	const before = view.plates.filter((p) => touched.has(p.number));
	const same =
		before.every(
			(p) =>
				(p.plannedPrinterId ?? null) === printerId &&
				(printerId ? !!p.plannedPinned === pinned : true)
		) && rows.length === matched.size;
	if (same) return null;

	await replaceRows(tx, view.build.id, next, userId, now);
	return { plates: numbers, printer: printerName, printerId, cleared: printerId === null, pinned };
}

/**
 * `plan.apply`: accept the planner's proposal. `{ assignments: {plate, printerId}[] }` (at most 500) sets the
 * planned printer of each listed plate, unpinned. Pinned plates are left untouched; plates not listed keep
 * their plan. Runs inside `mutateBuild`; prunes rows that match no current plate. Returns the activity payload
 * (`count` = plates whose plan changed, `printers` = their names), or null when nothing changes.
 */
export async function applyPlan(
	tx: DbOrTx,
	view: BuildView,
	userId: string,
	now: Date,
	body: unknown
): Promise<{ count: number; printers: string[] } | null> {
	const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
	if (!Array.isArray(b.assignments) || b.assignments.length === 0)
		throw new ApiError(400, 'assignments must be a non-empty array');
	if (b.assignments.length > MAX_PLAN_APPLY)
		throw new ApiError(400, `At most ${MAX_PLAN_APPLY} assignments at once`);
	const have = new Set(view.plates.map((p) => p.number));
	const wanted = new Map<number, string>();
	for (const a of b.assignments as unknown[]) {
		const o = (typeof a === 'object' && a !== null ? a : {}) as Record<string, unknown>;
		if (typeof o.plate !== 'number' || !Number.isInteger(o.plate) || !have.has(o.plate))
			throw new ApiError(400, 'Unknown plate');
		if (typeof o.printerId !== 'string' || !o.printerId)
			throw new ApiError(400, 'printerId must be text');
		if (!wanted.has(o.plate)) wanted.set(o.plate, o.printerId);
	}
	const names = new Map(
		(
			await tx
				.select({ id: printers.id, name: printers.name })
				.from(printers)
				.where(eq(printers.organizationId, view.build.organizationId))
		).map((p) => [p.id, p.name])
	);
	for (const id of new Set(wanted.values()))
		if (!names.has(id)) throw new ApiError(404, 'Not found');

	const rows = await ownRows(tx, view.build.id, view.build.organizationId);
	const matched = matchPlanRows(view.plates, rows);
	const next: PlanRow[] = [];
	const changed: string[] = [];
	for (const p of view.plates) {
		const row = matched.get(p.number);
		const want = wanted.get(p.number);
		if (want && !row?.pinned) {
			if (row?.printerId !== want) changed.push(want);
			next.push({ plateSig: plateSig(p), plateNumber: p.number, printerId: want, pinned: false });
		} else if (row) next.push({ ...row, plateNumber: p.number });
	}
	if (!changed.length && rows.length === matched.size) return null;

	await replaceRows(tx, view.build.id, next, userId, now);
	const printerNames = [...new Set(changed)]
		.map((id) => names.get(id)!)
		.sort((a, c) => a.localeCompare(c));
	return { count: changed.length, printers: printerNames };
}
