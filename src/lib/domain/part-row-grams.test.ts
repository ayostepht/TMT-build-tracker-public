import { describe, expect, it } from 'vitest';
import { partGrams, partRowGrams, plateGrams, printGrams } from './accounting.ts';
import type { BuildView, PartState } from './types.ts';

const comp = (name: string) => ({ name, settings: '' });
const parts = [
	{
		slug: 'h',
		name: 'Harness',
		role: 'primary',
		components: ['a', 'b', 'c', 'd', 'e'].map(comp)
	},
	{ slug: 'x', name: 'Bracket', role: 'primary', components: [] }
];
const plate = (
	number: number,
	ps: string[],
	over: Record<string, unknown> = {}
): Record<string, unknown> => ({
	number,
	name: `P${number}`,
	runs: 1,
	perPartRuns: false,
	parts: ps,
	partPieces: {},
	slicerGrams: null,
	filamentGrams: {},
	slicerByPart: {},
	...over
});
const st = (slug: string): PartState =>
	({
		slug,
		status: 'To print',
		startedAt: null,
		printedOn: null,
		runEstSeconds: null,
		comps: {}
	}) as PartState;
/** The harness (187 g learned from the slice) on two plates holding 2 and 3 of its 5 pieces. */
function mk(plates: Record<string, unknown>[], profile: number | null = 187): BuildView {
	return {
		parts,
		plates,
		state: { h: st('h'), x: st('x') },
		runs: [],
		partProfiles: profile ? { h: { gramsByRole: { primary: profile }, copies: 1 } } : {}
	} as unknown as BuildView;
}
const p1 = (v: BuildView) => v.plates.find((p) => p.number === 1)!;
const p2 = (v: BuildView) => v.plates.find((p) => p.number === 2)!;
const split = { h: [0, 1] };
const rest = { h: [2, 3, 4] };

describe('partRowGrams', () => {
	it('is the part figure when the part is not split on the plate, or there is no plate', () => {
		const v = mk([plate(1, ['h']), plate(2, ['h'])]);
		expect(partRowGrams(v, p1(v), 'h')).toMatchObject({
			grams: 187,
			source: 'slice',
			basis: 'part',
			approx: false
		});
		expect(partRowGrams(v, null, 'h').grams).toBe(187);
	});

	it("uses the plate's own file figure when the plate holds only the split part", () => {
		const v = mk([
			plate(1, ['h'], { partPieces: split, filamentGrams: { primary: 67 } }),
			plate(2, ['h'], { partPieces: rest, filamentGrams: { primary: 120 } })
		]);
		const a = partRowGrams(v, p1(v), 'h');
		const b = partRowGrams(v, p2(v), 'h');
		expect([a.grams, b.grams]).toEqual([67, 120]);
		expect([a.source, b.source]).toEqual(['file', 'file']);
		expect(a.basis).toBe('plate');
		expect(a.approx).toBe(false);
		// the same figures accounting counts for the plates
		expect(a.grams).toBe(plateGrams(v, p1(v)).total);
		expect(b.grams).toBe(plateGrams(v, p2(v)).total);
	});

	it('carries the plate figure source: typed grams are your entry, a slice-learned plate is your slice', () => {
		const typed = mk([
			plate(1, ['h'], { partPieces: split, slicerGrams: 70, gramsSource: 'user' }),
			plate(2, ['h'], { partPieces: rest })
		]);
		expect(partRowGrams(typed, p1(typed), 'h')).toMatchObject({ grams: 70, source: 'user' });
		const sliced = mk([
			plate(1, ['h'], { partPieces: split, filamentGrams: { primary: 66 }, gramsSource: 'slice' }),
			plate(2, ['h'], { partPieces: rest })
		]);
		expect(partRowGrams(sliced, p1(sliced), 'h')).toMatchObject({ grams: 66, source: 'slice' });
	});

	it('falls back to the share of the pieces only for a plate with no figure of its own', () => {
		const v = mk([
			plate(1, ['h'], { partPieces: split, filamentGrams: { primary: 67 } }),
			plate(2, ['h'], { partPieces: rest })
		]);
		const b = partRowGrams(v, p2(v), 'h');
		expect(b).toMatchObject({ basis: 'pieces', source: 'slice' });
		expect(b.grams).toBeCloseTo((187 * 3) / 5);
		// and that is what the plate's own accounting counts for it
		expect(b.grams).toBeCloseTo(plateGrams(v, p2(v)).total);
	});

	it("on a plate with other parts it is the part's share of the plate figure, as accounting splits it", () => {
		const v = mk([
			plate(1, ['h', 'x'], { partPieces: split, filamentGrams: { primary: 100 } }),
			plate(2, ['h'], { partPieces: rest, filamentGrams: { primary: 120 } })
		]);
		v.parts.find((p) => p.slug === 'x')!.bomGrams = 20;
		const r = partRowGrams(v, p1(v), 'h');
		expect(r.basis).toBe('plate-share');
		expect(r.approx).toBe(true);
		expect(r.grams).toBeCloseTo(printGrams(v, p1(v), ['h']).total);
		// weights: harness 187 x 2/5 = 74.8, bracket 20 -> the harness takes 74.8 / 94.8 of 100 g
		expect(r.grams).toBeCloseTo((100 * 74.8) / 94.8);
		// the plate's own figure is not this part's
		expect(r.grams).toBeLessThan(plateGrams(v, p1(v)).total);
		// the two parts together are the plate
		const x = printGrams(v, p1(v), ['x']).total;
		expect(r.grams + x).toBeCloseTo(100);
	});

	it('shows no weight for a part that has none on a shared plate rather than inventing one', () => {
		const v = mk(
			[
				plate(1, ['h', 'x'], { partPieces: split, filamentGrams: { primary: 100 } }),
				plate(2, ['h'], { partPieces: rest })
			],
			null
		);
		expect(partGrams(v, 'h').source).toBe('none');
		expect(partRowGrams(v, p1(v), 'h')).toMatchObject({ grams: 0, source: 'none' });
	});

	it('reads a perPartRuns plate as no split (its parts print one by one), so the part figure', () => {
		const v = mk([
			plate(1, ['h'], { partPieces: split, perPartRuns: true, filamentGrams: { primary: 67 } }),
			plate(2, ['h'], { partPieces: rest })
		]);
		expect(partRowGrams(v, p1(v), 'h')).toMatchObject({ basis: 'part', grams: 187 });
	});
});
