/**
 * Re-derive part statuses from a run history, for when a past print log is
 * edited or deleted. Pure; it replays the runs through `applyRun`, so the rules
 * are the ones used when logging.
 */
import { applyRun, isPieceRun, plateWholeWins, runTargets, type RunOpts } from './actions.ts';
import { plateByNumber } from './accounting.ts';
import { readLegacyRuns } from './plate-pieces.ts';
import { withoutLogTicks } from './log-ticks.ts';
import type { BuildView, PartPatch, PartState, PrintRun } from './types.ts';

/**
 * Patches that make `slugs` consistent with `runs` (oldest first, the history
 * AFTER the edit). Parts not in `slugs` are never touched. Per part:
 * enough Success runs -> Printed (printedOn = the completing run's date, all
 * components ticked when it was not Printed before); otherwise a Failed run
 * leaves Reprint; some Success runs but not enough -> Printing only when the
 * part is Printing now, else To print; no runs -> To print.
 * A slug in `opts.livePrinting` that is Printing now stays Printing (start time and estimate kept)
 * unless the history completes it: a newer print is running on a live job. So does a part with a
 * piece print on the printer (`printingComps`), whatever runs are edited.
 * Piece runs (`PrintRun.comps`): the ticks they made are replayed too. The part's ticks are first
 * stripped of the pieces its piece Success runs in the OLD history (`view.runs`) ticked, then the NEW
 * history ticks its own again, so deleting or failing a piece run unticks exactly those pieces and
 * pieces ticked by hand otherwise stay.
 * Returns only the patches that change something.
 */
export function recomputeParts(
	view: BuildView,
	runs: PrintRun[],
	slugs: string[],
	opts: RunOpts & {
		/** Default true: a part with a piece print on the printer stays Printing (see above). `releaseUnstarted` sets false. */
		keepPieces?: boolean;
	} = {}
): PartPatch[] {
	// An edited or filtered history may hold old whole-plate logs of a copies plate as raw rows: read them as pieces again.
	runs = readLegacyRuns(view, runs);
	const out: PartPatch[] = [];
	for (const slug of new Set(slugs)) {
		const cur = view.state[slug];
		if (!cur) continue;

		// Pieces the old history's successful piece runs ticked: not the part's own to keep.
		const pieceSuccess = (rs: readonly PrintRun[]) =>
			rs.filter((r) => r.result === 'Success' && isPieceRun(r) && r.partSlug === slug && r.comps);
		const oldPieces = pieceSuccess(view.runs);
		const touchesPieces = oldPieces.length > 0 || pieceSuccess(runs).length > 0;
		// With piece runs in play the ticks are replayed from a base without the pieces a whole-plate log
		// newly ticked either (`cur.logTicks`): the replay of that log, if it is still there, sets them again.
		const record = cur.logTicks ?? [];
		const baseTicks = { ...cur.comps };
		for (const r of oldPieces) for (const i of r.comps ?? []) delete baseTicks[String(i)];
		for (const i of record) delete baseTicks[String(i)];

		let sim: PartState = {
			...cur,
			status: 'To print',
			startedAt: null,
			printedOn: null,
			runEstSeconds: null,
			comps: touchesPieces ? baseTicks : cur.comps,
			printingComps: null
		};
		let compsPatch: Record<string, boolean> | undefined;
		let compsLog: number[] | undefined;
		const seen: PrintRun[] = [];
		for (const r of runs) {
			if (runTargets(view, r).includes(slug)) {
				const simView: BuildView = { ...view, state: { ...view.state, [slug]: sim }, runs: seen };
				const p = applyRun(simView, r, new Date(), opts).find((x) => x.slug === slug);
				if (p) {
					const { slug: _s, comps, logTicks, ...rest } = p;
					void _s;
					sim = { ...sim, ...rest };
					// A piece run's ticks carry on to the next run; a whole run's "all ticked" is only
					// written back when it completes a part that was not Printed before.
					if (comps && isPieceRun(r)) sim.comps = comps;
					else if (comps) {
						compsPatch = comps;
						compsLog = logTicks;
					}
				}
			}
			seen.push(r);
		}

		let status = sim.status;
		if (status === 'Printing' && cur.status !== 'Printing') status = 'To print';
		if (status !== 'Printed' && cur.status === 'Printing' && opts.livePrinting?.has(slug)) {
			status = 'Printing';
		}
		// A piece print on the printer now is newer than any run edited here.
		const pieceOnPrinter =
			opts.keepPieces !== false && cur.status === 'Printing' && !!cur.printingComps?.length;
		if (status !== 'Printed' && pieceOnPrinter) status = 'Printing';
		const keepPrinting = status === 'Printing';
		const printedOn = status === 'Printed' ? sim.printedOn : null;
		const startedAt = keepPrinting ? cur.startedAt : null;
		const runEstSeconds = keepPrinting ? cur.runEstSeconds : null;

		const patch: PartPatch = { slug };
		if (status !== cur.status) patch.status = status;
		if (printedOn !== cur.printedOn) patch.printedOn = printedOn;
		if (startedAt !== cur.startedAt) patch.startedAt = startedAt;
		if (runEstSeconds !== cur.runEstSeconds) patch.runEstSeconds = runEstSeconds;
		if (status === 'Printed' && cur.status !== 'Printed' && compsPatch) {
			patch.comps = compsPatch;
			if (compsLog?.length) patch.logTicks = compsLog;
		}
		if (touchesPieces) {
			// A part a whole-plate log still completes takes that log's ticks (the base above left out its record).
			const byLog =
				status === 'Printed' && record.length > 0 && !patch.comps ? compsPatch : undefined;
			const ticks = status === 'Printed' && patch.comps ? patch.comps : (byLog ?? sim.comps);
			const same = (a: Record<string, boolean>, b: Record<string, boolean>) =>
				[...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => !!a[k] === !!b[k]);
			if (!same(ticks, cur.comps ?? {})) {
				patch.comps = ticks;
				if (byLog && compsLog?.length) patch.logTicks = compsLog;
			}
		}
		// No whole-plate log completes the part any more: the ticks such a log newly set go with it
		// (hand ticks and pieces a remaining Success piece run covers stay). `comps` without `logTicks`
		// also ends the record. A part still completed keeps its ticks and its record untouched.
		if (record.length && status !== 'Printed') {
			const covered = new Set(pieceSuccess(runs).flatMap((r) => r.comps ?? []));
			const own = record.filter((i) => !covered.has(i));
			patch.comps = withoutLogTicks(patch.comps ?? (touchesPieces ? sim.comps : cur.comps), own);
		}
		// The piece list goes with a print that is no longer on the printer.
		if (cur.printingComps && !(keepPrinting && pieceOnPrinter)) patch.printingComps = null;
		if (Object.keys(patch).length > 1) out.push(patch);
	}
	return out;
}

/**
 * A plate was sent and the job ended before anything printed: parts still Printing go back to
 * the status their run history gives them (`recomputeParts`): Reprint after a failure with no
 * later success, Printed when every run is done, Printing between the runs of a multi-run part,
 * else To print (Printed when it was marked printed by hand). Start time and run time are cleared.
 */
export function releaseUnstarted(view: BuildView, slugs: string[]): PartPatch[] {
	const printing = slugs.filter((s) => view.state[s]?.status === 'Printing');
	const byRuns = new Map(
		recomputeParts(view, view.runs, printing, { keepPieces: false }).map((p) => [p.slug, p])
	);
	return printing.map((slug) => {
		const p = byRuns.get(slug);
		const patch: PartPatch = { slug, startedAt: null, runEstSeconds: null };
		if (view.state[slug].printingComps) patch.printingComps = null;
		if (p?.status === 'To print' && view.state[slug].printedOn) {
			patch.status = 'Printed';
			return patch;
		}
		if (p?.status) patch.status = p.status;
		if (p?.printedOn !== undefined) patch.printedOn = p.printedOn;
		if (p?.comps) patch.comps = p.comps;
		if (p?.logTicks) patch.logTicks = p.logTicks;
		return patch;
	});
}

/**
 * Patches for setting a plate to `runs` prints (the caller validated the number: at least
 * `minPlateRuns`, at most `MAX_RUNS`, and `plateRunsBlocker` is null). The plate's parts are replayed
 * from the run history against the new count (`recomputeParts`): fewer prints needed can complete a
 * part, more prints needed put a completed part back between runs ("Printing", nothing on the
 * printer, like after any print of a multi-run plate that is not the last). A part marked Printed
 * by hand (not by logs reaching the old count) stays Printed.
 */
export function plateRunsPatches(
	view: BuildView,
	plateNumber: number,
	runs: number,
	opts: RunOpts = {}
): PartPatch[] {
	const plate = plateByNumber(view, plateNumber);
	if (!plate) return [];
	const sim: BuildView = {
		...view,
		plates: view.plates.map((p) => (p.number === plateNumber ? { ...p, runs } : p))
	};
	const wins = plateWholeWins(view, plate);
	const byRuns = new Map(recomputeParts(sim, view.runs, plate.parts, opts).map((p) => [p.slug, p]));
	const out: PartPatch[] = [];
	for (const slug of plate.parts) {
		const cur = view.state[slug];
		if (!cur) continue;
		const patch = byRuns.get(slug);
		if (cur.status === 'Printed') {
			// Printed by hand (the logs never reached the old count), or still done: nothing to undo.
			if (wins < plate.runs || wins >= runs) continue;
			out.push({
				slug,
				status: 'Printing',
				printedOn: null,
				startedAt: null,
				runEstSeconds: null
			});
		} else if (patch) out.push(patch);
	}
	return out;
}
