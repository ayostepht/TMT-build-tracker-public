/**
 * Print-job lifecycle driven by printer status: a printer starts a file -> a `printer_jobs`
 * row (linked to a build plate when the file name or the build's printer settings say which);
 * it finishes -> the job is closed and either logged automatically (team setting) or left
 * waiting for the user's "Confirm print log". All state lives in the database, so a restart
 * resumes the active job by file name (elapsed time starting over means a new run).
 */
import { and, desc, eq, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import { fileMentionsBuild, matchPlate, plateRunGrams } from '#lib/domain/printer-match.ts';
import { pieceRunGrams } from '#lib/domain/accounting.ts';
import {
	betweenRuns,
	jobNeverStarted,
	MAX_PIECES,
	pieceListError,
	piecesLeft,
	printingPieces,
	stopPrinting
} from '#lib/domain/actions.ts';
import { releaseUnstarted } from '#lib/domain/recompute.ts';
import { progressGrams } from '#lib/domain/logrun.ts';
import { defaultRunParts } from '#lib/domain/run-choice.ts';
import { copiesOnlyPart, platePieces, splitPlates } from '#lib/domain/plate-pieces.ts';
import { sanePrintSeconds, today } from '#lib/domain/format.ts';
import type { BuildView, PartPatch } from '#lib/domain/types.ts';
import type { PrinterExpectedView, PrinterJobView, PrinterStatus } from '#lib/printers/status.ts';
import { ApiError } from '../access';
import {
	runOutcome,
	assertPiecePlate,
	mutateBuild,
	mutateBuildSystem,
	pieceList,
	syncPlateTime
} from '../builds/actions';
import { MAX_RUN_GRAMS, runGramsMessage } from '../builds/actions';
import { loadBuildView, loadBuildViewPinned } from '../builds/view';
import { advisoryLock, first, type Db, type DbOrTx, type Tx } from '../db';
import { builds, printerJobs, printers } from '../db/schema';
import { emitBuildEvent } from '../events';
import { getExpected, getOrgSettings, setExpected } from '../org-settings';
import { emitPrinterEvent } from './bus';
import { getMemberActor } from './system';
import { maskSecrets } from './types';

type PrinterRow = typeof printers.$inferSelect;
type JobRow = typeof printerJobs.$inferSelect;
/** The parts of a printer row the job lifecycle reads; the supervisor keeps them per connection. */
export type JobPrinter = Pick<PrinterRow, 'id' | 'organizationId' | 'name' | 'catalogId'>;

export const RESTART_ELAPSED_SEC = 120;
export const DISMISSED = 'dismissed';

/** The highest progress seen: a final status that reads 0 (firmware resets it on cancel) never lowers it. */
function maxProgress(a: number | null | undefined, b: number | null | undefined): number | null {
	if (a == null) return b ?? null;
	if (b == null) return a;
	return Math.max(a, b);
}

/** The progress to store for a live job, and whether it is at least a point above the stored one. */
export function progressStep(
	current: number | null,
	stored: number | null
): { best: number | null; moved: boolean } {
	const best = maxProgress(current, stored);
	return { best, moved: best != null && Math.abs(best - (stored ?? -10)) >= 1 };
}

/** Elapsed time this low on a job this far along means the same file was started again. */
export function looksRestarted(elapsedSec: number | undefined, stored: number | null): boolean {
	return elapsedSec != null && elapsedSec < RESTART_ELAPSED_SEC && (stored ?? 0) >= 10;
}

export async function activeJob(db: DbOrTx, printerId: string): Promise<JobRow | undefined> {
	return first(
		db
			.select()
			.from(printerJobs)
			.where(
				and(
					eq(printerJobs.printerId, printerId),
					inArray(printerJobs.status, ['printing', 'paused'])
				)
			)
			.orderBy(desc(printerJobs.startedAt), desc(printerJobs.id)) // ids are random: arbitrary but stable on a tie
			.limit(1)
	);
}

function samePrinterBuild(view: BuildView, printer: JobPrinter): boolean {
	const bp = view.printer;
	if (!bp) return false;
	if (bp.catalogId && printer.catalogId && bp.catalogId === printer.catalogId) return true;
	return bp.name.trim().toLowerCase() === printer.name.trim().toLowerCase();
}

interface Candidate {
	view: BuildView;
	plate: number;
	/** Parts the user chose (an expectation or a manual link); otherwise the default rule applies. */
	partSlugs?: string[];
	/** Pieces of the single chosen part that are on this print ("Print some pieces…"); see `checkPieces`. */
	comps?: number[];
	/**
	 * "How many tires in this print?": resolved to the first `count` pieces still to print on the LOCKED
	 * view in `attach` (a count of every piece left is a whole-part link with no list).
	 */
	count?: number;
}

/**
 * "How many tires in this print?": the count as the first `count` pieces still to print of a plate's
 * copies part (`copiesOnlyPart`: the tires alone on a plate). Never trusts the client's view of what is
 * left. Null when the count is every piece left (a whole-part print); 400 for a count that is not a
 * whole number from 1 to the pieces left, and for a plate that is not a copies plate.
 */
export function resolveCount(
	view: BuildView,
	plateNumber: number,
	slugs: readonly string[] | undefined,
	count: unknown
): number[] | null {
	const c = copiesOnlyPart(view, plateNumber);
	if (!c || (slugs && (slugs.length !== 1 || slugs[0] !== c.slug)))
		throw new ApiError(400, 'A number of pieces only applies to a plate of identical copies');
	if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > c.left.length)
		throw new ApiError(400, `The number must be a whole number from 1 to ${c.left.length}`);
	return count === c.left.length ? null : c.left.slice(0, count);
}

/** Two piece lists hold the same indexes (order does not matter; jsonb may hand them back reordered). */
function sameList(
	a: readonly number[] | null | undefined,
	b: readonly number[] | null | undefined
) {
	const x = a?.length ? [...a].sort((p, q) => p - q) : [];
	const y = b?.length ? [...b].sort((p, q) => p - q) : [];
	return x.length === y.length && x.every((v, i) => v === y[i]);
}

/**
 * The pieces of `slug` that plate `plateNumber` still has to print when the part is split over plates
 * (`platePieces`): the plate's own pieces that are not ticked. Null when the part is not split there or
 * the plate has nothing left (then the job is handled as before). `printer_jobs.comps` holds one part's
 * pieces, so this is what a single-part job on such a plate carries; on a plate that also holds other
 * parts the job has no list, and `linkPatches` / the run log (`expandPlateRun`) apply the plate's
 * pieces to the split part and the whole part to the others.
 */
export function plateLeftPieces(
	view: BuildView,
	plateNumber: number,
	slug: string
): number[] | null {
	const mine = platePieces(view, plateNumber, slug);
	if (!mine) return null;
	const left = mine.filter((i) => !view.state[slug]?.comps?.[String(i)]);
	return left.length ? left : null;
}

/**
 * First version: two plates of one split part never print at the same time. A message when linking or
 * expecting `plateNumber` for one of `slugs` would put a second plate of a split part on a printer: another
 * plate's pieces are Printing, or another live job (not `jobId`) is linked to another plate of the part.
 * Null when fine. Same wording as the plate start in `printingAction`.
 *
 * It is a check before a write: callers that link run it inside the build's transaction, under the
 * `build:<id>` advisory lock `mutateBuild` takes, on the locked view (see `attach`).
 */
export async function splitPlateBusy(
	db: DbOrTx,
	view: BuildView,
	plateNumber: number,
	slugs: readonly string[],
	jobId?: string
): Promise<string | null> {
	const live = (
		await db
			.select()
			.from(printerJobs)
			.where(
				and(
					eq(printerJobs.buildId, view.build.id),
					inArray(printerJobs.status, ['printing', 'paused'])
				)
			)
	).filter((j) => j.id !== jobId && j.plateNumber != null && j.plateNumber !== plateNumber);
	for (const slug of slugs) {
		const mine = platePieces(view, plateNumber, slug);
		if (!mine) continue;
		const name = view.parts.find((p) => p.slug === slug)?.name ?? slug;
		let where: number | null = null;
		const st = view.state[slug];
		const on =
			st?.status === 'Printing' && !betweenRuns(view, slug) ? printingPieces(view, slug) : null;
		if (on && !on.some((i) => mine.includes(i))) {
			// A piece list that is not this plate's: another plate is on a printer. (A job being moved
			// from that plate to this one is released by its own relink, so it is not blocked here.)
			const owner = splitPlates(view, slug).find((p) =>
				platePieces(view, p.number, slug)!.some((i) => on.includes(i))
			);
			const own = jobId
				? await first(db.select().from(printerJobs).where(eq(printerJobs.id, jobId)))
				: undefined;
			const ownMove =
				own?.buildId === view.build.id &&
				own.plateNumber === owner?.number &&
				(own.partSlugs ?? []).includes(slug);
			if (!ownMove) where = owner?.number ?? -1;
		}
		if (where === null) {
			const j = live.find(
				(x) => (x.partSlugs ?? []).includes(slug) && platePieces(view, x.plateNumber!, slug)
			);
			if (j) where = j.plateNumber;
		}
		if (where !== null)
			return `${name} is already printing${where > 0 ? ` (plate ${where})` : ''}. Finish or take that print off the printer before starting plate ${plateNumber}.`;
	}
	return null;
}

/**
 * Validate a client-sent part list for a plate: a non-empty list of active parts on that plate.
 * Returns undefined when none was sent.
 */
export function checkPartSlugs(
	view: BuildView,
	plateNumber: number,
	raw: unknown
): string[] | undefined {
	if (raw === undefined || raw === null) return undefined;
	const plate = view.plates.find((p) => p.number === plateNumber);
	if (
		!Array.isArray(raw) ||
		!raw.length ||
		raw.length > 100 ||
		!raw.every((x) => typeof x === 'string')
	)
		throw new ApiError(400, 'partSlugs must be a non-empty list of part slugs');
	const slugs = [...new Set(raw as string[])];
	if (!plate || !slugs.every((s) => plate.parts.includes(s) && view.state[s]))
		throw new ApiError(400, 'partSlugs must be active parts on that plate');
	return slugs;
}

/**
 * Validate a client-sent piece list for one part of a plate ("Print some pieces…") with the rules of
 * a piece start (`pieceList`, `assertPiecePlate`: distinct indexes in range, unticked, fewer than all,
 * a plate that prints once). Needs exactly one chosen part. Returns undefined when none was sent, and
 * also when the list is every piece still to print (a whole-part print, as in the start action).
 * Pure and synchronous: callers pass a view loaded for that build after the access checks, and the
 * result is checked again on the locked view in `attach`.
 */
export function checkPieces(
	view: BuildView,
	plateNumber: number,
	slugs: string[] | undefined,
	raw: unknown
): number[] | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (!slugs || slugs.length !== 1) throw new ApiError(400, 'Pieces belong to a single part');
	const slug = slugs[0];
	if (view.state[slug]?.status === 'Printed')
		throw new ApiError(400, 'That part is already printed');
	assertPiecePlate(view, slug, plateNumber);
	const comps = pieceList(raw, view, slug, 'start');
	return comps.length === piecesLeft(view, slug).length ? undefined : comps;
}

/**
 * The piece list of a job (or expectation) when it still fits its single part: distinct indexes within
 * the part's current pieces (a kit or template update may have changed them), fewer than all.
 * Otherwise null: the job is handled as a plain whole-part one, never failing on a stale list.
 * Returns a sorted copy. Pure and synchronous.
 */
export function fittingComps(
	view: BuildView,
	slugs: readonly string[] | null | undefined,
	comps: readonly number[] | null | undefined
): number[] | null {
	if (!comps?.length || comps.length > MAX_PIECES || slugs?.length !== 1) return null;
	return pieceListError(view, slugs[0], comps, 'log') ? null : [...comps].sort((a, b) => a - b);
}

/**
 * The piece list to write for a link, worked out on the LOCKED view (the one `mutateBuild` hands its
 * callback), never on the view the request was validated against: a hand tick or another link may
 * have landed in between. A list the client chose is re-checked with the start rules and refused with
 * 409 when it no longer fits; one that has become every piece still to print is a whole-part link.
 * Without a chosen list, the list a single Printing part already carries is used (a piece print
 * marked first and linked by hand later), degrading to null through `fittingComps` when stale.
 */
function lockedComps(
	view: BuildView,
	slugs: readonly string[],
	chosen: readonly number[] | undefined,
	plateDefault: readonly number[] | null = null
): number[] | null {
	const slug = slugs.length === 1 ? slugs[0] : undefined;
	if (slug === undefined) return null;
	const st = view.state[slug];
	if (chosen?.length) {
		if (st?.status === 'Printed' || pieceListError(view, slug, chosen, 'start'))
			throw new ApiError(409, 'The pieces changed while linking. Reload and try again.');
		if (chosen.length === piecesLeft(view, slug).length) return null;
		return fittingComps(view, slugs, chosen);
	}
	// A split plate's own unticked pieces (explicit lists above win).
	if (plateDefault) return fittingComps(view, slugs, plateDefault);
	return st?.status === 'Printing' && st.printingComps?.length
		? fittingComps(view, slugs, st.printingComps)
		: null;
}

/**
 * Find the build plate a printer file belongs to, or null when it is not clear. Only the file name
 * decides: a job is never linked by guessing (a "Start on <printer>" click is a suggestion the user
 * confirms, see `pendingExpected`).
 */
export async function findPlateForFile(
	db: Db,
	printer: JobPrinter,
	fileName: string
): Promise<Candidate | null> {
	const actor = await getMemberActor(db, printer.organizationId);
	if (!actor) return null;
	const rows = await db
		.select({ id: builds.id, phase: builds.phase })
		.from(builds)
		.where(
			and(
				eq(builds.organizationId, printer.organizationId),
				ne(builds.phase, 'done'),
				eq(builds.kind, 'build')
			)
		);
	const views: BuildView[] = [];
	for (const r of rows) {
		const v = await loadBuildView(db, r.id, actor);
		if (v) views.push(v);
	}

	let hits: Candidate[] = [];
	for (const v of views) {
		const n = matchPlate(fileName, v.plates);
		if (n !== null) hits.push({ view: v, plate: n });
	}
	const printingOn = (c: Candidate) =>
		((v) =>
			v.plates
				.find((p) => p.number === c.plate)
				?.parts.some((s) => v.state[s]?.status === 'Printing'))(c.view);
	if (hits.length > 1) {
		const named = hits.filter((c) => fileMentionsBuild(fileName, c.view.build.name));
		if (named.length) hits = named;
	}
	if (hits.length > 1) {
		const mine = hits.filter((c) => samePrinterBuild(c.view, printer));
		if (mine.length) hits = mine;
	}
	if (hits.length > 1) {
		// Planner: a plate planned for this printer wins (`plannedPrinterId` is a pin or the live plan's
		// choice); a pinned plate beats a merely planned one. Only narrows file-name matches.
		const plannedHere = (c: Candidate) =>
			c.view.plates.find((p) => p.number === c.plate)?.plannedPrinterId === printer.id;
		const pinnedHere = (c: Candidate) =>
			plannedHere(c) && !!c.view.plates.find((p) => p.number === c.plate)?.plannedPinned;
		const planned = hits.some(pinnedHere) ? hits.filter(pinnedHere) : hits.filter(plannedHere);
		if (planned.length) hits = planned;
	}
	if (hits.length > 1) {
		const pr = hits.filter(printingOn);
		if (pr.length) hits = pr;
	}
	return hits.length === 1 ? hits[0] : null;
}

/**
 * Patches for linking a live job to parts. The job's own start and estimate win, except for parts
 * whose Printing state belongs to another job that is still running (`heldByOther`): those keep
 * theirs. A part that is Printing from an ended, unlogged job or from a manual start is taken over.
 */
function linkPatches(
	view: BuildView,
	slugs: string[],
	startedAt: Date,
	estSeconds: number | null,
	heldByOther: ReadonlySet<string> = new Set(),
	comps: readonly number[] | null = null,
	plateNumber: number | null = null
): PartPatch[] {
	const iso = startedAt.toISOString();
	const out: PartPatch[] = [];
	// The piece list follows the job: only a single part carries one.
	const only = slugs.length === 1 && comps?.length ? [...comps] : null;
	for (const slug of slugs) {
		const st = view.state[slug];
		if (!st) continue;
		// A part split over plates carries this plate's unticked pieces (also next to other parts).
		const want = only ?? (plateNumber != null ? plateLeftPieces(view, plateNumber, slug) : null);
		const p: PartPatch = { slug };
		const have = st.printingComps?.length ? st.printingComps : null;
		if (st.status !== 'Printing') {
			p.status = 'Printing';
			p.startedAt = iso;
			if (estSeconds) p.runEstSeconds = estSeconds;
			if (want) p.printingComps = want;
		} else if (heldByOther.has(slug)) {
			if (!st.startedAt) p.startedAt = iso;
			if (estSeconds && !st.runEstSeconds) p.runEstSeconds = estSeconds;
		} else {
			if (st.startedAt !== iso) p.startedAt = iso;
			if (estSeconds && st.runEstSeconds !== estSeconds) p.runEstSeconds = estSeconds;
			if (!sameList(have, want)) p.printingComps = want;
		}
		if (Object.keys(p).length > 1) out.push(p);
	}
	return out;
}

/** Parts of a build that another running job (not `jobId`) is linked to. */
async function heldByOtherJobs(tx: DbOrTx, buildId: string, jobId: string): Promise<Set<string>> {
	const rows = await tx
		.select({ partSlugs: printerJobs.partSlugs })
		.from(printerJobs)
		.where(
			and(
				eq(printerJobs.buildId, buildId),
				ne(printerJobs.id, jobId),
				inArray(printerJobs.status, ['printing', 'paused'])
			)
		);
	return new Set(rows.flatMap((r) => r.partSlugs ?? []));
}

/**
 * One print of a plate of copies (the tires) at a time: the part keeps ONE list of pieces on the printer
 * (`printing_comps`), so a second job on a second printer could not be told apart from the first and both
 * logs would count the same pieces. A message when another job of the build (running, or finished and not
 * logged or dismissed yet) is already linked to the plate's copies part; null when fine. `jobId` is the job
 * being linked (changing its own count is fine).
 *
 * A check before a write: callers run it inside the build's transaction, under the `build:<id>` advisory
 * lock `mutateBuild` takes, on the locked view (see `attach`), so two links cannot both pass.
 */
export async function copiesBusy(
	db: DbOrTx,
	view: BuildView,
	plateNumber: number,
	jobId: string
): Promise<string | null> {
	const plate = view.plates.find((p) => p.number === plateNumber);
	const slug = plate?.parts.length === 1 ? plate.parts[0] : null;
	const part = slug ? view.parts.find((p) => p.slug === slug) : null;
	if (!slug || !part?.copies) return null;
	const rows = await db
		.select({ job: printerJobs, name: printers.name })
		.from(printerJobs)
		.innerJoin(printers, eq(printers.id, printerJobs.printerId))
		.where(and(eq(printerJobs.buildId, view.build.id), ne(printerJobs.id, jobId)));
	const other = rows.find(
		(r) =>
			(r.job.partSlugs ?? []).includes(slug) &&
			(r.job.status === 'printing' || r.job.status === 'paused' || !r.job.runId)
	);
	if (!other) return null;
	return `${part.name} are already on ${other.name} (plate ${other.job.plateNumber}). Only one print of them can be tracked at a time: log or dismiss that print first.`;
}

/**
 * Grams a job should be logged with: the pieces' share by count when the job covers some pieces (its own
 * list), or all that are left of a plate of copies, else the plate's own figure (`plateRunGrams`).
 */
function jobRunGrams(
	view: BuildView,
	job: Pick<JobRow, 'plateNumber' | 'partSlugs' | 'comps'>
): number | null {
	if (job.plateNumber == null) return null;
	const plate = view.plates.find((p) => p.number === job.plateNumber);
	const slug =
		job.partSlugs?.length === 1
			? job.partSlugs[0]
			: plate?.parts.length === 1
				? plate.parts[0]
				: null;
	const part = slug ? view.parts.find((p) => p.slug === slug) : null;
	let pieces = fittingComps(view, job.partSlugs, job.comps);
	if (!pieces && slug && part?.copies && plate?.parts.length === 1) pieces = piecesLeft(view, slug);
	if (pieces?.length && slug) return pieceRunGrams(view, job.plateNumber, slug, pieces);
	return plateRunGrams(view, job.plateNumber, job.partSlugs ?? undefined);
}

/**
 * Attach a job to a plate: parts go to Printing with the job's start time. Returns false when nothing
 * was linked: an automatic (file name) link never takes a plate of a split part while another plate of
 * it is on a printer, and a hand link in that case is refused with 409 (rolled back).
 */
async function attach(
	db: Db,
	printer: JobPrinter,
	job: JobRow,
	c: Candidate,
	status: PrinterStatus,
	auto: boolean,
	userId?: string
): Promise<boolean> {
	const plate = c.view.plates.find((p) => p.number === c.plate)!;
	const printingNow = plate.parts.filter((s) => c.view.state[s]?.status === 'Printing');
	const slugs = c.partSlugs?.length
		? c.partSlugs
		: (defaultRunParts(c.view, c.plate) ??
			(printingNow.length ? printingNow : plate.parts.filter((s) => c.view.state[s])));
	// Changing the parts of a job that is already linked: the dropped ones stop printing.
	const dropped =
		job.buildId === c.view.build.id && job.plateNumber === c.plate
			? (job.partSlugs ?? []).filter((s) => !slugs.includes(s))
			: [];
	const started = job.startedAt ?? new Date();
	const est = sanePrintSeconds(status.elapsedSec, status.remainingSec);
	const payload = {
		printer: printer.name,
		printerId: printer.id,
		jobId: job.id,
		plateNumber: c.plate,
		fileName: job.fileName,
		auto
	};
	let linked = true;
	const body = async (tx: Tx, view: BuildView) => {
		// The job as it is now, under the build lock: the one passed in may be older (an automatic link
		// runs after the status transaction committed, and another instance can have ended the job
		// since). An ended job is never linked automatically: its parts would go to Printing with
		// nothing left to log or release them. A hand link of a finished job (to log it) stays allowed.
		const [fresh] = await tx
			.select()
			.from(printerJobs)
			.where(eq(printerJobs.id, job.id))
			.for('update');
		if (!fresh) throw new ApiError(404, 'Not found');
		if (auto && fresh.status !== 'printing' && fresh.status !== 'paused') {
			linked = false;
			return { kind: 'printer.job.start', skip: true };
		}
		// A second plate of a split part is refused while another is on a printer. On the locked view and
		// inside the transaction, under the build lock `mutateBuild` took, so two links cannot both pass.
		const busy =
			(await splitPlateBusy(tx, view, c.plate, slugs, job.id)) ??
			(await copiesBusy(tx, view, c.plate, job.id));
		if (busy) {
			if (!auto) throw new ApiError(409, busy);
			linked = false;
			return { kind: 'printer.job.start', skip: true };
		}
		// Pieces: on the locked `view`, so the job row and the patches are written from the same list.
		// A single part split over plates: the job is that plate's still unticked pieces.
		const plateDefault = slugs.length === 1 ? plateLeftPieces(view, c.plate, slugs[0]) : null;
		// A count is resolved on the locked view (null: every piece left, an explicit whole-part link).
		const counted = c.count !== undefined ? resolveCount(view, c.plate, slugs, c.count) : undefined;
		const comps =
			counted === null ? null : lockedComps(view, slugs, counted ?? c.comps, plateDefault);
		// The printer's run time is the plate's own unless the job is a hand-picked part of the plate.
		const wholePlate = !comps || (!!plateDefault && sameList(comps, plateDefault));
		await tx
			.update(printerJobs)
			.set({ buildId: c.view.build.id, plateNumber: c.plate, partSlugs: slugs, comps })
			.where(eq(printerJobs.id, job.id));
		const live = fresh.status === 'printing' || fresh.status === 'paused';
		const patches = live
			? linkPatches(
					view,
					slugs,
					started,
					est,
					await heldByOtherJobs(tx, c.view.build.id, job.id),
					comps,
					c.plate
				)
			: [];
		// the run time the printer reported is the plate's time too (never over a typed one);
		// a piece print's time is that of some pieces, never the plate's (a split plate's is its own)
		if (live && est && wholePlate && patches.some((p) => p.runEstSeconds === est))
			await syncPlateTime(tx, c.view.build.id, view, slugs, est, 'printer');
		return {
			kind: auto ? 'printer.job.start' : 'printer.job.link',
			payload,
			patches: live ? [...stopPrinting(view, dropped), ...patches] : []
		};
	};
	if (userId) await mutateBuild(db, c.view.build.id, userId, (tx, view) => body(tx, view));
	else {
		const actor = await getMemberActor(db, printer.organizationId);
		if (actor)
			await mutateBuildSystem(db, c.view.build.id, actor, printer.name, (tx, view) =>
				body(tx, view)
			);
	}
	if (!linked) return false;
	// Only once the link is committed: a refused link (409, rolled back) leaves the pending
	// expectation in place so the retry still knows the plate. Takes its own org-settings lock
	// after the build lock was released, so there is no lock nesting.
	await setExpected(db, printer.organizationId, printer.id, null);
	return true;
}

const EXPECTED_MAX_AGE_MS = 12 * 3600_000;

/** A new unlinked job: a fresh suggestion sent before it started becomes about this job; stale ones go. */
async function bindExpected(db: Db, printer: JobPrinter, job: JobRow): Promise<void> {
	const exp = await getExpected(db, printer.organizationId, printer.id);
	if (!exp) return;
	if (exp.jobId || Date.now() - exp.at >= EXPECTED_MAX_AGE_MS)
		await setExpected(db, printer.organizationId, printer.id, null);
	else await setExpected(db, printer.organizationId, printer.id, { ...exp, jobId: job.id });
}

/**
 * "Start on <printer>": remember which plate the user says is printing there. With an unlinked
 * job already running it is about that job; otherwise about the next one that starts.
 */
export async function expectOnPrinterJob(
	db: Db,
	printerId: string,
	e: { buildId: string; plate: number; partSlugs?: string[]; comps?: number[] }
): Promise<void> {
	const printer = await first(db.select().from(printers).where(eq(printers.id, printerId)));
	if (!printer) throw new ApiError(404, 'Not found');
	const j = await activeJob(db, printerId);
	// Another plate of a split part is on a printer: refuse the suggestion. Checked under the build lock;
	// the expectation is only a suggestion, and the link itself checks again in its own transaction.
	const busy = await db.transaction(async (tx) => {
		await advisoryLock(tx, `build:${e.buildId}`);
		const actor = await getMemberActor(tx, printer.organizationId);
		const ev = actor ? await loadBuildViewPinned(tx, e.buildId, actor) : null;
		const plate = ev?.plates.find((p) => p.number === e.plate);
		return ev && plate
			? splitPlateBusy(tx, ev, e.plate, e.partSlugs?.length ? e.partSlugs : plate.parts, j?.id)
			: null;
	});
	if (busy) throw new ApiError(409, busy);
	await setExpected(db, printer.organizationId, printerId, {
		buildId: e.buildId,
		plate: e.plate,
		...(e.partSlugs ? { partSlugs: e.partSlugs } : {}),
		...(e.comps?.length ? { comps: e.comps } : {}),
		...(j && !j.buildId ? { jobId: j.id } : {}),
		at: Date.now()
	});
	emitPrinterEvent(printer.organizationId, { type: 'job', printerId });
}

/** Suggestions for a build (or, without `buildId`, for every build of the team): its plate was sent to a printer that now runs an unlinked job. */
export async function pendingExpected(
	db: Db,
	orgId: string,
	buildId?: string
): Promise<PrinterExpectedView[]> {
	const out: PrinterExpectedView[] = [];
	for (const p of await db.select().from(printers).where(eq(printers.organizationId, orgId))) {
		const exp = await getExpected(db, orgId, p.id);
		if (!exp || (buildId && exp.buildId !== buildId) || !exp.jobId) continue;
		if (Date.now() - exp.at >= EXPECTED_MAX_AGE_MS) continue;
		const j = await activeJob(db, p.id);
		if (!j || j.id !== exp.jobId || j.buildId) continue;
		out.push({
			printerId: p.id,
			printerName: p.name,
			buildId: exp.buildId,
			plateNumber: exp.plate,
			partSlugs: exp.partSlugs ?? null,
			comps: exp.comps?.length ? exp.comps : null,
			jobId: j.id,
			at: exp.at
		});
	}
	return out;
}

/** Insert the live row of a job that just started (the plate link follows, see `linkNewJob`). */
async function insertJob(
	db: DbOrTx,
	printer: JobPrinter,
	s: PrinterStatus,
	now: Date
): Promise<JobRow> {
	const startedAt = s.elapsedSec != null ? new Date(now.getTime() - s.elapsedSec * 1000) : now;
	const [job] = await db
		.insert(printerJobs)
		.values({
			printerId: printer.id,
			fileName: s.fileName ?? '',
			status: s.state === 'paused' ? 'paused' : 'printing',
			progress: s.progress,
			startedAt
		})
		.returning();
	return job;
}

/** Link a new job to a build plate (the file name says which) or bind it to a waiting suggestion. */
async function linkNewJob(
	db: Db,
	printer: JobPrinter,
	job: JobRow,
	s: PrinterStatus
): Promise<void> {
	const c = await findPlateForFile(db, printer, job.fileName);
	if (!c || !(await attach(db, printer, job, c, s, true))) await bindExpected(db, printer, job);
}

type JobResult = 'done' | 'failed' | 'cancelled' | 'unseen';

/** The row half of ending a job: runs inside the printer's lock; `afterFinish` follows outside it. */
async function closeRow(
	db: DbOrTx,
	job: JobRow,
	result: JobResult,
	s: PrinterStatus,
	now: Date
): Promise<void> {
	await db
		.update(printerJobs)
		.set({
			status: result,
			finishedAt: now,
			progress: result === 'done' ? 100 : maxProgress(s.progress, job.progress)
		})
		.where(eq(printerJobs.id, job.id));
}

/** What ending a job leads to: drop its suggestion, release or log its plate. */
async function afterFinish(
	db: Db,
	printer: JobPrinter,
	job: JobRow,
	result: JobResult,
	s: PrinterStatus,
	now: Date
): Promise<void> {
	const elapsed =
		s.elapsedSec ??
		(job.startedAt ? Math.max(0, (now.getTime() - job.startedAt.getTime()) / 1000) : null);
	// A suggestion is about one job: it ends with it.
	if ((await getExpected(db, printer.organizationId, printer.id))?.jobId === job.id)
		await setExpected(db, printer.organizationId, printer.id, null);
	if (!job.buildId || job.plateNumber == null) return;
	const actor = await getMemberActor(db, printer.organizationId);
	if (!actor) return;
	// Only the job's own plate and parts matter here, not the planned printer: no live plan.
	const view = await loadBuildView(db, job.buildId, actor, { livePlan: false });
	if (!view) return;
	// Cancelled or failed before anything printed: nothing to log, whatever the auto-log setting.
	// (An unseen end is no proof of that: the maker is asked what happened.)
	if (result !== 'done' && result !== 'unseen') {
		const progress = maxProgress(s.progress, job.progress);
		if (jobNeverStarted({ progress, layer: s.layer, elapsedSec: elapsed })) {
			await db.update(printerJobs).set({ runId: DISMISSED }).where(eq(printerJobs.id, job.id));
			await releaseParts(db, printer, job, undefined, 'printer.job.unstarted', result);
			return;
		}
	}
	const grams = jobRunGrams(view, job);
	const settings = await getOrgSettings(db, printer.organizationId);
	const auto = settings.autoLogPrints && result === 'done';
	const payload = {
		printer: printer.name,
		printerId: printer.id,
		jobId: job.id,
		plateNumber: job.plateNumber,
		fileName: job.fileName,
		result,
		auto,
		grams: auto ? grams : null
	};

	if (auto) {
		// Decided and written in one transaction under the build lock, like a hand confirm: a confirm that
		// lands first leaves nothing to auto-log (skip), and `run_id` is set with the run.
		const buildId = job.buildId;
		await mutateBuildSystem(db, buildId, actor, printer.name, async (tx, v, at) => {
			const [row] = await tx
				.select()
				.from(printerJobs)
				.where(eq(printerJobs.id, job.id))
				.for('update');
			if (!row || (row.runId && row.runId !== DISMISSED)) return { kind: 'run.add', skip: true };
			const o = await runOutcome(
				tx,
				v,
				at,
				buildId,
				null,
				runBody(v, job, 'Success', grams, elapsed, printer.name, now)
			);
			await tx.update(printerJobs).set({ runId: o.runId }).where(eq(printerJobs.id, job.id));
			return o.outcome;
		});
	}
	await mutateBuildSystem(db, job.buildId, actor, printer.name, () => ({
		kind: 'printer.job.done',
		payload
	}));
}

function runBody(
	view: BuildView,
	job: Pick<JobRow, 'plateNumber' | 'partSlugs' | 'comps'>,
	result: 'Success' | 'Failed' | 'Partial',
	grams: number | null,
	elapsedSec: number | null,
	printerName: string,
	now: Date,
	note?: string
) {
	const plate = view.plates.find((p) => p.number === job.plateNumber);
	// Some pieces of one part: a run of that part with `comps` (never split, never Partial).
	const pieces = fittingComps(view, job.partSlugs, job.comps);
	// A perPartRuns plate counts runs per part: one part is logged as `partSlug`.
	const single =
		pieces || (plate?.perPartRuns && job.partSlugs?.length === 1)
			? (job.partSlugs?.[0] ?? null)
			: null;
	const subset =
		!single && job.partSlugs && plate && job.partSlugs.length < plate.parts.length
			? job.partSlugs
			: null;
	return {
		plateNumber: job.plateNumber,
		partSlug: single,
		partSlugs: subset,
		...(pieces ? { comps: pieces } : {}),
		date: today(now),
		result,
		grams,
		hours: elapsedSec != null ? Math.round((elapsedSec / 3600) * 10) / 10 : null,
		printer: printerName,
		note: note ?? `Logged automatically from ${printerName}`
	};
}

export interface ProcessResult {
	changed: boolean;
	/** The printer's live job after this status (its stored progress), or null when it has none. */
	job: { progress: number | null } | null;
}

/**
 * An open job that was stamped when its printer's monitoring was stopped (`updatePrinter`
 * sets `finishedAt` on open jobs then; no live job has one otherwise). Whatever happened
 * to the print since is unknown.
 */
function monitoringWasStopped(job: JobRow): boolean {
	return job.finishedAt != null && (job.status === 'printing' || job.status === 'paused');
}

/**
 * How long a printer may go unseen before a print that is gone on its return reads "End not
 * seen" instead of "Cancelled". A maker who cancels at the printer while the app watches is
 * seen again within seconds; a server restart or a printer off the network takes longer.
 */
export const UNSEEN_GAP_MS = 10 * 60_000;

/** Work that follows a job-row change and must not hold the printer's lock (it takes build locks). */
type Follow =
	| { kind: 'finish'; job: JobRow; result: JobResult; s: PrinterStatus }
	| { kind: 'link'; job: JobRow; s: PrinterStatus }
	| { kind: 'retry'; job: JobRow; s: PrinterStatus };

/**
 * Feed one status of a printer into the job lifecycle. Idempotent for repeated identical statuses.
 *
 * One printer runs one job. Everything that reads or writes the printer's live rows happens in one
 * transaction behind a per-printer advisory lock, so two handlers of one printer (two processes, a
 * late status after a restart) cannot each insert a live row. A database that already holds two
 * live rows is healed here: the older ones end as cancelled (each with its own progress, not the
 * newest job's status) and the newest stays. Plate linking, releasing and logging take build locks
 * and run after the commit, so the printer's lock never waits on one and holds no extra connection
 * while it does.
 *
 * `lastSeenBefore` is when the printer last reported a status before this one (the supervisor
 * reads it before it writes `lastSeenAt`); a gap of `UNSEEN_GAP_MS` or more means the app was not
 * watching, so an open job that is gone ends as `unseen`, not `cancelled`.
 *
 * `known` is the printer as the caller already holds it; without it the row is read.
 */
export async function processStatus(
	db: Db,
	printerId: string,
	s: PrinterStatus,
	now = new Date(),
	lastSeenBefore: Date | null = null,
	known?: JobPrinter
): Promise<ProcessResult> {
	const printer: JobPrinter | undefined =
		known ??
		(await first(
			db
				.select({
					id: printers.id,
					organizationId: printers.organizationId,
					name: printers.name,
					catalogId: printers.catalogId
				})
				.from(printers)
				.where(eq(printers.id, printerId))
		));
	if (!printer) return { changed: false, job: null };
	const running = (s.state === 'printing' || s.state === 'paused') && !!s.fileName;
	let changed = false;
	const follow: Follow[] = [];
	const unwatched =
		lastSeenBefore != null && now.getTime() - lastSeenBefore.getTime() >= UNSEEN_GAP_MS;
	const endNotSeen = (job: JobRow) => unwatched || monitoringWasStopped(job);
	let liveNow: ProcessResult['job'] = null;

	await db.transaction(async (tx) => {
		await advisoryLock(tx, `printer-jobs:${printerId}`);
		const live = await tx
			.select()
			.from(printerJobs)
			.where(
				and(
					eq(printerJobs.printerId, printerId),
					inArray(printerJobs.status, ['printing', 'paused'])
				)
			)
			.orderBy(desc(printerJobs.startedAt), desc(printerJobs.id));
		let active: JobRow | undefined = live[0];
		for (const j of live.slice(1)) {
			// The status that closes an old job carries only that job's own progress: the current
			// status (layer, elapsed time, file) describes the newest job, not this one.
			const own: PrinterStatus = { state: 'idle', progress: j.progress };
			await closeRow(tx, j, 'cancelled', own, now);
			follow.push({ kind: 'finish', job: j, result: 'cancelled', s: own });
			changed = true;
		}

		if (running) {
			if (active) {
				// Same file continuing. Elapsed print time does not move while paused, so wall-clock
				// arithmetic would split a paused job; a restart shows as elapsed time starting over.
				const restarted = looksRestarted(s.elapsedSec, active.progress);
				const same = active.fileName === s.fileName && !restarted;
				if (!same) {
					const own = { ...s, progress: active.progress };
					const result = endNotSeen(active) ? 'unseen' : 'cancelled';
					await closeRow(tx, active, result, own, now);
					follow.push({ kind: 'finish', job: active, result, s: own });
					active = undefined;
					changed = true;
				}
			}
			if (!active) {
				const job = await insertJob(tx, printer, s, now);
				liveNow = { progress: job.progress };
				follow.push({ kind: 'link', job, s });
				changed = true;
			} else {
				const status = s.state === 'paused' ? 'paused' : 'printing';
				// Stored progress only goes up while the job is live (a poll that dips to 0 changes nothing).
				const { best, moved } = progressStep(s.progress, active.progress);
				liveNow = { progress: active.progress };
				// Still printing after a stop: the print was only unwatched, nothing was missed.
				const wasStopped = monitoringWasStopped(active);
				if (status !== active.status || moved || wasStopped) {
					await tx
						.update(printerJobs)
						.set({ status, progress: best, ...(wasStopped ? { finishedAt: null } : {}) })
						.where(eq(printerJobs.id, active.id));
					liveNow = { progress: best };
					changed = true;
				}
				// Retry the plate link every ~10% while unlinked (plates may have been marked Printing since).
				if (
					!active.buildId &&
					s.progress != null &&
					Math.floor(s.progress / 10) !== Math.floor((active.progress ?? 0) / 10)
				)
					follow.push({ kind: 'retry', job: active, s });
			}
		} else if (
			active &&
			(s.state === 'done' || s.state === 'failed' || s.state === 'error' || s.state === 'idle')
		) {
			const result: JobResult =
				s.state === 'done'
					? 'done'
					: s.state === 'idle'
						? (active.progress ?? 0) >= 98
							? 'done'
							: endNotSeen(active)
								? 'unseen'
								: 'cancelled'
						: s.cancelled
							? 'cancelled'
							: 'failed';
			const own = s.state === 'idle' ? { ...s, progress: active.progress } : s;
			await closeRow(tx, active, result, own, now);
			follow.push({ kind: 'finish', job: active, result, s: own });
			changed = true;
		} else if (active) liveNow = { progress: active.progress };
	});

	// Each follow-up stands alone: one that throws is logged and never drops the ones behind it
	// (the link of the job just inserted, for example). The job rows are already committed.
	for (const f of follow) {
		try {
			if (f.kind === 'finish') await afterFinish(db, printer, f.job, f.result, f.s, now);
			else if (f.kind === 'link') await linkNewJob(db, printer, f.job, f.s);
			else {
				const c = await findPlateForFile(db, printer, f.job.fileName);
				if (c && (await attach(db, printer, f.job, c, f.s, true))) changed = true;
			}
		} catch (e) {
			console.error(
				'[tmt] printer job follow-up failed',
				f.kind,
				maskSecrets(e instanceof Error ? e.message : String(e))
			);
		}
	}
	if (changed) {
		emitPrinterEvent(printer.organizationId, { type: 'job', printerId });
		const j = await activeJob(db, printerId);
		if (j?.buildId)
			emitBuildEvent(j.buildId, {
				type: 'changed',
				kind: 'printer.job.progress',
				by: printer.name,
				at: now.toISOString()
			});
	}
	return { changed, job: liveNow };
}

// ---- API-facing operations

export function toJobView(j: JobRow, printerName: string): PrinterJobView {
	return {
		id: j.id,
		printerId: j.printerId,
		printerName,
		buildId: j.buildId,
		plateNumber: j.plateNumber,
		partSlugs: j.partSlugs ?? null,
		comps: j.comps?.length ? j.comps : null,
		fileName: j.fileName,
		status: j.status as PrinterJobView['status'],
		progress: j.progress,
		startedAt: j.startedAt ? j.startedAt.toISOString() : null,
		// A live job's stamp only marks "monitoring stopped": it has not finished.
		finishedAt: j.finishedAt && !monitoringWasStopped(j) ? j.finishedAt.toISOString() : null,
		runId: j.runId,
		pendingConfirm:
			!!j.buildId &&
			j.plateNumber != null &&
			!j.runId &&
			(j.status === 'done' ||
				j.status === 'failed' ||
				j.status === 'cancelled' ||
				j.status === 'unseen')
	};
}

/**
 * Jobs for a build's page: its own active jobs, finished ones still waiting for a print log,
 * and the team's active jobs nobody has linked to a plate yet (so they can be linked here).
 */
export async function buildJobs(
	db: DbOrTx,
	buildId: string,
	orgId: string
): Promise<PrinterJobView[]> {
	const active = inArray(printerJobs.status, ['printing', 'paused']);
	const rows = await db
		.select({ job: printerJobs, name: printers.name })
		.from(printerJobs)
		.innerJoin(printers, eq(printers.id, printerJobs.printerId))
		.where(
			or(
				and(eq(printerJobs.buildId, buildId), or(active, isNull(printerJobs.runId))),
				// An unlinked print on a printer nobody monitors is not offered for linking.
				and(
					isNull(printerJobs.buildId),
					active,
					eq(printers.organizationId, orgId),
					eq(printers.enabled, true)
				)
			)
		)
		.orderBy(desc(printerJobs.startedAt))
		.limit(30);
	return rows
		.map((r) => toJobView(r.job, r.name))
		.filter((j) => j.status === 'printing' || j.status === 'paused' || j.pendingConfirm);
}

/**
 * The team's job history for the Printers page: the most recent jobs linked to a plate, plus
 * unlinked ones (a running one is offered for linking; the rest sit behind "Other prints on
 * this printer"). The client splits them with `splitTeamJobs`; nothing is deleted.
 */
export async function teamJobs(
	db: DbOrTx,
	orgId: string,
	limit = 15,
	otherLimit = 30
): Promise<PrinterJobView[]> {
	const rows = async (linked: boolean, n: number) =>
		(
			await db
				.select({ job: printerJobs, name: printers.name })
				.from(printerJobs)
				.innerJoin(printers, eq(printers.id, printerJobs.printerId))
				.where(
					and(
						eq(printers.organizationId, orgId),
						linked ? isNotNull(printerJobs.buildId) : isNull(printerJobs.buildId)
					)
				)
				.orderBy(desc(printerJobs.startedAt))
				.limit(n)
		).map((r) => toJobView(r.job, r.name));
	return [...(await rows(true, limit)), ...(await rows(false, otherLimit))].sort((a, b) =>
		(b.startedAt ?? '').localeCompare(a.startedAt ?? '')
	);
}

export async function getJobForOrg(
	db: DbOrTx,
	jobId: string,
	orgId: string
): Promise<{ job: JobRow; printer: PrinterRow }> {
	const r = await first(
		db
			.select({ job: printerJobs, printer: printers })
			.from(printerJobs)
			.innerJoin(printers, eq(printers.id, printerJobs.printerId))
			.where(and(eq(printerJobs.id, jobId), eq(printers.organizationId, orgId)))
	);
	if (!r) throw new ApiError(404, 'Not found');
	return r;
}

/** Manually link a job to a plate of a build in the same team (editor+). */
export async function linkJob(
	db: Db,
	jobId: string,
	orgId: string,
	userId: string,
	buildId: string,
	plateNumber: number,
	partSlugs?: unknown,
	comps?: unknown,
	count?: unknown
): Promise<void> {
	const { job, printer } = await getJobForOrg(db, jobId, orgId);
	const hasCount = count !== undefined && count !== null;
	// A job whose print is logged keeps its pieces (change the log instead).
	if (hasCount && job.runId) throw new ApiError(409, 'This print is already logged');
	const b = await first(
		db.select({ org: builds.organizationId }).from(builds).where(eq(builds.id, buildId))
	);
	if (!b || b.org !== orgId) throw new ApiError(404, 'Build not found');
	const view = await loadBuildView(db, buildId, userId, { livePlan: false });
	if (!view) throw new ApiError(404, 'Build not found');
	if (view.build.kind === 'draft')
		throw new ApiError(400, 'Drafts cannot be linked to print jobs.');
	if (!view.plates.some((p) => p.number === plateNumber)) throw new ApiError(400, 'Unknown plate');
	const chosen = checkPartSlugs(view, plateNumber, partSlugs);
	// An expectation made before a kit or template update may carry a list that no longer fits the part:
	// confirming it links the part without pieces. A list the client typed is still validated strictly.
	const exp = await getExpected(db, printer.organizationId, printer.id);
	const stale =
		Array.isArray(comps) &&
		comps.length <= MAX_PIECES &&
		!!exp?.comps?.length &&
		sameList(comps as number[], exp.comps) &&
		!fittingComps(view, chosen, comps as number[]);
	if (hasCount && comps !== undefined && comps !== null)
		throw new ApiError(400, 'Send either comps or count, not both');
	// Validated here (400 before anything is written); attach resolves it again on the locked view.
	if (hasCount) resolveCount(view, plateNumber, chosen, count);
	const pieces = stale || hasCount ? undefined : checkPieces(view, plateNumber, chosen, comps);
	const status = (printer.lastStatus ?? {
		state: 'printing',
		progress: job.progress
	}) as unknown as PrinterStatus;
	await attach(
		db,
		printer,
		job,
		{
			view,
			plate: plateNumber,
			partSlugs: chosen,
			comps: pieces,
			...(hasCount ? { count: count as number } : {})
		},
		status,
		false,
		userId
	);
	emitPrinterEvent(orgId, { type: 'job', printerId: printer.id });
}

export async function unlinkJob(db: Db, jobId: string, orgId: string): Promise<void> {
	const { job, printer } = await getJobForOrg(db, jobId, orgId);
	await db
		.update(printerJobs)
		.set({ buildId: null, plateNumber: null, partSlugs: null, comps: null })
		.where(eq(printerJobs.id, jobId));
	if (job.buildId)
		emitBuildEvent(job.buildId, {
			type: 'changed',
			kind: 'printer.job.unlink',
			by: null,
			at: new Date().toISOString()
		});
	emitPrinterEvent(orgId, { type: 'job', printerId: printer.id });
}

/**
 * A job ended and nothing was logged for it: its parts that are still Printing (and that no other
 * active job covers) go back to their status from before the print.
 */
async function releaseParts(
	db: Db,
	printer: JobPrinter,
	job: JobRow,
	userId?: string,
	kind = 'printer.job.release',
	result?: string
): Promise<void> {
	if (!job.buildId || !job.partSlugs?.length) return;
	const buildId = job.buildId;
	const others = await db
		.select()
		.from(printerJobs)
		.where(
			and(
				eq(printerJobs.buildId, buildId),
				ne(printerJobs.id, job.id),
				inArray(printerJobs.status, ['printing', 'paused'])
			)
		);
	const held = new Set(others.flatMap((o) => o.partSlugs ?? []));
	const slugs = job.partSlugs.filter((s) => !held.has(s));
	const body = (_tx: Tx, view: BuildView) => ({
		kind,
		payload: {
			printer: printer.name,
			printerId: printer.id,
			jobId: job.id,
			plateNumber: job.plateNumber,
			fileName: job.fileName,
			...(result ? { result } : {})
		},
		patches: releaseUnstarted(view, slugs)
	});
	if (userId) await mutateBuild(db, buildId, userId, body);
	else {
		const actor = await getMemberActor(db, printer.organizationId);
		if (actor) await mutateBuildSystem(db, buildId, actor, printer.name, body);
	}
}

/**
 * Inside a build transaction: lock the job's row and refuse (409, the same as for an already logged
 * print) unless it is finished and not logged (a dismissed one may still be logged).
 */
async function lockUnloggedJob(tx: DbOrTx, jobId: string): Promise<void> {
	const [row] = await tx.select().from(printerJobs).where(eq(printerJobs.id, jobId)).for('update');
	if (!row) throw new ApiError(404, 'Not found');
	if (row.status === 'printing' || row.status === 'paused')
		throw new ApiError(409, 'The print is not finished yet');
	if (row.runId && row.runId !== DISMISSED) throw new ApiError(409, 'This print is already logged');
}

/** "Confirm print log": the user accepts or adjusts what a finished job should be logged as. */
export async function confirmJob(
	db: Db,
	jobId: string,
	orgId: string,
	userId: string,
	body: unknown
): Promise<string> {
	return (await confirmJobRuns(db, jobId, orgId, userId, body)).runId;
}

/**
 * Like `confirmJob`, but also returns every run created: a Partial with `split` (which parts
 * printed OK, and the grams of each half) makes two, and `printer_jobs.run_id` points at the kept one.
 */
export async function confirmJobRuns(
	db: Db,
	jobId: string,
	orgId: string,
	userId: string,
	body: unknown
): Promise<{ runId: string; runIds: string[] }> {
	const { job, printer } = await getJobForOrg(db, jobId, orgId);
	if (!job.buildId || job.plateNumber == null)
		throw new ApiError(400, 'Link the job to a plate first');
	if (job.status === 'printing' || job.status === 'paused')
		throw new ApiError(409, 'The print is not finished yet');
	if (job.runId && job.runId !== DISMISSED) throw new ApiError(409, 'This print is already logged');
	const o = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
	const finished = job.status === 'done';
	const result =
		o.result === 'Failed' || o.result === 'Partial' || o.result === 'Success'
			? o.result
			: finished
				? 'Success'
				: 'Failed';
	const buildId = job.buildId;
	const plateNumber = job.plateNumber;
	/** Everything the log depends on, decided on one view of the build (see the claim below). */
	const plan = (view: BuildView) => {
		// "How many tires in this print?" at the log: the first `count` pieces still to print of the plate's
		// copies part (resolved here, never from the client's list), "all that are left" stored explicitly.
		const counted = o.count !== undefined && o.count !== null;
		const copies = counted ? copiesOnlyPart(view, plateNumber) : null;
		if (counted && !copies)
			throw new ApiError(400, 'A number of pieces only applies to a plate of identical copies');
		const jb: JobRow = copies
			? {
					...job,
					partSlugs: [copies.slug],
					comps: resolveCount(view, plateNumber, job.partSlugs ?? undefined, o.count) ?? copies.left
				}
			: job;
		// A print of some pieces logs Success or Failed, never a split (the run is of exactly those pieces).
		if (
			fittingComps(view, jb.partSlugs, jb.comps) &&
			(result === 'Partial' || (o.split !== undefined && o.split !== null))
		)
			throw new ApiError(400, 'Log Success or Failed for a print of some pieces');
		let split: { keptSlugs: string[]; keptGrams: number | null; lostGrams: number | null } | null =
			null;
		if (o.split !== undefined && o.split !== null) {
			const sp = o.split as Record<string, unknown>;
			if (typeof sp !== 'object' || Array.isArray(sp))
				throw new ApiError(400, 'split must be an object');
			if (result !== 'Partial')
				throw new ApiError(400, 'Per-part results belong to a Partial print');
			const kept = sp.keptSlugs;
			if (
				!Array.isArray(kept) ||
				kept.length > 200 ||
				kept.some((x) => typeof x !== 'string' || !Object.hasOwn(view.state, x))
			)
				throw new ApiError(400, 'keptSlugs must list parts of this build');
			const g = (v: unknown, name: string) => {
				if (v === undefined || v === null) return null;
				if (typeof v !== 'number' || !Number.isFinite(v) || v < 0)
					throw new ApiError(400, `${name} must be a number, 0 or more`);
				if (v > MAX_RUN_GRAMS) throw new ApiError(400, runGramsMessage(name));
				return v;
			};
			split = {
				keptSlugs: kept as string[],
				keptGrams: g(sp.keptGrams, 'keptGrams'),
				lostGrams: g(sp.lostGrams, 'lostGrams')
			};
		}
		// An unseen end has no known duration (finishedAt is when monitoring resumed): only what
		// the client sends is used.
		const elapsed =
			job.status !== 'unseen' && job.startedAt && job.finishedAt
				? (job.finishedAt.getTime() - job.startedAt.getTime()) / 1000
				: null;
		const base = runBody(
			view,
			jb,
			result,
			finished ? jobRunGrams(view, jb) : progressGrams(jobRunGrams(view, jb), job.progress),
			elapsed,
			printer.name,
			new Date(),
			`From ${printer.name}`
		);
		return {
			...base,
			...(o.grams !== undefined && !split ? { grams: o.grams } : {}),
			...(o.hours !== undefined ? { hours: o.hours } : {}),
			...(typeof o.note === 'string' ? { note: o.note } : {}),
			...(typeof o.date === 'string' ? { date: o.date } : {}),
			...(split ? { split } : {})
		};
	};
	const early = await loadBuildView(db, buildId, userId, { livePlan: false });
	if (!early) throw new ApiError(404, 'Not found');
	// Early validation (fast 400s) on the view as it is now; the decision is made again below, on the
	// locked view.
	plan(early);
	// One transaction under the `build:<id>` lock: re-read the job row, refuse if it was logged in the
	// meantime, resolve the count on what is left now, write the run and the job's `run_id` together.
	// A throw rolls everything back; no intermediate `run_id` value is ever stored.
	let ids = { runId: '', runIds: [] as string[] };
	await mutateBuild(db, buildId, userId, async (tx, view, now) => {
		await lockUnloggedJob(tx, jobId);
		const o = await runOutcome(tx, view, now, buildId, userId, plan(view));
		ids = { runId: o.runId, runIds: o.runIds };
		await tx.update(printerJobs).set({ runId: o.runId }).where(eq(printerJobs.id, jobId));
		return o.outcome;
	});
	const { runId, runIds } = ids;
	emitPrinterEvent(orgId, { type: 'job', printerId: printer.id });
	return { runId, runIds };
}

export async function dismissJob(
	db: Db,
	jobId: string,
	orgId: string,
	userId?: string
): Promise<void> {
	const { job, printer } = await getJobForOrg(db, jobId, orgId);
	if (job.status === 'printing' || job.status === 'paused')
		throw new ApiError(409, 'The print is still running');
	const unlogged = !job.runId;
	await db.update(printerJobs).set({ runId: DISMISSED }).where(eq(printerJobs.id, jobId));
	if (unlogged) await releaseParts(db, printer, job, userId);
	if (job.buildId)
		emitBuildEvent(job.buildId, {
			type: 'changed',
			kind: 'printer.job.dismiss',
			by: null,
			at: new Date().toISOString()
		});
	emitPrinterEvent(orgId, { type: 'job', printerId: printer.id });
}
