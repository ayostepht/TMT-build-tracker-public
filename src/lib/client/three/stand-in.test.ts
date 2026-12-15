import { describe, expect, it } from 'vitest';
import { centreTranslation, effectiveSlug, isMeshHidden, sameStandIns } from './stand-in.ts';

const box = (min: [number, number, number], max: [number, number, number]) => ({ min, max });

describe('stand-in helpers', () => {
	it('maps a replaced slug to its owner and leaves others alone', () => {
		const m = new Map([['cushion-base', 'bucket-seat']]);
		expect(effectiveSlug(m, 'cushion-base')).toBe('bucket-seat');
		expect(effectiveSlug(m, 'footrest')).toBe('footrest');
	});
	it('keeps a stand-in shape drawn when its owner is not printing, hides a plain hidden part', () => {
		const m = new Map([['cushion-base', 'bucket-seat']]);
		// "bucket-seat" is not printing, so it is in the hidden set; its borrowed shape still shows.
		const hidden = new Set(['bucket-seat', 'cushion-base', 'sling']);
		expect(isMeshHidden(m, hidden, 'cushion-base')).toBe(false);
		expect(isMeshHidden(m, hidden, 'sling')).toBe(true);
		expect(isMeshHidden(m, hidden, 'footrest')).toBe(false);
		expect(isMeshHidden(new Map(), hidden, 'cushion-base')).toBe(true);
	});
	it('keeps the own mesh of a Not printing owner hidden while the shapes it stands in for show', () => {
		const m = new Map([
			['push-top', 'push-grip'],
			['push-bottom', 'push-grip']
		]);
		const hidden = new Set(['push-grip', 'push-top', 'push-bottom']);
		expect(isMeshHidden(m, hidden, 'push-grip')).toBe(true);
		expect(isMeshHidden(m, hidden, 'push-top')).toBe(false);
		expect(effectiveSlug(m, 'push-bottom')).toBe('push-grip');
	});
	it('compares maps by content', () => {
		expect(sameStandIns(new Map([['a', 'b']]), new Map([['a', 'b']]))).toBe(true);
		expect(sameStandIns(new Map([['a', 'b']]), new Map([['a', 'c']]))).toBe(false);
		expect(sameStandIns(new Map(), new Map([['a', 'b']]))).toBe(false);
	});
	// Column-major 4x4 from a 3x3 (row-major rows r0..r2) and a translation.
	const mat = (r: number[][], t: number[]) => [
		r[0][0],
		r[1][0],
		r[2][0],
		0,
		r[0][1],
		r[1][1],
		r[2][1],
		0,
		r[0][2],
		r[1][2],
		r[2][2],
		0,
		t[0],
		t[1],
		t[2],
		1
	];
	/** World box of a local box under `m` (all eight corners). */
	const worldBox = (m: number[], lo: number[], hi: number[]) => {
		const min = [Infinity, Infinity, Infinity];
		const max = [-Infinity, -Infinity, -Infinity];
		for (const x of [lo[0], hi[0]])
			for (const y of [lo[1], hi[1]])
				for (const z of [lo[2], hi[2]])
					for (let k = 0; k < 3; k++) {
						const v = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k];
						min[k] = Math.min(min[k], v);
						max[k] = Math.max(max[k], v);
					}
		return { min, max } as { min: [number, number, number]; max: [number, number, number] };
	};
	const ctr = (b: { min: number[]; max: number[] }) => b.min.map((v, k) => (v + b.max[k]) / 2);
	const withT = (m: number[], t: number[]) => [...m.slice(0, 12), t[0], t[1], t[2], 1];
	const target = [box([100, 0, 0], [120, 10, 10]), box([100, 20, 0], [120, 30, 10])]; // centre 110,15,5

	it('moves an unrotated part so its centre lands on the union centre', () => {
		const m = mat(
			[
				[1, 0, 0],
				[0, 1, 0],
				[0, 0, 1]
			],
			[0, 0, 0]
		);
		const t = centreTranslation(m, worldBox(m, [0, 0, 0], [10, 10, 10]), target);
		expect(t).toEqual([105, 10, 0]);
	});
	it('works for a part turned 90 degrees about Y: rotation entries are left alone', () => {
		const m = mat(
			[
				[0, 0, 1],
				[0, 1, 0],
				[-1, 0, 0]
			],
			[7, 8, 9]
		);
		const lo = [0, 0, 0];
		const hi = [40, 10, 6];
		const t = centreTranslation(m, worldBox(m, lo, hi), target)!;
		const moved = withT(m, t);
		expect(ctr(worldBox(moved, lo, hi))).toEqual([110, 15, 5]);
		expect(moved.slice(0, 12)).toEqual(m.slice(0, 12));
	});
	it('works for a mirrored part (x scale -1)', () => {
		const m = mat(
			[
				[-1, 0, 0],
				[0, 1, 0],
				[0, 0, 1]
			],
			[50, 0, 0]
		);
		const lo = [0, 0, 0];
		const hi = [20, 10, 10];
		const t = centreTranslation(m, worldBox(m, lo, hi), target)!;
		const moved = withT(m, t);
		expect(ctr(worldBox(moved, lo, hi))).toEqual([110, 15, 5]);
		expect(moved.slice(0, 12)).toEqual(m.slice(0, 12));
	});
	it('is null without a box on either side', () => {
		const id = mat(
			[
				[1, 0, 0],
				[0, 1, 0],
				[0, 0, 1]
			],
			[0, 0, 0]
		);
		expect(centreTranslation(id, null, [box([0, 0, 0], [1, 1, 1])])).toBeNull();
		expect(centreTranslation(id, box([0, 0, 0], [1, 1, 1]), [null, undefined])).toBeNull();
	});
});
