import { describe, expect, it } from 'vitest';
import { copiesTotal, kitRunsBySlug } from './copies-total';
import { partGrams } from './accounting';
import { makeView } from './fixtures';
import type { BuildView } from './types';

describe('copiesTotal: the kit total of a copies part, by geometry source', () => {
	it('seed footprint: copies already is the total, plate runs never multiply it', () => {
		expect(copiesTotal({ copies: 16, seed: true, kitRuns: 2 })).toBe(16);
		expect(copiesTotal({ copies: 16, seed: true, runs: 2, kitRuns: 2 })).toBe(16);
	});

	it('imported footprint: copies is one print, times the kit plate prints', () => {
		expect(copiesTotal({ copies: 8, seed: false, kitRuns: 2 })).toBe(16);
		expect(copiesTotal({ copies: 4, seed: false, kitRuns: 4 })).toBe(16);
	});

	it("imported footprint with the file's own runs: that wins over the kit plates", () => {
		expect(copiesTotal({ copies: 8, seed: false, runs: 2, kitRuns: 1 })).toBe(16);
		expect(copiesTotal({ copies: 16, seed: false, runs: 1, kitRuns: 2 })).toBe(16);
	});

	it('imported footprint with no kit plate and no stored runs counts as it stands', () => {
		expect(copiesTotal({ copies: 8, seed: false })).toBe(8);
		expect(copiesTotal({ copies: 8, seed: false, kitRuns: 0 })).toBe(8);
		expect(copiesTotal({ copies: Number.NaN, seed: false })).toBe(1);
	});
});

describe('kitRunsBySlug', () => {
	it('takes the largest runs of a plate that holds only the part, over every layout', () => {
		const m = kitRunsBySlug([
			{ runs: 2, parts: ['tires'] },
			{ runs: 1, parts: ['tires'] },
			{ runs: 3, parts: ['tires', 'rims'] },
			{ runs: 4, perPartRuns: true, parts: ['rims'] },
			{ runs: 1, parts: ['seat'] }
		]);
		expect(m.get('tires')).toBe(2);
		expect(m.get('seat')).toBe(1);
		expect(m.has('rims')).toBe(false);
	});
});

describe('partGrams for a part with no quantity of its own', () => {
	const withCopies = (copies: number | null): BuildView => {
		const v = makeView();
		return {
			...v,
			parts: v.parts.map((p) => (p.slug === 'push-brace' ? { ...p, qty: null } : p)),
			partProfiles: {
				'push-brace': {
					secondsPerCopy: 1000,
					gramsByRole: { primary: 666.5 },
					method: 'exact',
					remapped: false,
					learnedRole: null,
					copies,
					source: 'upload:x'
				}
			}
		};
	};

	it('is the grams of every copy the file printed: a two-print file shows both prints', () => {
		expect(partGrams(withCopies(2), 'push-brace')).toMatchObject({ total: 1333, source: 'slice' });
	});

	it('is one copy when the file printed one, or does not say', () => {
		expect(partGrams(withCopies(1), 'push-brace').total).toBe(666.5);
		expect(partGrams(withCopies(null), 'push-brace').total).toBe(666.5);
	});

	it('a kit quantity still decides when the part has one', () => {
		const v = withCopies(2);
		const q = { ...v, parts: v.parts.map((p) => (p.slug === 'push-brace' ? { ...p, qty: 3 } : p)) };
		expect(partGrams(q, 'push-brace').total).toBe(666.5 * 3);
	});
});
