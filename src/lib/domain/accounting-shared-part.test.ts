import { describe, expect, it } from 'vitest';
import { estTotal, filamentStats, partGrams, plateGrams, unitUsed, units } from './accounting';
import { makeView, run } from './fixtures';
import type { BuildView, Plate } from './types';

/** A build with two plates that both hold `push-top` (251 g BOM), plus one other part on plate 1. */
function shared(over1: Partial<Plate> = {}, over2: Partial<Plate> = {}): BuildView {
	const v = makeView();
	const base = v.plates[0];
	const mk = (number: number, parts: string[], over: Partial<Plate>): Plate => ({
		...base,
		number,
		name: `Plate ${number}`,
		runs: 1,
		perPartRuns: false,
		parts,
		slicerGrams: null,
		slicerByPart: {},
		gramsSource: null,
		filamentGrams: {},
		...over
	});
	return {
		...v,
		plates: [mk(1, ['push-top', 'push-brace'], over1), mk(2, ['push-top'], over2)],
		runs: []
	};
}

describe('a part on two plates with no figures of their own', () => {
	it('counts its grams once in the plate fallback (split across the plates)', () => {
		const v = shared();
		const top = partGrams(v, 'push-top').total;
		const brace = partGrams(v, 'push-brace').total;
		const g1 = plateGrams(v, v.plates[0]).total;
		const g2 = plateGrams(v, v.plates[1]).total;
		expect(g1 + g2).toBeCloseTo(top + brace);
		expect(g2).toBeCloseTo(top / 2);
	});

	it('build totals count the part once', () => {
		const v = shared();
		const total = units(v).reduce((a, u) => a + estTotal(v, u), 0);
		const expected =
			partGrams(v, 'push-top').total +
			partGrams(v, 'push-brace').total +
			// every other part is on no plate
			v.parts
				.filter((p) => !['push-top', 'push-brace'].includes(p.slug))
				.reduce((a, p) => a + partGrams(v, p.slug).total, 0);
		expect(total).toBeCloseTo(expected);
		const stats = filamentStats(v).reduce((a, f) => a + f.total, 0);
		expect(stats).toBeCloseTo(expected);
	});

	it('a part on one plate is unchanged', () => {
		const v = shared();
		const only = { ...v, plates: [v.plates[0]] };
		expect(plateGrams(only, only.plates[0]).total).toBe(
			partGrams(only, 'push-top').total + partGrams(only, 'push-brace').total
		);
	});

	it('a plate with its own typed grams keeps them, and the other plate still counts the part', () => {
		const v = shared({ slicerGrams: 100 });
		expect(plateGrams(v, v.plates[0]).total).toBe(100);
		expect(plateGrams(v, v.plates[1]).total).toBe(partGrams(v, 'push-top').total);
	});
});

describe('a plate-less part run with the part on two plates', () => {
	it('is counted in one unit only', () => {
		const v = shared();
		const withRun = { ...v, runs: [run({ partSlug: 'push-top', grams: 80 })] };
		const used = units(withRun).reduce((a, u) => a + unitUsed(withRun, u), 0);
		expect(used).toBe(80);
	});
});
