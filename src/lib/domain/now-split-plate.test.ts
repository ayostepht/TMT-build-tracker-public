/** "Now printing" for a part sliced onto several plates: the card is the plate a live linked job names. */
import { describe, expect, it } from 'vitest';
import { applyRun, nowPrinting, startPrinting } from './index.ts';
import { applyPatches, makeView, run } from './fixtures.ts';
import type { BuildView } from './types.ts';

const at = new Date(2026, 2, 5, 12, 0, 0);

/** A part on plates 10 (its own) and 90 (a second plate), printing as a manual start on plate 10. */
function splitView(jobOn?: number) {
	let v = makeView();
	const plate = v.plates.find((p) => p.number === 10)!;
	const slug = plate.parts[0];
	const second = { ...plate, number: 90, name: 'Second plate', parts: [slug] };
	v = { ...v, plates: [...v.plates, second].sort((a, b) => a.number - b.number) };
	v = applyPatches(v, startPrinting(v, [slug], at));
	const liveJobPlates = jobOn == null ? undefined : [{ plate: jobOn, slugs: [slug] }];
	return { v: { ...v, liveJobPlates } as BuildView, slug };
}

describe('nowPrinting for a part on two plates', () => {
	it('shows the first plate with no live job', () => {
		const { v } = splitView();
		const cards = nowPrinting(v).filter((c) => c.plate === 10 || c.plate === 90);
		expect(cards.map((c) => c.plate)).toEqual([10]);
	});
	it('shows the first plate when the live job is on it', () => {
		const { v } = splitView(10);
		expect(nowPrinting(v).map((c) => c.plate)).toEqual([10]);
	});
	it('shows the second plate, once, when the live job is on it', () => {
		const { v } = splitView(90);
		const cards = nowPrinting(v);
		expect(cards.map((c) => c.plate)).toEqual([90]);
		expect(cards[0].name).toBe('Second plate');
	});
	it('falls back to the first plate when the job names a plate without the part', () => {
		const { v } = splitView(55);
		expect(nowPrinting(v).map((c) => c.plate)).toEqual([10]);
	});
});

describe('a live linked job always has a card', () => {
	const job = (v: BuildView, jobs: { plate: number | null; slugs: string[] }[]): BuildView => ({
		...v,
		liveJobPlates: jobs
	});
	function plate10() {
		const v = makeView();
		const plate = v.plates.find((p) => p.number === 10)!;
		return { v, plate, slugs: plate.parts };
	}

	it('shows a job-only card when the plate was logged while the printer still ran', () => {
		const { v, slugs } = plate10();
		const printing = applyPatches(v, startPrinting(v, slugs, at));
		const r = run({ plateNumber: 10, result: 'Success' });
		const logged = {
			...applyPatches(printing, applyRun(printing, r, at)),
			runs: [...printing.runs, r]
		};
		// the part states say Printed, the printer says it is still printing
		const cards = nowPrinting(job(logged, [{ plate: 10, slugs }]));
		expect(cards.map((c) => c.plate)).toEqual([10]);
		expect(cards[0].jobOnly).toBe(true);
		expect(cards[0].parts.map((p) => p.slug)).toEqual(slugs);
		expect(cards[0].startedAt).toBeNull();
		expect(cards[0].run).toBeNull();
		// without the job there is no card (as before)
		expect(nowPrinting(logged)).toEqual([]);
	});
	it('shows the plate of a job whose parts were never started (To print)', () => {
		const { v, slugs } = plate10();
		const cards = nowPrinting(job(v, [{ plate: 10, slugs: [slugs[0]] }]));
		expect(cards).toHaveLength(1);
		expect(cards[0].jobOnly).toBe(true);
		expect(cards[0].parts.map((p) => p.slug)).toEqual([slugs[0]]);
		expect(cards[0].subset).toBe(true);
	});
	it('falls back to every part of the plate when the job names none of them', () => {
		const { v, slugs } = plate10();
		const cards = nowPrinting(job(v, [{ plate: 10, slugs: [] }]));
		expect(cards[0].parts.map((p) => p.slug)).toEqual(slugs);
	});
	it('is one card for two jobs on a plate, merged with their parts', () => {
		const { v, slugs } = plate10();
		const cards = nowPrinting(
			job(v, [
				{ plate: 10, slugs: [slugs[0]] },
				{ plate: 10, slugs: [slugs[1]] }
			])
		);
		expect(cards).toHaveLength(1);
		expect(cards[0].parts.map((p) => p.slug)).toEqual(slugs);
	});
	it('leaves a printing plate its normal card and adds the job-only one, in plate order', () => {
		const { v, slugs } = plate10();
		const other = v.plates.find((p) => p.number !== 10 && p.parts.length)!;
		const printing = applyPatches(v, startPrinting(v, [other.parts[0]], at));
		const cards = nowPrinting(job(printing, [{ plate: 10, slugs }]));
		expect(cards.map((c) => [c.plate, c.jobOnly])).toEqual(
			[
				[10, true],
				[other.number, false]
			].sort((a, b) => (a[0] as number) - (b[0] as number))
		);
	});
	it('has no extra card when the job is on a plate that already has one', () => {
		const { v, slugs } = plate10();
		const printing = applyPatches(v, startPrinting(v, slugs, at));
		const cards = nowPrinting(job(printing, [{ plate: 10, slugs }]));
		expect(cards.map((c) => [c.plate, c.jobOnly])).toEqual([[10, false]]);
	});
	it('ignores a job with no plate and a job on a plate that is not in the build', () => {
		const { v, slugs } = plate10();
		expect(nowPrinting(job(v, [{ plate: null, slugs }]))).toEqual([]);
		expect(nowPrinting(job(v, [{ plate: 999, slugs }]))).toEqual([]);
	});
	it('shows a multi-run plate between runs when its next run is already on the printer', () => {
		const { v, slugs } = plate10();
		const two = {
			...v,
			plates: v.plates.map((p) => (p.number === 10 ? { ...p, runs: 2 } : p))
		};
		const printing = applyPatches(two, startPrinting(two, slugs, at));
		const r = run({ plateNumber: 10, result: 'Success' });
		const between = {
			...applyPatches(printing, applyRun(printing, r, at)),
			runs: [...printing.runs, r]
		};
		expect(nowPrinting(between)).toEqual([]);
		const cards = nowPrinting(job(between, [{ plate: 10, slugs }]));
		expect(cards.map((c) => c.jobOnly)).toEqual([true]);
	});
	it('shows the second plate of a split part whose pieces are not marked Printing', () => {
		const { v, slug } = splitView(90);
		const idle = applyPatches(v, [{ slug, status: 'To print', startedAt: null }]);
		const cards = nowPrinting(idle);
		expect(cards.map((c) => [c.plate, c.jobOnly, c.name])).toEqual([[90, true, 'Second plate']]);
	});
});
