/**
 * Print planner: the PINS of a build's plates (docs/dev/plans/print-planner.md 4.1-4.3). A plate's printer
 * is the live plan's choice (`plan-live.ts`) and is not saved; only a pin is (`build_plate_plans.pinned`,
 * a plain pin or a manual move with `pin_pos` / `pin_after`), and a pin wins. Rows are keyed by a plate
 * signature (`plateSig`), so a re-arrange that yields the same plate keeps its pin. A pinned row that
 * matches no current plate is ignored on read and replaced on the next write. Only printers of the
 * build's own workspace are ever read or written.
 *
 * Old UNPINNED rows (`pinned = false`, written by the retired "Accept plan") are never read here and
 * never deleted: a write deletes only the build's PINNED rows, and a pin on the same key (build, plate
 * signature, plate number) turns such a row into the pin (`ON CONFLICT DO UPDATE`). Leaving them keeps a
 * rollback to the previous release clean.
 */
import { and, eq, sql } from 'drizzle-orm';
import { plateSig } from '#lib/domain/plate-sig.ts';
import type { BuildView, Plate, PlanPrinter } from '#lib/domain/types.ts';
import { ApiError } from '../access';
import { advisoryLock, first, type Db, type DbOrTx } from '../db';
import { buildPlatePlans, printers } from '../db/schema';
import { livePlan } from './plan-live';

export const MAX_PLAN_PLATES = 100;

/**
 * Every writer of `pin_pos` (positions on a printer are workspace-wide) takes this lock AFTER the build
 * lock(s) it holds, in that order, so two moves on different builds cannot compute the same position
 * and the lock order is the same everywhere (no deadlock).
 */
export async function lockWorkspacePins(tx: DbOrTx, organizationId: string): Promise<void> {
	await advisoryLock(tx, `plan-pins:${organizationId}`);
}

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

export interface PinAfter {
	buildId: string;
	unitKey: string;
}
/** A saved PIN (unpinned rows are never read). */
export type PlanRow = {
	plateSig: string;
	plateNumber: number;
	printerId: string;
	/** Manual move (see planner.ts, "Manual moves"): order among the hand-pinned plates of the printer. */
	pinPos: number | null;
	/** Manual move: the unit this plate prints after; null = next. */
	pinAfter: PinAfter | null;
};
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

/** The stored `pin_after` JSON, or null when absent or not what we wrote. */
export function parsePinAfter(raw: string | null | undefined): PinAfter | null {
	if (!raw) return null;
	try {
		const o = JSON.parse(raw) as { b?: unknown; k?: unknown };
		return typeof o.b === 'string' && typeof o.k === 'string' && o.b && o.k
			? { buildId: o.b, unitKey: o.k }
			: null;
	} catch {
		return null;
	}
}
export const stringifyPinAfter = (a: PinAfter | null): string | null =>
	a ? JSON.stringify({ b: a.buildId, k: a.unitKey }) : null;

/**
 * The build's saved pins (`pinned = true` only: old unpinned rows are not part of the plan) whose printer
 * belongs to `organizationId`.
 */
export async function ownRows(
	db: DbOrTx,
	buildId: string,
	organizationId: string
): Promise<PlanRow[]> {
	return (
		await db
			.select({
				plateSig: buildPlatePlans.plateSig,
				plateNumber: buildPlatePlans.plateNumber,
				printerId: buildPlatePlans.printerId,
				pinPos: buildPlatePlans.pinPos,
				pinAfter: buildPlatePlans.pinAfter
			})
			.from(buildPlatePlans)
			.innerJoin(printers, eq(printers.id, buildPlatePlans.printerId))
			.where(
				and(
					eq(buildPlatePlans.buildId, buildId),
					eq(buildPlatePlans.pinned, true),
					eq(printers.organizationId, organizationId)
				)
			)
	).map((r) => ({ ...r, pinAfter: parsePinAfter(r.pinAfter) }));
}

/**
 * Replace the build's PINS with `rows` (the caller holds the build's lock, and the workspace pins lock
 * when `pin_pos` can change). Deletes only this build's pinned rows; an old unpinned row is never deleted
 * and, when a pin has its key, is updated into the pin (so no unique violation).
 */
export async function writePins(
	tx: DbOrTx,
	buildId: string,
	rows: PlanRow[],
	userId: string,
	now: Date
): Promise<void> {
	await tx
		.delete(buildPlatePlans)
		.where(and(eq(buildPlatePlans.buildId, buildId), eq(buildPlatePlans.pinned, true)));
	if (!rows.length) return;
	await tx
		.insert(buildPlatePlans)
		.values(
			rows.map((r) => ({
				buildId,
				plateSig: r.plateSig,
				plateNumber: r.plateNumber,
				printerId: r.printerId,
				pinned: true,
				pinPos: r.pinPos,
				pinAfter: r.pinPos != null ? stringifyPinAfter(r.pinAfter) : null,
				updatedBy: userId,
				updatedAt: now
			}))
		)
		.onConflictDoUpdate({
			target: [buildPlatePlans.buildId, buildPlatePlans.plateSig, buildPlatePlans.plateNumber],
			set: {
				printerId: sql`excluded.printer_id`,
				pinned: sql`excluded.pinned`,
				pinPos: sql`excluded.pin_pos`,
				pinAfter: sql`excluded.pin_after`,
				updatedBy: sql`excluded.updated_by`,
				updatedAt: sql`excluded.updated_at`
			}
		});
}

/**
 * Fills `plannedPrinterId` / `plannedPinned` (and the manual place) on the view's plates (called by the
 * view loaders). A saved PIN gives its printer; with `live` (the pool, from a read path only) every other
 * plate gets the printer the live plan puts it on. Without `live` an unpinned plate has no planned printer.
 * Saved UNPINNED rows (written by the retired "Accept plan") are ignored.
 */
export async function attachPlan(
	db: DbOrTx,
	buildId: string,
	organizationId: string,
	plates: Plate[],
	live: Db | null
): Promise<void> {
	if (!plates.length) return;
	const [rows, plan] = await Promise.all([
		ownRows(db, buildId, organizationId),
		live ? livePlan(live, organizationId) : undefined
	]);
	const matched = rows.length ? matchPlanRows(plates, rows) : new Map<number, PlanRow>();
	const mine = plan?.printers.get(buildId);
	const ranks = plan?.ranks.get(buildId);
	for (const p of plates) {
		const row = matched.get(p.number);
		if (row) {
			p.plannedPrinterId = row.printerId;
			p.plannedPinned = true;
			// a pin and the live plan agree on the printer (the plan plans around pins): then the plan's place counts
			const rank = mine?.get(p.number) === row.printerId ? ranks?.get(p.number) : undefined;
			if (rank != null) p.plannedRank = rank;
			if (row.pinPos != null) {
				p.plannedPinPos = row.pinPos;
				p.plannedPinAfter = row.pinAfter;
			}
		} else {
			const id = mine?.get(p.number);
			if (id) p.plannedPrinterId = id;
			const rank = ranks?.get(p.number);
			if (id && rank != null) p.plannedRank = rank;
		}
	}
}

/**
 * `plan.assign`: pin plates to a workspace printer (`printerId` set, `pinned` absent or true) or take the pin off
 * (`printerId: null`, or `pinned: false`). A plate's printer is otherwise the live plan's choice and is not
 * saved, so only pins are written. A plain pin fixes the printer only and drops a manual place (see `plan-moves.ts`
 * for moves). Runs inside `mutateBuild` (the build lock is held); replaces the build's pinned rows and never
 * touches an old unpinned row, except that one with the same key becomes the pin. Returns the activity payload, or
 * null when nothing changes.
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
	const pin = !!printerId && b.pinned !== false;

	const rows = await ownRows(tx, view.build.id, view.build.organizationId);
	const matched = matchPlanRows(view.plates, rows);
	const touched = new Set(numbers);
	// Keep the pins of untouched plates; drop touched plates and pins that match no plate.
	const next: PlanRow[] = [];
	for (const p of view.plates) {
		const row = matched.get(p.number);
		if (row && !touched.has(p.number)) next.push({ ...row, plateNumber: p.number });
	}
	if (pin)
		for (const n of numbers) {
			const plate = view.plates.find((p) => p.number === n)!;
			const cur = matched.get(n);
			// pinning what is already pinned there keeps a manual place
			if (cur && cur.printerId === printerId) next.push({ ...cur, plateNumber: n });
			else
				next.push({
					plateSig: plateSig(plate),
					plateNumber: n,
					printerId: printerId!,
					pinPos: null,
					pinAfter: null
				});
		}
	// Nothing to change? Only pins count (old unpinned rows are not read, so they are no change).
	const same =
		rows.length === next.length &&
		matched.size === rows.length &&
		next.every((n) => {
			const r = matched.get(n.plateNumber);
			return r && r.printerId === n.printerId && r.pinPos === n.pinPos;
		});
	if (same) return null;

	await lockWorkspacePins(tx, view.build.organizationId);
	await writePins(tx, view.build.id, next, userId, now);
	return {
		plates: numbers,
		printer: printerName,
		printerId,
		cleared: !pin,
		pinned: pin
	};
}
