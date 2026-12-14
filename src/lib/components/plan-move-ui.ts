/**
 * Print planner, manual moves: the pure helpers behind the drag and drop on the Gantt, the "Move to…" list and
 * the swap list. What a move means (pin and re-flow) and how it is checked and stored lives in
 * `domain/plan-move.ts`; this file only turns pointer positions and plan rows into choices and words.
 * No DB, Svelte or Node imports; times are epoch ms.
 */
import type { PlanRow } from '../domain/planner.ts';
import type { MoveIssue } from '../domain/plan-move.ts';
import type { TlBlock, TlLane } from './plan-timeline.ts';
import { durLabel, whenLabel } from './plan-view.ts';

const HOUR = 3_600_000;

/** The blocks a moved plate queues among on a printer: planned prints, not a running job, not the plate itself. */
export function queueBlocks(lane: Pick<TlLane, 'blocks'>, movingPlate: number): TlBlock[] {
	return lane.blocks
		.filter((b) => b.kind !== 'run' && !(b.kind === 'plan' && b.plate === movingPlate))
		.sort((a, b) => a.start - b.start);
}

/**
 * Where a drop at time `atMs` lands in the printer's queue: the number of queued prints whose middle is
 * before it (0 = next). Matches `anchorAtPosition` of the domain, which counts rows without the moving plate.
 */
export function dropPosition(
	queue: readonly Pick<TlBlock, 'start' | 'end'>[],
	atMs: number
): number {
	let k = 0;
	for (const b of queue) if ((b.start + b.end) / 2 < atMs) k++;
	return k;
}

/** The position the plate holds now on `lane` (queued prints before its first block); null when it is not there. */
export function currentPosition(lane: Pick<TlLane, 'blocks'>, plate: number): number | null {
	const mine = lane.blocks.filter((b) => b.kind === 'plan' && b.plate === plate);
	if (!mine.length) return null;
	const first = Math.min(...mine.map((b) => b.start));
	return queueBlocks(lane, plate).filter((b) => b.start < first).length;
}

/**
 * About when a plate dropped at `position` would start: when the print before it frees the printer, or, as
 * the next print, when the printer's first queued print starts now (never in the past). The planner re-flows
 * around the pin, so the real time can differ a little (opening hours): the UI says "about".
 */
export function dropEstimate(
	lane: Pick<TlLane, 'blocks'>,
	queue: readonly TlBlock[],
	position: number,
	now: number
): number {
	if (position > 0) {
		const prev = queue[Math.min(position, queue.length) - 1];
		return Math.max(now, prev?.row?.freeAt ?? prev?.end ?? now);
	}
	const run = lane.blocks.find((b) => b.kind === 'run');
	const first = queue[0];
	return Math.max(now, first ? first.start : (run?.end ?? now));
}

/** x (px from the track's left edge) of the insertion marker for `position`: before the first queued print, or after the one before. */
export function dropX(
	queue: readonly TlBlock[],
	position: number,
	xOfMs: (ms: number) => number,
	now: number
): number {
	if (position <= 0) return xOfMs(queue[0]?.start ?? now);
	return xOfMs(queue[Math.min(position, queue.length) - 1].end);
}

/** The text of one drop: where, when, and what is wrong. */
export function dropText(opts: {
	printerName: string;
	position: number;
	start: number;
	now: number;
	tz: string;
	hard: readonly MoveIssue[];
	soft: readonly MoveIssue[];
}): string {
	if (opts.hard.length) return `Not allowed on ${opts.printerName}: ${opts.hard[0].message}`;
	const where = opts.position === 0 ? 'next' : `place ${opts.position + 1}`;
	const when = `starts about ${whenLabel(opts.start, opts.now, opts.tz)}`;
	return `${opts.printerName}, ${where}: ${when}${opts.soft.length ? ' (asks you to confirm)' : ''}`;
}

// ---- the "Move to…" list ------------------------------------------------------------------------------

export interface PositionChoice {
	/** 0 = next on the printer; this is what `moveTarget` takes. */
	position: number;
	label: string;
	/** "Starts about Tue 08:00". */
	detail: string;
	/** The place the plate holds now (picking it changes nothing). */
	current: boolean;
}

/**
 * The places a plate can take on one printer: next, after each queued print, and (when there is any) the
 * end of the queue is simply the last "After …". `rows` are the printer's rows of the SHARED plan in time
 * order; the moving plate's own rows are left out, like `anchorAtPosition`. `ownPlate` is the plate that moves
 * (a row of another build with the same number is not it).
 */
export function positionChoices(
	rows: readonly PlanRow[],
	ownPlate: number,
	now: number,
	tz: string,
	currentAt: number | null
): PositionChoice[] {
	const q = rows.filter((r) => !(r.plate === ownPlate && !r.buildId));
	const name = (r: PlanRow) => (r.buildName ? `${r.label} (${r.buildName})` : r.label);
	const out: PositionChoice[] = [
		{
			position: 0,
			label: q.length ? `Next, before ${name(q[0])}` : 'Next (nothing else is queued here)',
			detail: `Starts about ${whenLabel(Math.max(now, q[0]?.start ?? now), now, tz)}`,
			current: currentAt === 0
		}
	];
	q.forEach((r, i) => {
		out.push({
			position: i + 1,
			label: i === q.length - 1 ? `At the end, after ${name(r)}` : `After ${name(r)}`,
			detail: `Starts about ${whenLabel(Math.max(now, r.freeAt), now, tz)}`,
			current: currentAt === i + 1
		});
	});
	return out;
}

// ---- swaps --------------------------------------------------------------------------------------------

const MINUS = '−';

/** "+30 min", "−15 min", "+1 h 05 min", "same length". */
export function swapDiffLabel(diffSec: number): string {
	const m = Math.round(Math.abs(diffSec) / 60);
	if (m === 0) return 'same length';
	const h = Math.floor(m / 60);
	const rest = m % 60;
	const body = h ? `${h} h${rest ? ` ${String(rest).padStart(2, '0')} min` : ''}` : `${m} min`;
	return `${diffSec < 0 ? MINUS : '+'}${body}`;
}

/** Plain-language version for assistive tech and titles ("30 minutes longer"). */
export function swapDiffWords(diffSec: number): string {
	const m = Math.round(Math.abs(diffSec) / 60);
	if (m === 0) return 'the same length';
	return `${durLabel(m * 60_000)} ${diffSec < 0 ? 'shorter' : 'longer'}`;
}

/** Hours between two instants, for the pixel maths in the drag (kept here so the Gantt stays small). */
export const msAt = (from: number, px: number, pph: number): number => from + (px / pph) * HOUR;
