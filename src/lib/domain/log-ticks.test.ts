import { describe, expect, it } from 'vitest';
import {
	applyPatches as applyDomainPatches,
	applyRun,
	mergePieceTick,
	pieceTickError,
	setPieceTicks,
	setStatus
} from './actions.ts';
import { recomputeParts } from './recompute.ts';
import { capLogTicks, joinLogTicks, splitLogTicks } from './log-ticks.ts';
import { makeView, run } from './fixtures.ts';
import type { BuildView, PartPatch } from './types.ts';

const now = new Date(2026, 2, 5, 12, 0, 0);
const H = 'harness';
const ALL = [0, 1, 2, 3, 4, 5, 6, 7, 8];
const ticks = (v: BuildView) =>
	Object.entries(v.state[H].comps)
		.filter(([, on]) => on)
		.map(([i]) => Number(i));

/** What the server stores and reads back: the record rides in the stored ticks (`applyPatches` in view.ts, `loadBuildView`). */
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
const log = (v: BuildView, r: ReturnType<typeof run>): BuildView => ({
	...persist(v, applyRun(v, r, now)),
	runs: [...v.runs, r]
});
const without = (v: BuildView, id: string) => v.runs.filter((r) => r.id !== id);
const whole = (over = {}) => run({ plateNumber: 18, date: '2026-03-01', ...over });
const handTick = (v: BuildView, on: number[]) =>
	persist(v, [
		{ slug: H, comps: { ...v.state[H].comps, ...Object.fromEntries(on.map((i) => [i, true])) } }
	]);

describe('the record a whole-plate log leaves', () => {
	it('stores exactly the pieces the log newly ticked', () => {
		let v = makeView();
		v = log(v, whole());
		expect(v.state[H].status).toBe('Printed');
		expect(ticks(v)).toEqual(ALL);
		expect(v.state[H].logTicks).toEqual(ALL);
		v = persist(makeView(), []);
		v = handTick(v, [0, 3]);
		v = log(v, whole());
		expect(v.state[H].logTicks).toEqual([1, 2, 4, 5, 6, 7, 8]);
	});

	it('records nothing when every piece was ticked already', () => {
		let v = handTick(makeView(), ALL);
		v = log(v, whole());
		expect(v.state[H].status).toBe('Printed');
		expect(v.state[H].logTicks).toBeUndefined();
	});

	it('round-trips through the stored map: the record keys never show up in the ticks', () => {
		const stored = joinLogTicks({ '0': true, '1': false }, [3, 1]);
		expect(stored).toEqual({ '0': true, '1': false, 'log:3': true, 'log:1': true });
		expect(splitLogTicks(stored)).toEqual({ comps: { '0': true, '1': false }, logTicks: [1, 3] });
		// anything else stays exactly as stored (stray keys of old rows, false record keys)
		expect(splitLogTicks({ '2': true, x: true, 'log:2': false, 'log:x': true })).toEqual({
			comps: { '2': true, x: true, 'log:x': true },
			logTicks: []
		});
	});
});

describe('deleting the log', () => {
	it('clears the ticks it set and the record', () => {
		let v = log(makeView(), whole({ id: 'L' }));
		const out = recomputeParts(v, without(v, 'L'), [H]);
		v = persist({ ...v, runs: without(v, 'L') }, out);
		expect(v.state[H].status).toBe('To print');
		expect(ticks(v)).toEqual([]);
		expect(v.state[H].logTicks).toBeUndefined();
	});

	it('keeps the ticks the maker set by hand before the log', () => {
		let v = handTick(makeView(), [0, 3]);
		v = log(v, whole({ id: 'L' }));
		v = persist({ ...v, runs: without(v, 'L') }, recomputeParts(v, without(v, 'L'), [H]));
		expect(ticks(v)).toEqual([0, 3]);
		expect(v.state[H].logTicks).toBeUndefined();
	});

	it('an old-shape row (all ticked, no record) keeps today: the ticks stay', () => {
		let v = makeView();
		v = persist(v, [
			{
				slug: H,
				status: 'Printed',
				printedOn: '2026-03-01',
				comps: Object.fromEntries(ALL.map((i) => [i, true]))
			}
		]);
		v = { ...v, runs: [whole({ id: 'L' })] };
		expect(v.state[H].logTicks).toBeUndefined();
		const out = recomputeParts(v, [], [H]);
		expect(out).toEqual([{ slug: H, status: 'To print', printedOn: null }]);
		expect(persist(v, out).state[H].comps).toEqual(v.state[H].comps);
	});

	it('another whole-plate log that still completes the part keeps ticks and record', () => {
		let v = log(makeView(), whole({ id: 'A' }));
		v = log(v, whole({ id: 'B', date: '2026-03-02' }));
		expect(v.state[H].logTicks).toEqual(ALL);
		const out = recomputeParts(v, without(v, 'A'), [H]);
		// only the completing log's date moves; the ticks and the record are not written
		expect(out.every((p) => !('comps' in p) && !('logTicks' in p))).toBe(true);
		v = persist({ ...v, runs: without(v, 'A') }, out);
		expect(ticks(v)).toEqual(ALL);
		expect(v.state[H].logTicks).toEqual(ALL);
		// deleting the last one clears them
		const out2 = recomputeParts(v, [], [H]);
		v = persist({ ...v, runs: [] }, out2);
		expect(ticks(v)).toEqual([]);
	});

	it('a Success piece run on the part keeps its pieces ticked (locked) when the whole log goes', () => {
		// piece run first (0-1), then the part is completed by a whole log that ticks the rest
		let v = makeView();
		const p = run({ plateNumber: null, partSlug: H, comps: [0, 1], id: 'P' });
		v = log(v, p);
		v = log(v, whole({ id: 'L' }));
		expect(v.state[H].logTicks).toEqual([2, 3, 4, 5, 6, 7, 8]);
		const rest = without(v, 'L');
		v = persist({ ...v, runs: rest }, recomputeParts(v, rest, [H]));
		expect(v.state[H].status).toBe('To print');
		expect(ticks(v)).toEqual([0, 1]);
		expect(pieceTickError(v, H, { '0': false })).not.toBeNull();
	});

	it('editing the log to Failed clears its ticks too', () => {
		let v = log(makeView(), whole({ id: 'L' }));
		const edited = [{ ...v.runs[0], result: 'Failed' as const }];
		v = persist({ ...v, runs: edited }, recomputeParts(v, edited, [H]));
		expect(v.state[H].status).toBe('Reprint');
		expect(ticks(v)).toEqual([]);
	});

	it("a piece the maker unticked leaves the record, and ticking it again by hand makes it the maker's own", () => {
		let v = log(makeView(), whole({ id: 'L' }));
		let comps = { ...v.state[H].comps, '4': false };
		v = persist(v, setPieceTicks(v, H, comps, now));
		expect(v.state[H].logTicks).toEqual([0, 1, 2, 3, 5, 6, 7, 8]);
		comps = { ...v.state[H].comps, '4': true };
		v = persist(v, setPieceTicks(v, H, comps, now));
		expect(v.state[H].logTicks).toEqual([0, 1, 2, 3, 5, 6, 7, 8]);
		v = persist({ ...v, runs: [] }, recomputeParts(v, [], [H]));
		expect(ticks(v)).toEqual([4]);
	});
});

describe('a hand To print after the log', () => {
	it("clears the log's ticks only", () => {
		let v = handTick(makeView(), [0, 3]);
		v = log(v, whole());
		v = persist(v, setStatus(v, H, 'To print', now));
		expect(v.state[H].status).toBe('To print');
		expect(ticks(v)).toEqual([0, 3]);
		expect(v.state[H].logTicks).toBeUndefined();
	});

	it('an old-shape row keeps its ticks', () => {
		let v = persist(makeView(), [
			{
				slug: H,
				status: 'Printed',
				printedOn: '2026-03-01',
				comps: Object.fromEntries(ALL.map((i) => [i, true]))
			}
		]);
		v = persist(v, setStatus(v, H, 'To print', now));
		expect(ticks(v)).toEqual(ALL);
	});

	it('pieces a Success piece run covers stay ticked', () => {
		let v = log(makeView(), run({ plateNumber: null, partSlug: H, comps: [0, 1], id: 'P' }));
		v = log(v, whole());
		v = persist(v, setStatus(v, H, 'To print', now));
		expect(ticks(v)).toEqual([0, 1]);
	});

	it('other statuses leave ticks alone', () => {
		let v = log(makeView(), whole());
		v = persist(v, setStatus(v, H, 'Reprint', now));
		expect(ticks(v)).toEqual(ALL);
	});
});

describe('writes that do not know the record', () => {
	it('a whole-map write without it (an old client) ends the record: nothing is cleared later', () => {
		let v = log(makeView(), whole({ id: 'L' }));
		v = persist(v, [{ slug: H, comps: { ...v.state[H].comps } }]);
		expect(v.state[H].logTicks).toBeUndefined();
		v = persist({ ...v, runs: [] }, recomputeParts(v, [], [H]));
		expect(ticks(v)).toEqual(ALL);
	});

	it('mergePieceTick returns plain numeric ticks only', () => {
		const v = log(makeView(), whole());
		const merged = mergePieceTick(v, H, 2, false);
		expect(Object.keys(merged).every((k) => /^\d+$/.test(k))).toBe(true);
	});

	it('a hand untick through the carry keeps the rest of the record; client patches mirror the server', () => {
		const v = log(makeView(), whole());
		const p = setPieceTicks(v, H, { ...v.state[H].comps, '0': false }, now);
		expect(p[0].logTicks).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
		const next = applyDomainPatches(v, [{ slug: H, comps: { '0': true } }]);
		expect(next.state[H].logTicks).toBeUndefined();
	});
});

describe('capLogTicks', () => {
	it('keeps only indexes below the piece count', () => {
		expect(capLogTicks([0, 2, 3, 9999], 4)).toEqual([0, 2, 3]);
		expect(capLogTicks([1], 0)).toEqual([]);
	});
});
