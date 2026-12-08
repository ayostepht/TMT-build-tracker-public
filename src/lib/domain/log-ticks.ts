/**
 * The record of which piece ticks a whole-plate Success log NEWLY set ("log ticks"), so that deleting
 * that log, or putting the part back to To print, clears exactly those ticks and leaves the ones the
 * maker set by hand (see `applyRun`, `recomputeParts`, `setStatus`).
 *
 * Storage: no column of its own. The record rides in `build_parts.comps` (a jsonb map of boolean
 * values) as extra keys `log:<piece index>` = true, next to the piece indexes `0`, `1`, ... Why this
 * shape: every reader of the ticks looks pieces up by index (`comps[String(i)]`) and hand writes keep
 * only numeric keys (`/^\d+$/`), so a build written by this code still loads and works on the previous
 * image, and an old client's or old server's whole-map write simply drops the record (a missing record
 * means nothing is cleared, today's behaviour). The values are booleans, so the previous image's
 * "comps values must be booleans" check still passes. `loadBuildView` splits the keys out into
 * `PartState.logTicks`; nothing else sees them, and requests never carry them (a `log:` key in a
 * request body is not a piece index and is dropped like any other stray key).
 *
 * Rules: a write of the part's ticks keeps the record only when its patch carries `logTicks`
 * (`carryLogTicks`: the record limited to pieces that are still ticked); a patch with `comps` and no
 * `logTicks` ends the record. So a piece the maker unticks leaves the record, and ticking it again by
 * hand makes it the maker's own: a later delete of the log leaves it ticked.
 */
import type { PartState } from './types.ts';

export const LOG_TICK_PREFIX = 'log:';
const RECORD_KEY = /^log:(\d{1,4})$/;

/** The stored map split into the ticks readers see (everything but the record) and the record (sorted). */
export function splitLogTicks(stored: Record<string, boolean>): {
	comps: Record<string, boolean>;
	logTicks: number[];
} {
	const comps: Record<string, boolean> = {};
	const log: number[] = [];
	for (const [k, v] of Object.entries(stored)) {
		const m = RECORD_KEY.exec(k);
		if (!m) comps[k] = v;
		else if (v === true) log.push(Number(m[1]));
	}
	return { comps, logTicks: log.sort((a, b) => a - b) };
}

/** The record limited to real pieces (index < `pieceCount`): a corrupt or crafted `log:<i>` key makes no phantom tick. */
export function capLogTicks(logTicks: readonly number[], pieceCount: number): number[] {
	return logTicks.filter((i) => i < pieceCount);
}

/** What gets stored: `comps` plus the record keys of `logTicks` (none when empty). */
export function joinLogTicks(
	comps: Record<string, boolean>,
	logTicks: readonly number[] | null | undefined
): Record<string, boolean> {
	const out = { ...comps };
	for (const i of logTicks ?? [])
		if (Number.isInteger(i) && i >= 0) out[LOG_TICK_PREFIX + i] = true;
	return out;
}

/** The record of `st` that is still ticked in `comps`, or undefined when none is left (the patch omits it). */
export function carryLogTicks(
	st: Pick<PartState, 'logTicks'> | undefined,
	comps: Record<string, boolean>
): number[] | undefined {
	const keep = (st?.logTicks ?? []).filter((i) => comps[String(i)]);
	return keep.length ? keep : undefined;
}

/** `comps` without the pieces of the record (they were ticked by a log, not by hand). */
export function withoutLogTicks(
	comps: Record<string, boolean>,
	logTicks: readonly number[]
): Record<string, boolean> {
	const out = { ...comps };
	for (const i of logTicks) delete out[String(i)];
	return out;
}
