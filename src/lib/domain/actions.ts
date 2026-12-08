/**
 * Status rules for parts. Pure: each function returns the patches the server
 * should persist; nothing is mutated.
 */
import { today } from './format.ts';
import { plateByNumber } from './accounting.ts';
import { platePieces } from './plate-pieces.ts';
import { carryLogTicks, withoutLogTicks } from './log-ticks.ts';
import type {
	BuildView,
	PartPatch,
	PartState,
	PartStatus,
	Plate,
	PrintRun,
	PrintRunInput
} from './types.ts';

/** The most pieces a part's piece list may name (a sanity cap for request validation). */
export const MAX_PIECES = 200;

/**
 * A copy of `view` with `patches` applied to the part state, for optimistic updates in the
 * browser. Only fields a patch sets change; the server stays the authority and its re-fetched
 * view replaces this one.
 */
export function applyPatches(view: BuildView, patches: PartPatch[]): BuildView {
	if (!patches.length) return view;
	const state = { ...view.state };
	for (const { slug, ...fields } of patches) {
		const cur = state[slug];
		if (!cur) continue;
		const next = { ...cur };
		for (const [k, v] of Object.entries(fields)) {
			if (v !== undefined) (next as Record<string, unknown>)[k] = v;
		}
		// A write of the ticks without a record ends the record (as the server stores it).
		if (fields.comps !== undefined && fields.logTicks === undefined) delete next.logTicks;
		state[slug] = next;
	}
	return { ...view, state };
}

/** Earliest printedOn accepted: the kit did not exist before 2020. */
export const PRINTED_ON_FLOOR = '2020-01-01';

/** A `YYYY-MM-DD` that is a real calendar date, from 2020-01-01 to today (local, like `today()`). */
export function validPrintedOn(value: unknown, now: Date): value is string {
	if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const d = new Date(value + 'T00:00:00Z');
	return (
		!isNaN(d.getTime()) &&
		d.toISOString().slice(0, 10) === value &&
		value >= PRINTED_ON_FLOOR &&
		value <= today(now)
	);
}

/**
 * The ticks a part gets by reaching Printed, whichever way (status badge, part log, plate log, a take-off
 * that puts a printed part back): every piece ticked, and the record (`logTicks`) of the ones that were
 * not ticked before, so going back to To print or Printing, or deleting the log, takes exactly those off
 * again and leaves what the maker ticked by hand. A part with no pieces gets nothing. `shares` are the
 * pieces earlier runs of a multi-run plate ticked: they are the log's, not the maker's.
 */
export function printedTicks(
	view: BuildView,
	slug: string,
	shares: readonly number[] = []
): Pick<PartPatch, 'comps' | 'logTicks'> {
	const part = view.parts.find((p) => p.slug === slug);
	const st = view.state[slug];
	if (!part?.components.length || !st) return {};
	const cur = st.comps ?? {};
	const log = new Set([
		...(carryLogTicks(st, cur) ?? []),
		...part.components.map((_, i) => i).filter((i) => !cur[String(i)] || shares.includes(i))
	]);
	return {
		comps: Object.fromEntries(part.components.map((_, i) => [String(i), true])),
		...(log.size ? { logTicks: [...log].sort((a, b) => a - b) } : {})
	};
}

/**
 * Status change for one part. `opts.printedOn` (already validated by the caller) is honoured only
 * when the new status is Printed: it is how Undo puts back the original printed date.
 */
export function setStatus(
	view: BuildView,
	slug: string,
	status: PartStatus,
	now: Date,
	opts: { printedOn?: string } = {}
): PartPatch[] {
	const st = view.state[slug];
	if (!st || st.status === status) return [];
	const patch: PartPatch = {
		slug,
		status,
		startedAt: status === 'Printing' ? now.toISOString() : null
	};
	if (status !== 'Printing') patch.runEstSeconds = null;
	if (status === 'Printed' && opts.printedOn) patch.printedOn = opts.printedOn;
	else if (status === 'Printed' && !st.printedOn) patch.printedOn = today(now);
	if (status === 'To print') patch.printedOn = null;
	// A status picked by hand ends any piece-level print: the pieces on the printer are no longer a list.
	if (st.printingComps) patch.printingComps = null;
	// Back to To print or Printing: the ticks a whole-plate log or a Printed status set go with it; hand ticks
	// and pieces a Success piece run covers stay. (A patch with comps and no logTicks also ends the record.)
	if ((status === 'To print' || status === 'Printing') && st.logTicks?.length) {
		patch.comps = keepLoggedTicks(view, slug, withoutLogTicks(st.comps ?? {}, st.logTicks));
	}
	// Printed ticks every piece (a hand untick is the maker's override for afterwards, not before).
	if (status === 'Printed') Object.assign(patch, printedTicks(view, slug));
	return [patch];
}

// ---- Pieces: "Print some pieces…" ----------------------------------------------------------------
//
// A part with several pieces (`PartDef.components`, ticked in `PartState.comps`) can go on the printer
// a few pieces at a time. While it does, the part is Printing with `printingComps` = those indexes.
// A run with `comps` ("piece run") covers exactly those pieces: Success ticks them (all ticked =
// Printed, else the part goes back to To print), Failed ticks none and flags Reprint. A piece run is a
// subset run: it never counts as one of a plate's runs.

/** A run that covers only some pieces of one part. */
export function isPieceRun(r: { comps?: readonly number[] | null }): boolean {
	return !!r.comps?.length;
}

/**
 * The pieces of a part that are on the printer as a piece print, read against its CURRENT components
 * (a kit update can change them under a stored `printingComps`): indexes that are not a piece of the
 * part are ignored, and when none remain, or the list covers every piece, or the part has fewer than
 * two pieces, the print counts as a whole-part print (null). Everything that reads `printingComps`
 * (Now printing, the row tag, `canPrintPieces`, the run safety net, printer jobs) goes through this.
 */
export function printingPieces(view: BuildView, slug: string): number[] | null {
	const raw = view.state[slug]?.printingComps;
	const n = view.parts.find((p) => p.slug === slug)?.components.length ?? 0;
	if (!raw?.length || n < 2) return null;
	const ok = [...new Set(raw)].filter((i) => Number.isInteger(i) && i >= 0 && i < n);
	return ok.length && ok.length < n ? ok.sort((a, b) => a - b) : null;
}

/**
 * The pieces the runs of a multi-run plate that are done but not the last one cover: a part with pieces on
 * a plate that prints N times (not per part, not split over plates) has its first `floor(k * n / N)`
 * pieces ticked after k of the N runs, so a half-printed plate shows 8/16, not 0/16. `wins` is the number
 * of whole-plate Success runs of the part; the last run is left out (it completes the part and ticks all).
 */
export function runShares(
	view: Pick<BuildView, 'parts'>,
	plate: Pick<Plate, 'runs' | 'perPartRuns' | 'partPieces'> | undefined,
	slug: string,
	wins: number
): number[] {
	const n = view.parts.find((p) => p.slug === slug)?.components.length ?? 0;
	const needed = plate?.runs ?? 1;
	if (!plate || needed < 2 || plate.perPartRuns || plate.partPieces?.[slug] || n < 2) return [];
	const k = Math.min(Math.max(0, wins), needed - 1);
	return Array.from({ length: Math.floor((k * n) / needed) }, (_, i) => i);
}

/**
 * Pieces of `slug` that a Success piece run in the print log covers, plus the share of a multi-run plate
 * that its finished runs cover (`runShares`), sorted, read against the part's CURRENT components (indexes
 * that no longer fit are ignored). The run history is the source of truth: these pieces are ticked and
 * locked (no hand untick) until the run is deleted, undone or edited away from Success.
 */
export function loggedPieces(
	view: Pick<BuildView, 'runs' | 'parts'> & { plates?: readonly Plate[] },
	slug: string
): number[] {
	const n = view.parts.find((p) => p.slug === slug)?.components.length ?? 0;
	const out = new Set<number>();
	for (const r of view.runs) {
		if (r.result !== 'Success' || r.partSlug !== slug || !r.comps?.length) continue;
		for (const i of r.comps) if (Number.isInteger(i) && i >= 0 && i < n) out.add(i);
	}
	for (const plate of view.plates ?? []) {
		if (plate.runs < 2 || !plate.parts.includes(slug)) continue;
		const wins = view.runs.filter(
			(r) =>
				r.plateNumber === plate.number &&
				r.result === 'Success' &&
				!isPieceRun(r) &&
				(!r.partSlug || r.partSlug === slug) &&
				(!r.partSlugs?.length || r.partSlugs.includes(slug))
		).length;
		for (const i of runShares(view, plate, slug, wins)) out.add(i);
	}
	return [...out].sort((a, b) => a - b);
}

/**
 * `state` with every piece a Success piece run covers ticked (see `loggedPieces`). The view builder
 * applies it, so a build whose stored ticks lack a logged piece (a run edited, an old write) shows and
 * counts it ticked; the stored ticks catch up on the next write to the part. Returns `state` itself
 * when nothing is missing.
 */
export function tickLoggedPieces(
	view: Pick<BuildView, 'runs' | 'parts'> & { plates?: readonly Plate[] },
	state: Record<string, PartState>
): Record<string, PartState> {
	if (!view.runs.some((r) => r.result === 'Success')) return state;
	let out = state;
	for (const slug of Object.keys(state)) {
		const logged = loggedPieces(view, slug);
		const cur = state[slug].comps ?? {};
		if (logged.every((i) => cur[String(i)])) continue;
		if (out === state) out = { ...state };
		out[slug] = {
			...state[slug],
			comps: { ...cur, ...Object.fromEntries(logged.map((i) => [String(i), true])) }
		};
	}
	return out;
}

/**
 * Why a hand write of `comps` for `slug` is refused, or null: a piece a Success run covers cannot be
 * unticked (delete or undo the run instead). Only an explicit `false` counts; a key left out is ticked
 * again by `keepLoggedTicks`.
 */
export function pieceTickError(
	view: Pick<BuildView, 'runs' | 'parts'> & { plates?: readonly Plate[] },
	slug: string,
	comps: Record<string, boolean>
): string | null {
	const bad = loggedPieces(view, slug).filter((i) => comps[String(i)] === false);
	if (!bad.length) return null;
	return `${bad.length === 1 ? 'Piece' : 'Pieces'} ${bad.map((i) => i + 1).join(', ')} ${bad.length === 1 ? 'is' : 'are'} logged in the print log and cannot be unticked; delete or undo that log first`;
}

/** `comps` with the pieces a Success run covers ticked (a hand write never drops them). */
export function keepLoggedTicks(
	view: Pick<BuildView, 'runs' | 'parts'> & { plates?: readonly Plate[] },
	slug: string,
	comps: Record<string, boolean>
): Record<string, boolean> {
	const logged = loggedPieces(view, slug);
	return logged.length
		? { ...comps, ...Object.fromEntries(logged.map((i) => [String(i), true])) }
		: comps;
}

/**
 * The part's CURRENT ticks with one piece set to `on`: what a single-piece tick sends, merged on the
 * server inside the build lock so two quick ticks (or two devices) never overwrite each other.
 */
export function mergePieceTick(
	view: Pick<BuildView, 'state' | 'parts'>,
	slug: string,
	index: number,
	on: boolean
): Record<string, boolean> {
	// Only the part's own piece indexes (0 … pieces-1) survive: stale keys in stored data are dropped.
	const n = view.parts.find((p) => p.slug === slug)?.components.length ?? 0;
	const merged: Record<string, boolean> = { ...view.state[slug]?.comps, [String(index)]: on };
	return Object.fromEntries(
		Object.entries(merged).filter(([k]) => /^\d+$/.test(k) && Number(k) < n)
	);
}

/** Indexes of a part's pieces that are not ticked yet, in order. */
export function piecesLeft(view: BuildView, slug: string): number[] {
	const part = view.parts.find((p) => p.slug === slug);
	const st = view.state[slug];
	if (!part || !st) return [];
	return part.components.map((_, i) => i).filter((i) => !st.comps?.[String(i)]);
}

/**
 * Can "Print some pieces…" be offered for this part? The part is To print or Reprint (not on the
 * printer, not Printed) with two or more pieces still unticked, no piece print is under way, and its
 * plate prints once (a multi-run plate counts whole runs and a perPartRuns plate one part per run: a
 * piece run would miscount them). A part on no plate qualifies. Callers add the editor/draft checks.
 */
export function canPrintPieces(view: BuildView, slug: string): boolean {
	const st = view.state[slug];
	if (!st || (st.status !== 'To print' && st.status !== 'Reprint')) return false;
	if (printingPieces(view, slug)) return false;
	if (piecesLeft(view, slug).length < 2) return false;
	const plate = view.plates.find((p) => p.parts.includes(slug));
	return !plate || (!plate.perPartRuns && plate.runs <= 1);
}

/**
 * Why `comps` cannot start (or be logged as) a piece print of `slug`, or null when it can: distinct
 * integer indexes of the part's pieces, fewer than all of them (all of them is a whole-part print).
 * For `start`, every index must still be unticked.
 */
export function pieceListError(
	view: BuildView,
	slug: string,
	comps: readonly unknown[],
	mode: 'start' | 'log'
): string | null {
	const part = view.parts.find((p) => p.slug === slug);
	if (!part || part.components.length < 2) return 'That part has no separate pieces';
	if (!comps.length) return 'Pick at least one piece';
	// A log of copies (the tires) may name every piece: "all that are left" must be stored explicitly.
	const allOk = mode === 'log' && !!part.copies;
	if (comps.length > MAX_PIECES || (!allOk && comps.length >= part.components.length))
		return 'Pick some of the pieces, not all of them (use the whole-part action for that)';
	const seen = new Set<number>();
	for (const c of comps) {
		if (typeof c !== 'number' || !Number.isInteger(c) || c < 0 || c >= part.components.length)
			return 'Unknown piece';
		if (seen.has(c)) return 'A piece is listed twice';
		seen.add(c);
		if (mode === 'start' && view.state[slug]?.comps?.[String(c)])
			return 'A piece is already ticked';
	}
	return null;
}

/** The part's ticks with `comps` ticked on top (full record, every piece present). */
function withTicks(
	view: BuildView,
	slug: string,
	comps: readonly number[]
): Record<string, boolean> {
	const part = view.parts.find((p) => p.slug === slug);
	const cur = view.state[slug]?.comps ?? {};
	const out: Record<string, boolean> = {};
	(part?.components ?? []).forEach(
		(_, i) => (out[String(i)] = !!cur[String(i)] || comps.includes(i))
	);
	return out;
}

/**
 * Ticking pieces by hand (the part detail's checkboxes). A part with a piece print under way loses
 * the ticked pieces from `printingComps`; when none are left the print is over: the part is Printed
 * if every piece is ticked, else back to To print.
 */
export function setPieceTicks(
	view: BuildView,
	slug: string,
	comps: Record<string, boolean>,
	now: Date
): PartPatch[] {
	const st = view.state[slug];
	if (!st) return [];
	const patch: PartPatch = { slug, comps };
	const carried = carryLogTicks(st, comps);
	if (carried) patch.logTicks = carried;
	const pc = st.printingComps;
	if (pc?.length) {
		const rest = pc.filter((i) => comps[String(i)] !== true);
		if (rest.length !== pc.length) {
			if (rest.length) patch.printingComps = rest;
			else {
				const part = view.parts.find((p) => p.slug === slug);
				const all = !!part && part.components.every((_, i) => comps[String(i)] === true);
				patch.printingComps = null;
				patch.startedAt = null;
				patch.runEstSeconds = null;
				patch.status = all ? 'Printed' : 'To print';
				if (all && !st.printedOn) patch.printedOn = today(now);
			}
		}
	}
	return [patch];
}

function hasLoggedSuccess(view: BuildView, slug: string): boolean {
	return view.runs.some(
		(r) =>
			r.plateNumber != null &&
			r.result === 'Success' &&
			!isPieceRun(r) &&
			runTargets(view, { ...r, plateNumber: r.plateNumber }).includes(slug)
	);
}

/**
 * A part of a multi-run plate that is marked Printing only because a run was logged and more are
 * needed: a successful run covers it, and it has no start time (logging a run clears it). Nothing
 * is on the printer for it right now; the next run starts it again.
 */
export function betweenRuns(view: BuildView, slug: string): boolean {
	const st = view.state[slug];
	if (!st || st.status !== 'Printing' || st.startedAt) return false;
	return view.runs.some(
		(r) =>
			r.plateNumber != null &&
			r.result === 'Success' &&
			!isPieceRun(r) &&
			runTargets(view, { ...r, plateNumber: r.plateNumber }).includes(slug)
	);
}

/** A live printer job already covering the parts: its real start and (optional) total run time. */
export interface LiveStart {
	startedAt: Date;
	runEstSeconds?: number | null;
}

/**
 * Mark parts Printing. `comps` (one slug only; the caller validated it with `pieceListError`) makes it
 * a piece-level print: the part is Printing with `printingComps` = those pieces. Without it a part
 * that carried a piece list goes back to a whole-part print. `plateNumber` (a plate-level start): a
 * part split over plates (`platePieces`) prints only that plate's unticked pieces.
 */
export function startPrinting(
	view: BuildView,
	slugs: string[],
	now: Date,
	live?: LiveStart | null,
	comps?: readonly number[] | null,
	plateNumber?: number | null
): PartPatch[] {
	const out: PartPatch[] = [];
	const start =
		live && !isNaN(live.startedAt.getTime()) && live.startedAt < now ? live.startedAt : now;
	for (const slug of slugs) {
		const st = view.state[slug];
		if (st && (st.status !== 'Printing' || betweenRuns(view, slug))) {
			const patch: PartPatch = { slug, status: 'Printing', startedAt: start.toISOString() };
			if (live && start === live.startedAt && live.runEstSeconds != null) {
				patch.runEstSeconds = live.runEstSeconds;
			}
			// A plate start of a part split over plates is a piece print of THIS plate's unticked pieces.
			const mine =
				plateNumber != null && !comps?.length ? platePieces(view, plateNumber, slug) : null;
			const left = mine?.filter((i) => !st.comps?.[String(i)]);
			if (comps?.length && slugs.length === 1)
				patch.printingComps = [...comps].sort((a, b) => a - b);
			else if (left?.length) patch.printingComps = left;
			else if (st.printingComps) patch.printingComps = null;
			out.push(patch);
		}
	}
	return out;
}

export function stopPrinting(view: BuildView, slugs: string[]): PartPatch[] {
	const out: PartPatch[] = [];
	for (const slug of slugs) {
		const st = view.state[slug];
		if (st && st.status === 'Printing') {
			// A logged successful run covers the part: taking the next run off the printer puts it
			// back between runs (still Printing, no start time), not back to To print.
			if (!st.printedOn && hasLoggedSuccess(view, slug)) {
				if (st.startedAt || st.runEstSeconds != null || st.printingComps) {
					out.push({
						slug,
						status: 'Printing',
						startedAt: null,
						runEstSeconds: null,
						...(st.printingComps ? { printingComps: null } : {})
					});
				}
				continue;
			}
			out.push({
				slug,
				status: st.printedOn ? 'Printed' : 'To print',
				startedAt: null,
				runEstSeconds: null,
				...(st.printingComps ? { printingComps: null } : {}),
				...(st.printedOn ? printedTicks(view, slug) : {})
			});
		}
	}
	return out;
}

/** A cancelled or failed job under this progress (%) never really started. */
export const NO_PROGRESS_PCT = 1;
/** With no progress reported, a job that ended within this many seconds of its start counts as not started. */
export const NO_PROGRESS_MAX_ELAPSED_SEC = 600;

/**
 * Did a printer job that ended as cancelled/failed effectively never print? Conservative:
 * a completed layer beyond the first, or progress of 1% or more, means it did. With no
 * progress reported the print counts as not started only when it ended within
 * `NO_PROGRESS_MAX_ELAPSED_SEC` of its start; with neither known the user is asked.
 */
export function jobNeverStarted(i: {
	progress: number | null | undefined;
	layer?: number | null;
	elapsedSec?: number | null;
}): boolean {
	if (i.layer != null && i.layer > 1) return false;
	if (i.progress != null) return i.progress < NO_PROGRESS_PCT;
	return i.elapsedSec != null && i.elapsedSec < NO_PROGRESS_MAX_ELAPSED_SEC;
}

/** Set when the print started; a time in the future is clamped to `now`. */
export function setPrintStart(
	view: BuildView,
	slugs: string[],
	when: Date,
	now: Date
): PartPatch[] {
	if (isNaN(when.getTime())) return [];
	const iso = new Date(Math.min(when.getTime(), now.getTime())).toISOString();
	return slugs.filter((s) => view.state[s]).map((slug) => ({ slug, startedAt: iso }));
}

export function setRunEstimate(
	view: BuildView,
	slugs: string[],
	seconds: number | null
): PartPatch[] {
	return slugs.filter((s) => view.state[s]).map((slug) => ({ slug, runEstSeconds: seconds }));
}

/** Part slugs a logged run affects. */
export function runTargets(view: BuildView, run: PrintRunInput): string[] {
	if (run.plateNumber == null) return run.partSlug ? [run.partSlug] : [];
	const plate = plateByNumber(view, run.plateNumber);
	if (!plate) return run.partSlug ? [run.partSlug] : [];
	if (run.partSlug) return plate.parts.includes(run.partSlug) ? [run.partSlug] : [];
	const subset = run.partSlugs?.filter((s) => plate.parts.includes(s));
	if (subset && subset.length && subset.length < plate.parts.length) return subset;
	return plate.parts.slice();
}

/**
 * Patches for logging a run. `view.runs` must not yet include `run`.
 * A plate run: Success on the last needed run prints the parts (earlier ones
 * leave them Printing), Failed flags unprinted parts for Reprint. A part-log
 * run (no plate): Success prints, Failed flags for Reprint.
 */
export interface RunOpts {
	/**
	 * Slugs that are on a live printer job right now (status printing/paused). A Failed or Partial
	 * run leaves such a part alone (still Printing, start time and estimate kept): the print that
	 * is running is a newer attempt than the run being logged.
	 */
	livePrinting?: ReadonlySet<string>;
}

export function applyRun(
	view: BuildView,
	run: PrintRunInput,
	now: Date,
	opts: RunOpts = {}
): PartPatch[] {
	void now;
	const live = opts.livePrinting;
	const keepLive = (slug: string) =>
		run.result !== 'Success' && !!live?.has(slug) && view.state[slug]?.status === 'Printing';
	const targets = runTargets(view, run).filter((s) => view.state[s]);
	if (!targets.length) return [];
	// A run on the part's own pieces: it ticks (or fails) those pieces only.
	const slugOf = run.partSlug;
	if (slugOf && isPieceRun(run)) return applyPieceRun(view, run, slugOf, keepLive(slugOf));
	// The print that ends here is no longer a piece print.
	const endPieces = (slug: string): Partial<PartPatch> =>
		view.state[slug].printingComps ? { printingComps: null } : {};

	if (run.plateNumber == null) {
		const out: PartPatch[] = [];
		for (const slug of targets) {
			const st = view.state[slug];
			if (st.status === 'Printed' || keepLive(slug)) continue;
			if (run.result === 'Success') {
				out.push({
					slug,
					status: 'Printed',
					printedOn: run.date,
					startedAt: null,
					runEstSeconds: null,
					...endPieces(slug),
					...printedTicks(view, slug)
				});
			} else if (run.result === 'Failed') {
				out.push({
					slug,
					status: 'Reprint',
					startedAt: null,
					runEstSeconds: null,
					...endPieces(slug)
				});
			}
		}
		return out;
	}

	const plate = plateByNumber(view, run.plateNumber);
	const needed = Math.max(1, plate?.runs || 1);
	const wins =
		view.runs.filter(
			(r) =>
				r.plateNumber === run.plateNumber &&
				r.result === 'Success' &&
				!isPieceRun(r) &&
				(run.partSlug ? r.partSlug === run.partSlug : !r.partSlug)
		).length + (run.result === 'Success' ? 1 : 0);

	return targets.flatMap((slug): PartPatch[] => {
		if (keepLive(slug)) return [];
		const st = view.state[slug];
		const patch: PartPatch = { slug, startedAt: null, runEstSeconds: null, ...endPieces(slug) };
		if (run.result === 'Success') {
			if (wins >= needed) {
				patch.status = 'Printed';
				if (!st.printedOn) patch.printedOn = run.date;
				Object.assign(patch, printedTicks(view, slug, runShares(view, plate, slug, wins - 1)));
			} else if (st.status !== 'Printed') {
				patch.status = 'Printing';
			}
		} else if (run.result === 'Failed' && st.status !== 'Printed') {
			patch.status = 'Reprint';
		} else if (st.printingComps && st.status === 'Printing') {
			// A Partial of a piece print: it is over; the pieces are not ticked.
			patch.status = 'To print';
		}
		return [patch];
	});
}

/** What a run on some pieces of one part does to the part (see the Pieces section above). */
function applyPieceRun(
	view: BuildView,
	run: PrintRunInput,
	slug: string,
	keepLive: boolean
): PartPatch[] {
	const st = view.state[slug];
	const part = view.parts.find((p) => p.slug === slug);
	if (!st || !part?.components.length || st.status === 'Printed' || keepLive) return [];
	const base: PartPatch = { slug, startedAt: null, runEstSeconds: null, printingComps: null };
	if (run.result === 'Success') {
		const comps = withTicks(view, slug, run.comps ?? []);
		const logTicks = carryLogTicks(st, comps);
		const kept = logTicks ? { logTicks } : {};
		return part.components.every((_, i) => comps[String(i)])
			? [{ ...base, status: 'Printed', printedOn: run.date, comps, ...kept }]
			: [{ ...base, status: 'To print', comps, ...kept }];
	}
	// Failed: nothing ticked, the part is flagged like any failed print. A Partial is not offered for
	// pieces; if one arrives it only ends the print on the printer.
	if (run.result === 'Failed') return [{ ...base, status: 'Reprint' }];
	return st.status === 'Printing' ? [{ ...base, status: 'To print' }] : [];
}

/** A log that covers only some parts or pieces of its plate (a subset or piece run). */
const isPartialLog = (r: PrintRun): boolean =>
	!!r.partSlug || !!r.partSlugs?.length || isPieceRun(r);

/** Successful whole-plate prints logged on a plate: the ones that count toward its number of prints. */
export function plateWholeWins(view: BuildView, plate: Plate): number {
	return view.runs.filter(
		(r) => r.plateNumber === plate.number && r.result === 'Success' && !isPartialLog(r)
	).length;
}

/** The fewest prints a plate can be set to: one, or the successful whole-plate prints already logged. */
export function minPlateRuns(view: BuildView, plate: Plate): number {
	return Math.max(1, plateWholeWins(view, plate));
}

/**
 * Why a plate's number of prints cannot be changed right now, or null when it can. `live` are the
 * parts on a live printer job of the build (the server passes them; the client leaves it out).
 * Not changeable: plates printed in runs of their own (twins, the rims), arranged plates (the
 * arrangement decides the prints), plates that hold only some pieces of a part, a plate with a part
 * on the printer (a part between two prints is fine), and a plate with logs for only some of its
 * parts or pieces.
 */
export function plateRunsBlocker(
	view: BuildView,
	plate: Plate,
	live?: ReadonlySet<string>
): string | null {
	if (plate.parts.some((s) => view.parts.find((p) => p.slug === s)?.copies))
		return 'The pieces on this plate decide when it is done: print as many as you like per print.';
	if (plate.perPartRuns)
		return 'Each part of this plate is printed in runs of its own, so its number of prints is fixed.';
	if (plate.source === 'arranged')
		return 'This plate was arranged for your printer; arrange the plates again to change how many prints it takes.';
	if (Object.keys(plate.partPieces ?? {}).length)
		return 'This plate holds only some pieces of a part, so its number of prints is fixed.';
	const onPrinter = plate.parts.some((s) => {
		const st = view.state[s];
		return !!st && ((st.status === 'Printing' && !betweenRuns(view, s)) || !!live?.has(s));
	});
	if (onPrinter) return 'Part of this plate is printing now. Change the number of prints after it.';
	if (view.runs.some((r) => r.plateNumber === plate.number && isPartialLog(r)))
		return 'This plate has logs for only some of its parts or pieces, so its number of prints is fixed.';
	return null;
}

/** "Run 1 of 2" data, or null when only one run is needed. */
export function runInfo(
	view: BuildView,
	plateNumber: number,
	partSlug?: string
): { run: number; of: number } | null {
	const plate = plateByNumber(view, plateNumber);
	if (!plate) return null;
	if (plate.perPartRuns && !partSlug) return null;
	const needed = plate.runs;
	if (needed < 2) return null;
	const wins = view.runs.filter(
		(r) =>
			r.plateNumber === plateNumber &&
			r.result === 'Success' &&
			!isPieceRun(r) &&
			(plate.perPartRuns ? r.partSlug === partSlug : !r.partSlug)
	).length;
	return { run: Math.min(wins + 1, needed), of: needed };
}
