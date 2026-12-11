import { describe, expect, it } from 'vitest';
import { plateSig } from './plate-sig.ts';

const base = { parts: ['a', 'b'], runs: 1, perPartRuns: false, partPieces: {} };

describe('plateSig', () => {
	it('ignores part order and an empty piece map', () => {
		expect(plateSig({ ...base, parts: ['b', 'a'], partPieces: undefined })).toBe(plateSig(base));
	});
	it('changes with parts, runs, perPartRuns and pieces', () => {
		const sigs = new Set([
			plateSig(base),
			plateSig({ ...base, parts: ['a', 'c'] }),
			plateSig({ ...base, runs: 2 }),
			plateSig({ ...base, perPartRuns: true }),
			plateSig({ ...base, partPieces: { a: [0, 1] } }),
			plateSig({ ...base, partPieces: { a: [2] } })
		]);
		expect(sigs.size).toBe(6);
	});
	it('sorts piece indexes and is short and stable', () => {
		expect(plateSig({ ...base, partPieces: { a: [1, 0] } })).toBe(
			plateSig({ ...base, partPieces: { a: [0, 1] } })
		);
		expect(plateSig(base)).toMatch(/^[0-9a-z]{1,11}$/);
		expect(plateSig(base)).toBe(plateSig({ ...base }));
	});
});
