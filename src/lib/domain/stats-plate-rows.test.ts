import { describe, expect, it } from 'vitest';
import { attempts } from './stats-core.ts';
import type { PrintRun } from './types.ts';

const run = (over: Partial<PrintRun>): PrintRun =>
	({
		id: 'r',
		plateNumber: 1,
		partSlug: null,
		partSlugs: null,
		comps: null,
		date: '2026-01-02',
		result: 'Success',
		grams: null,
		hours: null,
		printer: null,
		note: '',
		...over
	}) as PrintRun;

describe('a plate print stored as several rows counts once', () => {
	const plateRow = run({ id: 'a', partSlugs: ['x'], grams: 50, hours: 2, note: 'n' });
	const pieceRow = run({ id: 'b', partSlug: 'h', comps: [0, 1] });
	it('the piece row after its plate row is not another print, in either order', () => {
		for (const rows of [
			[plateRow, pieceRow],
			[pieceRow, plateRow]
		])
			expect(attempts(rows).filter((a) => a.counts)).toHaveLength(1);
	});
	it('a lone piece row, a different day or another result stay separate prints', () => {
		expect(attempts([pieceRow]).filter((a) => a.counts)).toHaveLength(1);
		expect(
			attempts([plateRow, { ...pieceRow, date: '2026-01-03' }]).filter((a) => a.counts)
		).toHaveLength(2);
		expect(
			attempts([plateRow, { ...pieceRow, result: 'Failed' }]).filter((a) => a.counts)
		).toHaveLength(2);
	});
	it('a piece row that carries the figures is the leader of a second split part', () => {
		const first = run({ id: 'c', partSlug: 'h', comps: [0], grams: 40, hours: 1 });
		const second = run({ id: 'd', partSlug: 'k', comps: [2] });
		expect(attempts([first, second]).filter((a) => a.counts)).toHaveLength(1);
	});
});
