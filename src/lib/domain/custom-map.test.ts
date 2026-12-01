import { describe, expect, it } from 'vitest';
import { customMapProblems, soleCustomPart } from './custom-map';

const custom = new Map([
	['custom-aaaaaaaa', 'Beta bar'],
	['custom-bbbbbbbb', 'Clip']
]);

describe('customMapProblems', () => {
	it('accepts kit plates and one plate per custom part', () => {
		const p = customMapProblems(
			[
				{ index: 1, parts: ['handle-left'] },
				{ index: 2, parts: ['custom-aaaaaaaa'] },
				{ index: 3, parts: ['custom-bbbbbbbb'] },
				{ index: 4, parts: ['a', 'b'] }
			],
			custom
		);
		expect(p.size).toBe(0);
	});
	it('refuses a plate that mixes a custom part with another part', () => {
		const p = customMapProblems(
			[
				{ index: 2, parts: ['custom-aaaaaaaa', 'handle-left'] },
				{ index: 3, parts: ['custom-aaaaaaaa', 'custom-bbbbbbbb'] }
			],
			custom
		);
		expect(p.get(2)).toMatch(/"Beta bar" and on other parts/);
		expect(p.get(3)).toMatch(/"Beta bar" and "Clip"/);
	});
	it('gives a custom part to the first plate only', () => {
		const p = customMapProblems(
			[
				{ index: 5, parts: ['custom-aaaaaaaa'] },
				{ index: 2, parts: ['custom-aaaaaaaa'] },
				{ index: 3, parts: ['custom-aaaaaaaa'] }
			],
			custom
		);
		expect([...p.keys()]).toEqual([3, 5]);
		expect(p.get(3)).toBe(
			'"Beta bar" is already on plate 2, and a custom part has one plate. Pick another part for the objects on this plate.'
		);
	});
	it('a mixed plate does not claim the part', () => {
		const p = customMapProblems(
			[
				{ index: 1, parts: ['custom-aaaaaaaa', 'x'] },
				{ index: 2, parts: ['custom-aaaaaaaa'] }
			],
			custom
		);
		expect([...p.keys()]).toEqual([1]);
	});
	it('soleCustomPart', () => {
		expect(soleCustomPart(['custom-aaaaaaaa'], custom)).toBe('custom-aaaaaaaa');
		expect(soleCustomPart(['custom-aaaaaaaa', 'x'], custom)).toBeNull();
		expect(soleCustomPart(['x'], custom)).toBeNull();
		expect(soleCustomPart([], custom)).toBeNull();
	});
});
