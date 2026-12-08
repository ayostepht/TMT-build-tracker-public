/**
 * A part that is Printed shows all its pieces ticked, whichever way it got there (status badge, part log,
 * plate log), and the ticks it inherited that way go again when it is put back to To print or Printing
 * (hand ticks stay). A plate that prints N times ticks that run's share of the pieces after each run.
 */
import { describe, expect, it } from 'vitest';
import { applyRun, loggedPieces, setPieceTicks, setStatus, stopPrinting } from './actions.ts';
import { joinLogTicks, splitLogTicks } from './log-ticks.ts';
import { recomputeParts } from './recompute.ts';
import { makeView, run } from './fixtures.ts';
import type { BuildView, PartPatch } from './types.ts';

const now = new Date(2026, 2, 5, 12, 0, 0);
const H = 'harness';
const ALL = [0, 1, 2, 3, 4, 5, 6, 7, 8];
const ticks = (v: BuildView) =>
	Object.entries(v.state[H].comps)
		.filter(([, on]) => on)
		.map(([i]) => Number(i));

/** What the server stores and reads back, derived ticks of a multi-run plate included (`loadBuildView`). */
function persist(v: BuildView, patches: PartPatch[]): BuildView {
	const state = { ...v.state };
	for (const { slug, comps, logTicks, ...rest } of patches) {
		const cur = state[slug];
		const stored =
			comps !== undefined ? joinLogTicks(comps, logTicks) : joinLogTicks(cur.comps, cur.logTicks);
		const { comps: c, logTicks: l } = splitLogTicks(stored);
		const next = { ...cur, ...rest, comps: c };
		if (l.length) next.logTicks = l;
		else delete next.logTicks;
		state[slug] = next;
	}
	return { ...v, state };
}
const hand = (v: BuildView, on: number[], off: number[] = []) =>
	persist(v, [
		{
			slug: H,
			comps: {
				...v.state[H].comps,
				...Object.fromEntries(on.map((i) => [i, true])),
				...Object.fromEntries(off.map((i) => [i, false]))
			}
		}
	]);
const status = (v: BuildView, s: Parameters<typeof setStatus>[2]) =>
	persist(v, setStatus(v, H, s, now));
const logRun = (v: BuildView, r: ReturnType<typeof run>) => ({
	...persist(v, applyRun(v, r, now)),
	runs: [...v.runs, r]
});
const multiRun = (runs: number): BuildView => {
	const v = makeView();
	return { ...v, plates: v.plates.map((p) => (p.number === 18 ? { ...p, runs } : p)) };
};

describe('the status badge', () => {
	it('Printed ticks every piece', () => {
		const v = status(makeView(), 'Printed');
		expect(v.state[H].status).toBe('Printed');
		expect(ticks(v)).toEqual(ALL);
	});

	it('a piece the maker unticked is ticked again by Printed (the maker unticks afterwards)', () => {
		let v = hand(makeView(), [0, 1, 2], [3]);
		v = status(v, 'Printed');
		expect(ticks(v)).toEqual(ALL);
		v = hand(v, [], [3]);
		expect(ticks(v)).toEqual([0, 1, 2, 4, 5, 6, 7, 8]);
		expect(v.state[H].status).toBe('Printed');
	});

	it('back to To print or Printing removes the inherited ticks and keeps the hand ticks', () => {
		for (const back of ['To print', 'Printing'] as const) {
			let v = hand(makeView(), [0, 3]);
			v = status(v, 'Printed');
			v = status(v, back);
			expect(ticks(v)).toEqual([0, 3]);
			expect(v.state[H].logTicks).toBeUndefined();
		}
	});

	it('Printed again after Printing ticks all again, also when the printer job ends', () => {
		let v = status(makeView(), 'Printed');
		v = status(v, 'Printing');
		v = persist(v, stopPrinting(v, [H]));
		expect(v.state[H].status).toBe('Printed');
		expect(ticks(v)).toEqual(ALL);
	});

	it('a hand tick made while Printed is the maker’s own and stays after To print', () => {
		let v = status(makeView(), 'Printed');
		v = persist(v, setPieceTicks(v, H, { ...v.state[H].comps, '4': false }, now));
		v = persist(v, setPieceTicks(v, H, { ...v.state[H].comps, '4': true }, now));
		v = status(v, 'To print');
		expect(ticks(v)).toEqual([4]);
	});
});

describe('a part log (no plate)', () => {
	it('Success ticks every piece and Printed back to To print clears them', () => {
		let v = logRun(makeView(), run({ id: 'P', partSlug: H, plateNumber: null }));
		expect(v.state[H].status).toBe('Printed');
		expect(ticks(v)).toEqual(ALL);
		v = status(v, 'To print');
		expect(ticks(v)).toEqual([]);
	});

	it('deleting the log clears the ticks it set', () => {
		const v = logRun(hand(makeView(), [1]), run({ id: 'P', partSlug: H, plateNumber: null }));
		const out = persist({ ...v, runs: [] }, recomputeParts(v, [], [H]));
		expect(out.state[H].status).toBe('To print');
		expect(ticks(out)).toEqual([1]);
	});
});

describe('a plate that prints several times', () => {
	it('after run 1 of 2 only that run’s pieces are ticked (and locked), after both all', () => {
		let v = multiRun(2);
		v = logRun(v, run({ id: 'A', plateNumber: 18 }));
		expect(v.state[H].status).toBe('Printing');
		expect(loggedPieces(v, H)).toEqual([0, 1, 2, 3]);
		v = logRun(v, run({ id: 'B', plateNumber: 18 }));
		expect(v.state[H].status).toBe('Printed');
		expect(ticks(v)).toEqual(ALL);
		// deleting run 2 leaves run 1's share, deleting both leaves nothing
		const rest = v.runs.filter((r) => r.id !== 'B');
		const back = persist({ ...v, runs: rest }, recomputeParts(v, rest, [H]));
		expect(back.state[H].status).toBe('To print');
		expect(loggedPieces(back, H)).toEqual([0, 1, 2, 3]);
		expect(ticks(back).filter((i) => i > 3)).toEqual([]);
		const none = persist({ ...back, runs: [] }, recomputeParts(back, [], [H]));
		expect(ticks(none)).toEqual([]);
	});

	it('a Failed run ticks nothing', () => {
		const v = logRun(multiRun(2), run({ id: 'F', plateNumber: 18, result: 'Failed' }));
		expect(loggedPieces(v, H)).toEqual([]);
	});

	it('a single-piece-set part (one piece) is unaffected by shares', () => {
		const v = multiRun(2);
		expect(loggedPieces({ ...v, runs: [] }, H)).toEqual([]);
	});

	it('piece ticks by hand stay possible next to a share', () => {
		let v = logRun(multiRun(2), run({ id: 'A', plateNumber: 18 }));
		v = persist(v, setPieceTicks(v, H, { ...v.state[H].comps, '7': true }, now));
		expect(ticks(v)).toContain(7);
	});
});
