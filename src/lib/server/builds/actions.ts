import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import {
	effectivePartRoles,
	slotMaterialClashes,
	slotMaterialClashMessage
} from '#lib/domain/design.ts';
import {
	applyRun,
	betweenRuns,
	MAX_RUNS,
	minPlateRuns,
	plateRunsBlocker,
	plateRunsPatches,
	plateWholeWins,
	expandPlateRun,
	MAX_PIECES,
	copiesOnlyPart,
	platePieces,
	splitPlates,
	pieceListError,
	piecesLeft,
	printingPieces,
	recomputeParts,
	runTargets,
	pieceTickError,
	keepLoggedTicks,
	mergePieceTick,
	setPieceTicks,
	setPrintStart,
	setRunEstimate,
	setStatus,
	splitPartial,
	startPrinting,
	type LiveStart,
	stopPrinting,
	validPrintedOn
} from '#lib/domain/index.ts';
import {
	BUILD_PHASES,
	PART_STATUSES,
	RUN_RESULTS,
	type BuildPrinter,
	type BuildView,
	type PartPatch,
	type PartStatus,
	type PrintRun,
	type PrintRunInput
} from '#lib/domain/types.ts';
import { ApiError, buildAccess, requireEditor, requireOwner } from '../access';
import { advisoryLock, first, one, type Db, type DbOrTx, type Tx } from '../db';
import {
	activity,
	buildCustomPieces,
	buildFilaments,
	buildPlatePlans,
	buildPlatePrinterFigures,
	buildPlates,
	builds,
	organization,
	printRuns,
	printerJobs,
	printers,
	user
} from '../db/schema';
import { emitBuildEvent } from '../events';
import { assertRunRoom, assertUnder, countBuilds, pruneActivity } from '../quota';
import {
	BUILD_HOSPITAL_MAX,
	BUILD_NAME_MAX,
	BUILD_RECIPIENT_MAX,
	RUN_NOTE_MAX,
	SPOOL_NAME_MAX,
	SPOOL_NOTE_MAX
} from './limits';
import { repointBuildsOffTemplates } from './repoint';
import { emitPrinterEvent } from '../printers/bus';
import { parsePrinter } from '#lib/printers/printer.ts';
import { isPersonalOrg } from '../teams';
import { autoRearrangeBuild, REARRANGE_KINDS } from './arrange-plan';
import { applyPatches, loadBuildViewPinned } from './view';
import { assignPlan } from './plan';
import { clearPlanUnitsCache } from './plan-units';
import { figureSecondsFor, setPlateTime } from './plan-figures';
import { REOPEN_PHASE, shouldReopen } from '#lib/domain/finished.ts';
import { isObj, type Obj } from '#lib/domain/guards.ts';
import { dateIn, validDate } from '#lib/domain/schedule-windows.ts';
import { carryLogTicks } from '#lib/domain/log-ticks.ts';
import { MAX_PRINT_SECONDS, sanePrintSeconds } from '#lib/domain/format.ts';

export interface Outcome {
	kind: string;
	payload?: Record<string, unknown>;
	patches?: PartPatch[];
	/** Nothing changed: write no activity row and emit no event. */
	skip?: boolean;
}

function bad(msg: string): never {
	throw new ApiError(400, msg);
}
function optStr(v: unknown, field: string, max = 500): string | null | undefined {
	if (v === undefined) return undefined;
	if (v === null) return null;
	if (typeof v !== 'string' || v.length > max)
		bad(`${field} must be text of at most ${max} characters`);
	return v.trim() || null;
}
function optNum(v: unknown, field: string): number | null | undefined {
	if (v === undefined) return undefined;
	if (v === null) return null;
	if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) bad(`${field} must be a number >= 0`);
	return v;
}
/** Grams of a run, a split half or a part's `grams` field: 0 up to `MAX_RUN_GRAMS`. */
function optGrams(v: unknown, field: string): number | null | undefined {
	const n = optNum(v, field);
	if (n != null && n > MAX_RUN_GRAMS) bad(runGramsMessage(field));
	return n;
}
function dateStr(v: unknown, field: string): string {
	if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) bad(`${field} must be YYYY-MM-DD`);
	return v;
}
/** A request-supplied slug is a part of this build (own keys only: `constructor`, `__proto__` are not). */
function hasPart(view: BuildView, slug: unknown): slug is string {
	return typeof slug === 'string' && Object.hasOwn(view.state, slug);
}
function slugList(v: unknown, view: BuildView, field = 'slugs'): string[] {
	if (!Array.isArray(v) || v.length === 0) bad(`${field} must be a non-empty array`);
	for (const s of v)
		if (typeof s !== 'string' || !hasPart(view, s)) bad(`Unknown part in ${field}`);
	return [...new Set(v as string[])];
}

/**
 * A request's list of piece indexes of one part: distinct whole numbers, each a piece of that part
 * (and for `start`, not ticked yet), fewer than all of them, at most `MAX_PIECES`. Sorted. The length
 * is checked before anything walks the list. Pure: validate against the view the transaction locked.
 */
export function pieceList(
	v: unknown,
	view: BuildView,
	slug: string,
	mode: 'start' | 'log',
	field = 'comps'
): number[] {
	if (!Array.isArray(v)) bad(`${field} must be a list of piece numbers`);
	if (v.length > MAX_PIECES) bad(`${field} lists too many pieces`);
	const err = pieceListError(view, slug, v, mode);
	if (err) bad(err);
	return [...(v as number[])].sort((a, b) => a - b);
}

/** A piece print needs a plate that prints once (or no plate): see `canPrintPieces`. */
export function assertPiecePlate(view: BuildView, slug: string, plateNumber: number | null): void {
	const plate =
		plateNumber === null
			? view.plates.find((p) => p.parts.includes(slug))
			: view.plates.find((p) => p.number === plateNumber);
	if (plateNumber !== null && !plate?.parts.includes(slug)) bad('Part is not on this plate');
	if (plate && (plate.perPartRuns || plate.runs > 1))
		bad('Pieces can only be printed on their own on a plate that prints once');
}

/**
 * Activity kinds a Studio draft may produce. Everything else (runs, part status, printing,
 * assembly, handoff, photos, spools, imports) is build tracking and is refused with a 400.
 * "Not printing" and custom parts are allowed: they decide what the draft's estimate counts.
 */
const DRAFT_KINDS = new Set([
	'build.update',
	'build.variant',
	'build.printer',
	'build.template',
	'build.move',
	'build.promote',
	'filament.update',
	'plate.slicer',
	'plate.runs',
	// "Not printing" and custom parts shape what a draft would print (its estimate); no logging.
	'part.skip',
	'part.restore',
	'custom.add',
	'custom.remove',
	'custom.rename',
	'custom.recolor'
]);
export function draftAllows(kind: string): boolean {
	return DRAFT_KINDS.has(kind) || kind.startsWith('design.') || kind.startsWith('plates.');
}

/**
 * Run one mutation: permission check (404 non-member, 403 viewer), load the view,
 * let `fn` validate and compute, persist patches + an activity row in one
 * transaction, then emit the SSE event.
 *
 * The view `fn` gets is loaded INSIDE the transaction, so it carries saved pins only (no live plan: a
 * mutation holds one connection and must never wait on the pool for more, see `loadBuildViewPinned`).
 * After the commit (never inside the transaction) the workspace's plan caches are cleared, because
 * plates, runs, times and phases feed the plan.
 */
export async function mutateBuild(
	db: Db,
	buildId: string,
	userId: string,
	fn: (tx: Tx, view: BuildView, now: Date) => Outcome | Promise<Outcome>
): Promise<void> {
	const access = await buildAccess(db, buildId, userId);
	if (!access) throw new ApiError(404, 'Not found');
	if (!access.canEdit) throw new ApiError(403, 'Your role cannot edit');
	const now = new Date();
	const out = await db.transaction(async (tx) => {
		// SQLite's single writer made every mutation (load the view, compute patches, write) serial.
		// Postgres does not: a per-build lock keeps two requests from writing off the same stale view.
		await advisoryLock(tx, `build:${buildId}`);
		return mutateLocked(tx, buildId, userId, access.kind === 'draft', now, fn);
	});
	if (out.skip) return;
	// After the commit, never inside the transaction.
	clearPlanUnitsCache(access.organizationId);
	await publish(db, buildId, userId, out.kind, now);
}

/**
 * The body of `mutateBuild` for a transaction that ALREADY holds the build's lock (`mutateBuild` takes it
 * itself; `swapPlates` takes two in a fixed order): load the view, run `fn`, then the draft check, patches,
 * re-arrange, reopen, activity row and prune. The caller emits the events and clears the caches after the
 * commit. `view` may be passed when the caller loaded it already under the same lock.
 */
export async function mutateLocked(
	tx: Tx,
	buildId: string,
	userId: string,
	isDraft: boolean,
	now: Date,
	fn: (tx: Tx, view: BuildView, now: Date) => Outcome | Promise<Outcome>,
	preloaded?: BuildView
): Promise<Outcome> {
	const view = preloaded ?? (await loadBuildViewPinned(tx, buildId, userId));
	if (!view) throw new ApiError(404, 'Not found');
	const o = await fn(tx, view, now);
	if (o.skip) return o;
	if (isDraft && !draftAllows(o.kind))
		throw new ApiError(400, 'Drafts have no build tracking. Make it a build first.');
	if (o.patches?.length) await applyPatches(tx, buildId, o.patches, now);
	if (REARRANGE_KINDS.has(o.kind)) await autoRearrangeBuild(tx, buildId, userId);
	const reopened = await reopenFinished(tx, buildId, userId, view);
	await tx.insert(activity).values({
		buildId,
		userId,
		kind: o.kind,
		payload: reopened ? { ...(o.payload ?? {}), reopened: true } : (o.payload ?? {}),
		at: now
	});
	await pruneActivity(tx, buildId);
	return o;
}

/**
 * A `done` build that has something to print again after this mutation goes back to `printing`
 * (`shouldReopen`). Runs inside the mutation's transaction (under the build lock), after patches
 * and re-arranging, for every build mutation (user and system). The handoff record is left alone.
 * The caller adds `reopened: true` to the activity payload so the same row tells it. Only a
 * finished build is reloaded, so every other mutation pays nothing.
 */
async function reopenFinished(
	tx: DbOrTx,
	buildId: string,
	viewAs: string,
	before: BuildView
): Promise<boolean> {
	if (before.build.phase !== 'done') return false;
	const after = await loadBuildViewPinned(tx, buildId, viewAs);
	if (!after || !shouldReopen(before, after)) return false;
	await tx.update(builds).set({ phase: REOPEN_PHASE }).where(eq(builds.id, buildId));
	return true;
}

/** Tell the build's open pages (SSE) that it changed. Call it after the commit. */
export async function publish(
	db: DbOrTx,
	buildId: string,
	userId: string,
	kind: string,
	now: Date
): Promise<void> {
	const u = await first(db.select({ name: user.name }).from(user).where(eq(user.id, userId)));
	emitBuildEvent(buildId, { type: 'changed', kind, by: u?.name ?? null, at: now.toISOString() });
}

export async function updateBuild(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown
): Promise<void> {
	if (!isObj(body)) bad('Invalid body');
	await mutateBuild(db, buildId, userId, async (tx, view) => {
		const set: Partial<typeof builds.$inferInsert> = {};
		if (body.name !== undefined) {
			if (typeof body.name !== 'string' || !body.name.trim()) bad('name is required');
			set.name = body.name.trim().slice(0, BUILD_NAME_MAX);
		}
		const recipient = optStr(body.recipient, 'recipient', BUILD_RECIPIENT_MAX);
		if (recipient !== undefined) set.recipient = recipient;
		const hospital = optStr(body.hospital, 'hospital', BUILD_HOSPITAL_MAX);
		if (hospital !== undefined) set.hospital = hospital;
		if (body.deliveryDate !== undefined)
			set.deliveryDate =
				body.deliveryDate === null ? null : dateStr(body.deliveryDate, 'deliveryDate');
		if (body.phase !== undefined) {
			if (view.build.kind === 'draft') bad('Drafts have no phase');
			if (!(BUILD_PHASES as readonly unknown[]).includes(body.phase)) bad('Unknown phase');
			set.phase = body.phase as string;
		}
		if (!Object.keys(set).length) bad('Nothing to update');
		// Only what really changed is saved and recorded: empty to empty (null vs '') is no change,
		// and a form save with nothing changed writes no activity row.
		const cur = view.build as unknown as Record<string, string | null | undefined>;
		for (const k of Object.keys(set) as (keyof typeof set)[]) {
			if (((set[k] as string | null) ?? null) === (cur[k] || null)) delete set[k];
		}
		if (!Object.keys(set).length) return { kind: 'build.update', skip: true };
		await tx.update(builds).set(set).where(eq(builds.id, buildId));
		return { kind: 'build.update', payload: set };
	});
}

export async function deleteBuild(db: Db, buildId: string, userId: string): Promise<void> {
	const access = await buildAccess(db, buildId, userId);
	if (!access) throw new ApiError(404, 'Not found');
	// A draft is a sandbox: editors may delete it. A real build needs a chapter owner.
	if (access.kind === 'draft') await requireEditor(db, access.organizationId, userId);
	else await requireOwner(db, access.organizationId, userId);
	await db.delete(builds).where(eq(builds.id, buildId));
	await publish(db, buildId, userId, 'build.delete', new Date());
}

/**
 * Studio draft to tracked build: keeps the design, variants, printer, plates, uploaded
 * files, "Not printing" parts and custom pieces (rows, plates, thumbnails, saved-part links).
 * Only `kind` and the setup step change, so nothing is copied. Setup counts as done up to the Export step (everything it asks for exists already), so
 * the wizard opens there with every earlier step one click away.
 * Editors and owners. Writes a `build.promote` activity row.
 */
export async function promoteDraft(db: Db, buildId: string, userId: string): Promise<void> {
	const access = await buildAccess(db, buildId, userId);
	if (!access) throw new ApiError(404, 'Not found');
	if (!access.canEdit) throw new ApiError(403, 'Your role cannot edit');
	if (access.kind !== 'draft') throw new ApiError(400, 'This is already a build');
	await mutateBuild(db, buildId, userId, async (tx) => {
		// The build lock is held: count on the workspace and kind the build has now, not on the pre-lock read
		// (a move or another promote may have run in between).
		const cur = await first(
			tx
				.select({ organizationId: builds.organizationId, kind: builds.kind })
				.from(builds)
				.where(eq(builds.id, buildId))
		);
		if (!cur) throw new ApiError(404, 'Not found');
		if (cur.kind !== 'draft') throw new ApiError(400, 'This is already a build');
		await assertUnder(tx, 'buildsPerWorkspace', () => countBuilds(tx, cur.organizationId), {
			userId,
			scope: cur.organizationId
		});
		await tx.update(builds).set({ kind: 'build', setupStep: 5 }).where(eq(builds.id, buildId));
		return { kind: 'build.promote', payload: {} };
	});
}

export async function setPartStatus(
	db: Db,
	buildId: string,
	userId: string,
	slug: string,
	body: unknown
): Promise<void> {
	if (!isObj(body) || !(PART_STATUSES as readonly unknown[]).includes(body.status))
		bad('status must be one of ' + PART_STATUSES.join(', '));
	const status = body.status as PartStatus;
	const printedOn = body.printedOn;
	if (printedOn !== undefined && status !== 'Printed')
		bad('printedOn only applies when restoring a part to Printed');
	await mutateBuild(db, buildId, userId, async (_tx, view, now) => {
		if (!hasPart(view, slug)) throw new ApiError(404, 'Unknown part');
		if (printedOn !== undefined && !validPrintedOn(printedOn, now))
			bad('printedOn must be a date (YYYY-MM-DD) between 2020-01-01 and today');
		return {
			kind: 'part.status',
			payload: { slug, from: view.state[slug].status, to: status },
			patches: setStatus(
				view,
				slug,
				status,
				now,
				typeof printedOn === 'string' ? { printedOn } : {}
			)
		};
	});
}

/** Longest part slug a request may name (as for run targets). */
const SLUG_MAX = 200;
/** Most slugs one skip / restore request may name. */
export const MAX_SKIP_SLUGS = 200;

/**
 * "Not printing" (skip) or bring back (restore) parts of a build, on the caller's transaction:
 * validates and writes `build_parts.skipped`, returns what changed, writes no activity row (the caller
 * does, see `skipParts`; a custom-piece upload that replaces kit parts calls this inside its own
 * mutation). Status, run history and the stored columns stay untouched: restoring brings the stored
 * status back, never a recompute from runs.
 *
 * - skip: slugs must be active parts of the build (kit or custom); one that is Printing or on a live
 *   printer job is refused with 409; one already skipped is ignored.
 * - restore: slugs must be in `view.skipped`; one that is active already is ignored.
 *
 * `view` is the view loaded before this change. `changed` is empty when nothing needed doing.
 */
export async function skipPartsTx(
	tx: DbOrTx,
	view: BuildView,
	slugs: unknown,
	skip: boolean,
	now: Date = new Date()
): Promise<{ changed: string[]; names: string[]; plate?: { number: number; name: string } }> {
	if (!Array.isArray(slugs) || slugs.length === 0 || slugs.length > MAX_SKIP_SLUGS)
		bad(`slugs must be a list of 1 to ${MAX_SKIP_SLUGS} parts`);
	const wanted = [...new Set(slugs as unknown[])];
	const skippedBy = new Map(view.skipped.map((s) => [s.slug, s]));
	const changed: string[] = [];
	for (const s of wanted) {
		if (typeof s !== 'string' || s.length > SLUG_MAX) bad('Unknown part');
		if (skip) {
			if (skippedBy.has(s)) continue;
			if (!hasPart(view, s)) bad('Unknown part');
			changed.push(s);
		} else {
			if (!skippedBy.has(s)) {
				if (!hasPart(view, s)) bad('Unknown part');
				continue;
			}
			changed.push(s);
		}
	}
	if (skip && changed.length) {
		const live = await livePrintingSlugs(tx, view.build.id);
		const nameOf = (s: string) => view.parts.find((p) => p.slug === s)?.name ?? s;
		for (const s of changed)
			if (view.state[s]?.status === 'Printing' || live.has(s))
				throw new ApiError(
					409,
					`${nameOf(s)} is printing right now. Take it off the printer first.`
				);
	}
	const named = (s: string) =>
		skip ? (view.parts.find((p) => p.slug === s)?.name ?? s) : (skippedBy.get(s)?.name ?? s);
	let plate: { number: number; name: string } | undefined;
	if (changed.length > 1) {
		const set = new Set(changed);
		if (skip) {
			const pl = view.plates.find(
				(x) => x.parts.length === set.size && x.parts.every((s) => set.has(s))
			);
			if (pl) plate = { number: pl.number, name: pl.name };
		} else {
			const first = skippedBy.get(changed[0]);
			const n = first?.plateNumber ?? null;
			if (n !== null) {
				const onPlate = view.skipped.filter((x) => x.plateNumber === n);
				if (onPlate.length === set.size && onPlate.every((x) => set.has(x.slug)))
					plate = { number: n, name: first?.plateName ?? '' };
			}
		}
	}
	if (changed.length)
		await applyPatches(
			tx,
			view.build.id,
			changed.map((slug) => ({ slug, skipped: skip })),
			now
		);
	return { changed, names: changed.map(named), ...(plate ? { plate } : {}) };
}

/**
 * Body `{ slugs, skip }`: mark parts "Not printing" (`skip: true`) or bring them back (`false`).
 * Editors and owners; drafts too (a part skipped in a draft is skipped when the draft is promoted).
 */
export async function skipParts(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown
): Promise<void> {
	if (!isObj(body) || typeof body.skip !== 'boolean') bad('skip must be true or false');
	const skip = body.skip;
	await mutateBuild(db, buildId, userId, async (tx, view, now) => {
		const r = await skipPartsTx(tx, view, body.slugs, skip, now);
		if (!r.changed.length) return { kind: skip ? 'part.skip' : 'part.restore', skip: true };
		return {
			kind: skip ? 'part.skip' : 'part.restore',
			payload: { slugs: r.changed, names: r.names, ...(r.plate ? { plate: r.plate } : {}) }
		};
	});
}

/** Upper bound for a typed part weight (all copies), in grams. */
export const MAX_PART_GRAMS = 20000;

/** Upper bound for the grams logged on one run (or one half of a split), in grams. */
export const MAX_RUN_GRAMS = 100000;
export const runGramsMessage = (field: string): string =>
	`${field} must be at most ${MAX_RUN_GRAMS} g`;

// Demo users may tick pieces on purpose: tracking mutations are open to the demo sandbox
// (`requireNotDemo` is only for uploads, printers, teams, invitations, gallery sharing and export).
export async function updatePart(
	db: Db,
	buildId: string,
	userId: string,
	slug: string,
	body: unknown
): Promise<void> {
	if (!isObj(body)) bad('Invalid body');
	await mutateBuild(db, buildId, userId, async (tx, view, now) => {
		if (!hasPart(view, slug)) throw new ApiError(404, 'Unknown part');
		const patch: PartPatch = { slug };
		// Ticking pieces by hand also settles a piece print under way (`setPieceTicks`).
		let ticked: PartPatch | null = null;
		if (body.comps !== undefined && body.comp !== undefined)
			bad('Send either comps or comp, not both');
		const nPieces = view.parts.find((p) => p.slug === slug)?.components.length ?? 0;
		let comps: Record<string, boolean> | null = null;
		if (body.comps !== undefined) {
			if (!isObj(body.comps)) bad('comps must be an object');
			const entries = Object.entries(body.comps);
			if (entries.length > MAX_PIECES) bad('comps lists too many pieces');
			comps = {};
			for (const [k, v] of entries) {
				if (typeof v !== 'boolean') bad('comps values must be booleans');
				// Only the part's own piece indexes are kept.
				if (/^\d+$/.test(k) && Number(k) < nPieces) comps[k] = v;
			}
		} else if (body.comp !== undefined) {
			// One piece changed: merged into the ticks as they are now (under the build lock).
			const c = body.comp;
			if (!isObj(c) || Object.keys(c).some((k) => k !== 'index' && k !== 'on'))
				bad('comp must be { index, on }');
			const index = c.index;
			if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= nPieces)
				bad('comp.index must be a piece of this part');
			if (typeof c.on !== 'boolean') bad('comp.on must be true or false');
			comps = mergePieceTick(view, slug, index as number, c.on);
		}
		if (comps) {
			// A piece a Success print log covers stays ticked: unticking it is refused.
			const locked = pieceTickError(view, slug, comps);
			if (locked) bad(locked);
			const kept = keepLoggedTicks(view, slug, comps);
			patch.comps = kept;
			ticked = setPieceTicks(view, slug, kept, now)[0] ?? null;
		}
		if (body.assigneeUserId !== undefined) {
			const a = body.assigneeUserId;
			if (a !== null && (typeof a !== 'string' || !view.members.some((m) => m.userId === a)))
				bad('assignee must be a team member');
			patch.assigneeUserId = a as string | null;
		}
		if (body.manualGrams !== undefined) {
			if (Object.keys(patch).length > 1) bad('Send the weight on its own');
			const g = body.manualGrams;
			if (
				g !== null &&
				(typeof g !== 'number' || !Number.isFinite(g) || g < 0 || g > MAX_PART_GRAMS)
			)
				bad(`manualGrams must be a number from 0 to ${MAX_PART_GRAMS}, or null`);
			// 0 or null clears the entry (a part with no weight is "unknown", never 0 g).
			const typed = g ? Math.round(g * 100) / 100 : null;
			if (typed === null && !view.state[slug].manualGrams)
				bad('No weight was entered for this part');
			patch.manualGrams = typed;
			return {
				kind: 'part.grams',
				payload: { slug, manualGrams: typed, ...(typed ? {} : { cleared: true }) },
				patches: [patch]
			};
		}
		if (Object.keys(patch).length === 1) bad('Nothing to update');
		void tx;
		const payload: Obj = { slug };
		if (patch.comps) payload.comps = true;
		if ('assigneeUserId' in patch) payload.assigneeUserId = patch.assigneeUserId;
		return { kind: 'part.update', payload, patches: [ticked ? { ...patch, ...ticked } : patch] };
	});
}

/**
 * A run time for all of a plate's parts is the plate's real time: keep it as the plate's manual time
 * too. A typed time ('user') always wins; a time read from a printer job ('printer') only fills a plate
 * that has no manual time or whose manual time also came from a printer. Part-subset and per-part-run
 * plates are left alone, and clearing a run time never clears the plate's. Returns the plate number
 * that was set, or null.
 */
export async function syncPlateTime(
	tx: DbOrTx,
	buildId: string,
	view: BuildView,
	slugs: string[],
	seconds: number | null,
	source: 'user' | 'printer'
): Promise<number | null> {
	if (!seconds || seconds <= 0) return null;
	const plate = view.plates.find(
		(p) => slugs.length > 0 && slugs.every((s) => p.parts.includes(s))
	);
	if (!plate || plate.perPartRuns || !plate.parts.every((s) => slugs.includes(s))) return null;
	const where = and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, plate.number));
	if (source === 'printer') {
		const cur = await first(
			tx
				.select({ s: buildPlates.manualEstSeconds, src: buildPlates.manualEstSource })
				.from(buildPlates)
				.where(where)
		);
		if (cur?.s && cur.src !== 'printer') return null;
	}
	await tx
		.update(buildPlates)
		.set({ manualEstSeconds: Math.round(seconds), manualEstSource: source })
		.where(where);
	return plate.number;
}

/**
 * Part slugs of a build that are on a printer job running right now (printing or paused).
 * Domain functions use it so a Failed/Partial log of an older attempt never takes a plate off
 * the printer that has been restarted. A job being confirmed has already ended, so it is
 * never in the set.
 */
export async function livePrintingSlugs(tx: DbOrTx, buildId: string): Promise<Set<string>> {
	const out = new Set<string>();
	const rows = await tx
		.select({ partSlugs: printerJobs.partSlugs })
		.from(printerJobs)
		.where(
			and(eq(printerJobs.buildId, buildId), inArray(printerJobs.status, ['printing', 'paused']))
		);
	for (const r of rows) for (const s of r.partSlugs ?? []) out.add(s);
	return out;
}

/**
 * The live job (printing/paused, linked to this build) that already covers `slugs`: the one
 * covering most of them, then the latest started. Gives its printer-derived start and, when the
 * printer's last status has both elapsed and remaining seconds, the total run time.
 */
async function liveJobStart(
	tx: DbOrTx,
	buildId: string,
	slugs: string[]
): Promise<LiveStart | null> {
	const rows = (
		await tx
			.select({
				startedAt: printerJobs.startedAt,
				partSlugs: printerJobs.partSlugs,
				lastStatus: printers.lastStatus
			})
			.from(printerJobs)
			.innerJoin(printers, eq(printers.id, printerJobs.printerId))
			.where(
				and(eq(printerJobs.buildId, buildId), inArray(printerJobs.status, ['printing', 'paused']))
			)
	)
		.map((j) => ({ ...j, n: (j.partSlugs ?? []).filter((s) => slugs.includes(s)).length }))
		.filter((j) => j.n > 0 && j.startedAt)
		.sort((a, b) => b.n - a.n || b.startedAt!.getTime() - a.startedAt!.getTime());
	const best = rows[0];
	if (!best) return null;
	const st = best.lastStatus ?? {};
	const total = sanePrintSeconds(st.elapsedSec, st.remainingSec);
	return { startedAt: best.startedAt!, runEstSeconds: total };
}

export async function printingAction(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown
): Promise<void> {
	if (!isObj(body)) bad('Invalid body');
	const action = body.action;
	if (!['start', 'stop', 'setStart', 'setEstimate', 'setPieces'].includes(action as string))
		bad('Unknown action');
	// Printers whose live job was unlinked by "Take off printer" (their Overview chooser reappears).
	const freed: { org: string; printerId: string }[] = [];
	await mutateBuild(db, buildId, userId, async (tx, view, now) => {
		const slugs = slugList(body.slugs, view);
		switch (action) {
			case 'start': {
				// Where it was started (a printer's name from "Where is it printing?"): remembered in the
				// activity row so the log sheet can prefill it and the sentence can say it.
				const printer = optStr(body.printer, 'printer', 100);
				// "Print some pieces…": only some pieces of one part are on this print.
				let comps: number[] | null = null;
				if (body.comps !== undefined && body.comps !== null) {
					if (slugs.length !== 1) bad('Pieces belong to a single part');
					const slug = slugs[0];
					const st = view.state[slug];
					if (st.status === 'Printing') bad('That part is already on the printer');
					if (st.status === 'Printed') bad('That part is already printed');
					assertPiecePlate(view, slug, null);
					comps = pieceList(body.comps, view, slug, 'start');
					// Every piece still to print is the whole-part print.
					if (comps.length === piecesLeft(view, slug).length) comps = null;
				}
				// A plate-level start: a part split over plates prints only this plate's pieces, and not
				// while another plate of the same part is on a printer (first version).
				const plateNumber = optNum(body.plateNumber, 'plateNumber') ?? null;
				if (plateNumber !== null) {
					if (!view.plates.some((p) => p.number === plateNumber)) bad('Unknown plate');
					for (const slug of slugs) {
						if (!platePieces(view, plateNumber, slug)) continue;
						const st = view.state[slug];
						if (st.status === 'Printing' && !betweenRuns(view, slug)) {
							const name = view.parts.find((p) => p.slug === slug)?.name ?? slug;
							const on = printingPieces(view, slug);
							const where = on
								? splitPlates(view, slug).find((p) =>
										platePieces(view, p, slug)!.some((i) => on.includes(i))
									)
								: null;
							bad(
								`${name} is already printing${where ? ` (plate ${where.number})` : ''}. Finish or take that print off the printer before starting plate ${plateNumber}.`
							);
						}
					}
				}
				return {
					kind: 'printing.start',
					payload: {
						slugs,
						// Only for a part split over plates: the sentence names the plate.
						...(plateNumber !== null && slugs.some((s) => platePieces(view, plateNumber, s))
							? { plateNumber }
							: {}),
						...(comps ? { comps } : {}),
						...(printer ? { printer } : {})
					},
					patches: startPrinting(
						view,
						slugs,
						now,
						await liveJobStart(tx, buildId, slugs),
						comps,
						plateNumber
					)
				};
			}
			case 'stop': {
				// The plate leaves the printer: a live job linked to these parts is no longer linked to
				// the plate (the printer is still printing), so it can be linked again from the Overview.
				const live = (
					await tx
						.select()
						.from(printerJobs)
						.where(
							and(
								eq(printerJobs.buildId, buildId),
								inArray(printerJobs.status, ['printing', 'paused'])
							)
						)
				).filter((j) => (j.partSlugs ?? []).some((s) => slugs.includes(s)));
				for (const j of live) {
					await tx
						.update(printerJobs)
						.set({ buildId: null, plateNumber: null, partSlugs: null, comps: null })
						.where(eq(printerJobs.id, j.id));
					freed.push({ org: view.build.organizationId, printerId: j.printerId });
				}
				return {
					kind: 'printing.stop',
					payload: { slugs, ...(live.length ? { unlinkedJobs: live.length } : {}) },
					patches: stopPrinting(view, slugs)
				};
			}
			case 'setPieces': {
				// "Change…" on a printing plate of copies (the tires): how many of them are on this print.
				// The count is resolved here against what is left now, "all of them" clears the list.
				if (slugs.length !== 1) bad('Pieces belong to a single part');
				const slug = slugs[0];
				const st = view.state[slug];
				if (st.status !== 'Printing' || betweenRuns(view, slug))
					bad('That part is not on the printer');
				const plate = view.plates.find((p) => p.parts.includes(slug));
				const c = plate ? copiesOnlyPart(view, plate.number) : null;
				if (!c) bad('A number of pieces only applies to a plate of identical copies');
				const n = body.count;
				if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > c.left.length)
					bad(`The number must be a whole number from 1 to ${c.left.length}`);
				const comps = n === c.left.length ? null : c.left.slice(0, n);
				// A running job linked to the part (or a finished one still waiting for its log) carries the same list.
				const jobs = (
					await tx.select().from(printerJobs).where(eq(printerJobs.buildId, buildId))
				).filter(
					(j) =>
						j.partSlugs?.length === 1 &&
						j.partSlugs[0] === slug &&
						(j.status === 'printing' || j.status === 'paused' || !j.runId)
				);
				for (const j of jobs) {
					await tx.update(printerJobs).set({ comps }).where(eq(printerJobs.id, j.id));
					// open Overview pages refresh their job list
					freed.push({ org: view.build.organizationId, printerId: j.printerId });
				}
				return {
					kind: 'printing.pieces',
					payload: { slugs, count: n, of: c.of },
					patches: [{ slug, printingComps: comps }]
				};
			}
			case 'setStart': {
				const when = typeof body.when === 'string' ? new Date(body.when) : null;
				if (!when || Number.isNaN(when.getTime())) bad('when must be an ISO date-time');
				return {
					kind: 'printing.setStart',
					payload: { slugs, when: when.toISOString() },
					patches: setPrintStart(view, slugs, when, now)
				};
			}
			default: {
				const seconds = optNum(body.seconds, 'seconds') ?? null;
				// A time a person types for a whole-plate run is the plate's real time: keep it as the
				// plate's manual time too (clearing the field leaves the plate's time alone).
				const synced = await syncPlateTime(tx, buildId, view, slugs, seconds, 'user');
				return {
					kind: 'printing.setEstimate',
					payload: { slugs, seconds, ...(synced ? { plateNumber: synced } : {}) },
					patches: setRunEstimate(view, slugs, seconds)
				};
			}
		}
	});
	for (const f of freed) emitPrinterEvent(f.org, { type: 'job', printerId: f.printerId });
}

export async function addRun(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown
): Promise<{ runId: string; runIds: string[] }> {
	if (!isObj(body)) bad('Invalid body');
	let ids = { runId: '', runIds: [] as string[] };
	await mutateBuild(db, buildId, userId, async (tx, view, now) => {
		const o = await runOutcome(tx, view, now, buildId, userId, body);
		ids = { runId: o.runId, runIds: o.runIds };
		return o.outcome;
	});
	return ids;
}

/** A Partial with per-part results (`body.split`): which parts printed OK, and the grams of each half. */
function splitRequest(
	view: BuildView,
	body: Obj,
	plateNumber: number | null
): { keptSlugs: string[]; keptGrams: number | null; lostGrams: number | null } | null {
	if (body.split === undefined || body.split === null) return null;
	if (!isObj(body.split)) bad('split must be an object');
	if (body.result !== 'Partial') bad('Per-part results belong to a Partial print');
	const plate = plateNumber === null ? null : view.plates.find((p) => p.number === plateNumber);
	if (!plate) bad('Per-part results need a plate');
	if (plate.perPartRuns || plate.runs > 1)
		bad('Per-part results are for single-run plates; log Success or Failed instead');
	return {
		keptSlugs: slugList(body.split.keptSlugs, view, 'keptSlugs'),
		keptGrams: optGrams(body.split.keptGrams, 'keptGrams') ?? null,
		lostGrams: optGrams(body.split.lostGrams, 'lostGrams') ?? null
	};
}

/**
 * Validate and write one run inside the caller's `mutateBuild` / `mutateBuildSystem` transaction (so
 * the caller can decide and write more, e.g. a printer job's `run_id`, atomically with the log).
 * `addRun` and `addRunsSystem` are this plus their own transaction.
 */
export async function runOutcome(
	tx: DbOrTx,
	view: BuildView,
	now: Date,
	buildId: string,
	userId: string | null,
	body: Obj
): Promise<{ runId: string; runIds: string[]; outcome: Outcome }> {
	{
		const plateNumber = optNum(body.plateNumber, 'plateNumber') ?? null;
		if (plateNumber !== null && !view.plates.some((p) => p.number === plateNumber))
			bad('Unknown plate');
		let partSlug = optStr(body.partSlug, 'partSlug', 200) ?? null;
		if (partSlug && !hasPart(view, partSlug)) bad('Unknown part');
		const partSlugs =
			body.partSlugs === undefined || body.partSlugs === null
				? null
				: slugList(body.partSlugs, view, 'partSlugs');
		if (plateNumber === null && !partSlug && !partSlugs) bad('A run needs a plate or a part');
		if (!(RUN_RESULTS as readonly unknown[]).includes(body.result)) bad('Unknown result');
		// A run on some pieces of one part ("Print some pieces…"): a subset run of that part.
		let comps: number[] | null = null;
		// Safety net for callers that do not know about pieces (a printer job finishing): a Success or
		// Failed run of a whole plate whose only part has a piece print on the printer is a run of
		// exactly those pieces, never a run of the whole part.
		if (
			(body.comps === undefined || body.comps === null) &&
			plateNumber !== null &&
			!partSlug &&
			!partSlugs &&
			(body.result === 'Success' || body.result === 'Failed') &&
			(body.split === undefined || body.split === null)
		) {
			const only = view.plates.find((p) => p.number === plateNumber)?.parts;
			const st = only?.length === 1 ? view.state[only[0]] : undefined;
			// Read against the current components: a stale list (the kit changed) is no piece print.
			const on = only?.length === 1 ? printingPieces(view, only[0]) : null;
			if (only && st?.status === 'Printing' && on && !pieceListError(view, only[0], on, 'log')) {
				partSlug = only[0];
				body = { ...body, comps: on };
			}
		}
		// A whole-plate Success or Failed log on a plate of copies of one part (the tires) always names its
		// pieces, "all that are left" included, so that a log without them can only be an old one
		// (`readLegacyRuns`: one of the plate's old several prints).
		if (
			(body.comps === undefined || body.comps === null) &&
			plateNumber !== null &&
			!partSlug &&
			!partSlugs &&
			(body.result === 'Success' || body.result === 'Failed') &&
			(body.split === undefined || body.split === null)
		) {
			const pl = view.plates.find((p) => p.number === plateNumber);
			const only = pl?.parts;
			const slug = only?.length === 1 ? only[0] : null;
			// A plate that prints several times counts whole runs, each covering its share of the pieces.
			if (
				slug &&
				!pl?.perPartRuns &&
				!(pl && pl.runs > 1) &&
				view.parts.find((p) => p.slug === slug)?.copies
			) {
				const left = piecesLeft(view, slug);
				if (view.state[slug]?.status !== 'Printed' && left.length) {
					partSlug = slug;
					body = { ...body, comps: left };
				}
			}
		}
		if (body.comps !== undefined && body.comps !== null) {
			const piece = (): number[] => {
				if (!partSlug) bad('Pieces need a part');
				if (partSlugs) bad('Pieces belong to a single part');
				if (body.split !== undefined && body.split !== null)
					bad('Per-part results do not apply to pieces');
				if (body.result === 'Partial') bad('Log Success or Failed for a piece print');
				assertPiecePlate(view, partSlug, plateNumber);
				return pieceList(body.comps, view, partSlug, 'log');
			};
			if (userId === null) {
				// A printer's log must not fail on a piece list that no longer fits (kit changed): it is
				// logged as a plain run of the part. Requests from people keep their 400.
				try {
					comps = piece();
				} catch (e) {
					if (!(e instanceof ApiError)) throw e;
				}
			} else comps = piece();
		}
		const split = splitRequest(view, body, plateNumber);
		const input: PrintRunInput = {
			plateNumber,
			partSlug,
			partSlugs,
			...(comps ? { comps } : {}),
			date: dateStr(body.date, 'date'),
			result: body.result as PrintRunInput['result'],
			grams: optGrams(body.grams, 'grams') ?? null,
			hours: optNum(body.hours, 'hours') ?? null,
			printer: optStr(body.printer, 'printer', 100) ?? null,
			note: typeof body.note === 'string' ? body.note.slice(0, RUN_NOTE_MAX) : ''
		};
		const targets = runTargets(view, input);
		// The run's planned time: the live job's, else (a whole-plate print on a named workspace printer)
		// that printer's own figure for the plate, so pace compares like with like.
		const plannedSeconds =
			targets.map((s) => view.state[s]?.runEstSeconds).find((v): v is number => !!v) ??
			(plateNumber !== null && !partSlug && !comps
				? figureSecondsFor(view, plateNumber, input.printer)
				: null);
		const live = await livePrintingSlugs(tx, buildId);
		const insert = async (r: PrintRunInput, estSeconds: number | null): Promise<string> => {
			await assertRunRoom(tx, buildId);
			const row = await one(
				tx
					.insert(printRuns)
					.values({
						buildId,
						plateNumber: r.plateNumber,
						partSlug: r.partSlug,
						partSlugs: r.partSlugs,
						comps: r.comps?.length ? r.comps : null,
						date: r.date,
						result: r.result,
						grams: r.grams,
						hours: r.hours,
						estSeconds,
						printer: r.printer,
						userId,
						note: r.note
					})
					.returning({ id: printRuns.id })
			);
			return row.id;
		};
		const auto = userId === null ? { auto: true } : {};

		if (split) {
			if (split.keptSlugs.some((s) => !targets.includes(s)))
				bad('A ticked part is not part of this print');
			const runs = splitPartial(view, input, split, plannedSeconds);
			if (!runs) bad('Tick at least one part that printed OK and leave at least one that did not');
			const keptId = await insert(runs.kept, runs.kept.estSeconds);
			const lostId = await insert(runs.lost, runs.lost.estSeconds);
			const grams =
				split.keptGrams === null && split.lostGrams === null
					? null
					: (split.keptGrams ?? 0) + (split.lostGrams ?? 0);
			return {
				runId: keptId,
				runIds: [keptId, lostId],
				outcome: {
					kind: 'run.add',
					payload: {
						runId: keptId,
						runIds: [keptId, lostId],
						plateNumber,
						partSlug: null,
						partSlugs: targets,
						grams,
						result: 'Partial',
						split: true,
						kept: runs.keptSlugs,
						lost: runs.lostSlugs,
						keptGrams: split.keptGrams,
						lostGrams: split.lostGrams,
						...(input.printer ? { printer: input.printer } : {}),
						...auto
					},
					patches: [
						...applyRun(view, runs.kept, now, { livePrinting: live }),
						...applyRun(view, runs.lost, now, { livePrinting: live })
					]
				}
			};
		}

		// A plate print that carries a split part is logged as piece runs of that plate's pieces (plus
		// one plate run for its other parts), with explicit piece lists (see `expandPlateRun`).
		const rows = expandPlateRun(view, input);
		const ids: string[] = [];
		for (const [i, r] of rows.entries()) ids.push(await insert(r, i === 0 ? plannedSeconds : null));
		const runId = ids[0];
		return {
			runId,
			runIds: ids,
			outcome: {
				kind: 'run.add',
				payload: {
					runId,
					...(ids.length > 1 ? { runIds: ids } : {}),
					plateNumber,
					partSlug: rows.length === 1 ? rows[0].partSlug : partSlug,
					partSlugs: rows.length === 1 ? rows[0].partSlugs : partSlugs,
					...(rows.length === 1 && rows[0].comps?.length
						? { comps: rows[0].comps }
						: comps
							? { comps }
							: {}),
					grams: input.grams,
					result: input.result,
					...auto
				},
				patches: rows.flatMap((r) => applyRun(view, r, now, { livePrinting: live }))
			}
		};
	}
}

export async function deleteRun(
	db: Db,
	buildId: string,
	userId: string,
	runId: string,
	opts: { recompute?: boolean } = {}
): Promise<void> {
	await mutateBuild(db, buildId, userId, async (tx, view) => {
		const r = await first(
			tx
				.select()
				.from(printRuns)
				.where(and(eq(printRuns.id, runId), eq(printRuns.buildId, buildId)))
		);
		if (!r) throw new ApiError(404, 'Run not found');
		await tx.delete(printRuns).where(eq(printRuns.id, runId));
		const livePrinting = opts.recompute === false ? null : await livePrintingSlugs(tx, buildId);
		const patches =
			opts.recompute === false || !livePrinting
				? []
				: recomputeParts(
						view,
						view.runs.filter((x) => x.id !== runId),
						runTargets(view, runFromRow(r)),
						{ livePrinting }
					);
		return {
			kind: 'run.delete',
			payload: {
				runId,
				plateNumber: r.plateNumber,
				partSlug: r.partSlug,
				...(r.comps?.length ? { comps: r.comps } : {}),
				result: r.result,
				recomputed: recomputedList(view, patches)
			},
			patches
		};
	});
}

export async function updatePlate(
	db: Db,
	buildId: string,
	userId: string,
	number: number,
	body: unknown
): Promise<void> {
	if (!isObj(body)) bad('Invalid body');
	if (body.runs !== undefined) {
		if (Object.keys(body).length > 1) bad('Send the number of prints on its own');
		return setPlateRuns(db, buildId, userId, number, body.runs);
	}
	await mutateBuild(db, buildId, userId, async (tx, view) => {
		const plate = view.plates.find((p) => p.number === number);
		if (!plate) throw new ApiError(404, 'Unknown plate');
		const set: Partial<typeof buildPlates.$inferInsert> = {};
		const g = optNum(body.slicerGrams, 'slicerGrams');
		if (g !== undefined && g !== null && g > MAX_PART_GRAMS)
			bad(`slicerGrams must be at most ${MAX_PART_GRAMS}`);
		if (g !== undefined) set.slicerGrams = g;
		if (body.manualEstSeconds !== undefined) {
			const m = body.manualEstSeconds;
			if (m !== null && (typeof m !== 'number' || !Number.isInteger(m) || m < 0))
				bad('manualEstSeconds must be a whole number of seconds >= 0, or null');
			set.manualEstSeconds = m === 0 ? null : (m as number | null);
			set.manualEstSource = set.manualEstSeconds ? 'user' : null;
		}
		if (body.slicerByPart !== undefined) {
			if (!isObj(body.slicerByPart)) bad('slicerByPart must be an object');
			const m: Record<string, number> = {};
			for (const [k, v] of Object.entries(body.slicerByPart)) {
				if (!plate.parts.includes(k)) bad('Part is not on this plate');
				if (v === null) continue; // null clears the entry
				if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX_PART_GRAMS)
					bad(`Grams must be between 0 and ${MAX_PART_GRAMS}`);
				m[k] = v;
			}
			set.slicerByPart = m;
		}
		if (!Object.keys(set).length) bad('Nothing to update');
		// Grams typed here are the maker's own entry; clearing them clears the source too.
		if (set.slicerGrams !== undefined || set.slicerByPart !== undefined) {
			const typed =
				(set.slicerGrams ?? 0) > 0 || Object.values(set.slicerByPart ?? {}).some((v) => v > 0);
			set.slicerGramsSource = typed ? 'user' : null;
		}
		await tx
			.update(buildPlates)
			.set(set)
			.where(and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, number)));
		const shown: Record<string, unknown> = { ...set };
		delete shown.slicerGramsSource;
		return { kind: 'plate.slicer', payload: { number, ...shown } };
	});
}

/** Round to `d` decimals (per-print figures stay readable; the totals move by less than a rounding step). */
const roundTo = (v: number, d: number): number => Math.round(v * 10 ** d) / 10 ** d;

/**
 * Set how many prints a plate takes ("Number of prints for this plate"). The plate's total time and
 * grams stay: every per-print figure stored on the row (file or profile time, a manual time, typed or
 * file grams, grams by color) becomes total / new count; figures derived from totals (learned times,
 * part weights) follow on their own. Logged whole-plate successes count toward the new number (the
 * minimum is `minPlateRuns`); part statuses are replayed (`plateRunsPatches`). The kit's run note
 * stops showing once the count differs from the template's (see `loadBuildView`).
 * Refused (409) per `plateRunsBlocker`, and while a live printer job is on the plate. Everything that
 * decides the answer (logged prints, parts on a printer, the stored row) is read under the build lock
 * `mutateBuild` holds.
 */
async function setPlateRuns(
	db: Db,
	buildId: string,
	userId: string,
	number: number,
	value: unknown
): Promise<void> {
	if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_RUNS)
		bad(`runs must be a whole number from 1 to ${MAX_RUNS}`);
	const runs = value;
	await mutateBuild(db, buildId, userId, async (tx, view) => {
		const plate = view.plates.find((p) => p.number === number);
		if (!plate) throw new ApiError(404, 'Unknown plate');
		const live = await livePrintingSlugs(tx, buildId);
		const linked = await first(
			tx
				.select({ id: printerJobs.id })
				.from(printerJobs)
				.where(
					and(
						eq(printerJobs.buildId, buildId),
						eq(printerJobs.plateNumber, number),
						inArray(printerJobs.status, ['printing', 'paused'])
					)
				)
		);
		const why = linked
			? 'A printer is printing this plate now. Change the number of prints after it.'
			: plateRunsBlocker(view, plate, live);
		if (why) throw new ApiError(409, why);
		if (runs === plate.runs) return { kind: 'plate.runs', skip: true };
		const min = minPlateRuns(view, plate);
		if (runs < min) {
			const n = plateWholeWins(view, plate);
			bad(
				`This plate has ${n} print${n === 1 ? '' : 's'} logged, so it needs at least ${min}. Delete a log first to go lower.`
			);
		}
		const row = await first(
			tx
				.select()
				.from(buildPlates)
				.where(and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, number)))
		);
		if (!row) throw new ApiError(404, 'Unknown plate');
		const k = row.runs / runs;
		const scale = (rec: Record<string, number> | null) =>
			Object.fromEntries(Object.entries(rec ?? {}).map(([r, g]) => [r, roundTo(g * k, 2)]));
		// A per-print figure may never pass the limits a typed one has: refuse (clamping would change the total).
		const grams = [
			row.slicerGrams ?? 0,
			...Object.values(row.slicerByPart ?? {}),
			...Object.values(row.filamentGrams ?? {})
		];
		const secs = [row.estSeconds ?? 0, row.manualEstSeconds ?? 0];
		if (grams.some((g) => g * k > MAX_PART_GRAMS))
			bad(
				`The plate's grams per print would pass ${MAX_PART_GRAMS} g with ${runs} print${runs === 1 ? '' : 's'}. Choose a higher number.`
			);
		if (secs.some((x) => x * k > MAX_PRINT_SECONDS))
			bad(
				`The plate's time per print would pass 30 days with ${runs} print${runs === 1 ? '' : 's'}. Choose a higher number.`
			);
		await tx
			.update(buildPlates)
			.set({
				runs,
				estSeconds: row.estSeconds ? Math.max(1, Math.round(row.estSeconds * k)) : row.estSeconds,
				manualEstSeconds: row.manualEstSeconds
					? Math.max(1, Math.round(row.manualEstSeconds * k))
					: row.manualEstSeconds,
				slicerGrams: row.slicerGrams ? roundTo(row.slicerGrams * k, 2) : row.slicerGrams,
				slicerByPart: scale(row.slicerByPart),
				filamentGrams: scale(row.filamentGrams)
			})
			.where(and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, number)));
		const patches = plateRunsPatches(view, number, runs, { livePrinting: live });
		return {
			kind: 'plate.runs',
			payload: { number, from: plate.runs, to: runs, recomputed: recomputedList(view, patches) },
			patches
		};
	});
}

export async function updateFilament(
	db: Db,
	buildId: string,
	userId: string,
	role: string,
	body: unknown
): Promise<void> {
	if (!isObj(body)) bad('Invalid body');
	await mutateBuild(db, buildId, userId, async (tx, view) => {
		if (!view.filaments.some((f) => f.key === role)) throw new ApiError(404, 'Unknown filament');
		const set: Partial<typeof buildFilaments.$inferInsert> = {};
		if (body.spools !== undefined) {
			if (
				typeof body.spools !== 'number' ||
				!Number.isFinite(body.spools) ||
				body.spools < 0 ||
				body.spools > 99
			)
				bad('spools must be a number from 0 to 99');
			set.spools = Math.round(body.spools * 100) / 100;
		}
		for (const f of ['name', 'material'] as const) {
			if (body[f] === undefined) continue;
			if (
				typeof body[f] !== 'string' ||
				!(body[f] as string).trim() ||
				(body[f] as string).length > SPOOL_NAME_MAX
			)
				bad(`${f} must be a non-empty string`);
			set[f] = (body[f] as string).trim();
		}
		if (body.hex !== undefined) {
			if (typeof body.hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(body.hex))
				bad('hex must be like #1a2b3c');
			set.hex = body.hex.toLowerCase();
		}
		if (!Object.keys(set).length) bad('Nothing to update');
		const current = view.filaments.find((f) => f.key === role)!;
		if (set.material !== undefined && set.material !== current.material) {
			const msg = slotMaterialClashMessage(
				slotMaterialClashes(view.allParts, effectivePartRoles(view), [
					{ ...current, name: set.name ?? current.name, material: set.material }
				])
			);
			if (msg) bad(msg);
		}
		await tx
			.update(buildFilaments)
			.set(set)
			.where(and(eq(buildFilaments.buildId, buildId), eq(buildFilaments.roleKey, role)));
		const onlySpools = Object.keys(set).length === 1 && 'spools' in set;
		return { kind: onlySpools ? 'filament.spools' : 'filament.update', payload: { role, ...set } };
	});
}

/** Most runs one undo may remove (a Partial's two halves, with room to spare). */
const MAX_UNDO_RUNS = 10;

/**
 * Undo a just-logged run: delete it and put the targeted parts back to the state the client
 * saw before logging. Only parts that run affects may be restored. A Partial with per-part
 * results made two runs: `body.runIds` names all of them and one undo removes both (one
 * `run.undo` row). Ids that are no longer in this build are skipped; none left is a 404.
 */
export async function undoRun(
	db: Db,
	buildId: string,
	userId: string,
	runId: string,
	body: unknown
): Promise<string[]> {
	if (!isObj(body) || !Array.isArray(body.parts)) bad('parts must be an array');
	const rawParts = body.parts as unknown[];
	if (rawParts.length > 100) bad('Too many parts');
	let extra: string[] = [];
	if (body.runIds !== undefined) {
		if (!Array.isArray(body.runIds) || body.runIds.length > MAX_UNDO_RUNS)
			bad(`runIds must be a list of at most ${MAX_UNDO_RUNS} run ids`);
		if (body.runIds.some((x) => typeof x !== 'string' || !x || x.length > 100))
			bad('runIds must be strings');
		extra = body.runIds as string[];
	}
	const wanted = [...new Set([runId, ...extra])];
	if (wanted.length > MAX_UNDO_RUNS) bad(`At most ${MAX_UNDO_RUNS} runs can be undone at once`);
	let removed: string[] = [];
	await mutateBuild(db, buildId, userId, async (tx, view) => {
		const rows = (
			await tx
				.select()
				.from(printRuns)
				.where(and(inArray(printRuns.id, wanted), eq(printRuns.buildId, buildId)))
		).sort((a, b) => wanted.indexOf(a.id) - wanted.indexOf(b.id));
		if (!rows.length) throw new ApiError(404, 'Run not found');
		const r = rows[0];
		const allowed = [
			...new Set(
				rows.flatMap((x) =>
					runTargets(view, {
						plateNumber: x.plateNumber,
						partSlug: x.partSlug,
						partSlugs: x.partSlugs,
						date: x.date,
						result: x.result as PrintRunInput['result'],
						grams: x.grams,
						hours: x.hours,
						printer: x.printer,
						note: x.note
					})
				)
			)
		];
		const patches: PartPatch[] = [];
		const live = await livePrintingSlugs(tx, buildId);
		for (const raw of rawParts) {
			if (!isObj(raw) || typeof raw.slug !== 'string') bad('Invalid part snapshot');
			const slug = raw.slug;
			// With a sibling already gone, its parts are no longer ours to restore: skip them.
			if (rows.length < wanted.length && !allowed.includes(slug)) continue;
			if (!allowed.includes(slug) || !hasPart(view, slug)) bad('Part is not affected by this run');
			// Printing again on a live job: the snapshot is of an older attempt, keep the live state.
			const keep = live.has(slug) && view.state[slug].status === 'Printing';
			if (!(PART_STATUSES as readonly unknown[]).includes(raw.status)) bad('Invalid status');
			const startedAt = raw.startedAt ?? null;
			if (
				startedAt !== null &&
				(typeof startedAt !== 'string' || Number.isNaN(Date.parse(startedAt)))
			)
				bad('Invalid startedAt');
			const printedOn = raw.printedOn ?? null;
			if (printedOn !== null) dateStr(printedOn, 'printedOn');
			const runEstSeconds = optNum(raw.runEstSeconds, 'runEstSeconds') ?? null;
			if (!isObj(raw.comps)) bad('comps must be an object');
			const entries = Object.entries(raw.comps);
			if (entries.length > MAX_PIECES) bad('comps lists too many pieces');
			const nPieces = view.parts.find((p) => p.slug === slug)?.components.length ?? 0;
			const comps: Record<string, boolean> = {};
			for (const [k, v] of entries) {
				if (typeof v !== 'boolean') bad('comps values must be booleans');
				// Only the part's own piece indexes are kept.
				if (/^\d+$/.test(k) && Number(k) < nPieces) comps[k] = v;
			}
			// The piece list the part had (null/absent = a whole-part print or nothing on the printer).
			let printingComps: number[] | null = null;
			if (raw.printingComps !== undefined && raw.printingComps !== null) {
				const pc = raw.printingComps;
				if (
					!Array.isArray(pc) ||
					pc.length > MAX_PIECES ||
					pc.some((i) => typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= nPieces) ||
					new Set(pc).size !== pc.length
				)
					bad('Invalid printingComps');
				printingComps = pc.length ? [...(pc as number[])].sort((a, b) => a - b) : null;
			}
			if (keep) continue;
			const carried = carryLogTicks(view.state[slug], comps);
			patches.push({
				slug,
				status: raw.status as PartStatus,
				startedAt: startedAt as string | null,
				printedOn: printedOn as string | null,
				runEstSeconds,
				comps,
				printingComps: raw.status === 'Printing' ? printingComps : null,
				// The record of an earlier whole-plate log's ticks stays for the pieces still ticked.
				...(carried ? { logTicks: carried } : {})
			});
		}
		removed = rows.map((x) => x.id);
		await tx.delete(printRuns).where(inArray(printRuns.id, removed));
		// Two rows of different results are a Partial's halves; equal results are one plate print
		// logged as a plate run plus piece runs of a split part.
		const split = rows.length > 1 && rows.some((x) => x.result !== rows[0].result);
		return {
			kind: 'run.undo',
			payload: split
				? {
						runId: r.id,
						runIds: removed,
						plateNumber: r.plateNumber,
						partSlug: null,
						partSlugs: allowed,
						result: 'Partial',
						split: true
					}
				: rows.length > 1
					? {
							runId: r.id,
							runIds: removed,
							plateNumber: r.plateNumber,
							partSlug: null,
							partSlugs: allowed,
							result: r.result
						}
					: {
							runId: r.id,
							plateNumber: r.plateNumber,
							partSlug: r.partSlug,
							partSlugs: r.partSlugs,
							...(r.comps?.length ? { comps: r.comps } : {}),
							result: r.result
						},
			patches
		};
	});
	return removed;
}

/**
 * Move a build from the owner's personal workspace into a chapter. Owner of the
 * source (the personal workspace) and editor or owner of the target chapter.
 */
export async function moveBuild(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown
): Promise<void> {
	if (!isObj(body) || typeof body.organizationId !== 'string' || !body.organizationId)
		bad('organizationId is required');
	const targetId = body.organizationId as string;
	const access = await buildAccess(db, buildId, userId);
	if (!access) throw new ApiError(404, 'Not found');
	await requireOwner(db, access.organizationId, userId);
	await requireEditor(db, targetId, userId);
	if (targetId === access.organizationId) bad('The build is already there');
	if (!(await isPersonalOrg(db, access.organizationId)))
		bad('Only builds in My builds can be moved to a team');
	if (await isPersonalOrg(db, targetId)) bad('Pick a team to move the build to');
	const now = new Date();
	const target = await first(
		db.select({ name: organization.name }).from(organization).where(eq(organization.id, targetId))
	);
	await db.transaction(async (tx) => {
		// The build's own lock first (as `mutateBuild`, `saveToLibrary` and `refreshLibraryPiece` take it): a
		// save of one of its custom pieces to the old workspace's library cannot slip in between the move and
		// the clearing of the pieces' saved-part links below.
		await advisoryLock(tx, `build:${buildId}`);
		// Decide on what the build is now, not on what the pre-lock read saw: a move or a promote that held
		// the lock first may have changed its workspace or kind.
		const cur = await first(
			tx
				.select({ organizationId: builds.organizationId, kind: builds.kind })
				.from(builds)
				.where(eq(builds.id, buildId))
		);
		if (!cur) throw new ApiError(404, 'Not found');
		if (cur.organizationId === targetId) bad('The build is already there');
		if (!(await isPersonalOrg(tx, cur.organizationId)))
			bad('Only builds in My builds can be moved to a team');
		// A draft does not count toward a workspace's builds; a tracked build does.
		if (cur.kind !== 'draft')
			await assertUnder(tx, 'buildsPerWorkspace', () => countBuilds(tx, targetId), {
				userId,
				scope: targetId
			});
		await tx.update(builds).set({ organizationId: targetId }).where(eq(builds.id, buildId));
		// Pins (and per-printer figures) point at the old workspace's printers. Old unpinned rows (the
		// retired "Accept plan") are never read and never deleted.
		await tx
			.delete(buildPlatePlans)
			.where(and(eq(buildPlatePlans.buildId, buildId), eq(buildPlatePlans.pinned, true)));
		await tx.delete(buildPlatePrinterFigures).where(eq(buildPlatePrinterFigures.buildId, buildId));
		// Saved parts belong to a workspace: a piece's link to one does not follow the build.
		await tx
			.update(buildCustomPieces)
			.set({ libraryId: null })
			.where(eq(buildCustomPieces.buildId, buildId));
		// A kit copy owned by the personal workspace stays behind: the build goes back to the base kit.
		const tpl = await first(
			tx.select({ id: builds.templateId }).from(builds).where(eq(builds.id, buildId))
		);
		if (tpl) await repointBuildsOffTemplates(tx, [tpl.id]);
		await tx.insert(activity).values({
			buildId,
			userId,
			kind: 'build.move',
			payload: { from: cur.organizationId, to: targetId, toName: target?.name ?? null },
			at: now
		});
	});
	await publish(db, buildId, userId, 'build.move', now);
}

type RunRow = typeof printRuns.$inferSelect;

function runFromRow(r: RunRow): PrintRun {
	return {
		id: r.id,
		plateNumber: r.plateNumber,
		partSlug: r.partSlug,
		partSlugs: r.partSlugs ?? null,
		comps: r.comps?.length ? r.comps : null,
		date: r.date,
		result: r.result as PrintRun['result'],
		grams: r.grams,
		hours: r.hours,
		printer: r.printer,
		userId: r.userId,
		userName: null,
		note: r.note
	};
}

/** `[{ slug, from, to }]` for the patches that change a part's status (activity payload). */
function recomputedList(view: BuildView, patches: PartPatch[]) {
	return patches
		.filter((p) => p.status !== undefined && p.status !== view.state[p.slug]?.status)
		.map((p) => ({ slug: p.slug, from: view.state[p.slug].status, to: p.status as PartStatus }));
}

/**
 * Correct a past print log. Changing result, part or date re-derives the status of the
 * parts the run (before and after the edit) targets; grams, hours and note never do.
 */
export async function updateRun(
	db: Db,
	buildId: string,
	userId: string,
	runId: string,
	body: unknown
): Promise<void> {
	if (!isObj(body)) bad('Invalid body');
	await mutateBuild(db, buildId, userId, async (tx, view) => {
		const row = await first(
			tx
				.select()
				.from(printRuns)
				.where(and(eq(printRuns.id, runId), eq(printRuns.buildId, buildId)))
		);
		if (!row) throw new ApiError(404, 'Run not found');
		const old = runFromRow(row);
		const set: Partial<typeof printRuns.$inferInsert> = {};
		const changed: Obj = {};
		if (body.date !== undefined) {
			set.date = dateStr(body.date, 'date');
			changed.date = set.date;
		}
		if (body.result !== undefined) {
			if (!(RUN_RESULTS as readonly unknown[]).includes(body.result)) bad('Unknown result');
			set.result = body.result as string;
			changed.result = set.result;
		}
		if (body.grams !== undefined) {
			set.grams = optGrams(body.grams, 'grams') ?? null;
			changed.grams = set.grams;
		}
		if (body.hours !== undefined) {
			set.hours = optNum(body.hours, 'hours') ?? null;
			changed.hours = set.hours;
		}
		if (body.note !== undefined) {
			if (typeof body.note !== 'string') bad('note must be a string');
			set.note = body.note.slice(0, RUN_NOTE_MAX);
			changed.note = true;
		}
		if (body.printer !== undefined) {
			set.printer = optStr(body.printer, 'printer', 100) ?? null;
			changed.printer = true;
		}
		if (body.partSlug !== undefined) {
			const s = optStr(body.partSlug, 'partSlug', 200) ?? null;
			if (old.comps?.length && s !== old.partSlug)
				bad('A print of some pieces belongs to its part; delete the log and log it again');
			if (s && !hasPart(view, s)) bad('Unknown part');
			if (s === null && old.plateNumber === null) bad('A part log needs a part');
			const pl =
				old.plateNumber === null ? null : view.plates.find((x) => x.number === old.plateNumber);
			if (s && pl && !pl.parts.includes(s)) bad('Part is not on this plate');
			set.partSlug = s;
			changed.newPartSlug = s;
		}
		if (!Object.keys(set).length) bad('Nothing to update');
		await tx.update(printRuns).set(set).where(eq(printRuns.id, runId));

		const next: PrintRun = { ...old, ...(set as Partial<PrintRun>) };
		let patches: PartPatch[] = [];
		if ('result' in set || 'partSlug' in set || 'date' in set) {
			const runs = view.runs
				.map((r) => (r.id === runId ? { ...next, userName: r.userName } : r))
				.sort((a, b) => (a.date === b.date ? (a.id < b.id ? -1 : 1) : a.date < b.date ? -1 : 1));
			const slugs = [...new Set([...runTargets(view, old), ...runTargets(view, next)])];
			patches = recomputeParts(view, runs, slugs, {
				livePrinting: await livePrintingSlugs(tx, buildId)
			});
		}
		return {
			kind: 'run.update',
			payload: {
				runId,
				plateNumber: next.plateNumber,
				partSlug: next.partSlug,
				partSlugs: next.partSlugs,
				...(next.comps?.length ? { comps: next.comps } : {}),
				...changed,
				recomputed: recomputedList(view, patches)
			},
			patches
		};
	});
}

/**
 * Switch a build's choice for one variant group. Progress rows of the options not
 * chosen stay in the database, so switching back restores them.
 */
export async function setVariant(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown
): Promise<void> {
	if (!isObj(body) || typeof body.group !== 'string' || typeof body.option !== 'string')
		bad('group and option are required');
	const { group, option } = body as { group: string; option: string };
	await mutateBuild(db, buildId, userId, async (tx, view) => {
		const g = view.variantGroups.find((x) => x.key === group);
		if (!g) bad('Unknown variant group');
		const o = g.options.find((x) => x.key === option);
		if (!o) bad('Unknown option');
		const from = view.variantChoices[group];
		if (from === option) bad('Already selected');
		const choices = { ...view.variantChoices, [group]: option };
		await tx.update(builds).set({ variantChoices: choices }).where(eq(builds.id, buildId));
		return {
			kind: 'build.variant',
			payload: { group, groupName: g.name, from, to: option, toName: o.name }
		};
	});
}

/**
 * `PUT /plan/assign`: pin plates to a workspace printer (`printerId: null` or `pinned: false` takes the pin
 * off). A label only; nothing is sent to a printer. Drafts are refused by `draftAllows` (the kind is not a
 * draft kind).
 */
export async function assignPlanned(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown
): Promise<void> {
	await mutateBuild(db, buildId, userId, async (tx, view, now) => {
		const done = await assignPlan(tx, view, userId, now, body);
		if (!done) return { kind: 'plan.assign', skip: true };
		return { kind: 'plan.assign', payload: { ...done } };
	});
}

/**
 * `PUT /plates/[number]/printer-time`: a typed time and/or grams of one plate on one workspace printer
 * (`seconds: null` clears it). Never replaces plates, so allowed while printing; drafts are refused.
 */
export async function setPlanTime(
	db: Db,
	buildId: string,
	userId: string,
	plateNumber: number,
	body: unknown
): Promise<void> {
	await mutateBuild(db, buildId, userId, async (tx, view, now) => {
		const done = await setPlateTime(tx, view, now, plateNumber, body);
		if (!done) return { kind: 'plan.time', skip: true };
		return { kind: 'plan.time', payload: { ...done } };
	});
}

/**
 * Set (or clear with `null`) the printer a build is planned for: `{ printer: BuildPrinter | null }`.
 * Editors and owners. Arranged plates are re-arranged for the new bed by `mutateBuild`
 * unless print logs hang on plates.
 */
export async function setPrinter(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown
): Promise<void> {
	if (!isObj(body) || !('printer' in body))
		bad('printer is required (an object, or null to clear)');
	let printer: BuildPrinter | null = null;
	if (body.printer !== null) {
		try {
			printer = parsePrinter(body.printer);
		} catch (e) {
			bad((e as Error).message);
		}
	}
	await mutateBuild(db, buildId, userId, async (tx) => {
		await tx.update(builds).set({ printer }).where(eq(builds.id, buildId));
		return {
			kind: 'build.printer',
			payload: printer
				? { name: printer.name, bedX: printer.bedX, bedY: printer.bedY, mmSlots: printer.mmSlots }
				: { name: null }
		};
	});
}

// ---- Milestone 7: printer jobs (appended)

/**
 * Like `mutateBuild` for changes the server makes on its own (a printer finished a job):
 * no permission check, the activity row has no user. `viewAs` is any member of the team and
 * is only used to load the view. `payload.by` names the source for the activity sentence.
 */
export async function mutateBuildSystem(
	db: Db,
	buildId: string,
	viewAs: string,
	by: string,
	fn: (tx: Tx, view: BuildView, now: Date) => Outcome | Promise<Outcome>
): Promise<Outcome> {
	const now = new Date();
	let org = '';
	const out = await db.transaction(async (tx) => {
		await advisoryLock(tx, `build:${buildId}`);
		const view = await loadBuildViewPinned(tx, buildId, viewAs);
		if (!view) throw new ApiError(404, 'Not found');
		org = view.build.organizationId;
		const o = await fn(tx, view, now);
		if (o.skip) return o;
		if (view.build.kind === 'draft' && !draftAllows(o.kind))
			throw new ApiError(400, 'Drafts have no build tracking. Make it a build first.');
		if (o.patches?.length) await applyPatches(tx, buildId, o.patches, now);
		if (REARRANGE_KINDS.has(o.kind)) await autoRearrangeBuild(tx, buildId, viewAs);
		const reopened = await reopenFinished(tx, buildId, viewAs, view);
		await tx.insert(activity).values({
			buildId,
			userId: null,
			kind: o.kind,
			payload: { ...(o.payload ?? {}), ...(reopened ? { reopened: true } : {}), by },
			at: now
		});
		await pruneActivity(tx, buildId);
		return o;
	});
	if (!out.skip) {
		clearPlanUnitsCache(org); // after the commit, never inside the transaction
		emitBuildEvent(buildId, { type: 'changed', kind: out.kind, by, at: now.toISOString() });
	}
	return out;
}

/**
 * Log a run on behalf of a printer (auto-log of a finished job). `body` may carry `split` like the
 * user route does. Returns the run id (the printed half of a split) and every id created.
 */
export async function addRunsSystem(
	db: Db,
	buildId: string,
	viewAs: string,
	by: string,
	body: Obj
): Promise<{ runId: string; runIds: string[] }> {
	let ids = { runId: '', runIds: [] as string[] };
	await mutateBuildSystem(db, buildId, viewAs, by, async (tx, view, now) => {
		const o = await runOutcome(tx, view, now, buildId, null, body);
		ids = { runId: o.runId, runIds: o.runIds };
		return o.outcome;
	});
	return ids;
}

/** `addRunsSystem` for callers that only need the (first) run id. */
export async function addRunSystem(
	db: Db,
	buildId: string,
	viewAs: string,
	by: string,
	body: Obj
): Promise<string> {
	return (await addRunsSystem(db, buildId, viewAs, by, body)).runId;
}

/** Most "added a spool" entries one color keeps. */
export const MAX_SPOOL_ADDS = 100;

/**
 * Add a spool to a color slot's stock (`{ kg, note? }`): kg from 0.01 to 99 (rounded to 2
 * decimals), note up to 200 characters, at most `MAX_SPOOL_ADDS` per slot. The add keeps its
 * date and who made it. Returns the new add's id.
 */
export async function addSpool(
	db: Db,
	buildId: string,
	userId: string,
	role: string,
	body: unknown
): Promise<string> {
	if (!isObj(body)) bad('Invalid body');
	const kg = body.kg;
	if (typeof kg !== 'number' || !Number.isFinite(kg) || kg < 0.005 || kg > 99)
		bad('kg must be a number from 0.01 to 99');
	const rounded = Math.round(kg * 100) / 100;
	if (rounded < 0.01) bad('kg must be a number from 0.01 to 99');
	let note: string | null = null;
	if (body.note !== undefined && body.note !== null) {
		if (typeof body.note !== 'string') bad('note must be text');
		if (body.note.length > SPOOL_NOTE_MAX) bad(`note must be at most ${SPOOL_NOTE_MAX} characters`);
		note =
			body.note
				// eslint-disable-next-line no-control-regex
				.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ')
				.trim() || null;
	}
	let id = '';
	await mutateBuild(db, buildId, userId, async (tx, view, now) => {
		if (!view.filaments.some((f) => f.key === role)) throw new ApiError(404, 'Unknown filament');
		const row = await first(
			tx
				.select({ adds: buildFilaments.spoolAdds })
				.from(buildFilaments)
				.where(and(eq(buildFilaments.buildId, buildId), eq(buildFilaments.roleKey, role)))
		);
		const adds = row?.adds ?? [];
		if (adds.length >= MAX_SPOOL_ADDS)
			bad(`A color can hold at most ${MAX_SPOOL_ADDS} added spools`);
		id = randomUUID();
		await tx
			.update(buildFilaments)
			.set({
				spoolAdds: [
					...adds,
					{ id, kg: rounded, at: now.getTime(), userId, ...(note ? { note } : {}) }
				]
			})
			.where(and(eq(buildFilaments.buildId, buildId), eq(buildFilaments.roleKey, role)));
		return {
			kind: 'filament.stock.add',
			payload: { role, addId: id, kg: rounded, ...(note ? { note } : {}) }
		};
	});
	return id;
}

/** Remove one earlier add from a color slot's stock (404 for an unknown add). */
export async function removeSpoolAdd(
	db: Db,
	buildId: string,
	userId: string,
	role: string,
	addId: string
): Promise<void> {
	await mutateBuild(db, buildId, userId, async (tx, view) => {
		if (!view.filaments.some((f) => f.key === role)) throw new ApiError(404, 'Unknown filament');
		const row = await first(
			tx
				.select({ adds: buildFilaments.spoolAdds })
				.from(buildFilaments)
				.where(and(eq(buildFilaments.buildId, buildId), eq(buildFilaments.roleKey, role)))
		);
		const adds = row?.adds ?? [];
		const gone = adds.find((a) => a.id === addId);
		if (!gone) throw new ApiError(404, 'Unknown spool add');
		await tx
			.update(buildFilaments)
			.set({ spoolAdds: adds.filter((a) => a.id !== addId) })
			.where(and(eq(buildFilaments.buildId, buildId), eq(buildFilaments.roleKey, role)));
		return {
			kind: 'filament.stock.remove',
			payload: { role, addId, kg: gone.kg, at: gone.at }
		};
	});
}

/**
 * "Not on hand" for a colour slot: `{ notOnHand: boolean, backOn?: 'YYYY-MM-DD' | null }`. The planner skips
 * prints that need the colour until `backOn` (or, with no date, until it is switched back). The date is the
 * maker's local calendar day, which the server cannot know, so one that is earlier than today anywhere on
 * Earth (more than a day behind UTC) is cleared; a date is only kept while the colour is marked. Switching
 * back on clears the date. Editors and owners; not for a Studio draft (a draft has no stock; see DRAFT_KINDS).
 */
export async function setFilamentOnHand(
	db: Db,
	buildId: string,
	userId: string,
	role: string,
	body: unknown
): Promise<void> {
	if (!isObj(body) || typeof body.notOnHand !== 'boolean') bad('notOnHand must be true or false');
	let backOn: string | null = null;
	if (body.backOn !== undefined && body.backOn !== null) {
		if (!validDate(body.backOn)) bad('backOn must be a date like 2026-12-12');
		backOn = body.backOn;
	}
	const notOnHand = body.notOnHand;
	await mutateBuild(db, buildId, userId, async (tx, view, now) => {
		const f = view.filaments.find((x) => x.key === role);
		if (!f) throw new ApiError(404, 'Unknown filament');
		// Earlier than today everywhere (UTC-12 .. UTC+14): the day before UTC's today is still "today" somewhere.
		const earliest = dateIn(now.getTime() - 86400_000, 'UTC');
		const date = notOnHand && backOn && backOn >= earliest ? backOn : null;
		await tx
			.update(buildFilaments)
			.set({ notOnHand, backOn: date })
			.where(and(eq(buildFilaments.buildId, buildId), eq(buildFilaments.roleKey, role)));
		return {
			kind: 'filament.on-hand',
			payload: { role, notOnHand, ...(date ? { backOn: date } : {}) }
		};
	});
}

/** Setup wizard progress: the step (1 to 5) the build is on, or null once setup is finished. No activity row. */
export async function setSetupStep(
	db: Db,
	buildId: string,
	userId: string,
	body: unknown
): Promise<void> {
	if (!isObj(body)) bad('Invalid body');
	const step = body.step;
	if (step !== null && !(Number.isInteger(step) && (step as number) >= 1 && (step as number) <= 5))
		bad('step must be 1 to 5, or null');
	const access = await buildAccess(db, buildId, userId);
	if (!access) throw new ApiError(404, 'Not found');
	if (!access.canEdit) throw new ApiError(403, 'Your role cannot edit');
	if (access.kind === 'draft') throw new ApiError(400, 'Drafts have no setup steps.');
	await db
		.update(builds)
		.set({ setupStep: step as number | null })
		.where(eq(builds.id, buildId));
	emitBuildEvent(buildId, {
		type: 'changed',
		kind: 'build.setup',
		by: null,
		at: new Date().toISOString()
	});
}
