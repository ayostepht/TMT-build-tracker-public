/**
 * Print planner: manual moves on the server (semantics: header of `domain/planner.ts`, "Manual moves").
 * A move pins a plate to a printer AND to its place in that printer's queue (`pin_pos`, `pin_after` of
 * `build_plate_plans`); everything else re-plans around it on the client. Three operations, each one activity
 * row and one SSE event per build: `movePlate` (`plan.move`), `unpinPlates` (`plan.unpin`) and `swapPlates`
 * (`plan.swap`, two plates, possibly of two builds of the same workspace).
 *
 * The server never plans. It validates with the same pure `validateMove` the client uses, on the units
 * `planInputs` makes from the build's own view: a printer that cannot print the plate is refused (400,
 * `move-refused`); warnings (filament not on hand, outside a printer's preferences, ...) are refused too (409,
 * `move-needs-confirm`) unless the body says `confirm: true`. The anchor (`after`) is only checked for shape and
 * workspace: a unit that is gone by the time the plan runs simply means "next".
 *
 * Locks, always in this order (so no two requests can wait on each other): the build lock(s) (`build:<id>`,
 * two ids sorted for a swap), then the workspace's pins lock (`plan-pins:<org>`, `lockWorkspacePins`), which
 * serialises everything that computes or writes a `pin_pos`. Everything runs on the one transaction handle; the
 * views it loads carry saved pins only (see `loadBuildViewPinned`), and the caches are cleared and the events
 * emitted after the commit.
 *
 * Old unpinned rows (the retired "Accept plan") are neither read nor deleted here: see `plan.ts`.
 */
import { and, eq, ne, or, isNotNull, sql } from 'drizzle-orm';
import { inputPrinters } from '#lib/components/plan-view.ts';
import { plateSig } from '#lib/domain/plate-sig.ts';
import { combineStock, planInputs, stockEntries } from '#lib/domain/plan-input.ts';
import { issueText, validateMove, type MoveCheck, type MoveIssue } from '#lib/domain/plan-move.ts';
import type { PlanUnit, PlannerPrinter } from '#lib/domain/planner.ts';
import type { BuildView } from '#lib/domain/types.ts';
import type { PrinterPublic } from '#lib/printers/status.ts';
import { ApiError, buildAccess } from '../access';
import { advisoryLock, first, type Db, type DbOrTx } from '../db';
import { buildPlatePlans, builds, printers } from '../db/schema';
import { emitPrinterEvent } from '../printers/bus';
import { listPublic } from '../printers/store';
import { mutateBuild, mutateLocked, publish, type Outcome } from './actions';
import { clearPlanUnitsCache } from './plan-units';
import {
	lockWorkspacePins,
	MAX_PLAN_PLATES,
	matchPlanRows,
	ownRows,
	writePins,
	type PinAfter,
	type PlanRow
} from './plan';
import { loadBuildViewPinned } from './view';

/** A refused move: 400 `move-refused` (hard issues) or 409 `move-needs-confirm` (warnings). Both carry `issues`. */
export class PlanMoveError extends ApiError {
	readonly code: 'move-refused' | 'move-needs-confirm';
	readonly extra: { issues: MoveIssue[] };
	constructor(check: MoveCheck) {
		const hard = !check.ok;
		super(
			hard ? 400 : 409,
			hard
				? issueText(check.hard)
				: `${issueText(check.soft)} Send confirm: true to move it anyway.`
		);
		this.code = hard ? 'move-refused' : 'move-needs-confirm';
		this.extra = { issues: hard ? check.hard : check.soft };
	}
}

/** One placement: where the plate goes and what it prints after. */
export interface MoveSpec {
	plate: number;
	printerId: string;
	after: PinAfter | null;
}

const UNIT_KEY = /^\d{1,5}(:[A-Za-z0-9_.-]{1,80})?:\d{1,5}$/;
const ID_MAX = 80;

function isObj(x: unknown): x is Record<string, unknown> {
	return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/**
 * Parse `{ plate, printerId, after? }` (after: `{ buildId, unitKey }` or null/absent = next). A build of
 * another workspace is refused exactly like an unknown one (same status and message).
 */
async function parseSpec(tx: DbOrTx, view: BuildView, raw: unknown): Promise<MoveSpec> {
	if (!isObj(raw)) throw new ApiError(400, 'Send { plate, printerId, after }');
	const plate = raw.plate;
	if (
		typeof plate !== 'number' ||
		!Number.isInteger(plate) ||
		!view.plates.some((p) => p.number === plate)
	)
		throw new ApiError(400, 'Unknown plate');
	if (typeof raw.printerId !== 'string' || !raw.printerId || raw.printerId.length > ID_MAX)
		throw new ApiError(400, 'printerId must be text');
	let after: PinAfter | null = null;
	if (raw.after != null) {
		const a = raw.after;
		if (
			!isObj(a) ||
			typeof a.buildId !== 'string' ||
			typeof a.unitKey !== 'string' ||
			a.buildId.length > ID_MAX ||
			!UNIT_KEY.test(a.unitKey)
		)
			throw new ApiError(400, 'after must be { buildId, unitKey } or null');
		const own = await first(
			tx.select({ org: builds.organizationId }).from(builds).where(eq(builds.id, a.buildId))
		);
		if (!own || own.org !== view.build.organizationId)
			throw new ApiError(400, 'after: unknown build');
		if (a.buildId === view.build.id && Number(a.unitKey.split(':')[0]) === plate)
			throw new ApiError(400, 'A plate cannot print after itself');
		after = { buildId: a.buildId, unitKey: a.unitKey };
	}
	return { plate, printerId: raw.printerId, after };
}

/** Validate one placement against the plate's units; throws `PlanMoveError`. Returns the warnings confirmed. */
function checkSpec(
	pub: PrinterPublic[],
	view: BuildView,
	now: Date,
	spec: MoveSpec,
	confirm: boolean
): MoveIssue[] {
	const ms = now.getTime();
	const made = planInputs(view, inputPrinters(pub, ms), { now: ms });
	const { stock, holds } = combineStock(stockEntries(view), ms, 'UTC');
	const check = validateMove({
		units: made.units.filter((u: PlanUnit) => u.plate === spec.plate),
		printerId: spec.printerId,
		printers: made.printers as PlannerPrinter[],
		stock,
		holds,
		now: ms
	});
	if (!check.ok || (check.soft.length && !confirm)) throw new PlanMoveError(check);
	return check.soft;
}

/** The printer must be a printer of the build's workspace (404 otherwise: never reveals other workspaces). */
async function printerName(tx: DbOrTx, view: BuildView, printerId: string): Promise<string> {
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

/**
 * The next `pin_pos` on `printerId`: "next" (no anchor) goes in front of every manual pin there, anything
 * else behind them. The plate's own row is left out of the count. Only PINNED rows count (old unpinned rows
 * have no place). Call it with the workspace's pins lock held.
 */
async function nextPinPos(
	tx: DbOrTx,
	view: BuildView,
	plate: number,
	printerId: string,
	next: boolean
): Promise<number> {
	const r = await first(
		tx
			.select({
				lo: sql<number | null>`min(${buildPlatePlans.pinPos})`,
				hi: sql<number | null>`max(${buildPlatePlans.pinPos})`
			})
			.from(buildPlatePlans)
			.innerJoin(builds, eq(builds.id, buildPlatePlans.buildId))
			.where(
				and(
					eq(buildPlatePlans.printerId, printerId),
					eq(builds.organizationId, view.build.organizationId),
					eq(buildPlatePlans.pinned, true),
					isNotNull(buildPlatePlans.pinPos),
					or(ne(buildPlatePlans.buildId, view.build.id), ne(buildPlatePlans.plateNumber, plate))
				)
			)
	);
	if (r?.lo == null || r.hi == null) return 0;
	return next ? r.lo - 1 : r.hi + 1;
}

/** Write the plate's row: pinned to the printer with a place. Returns false when nothing changes. */
async function pinPlate(
	tx: DbOrTx,
	view: BuildView,
	userId: string,
	now: Date,
	spec: MoveSpec
): Promise<{ changed: boolean; from: string | null }> {
	const rows = await ownRows(tx, view.build.id, view.build.organizationId);
	const matched = matchPlanRows(view.plates, rows);
	const cur = matched.get(spec.plate);
	const same =
		cur?.printerId === spec.printerId &&
		cur.pinPos != null &&
		(cur.pinAfter?.buildId ?? null) === (spec.after?.buildId ?? null) &&
		(cur.pinAfter?.unitKey ?? null) === (spec.after?.unitKey ?? null);
	const from = cur?.printerId ?? null;
	if (same) return { changed: false, from };
	const plate = view.plates.find((p) => p.number === spec.plate)!;
	const next: PlanRow[] = [];
	for (const p of view.plates) {
		const row = matched.get(p.number);
		if (p.number === spec.plate) continue;
		if (row) next.push({ ...row, plateNumber: p.number });
	}
	next.push({
		plateSig: plateSig(plate),
		plateNumber: spec.plate,
		printerId: spec.printerId,
		pinPos: await nextPinPos(tx, view, spec.plate, spec.printerId, spec.after == null),
		pinAfter: spec.after
	});
	await writePins(tx, view.build.id, next, userId, now);
	return { changed: true, from };
}

/** Describe the anchor for the activity sentence: its plate number and, for another build, that build's name. */
async function anchorInfo(tx: DbOrTx, view: BuildView, after: PinAfter | null) {
	if (!after) return {};
	const plate = Number(after.unitKey.split(':')[0]);
	if (after.buildId === view.build.id) return { afterPlate: plate };
	const b = await first(
		tx.select({ name: builds.name }).from(builds).where(eq(builds.id, after.buildId))
	);
	return { afterPlate: plate, ...(b ? { afterBuild: b.name } : {}) };
}

/** The planner operations refuse a draft before any write, also when the request would change nothing. */
function refuseDraft(view: BuildView): void {
	if (view.build.kind === 'draft')
		throw new ApiError(400, 'Drafts have no build tracking. Make it a build first.');
}

function confirmFlag(body: unknown): boolean {
	const c = isObj(body) ? body.confirm : undefined;
	if (c !== undefined && typeof c !== 'boolean')
		throw new ApiError(400, 'confirm must be true or false');
	return c === true;
}

/** Tell every open plan view of the workspace (they refetch the other builds' units). After the commit. */
function nudge(org: string, printerIds: string[]): void {
	for (const id of new Set(printerIds)) emitPrinterEvent(org, { type: 'config', printerId: id });
}

export interface MoveResult {
	/** Warnings the maker confirmed with `confirm: true` (empty when there were none). */
	warnings: MoveIssue[];
}

/**
 * `POST /plan/move` `{ plate, printerId, after?, confirm? }`: pin a plate to a printer and a place in its queue
 * (`after` = the unit it prints after, or absent/null = next). Editors and owners; drafts are refused.
 */
export async function movePlate(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown
): Promise<MoveResult> {
	let org = '';
	let warnings: MoveIssue[] = [];
	let printerId = '';
	await mutateBuild(db, buildId, userId, async (tx, view, now) => {
		refuseDraft(view);
		const spec = await parseSpec(tx, view, body);
		const name = await printerName(tx, view, spec.printerId);
		const confirm = confirmFlag(body);
		warnings = checkSpec(await listPublic(tx, view.build.organizationId), view, now, spec, confirm);
		await lockWorkspacePins(tx, view.build.organizationId);
		const r = await pinPlate(tx, view, userId, now, spec);
		org = view.build.organizationId;
		printerId = spec.printerId;
		if (!r.changed) return { kind: 'plan.move', skip: true };
		return {
			kind: 'plan.move',
			payload: {
				plate: spec.plate,
				printer: name,
				printerId: spec.printerId,
				next: spec.after == null,
				...(await anchorInfo(tx, view, spec.after))
			}
		};
	});
	if (org) nudge(org, [printerId]);
	return { warnings };
}

/**
 * `POST /plan/unpin` `{ plates: number[] (at most 100) }`: take the pin (and the manual place) off plates. The
 * plate's printer is then the live plan's choice again; nothing is saved for it.
 */
export async function unpinPlates(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown
): Promise<void> {
	let org = '';
	const ids: string[] = [];
	await mutateBuild(db, buildId, userId, async (tx, view, now) => {
		refuseDraft(view);
		const b = isObj(body) ? body : {};
		if (!Array.isArray(b.plates) || !b.plates.length)
			throw new ApiError(400, 'plates must be a non-empty array');
		if (b.plates.length > MAX_PLAN_PLATES)
			throw new ApiError(400, `At most ${MAX_PLAN_PLATES} plates at once`);
		const have = new Set(view.plates.map((p) => p.number));
		for (const n of b.plates)
			if (typeof n !== 'number' || !Number.isInteger(n) || !have.has(n))
				throw new ApiError(400, 'Unknown plate');
		const touched = new Set(b.plates as number[]);
		const rows = await ownRows(tx, view.build.id, view.build.organizationId);
		const matched = matchPlanRows(view.plates, rows);
		const next: PlanRow[] = [];
		let changed = false;
		for (const p of view.plates) {
			const row = matched.get(p.number);
			if (!row) continue;
			if (!touched.has(p.number)) next.push({ ...row, plateNumber: p.number });
			else {
				changed = true; // only pins are read, so a row here is a pin
				ids.push(row.printerId);
			}
		}
		if (!changed) return { kind: 'plan.unpin', skip: true };
		await lockWorkspacePins(tx, view.build.organizationId);
		await writePins(tx, view.build.id, next, userId, now);
		org = view.build.organizationId;
		return {
			kind: 'plan.unpin',
			payload: { plates: [...touched].sort((a, c) => a - c) }
		};
	});
	if (org) nudge(org, ids);
}

export interface SwapSide extends MoveSpec {
	/** The build of the plate (absent = the build in the URL). */
	buildId?: string;
}

/**
 * `POST /plan/swap` `{ a: { plate, printerId, after }, b: { buildId?, plate, printerId, after }, confirm? }`:
 * two plates change places in one step. `a` and `b` give each plate's NEW printer and place (the client computes
 * them with `swapTargets`: each takes the other's); both are pinned there. `b` may be a plate of another build
 * of the same workspace; the caller needs edit rights on both (404 for a build of another workspace). Either
 * move refused (or needing confirmation) refuses the swap as a whole and nothing changes. One activity row on
 * each build.
 *
 * One transaction: both build locks (ids sorted, so opposite swaps queue instead of deadlocking), then the
 * workspace's pins lock; both views are loaded and everything is validated before the first write; the SSE
 * events and the cache clear come after the commit.
 */
export async function swapPlates(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown
): Promise<MoveResult> {
	if (!isObj(body) || !isObj(body.a) || !isObj(body.b)) throw new ApiError(400, 'Send { a, b }');
	const bBuild = typeof body.b.buildId === 'string' && body.b.buildId ? body.b.buildId : buildId;
	const confirm = confirmFlag(body);
	// Access to BOTH builds before anything else; a build of another workspace is as good as unknown.
	const accA = await buildAccess(db, buildId, userId);
	const accB =
		bBuild === buildId
			? accA
			: bBuild.length > ID_MAX
				? null
				: await buildAccess(db, bBuild, userId);
	if (!accA || !accB || accA.organizationId !== accB.organizationId)
		throw new ApiError(404, 'Not found');
	if (!accA.canEdit || !accB.canEdit) throw new ApiError(403, 'Your role cannot edit');
	// Drafts have no plan: refuse before anything is written or published.
	if (accA.kind === 'draft' || accB.kind === 'draft')
		throw new ApiError(400, 'Drafts have no build tracking. Make it a build first.');
	if (bBuild === buildId && body.a.plate === body.b.plate)
		throw new ApiError(400, 'Pick two different plates');
	const org = accA.organizationId;
	const now = new Date();
	const sameBuild = bBuild === buildId;

	const done = await db.transaction(async (tx) => {
		for (const id of [...new Set([buildId, bBuild])].sort()) await advisoryLock(tx, `build:${id}`);
		await lockWorkspacePins(tx, org);
		const viewA = await loadBuildViewPinned(tx, buildId, userId);
		const viewB = sameBuild ? viewA : await loadBuildViewPinned(tx, bBuild, userId);
		if (!viewA || !viewB) throw new ApiError(404, 'Not found');
		// The early access check ran before the locks: a build may have moved to another workspace, or the
		// caller's role may have changed, since. Look again with the locks held, before anything else.
		if (viewA.build.organizationId !== org || viewB.build.organizationId !== org)
			throw new ApiError(404, 'Not found');
		if (!viewA.canEdit || !viewB.canEdit) throw new ApiError(403, 'Your role cannot edit');
		// Everything is checked before anything is written (a refusal leaves no half swap).
		const specA = await parseSpec(tx, viewA, body.a);
		const specB = await parseSpec(tx, viewB, body.b);
		const nameA = await printerName(tx, viewA, specA.printerId);
		const nameB = await printerName(tx, viewB, specB.printerId);
		const pub = await listPublic(tx, org);
		const warnings = [
			...checkSpec(pub, viewA, now, specA, confirm),
			...checkSpec(pub, viewB, now, specB, confirm)
		];
		const withBuild = async (id: string) =>
			(await first(tx.select({ name: builds.name }).from(builds).where(eq(builds.id, id))))?.name ??
			'';
		const payloadFor = async (self: 'a' | 'b') => {
			const mine = self === 'a' ? specA : specB;
			const other = self === 'a' ? specB : specA;
			return {
				plate: mine.plate,
				printer: self === 'a' ? nameA : nameB,
				printerId: mine.printerId,
				withPlate: other.plate,
				withPrinter: self === 'a' ? nameB : nameA,
				...(sameBuild ? {} : { withBuild: await withBuild(self === 'a' ? bBuild : buildId) })
			};
		};
		const changed: string[] = [];
		if (sameBuild) {
			const o = await mutateLocked(
				tx,
				buildId,
				userId,
				false,
				now,
				async (t, v, n): Promise<Outcome> => {
					const ra = await pinPlate(t, v, userId, n, specA);
					const rb = await pinPlate(t, v, userId, n, specB);
					if (!ra.changed && !rb.changed) return { kind: 'plan.swap', skip: true };
					return { kind: 'plan.swap', payload: await payloadFor('a') };
				},
				viewA
			);
			if (!o.skip) changed.push(buildId);
		} else {
			const sides = [
				{ id: buildId, view: viewA, spec: specA, self: 'a' as const },
				{ id: bBuild, view: viewB, spec: specB, self: 'b' as const }
			];
			for (const s of sides) {
				const o = await mutateLocked(
					tx,
					s.id,
					userId,
					false,
					now,
					async (t, v, n): Promise<Outcome> => {
						const r = await pinPlate(t, v, userId, n, s.spec);
						return r.changed
							? { kind: 'plan.swap', payload: await payloadFor(s.self) }
							: { kind: 'plan.swap', skip: true };
					},
					s.view
				);
				if (!o.skip) changed.push(s.id);
			}
		}
		return { warnings, changed, printerIds: [specA.printerId, specB.printerId] };
	});

	// After the commit: caches, then the events (never inside the transaction).
	clearPlanUnitsCache(org);
	for (const id of done.changed) await publish(db, id, userId, 'plan.swap', now);
	nudge(org, done.printerIds);
	return { warnings: done.warnings };
}
