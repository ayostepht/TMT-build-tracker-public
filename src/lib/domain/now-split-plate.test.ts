/** "Now printing" for a part sliced onto several plates: the card is the plate a live linked job names. */
import { describe, expect, it } from 'vitest';
import { nowPrinting, startPrinting } from './index.ts';
import { applyPatches, makeView } from './fixtures.ts';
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
