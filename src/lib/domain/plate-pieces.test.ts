import { describe, expect, it } from 'vitest';
import {
	expandPlateRun,
	platePartProgress,
	platePieces,
	prunePartPieces,
	validatePartPieces
} from './plate-pieces.ts';
import { applyRun, startPrinting } from './actions.ts';
import { recomputeParts } from './recompute.ts';
import type { BuildView, PartState, PrintRun, PrintRunInput } from './types.ts';

const comp = (name: string) => ({ name, settings: '' });
const parts = [
	{ slug: 'h', name: 'Harness', components: ['a', 'b', 'c', 'd', 'e'].map(comp) },
	{ slug: 'x', name: 'Bracket', components: [] }
];
const plate = (number: number, ps: string[], partPieces: Record<string, number[]> = {}) => ({
	number,
	name: `P${number}`,
	runs: 1,
	perPartRuns: false,
	parts: ps,
	partPieces
});
const st = (over: Partial<PartState> = {}): PartState =>
	({
		slug: 'h',
		status: 'To print',
		startedAt: null,
		printedOn: null,
		runEstSeconds: null,
		comps: {},
		...over
	}) as PartState;
function mk(
	plates: ReturnType<typeof plate>[],
	state: Record<string, PartState>,
	runs: PrintRun[] = []
) {
	return { parts, plates, state, runs } as unknown as BuildView;
}
const input = (over: Partial<PrintRunInput>): PrintRunInput => ({
	plateNumber: 1,
	partSlug: null,
	partSlugs: null,
	date: '2026-01-02',
	result: 'Success',
	grams: 50,
	hours: 2,
	printer: null,
	note: 'n',
	...over
});

describe('validatePartPieces', () => {
	const ctx = { parts, plates: [plate(1, ['h', 'x']), plate(2, ['h'])] };
	it('accepts every piece on exactly one holding plate', () => {
		expect(validatePartPieces(ctx, { 1: { h: [0, 1] }, 2: { h: [2, 3, 4] } }).ok).toBe(true);
	});
	it('says what is missing, doubled, empty or invalid', () => {
		const msg = (p: Record<number, Record<string, number[]>>) =>
			validatePartPieces(ctx, p).messages.join(' | ');
		expect(msg({ 1: { h: [0, 1] }, 2: { h: [2, 3] } })).toMatch(/on no plate \(e\)/);
		expect(msg({ 1: { h: [0, 1, 2] }, 2: { h: [2, 3, 4] } })).toMatch(/c is on plates 1 and 2/);
		expect(msg({ 1: { h: [0, 1, 2, 3, 4] } })).toMatch(/plate 2 has no piece/);
		expect(msg({ 1: { h: [0, 9] }, 2: { h: [1, 2, 3, 4] } })).toMatch(/does not exist/);
		expect(msg({ 1: { x: [0] } })).toMatch(/no separate pieces/);
		expect(msg({ 3: { h: [0] }, 1: { h: [1] }, 2: { h: [2, 3, 4] } })).toMatch(/not on plate 3/);
	});
	it('ignores parts nobody names, and a part on one plate needs no list', () => {
		expect(validatePartPieces(ctx, {}).ok).toBe(true);
		const one = { parts, plates: [plate(1, ['h'])] };
		expect(validatePartPieces(one, { 1: { h: [0, 1] } }).ok).toBe(false);
	});
});

describe('platePieces and progress', () => {
	const v = mk([plate(1, ['h'], { h: [0, 1] }), plate(2, ['h'], { h: [2, 3, 4] })], { h: st() });
	it('reads each plate against the current components', () => {
		expect(platePieces(v, 1, 'h')).toEqual([0, 1]);
		expect(
			platePieces(mk([plate(1, ['h'], { h: [0, 1, 2, 3, 4] })], { h: st() }), 1, 'h')
		).toBeNull();
		expect(platePieces(mk([plate(1, ['h'], { h: [7] })], { h: st() }), 1, 'h')).toBeNull();
		expect(platePieces(mk([plate(1, ['h'])], { h: st() }), 1, 'h')).toBeNull();
	});
	it('treats a stored value that is not an array as absent', () => {
		const bad = { h: { length: 1 } } as unknown as Record<string, number[]>;
		const v = mk([plate(1, ['h'], bad)], { h: st() });
		expect(platePieces(v, 1, 'h')).toBeNull();
		expect(prunePartPieces(['h'], bad)).toEqual({});
	});
	it('derives n of y and the status per plate from the ticks', () => {
		const half = mk(v.plates as never, { h: st({ comps: { '0': true, '1': true, '2': true } }) });
		expect(platePartProgress(half, 1, 'h')).toMatchObject({ status: 'Printed', done: 2, of: 2 });
		expect(platePartProgress(half, 2, 'h')).toMatchObject({ status: 'To print', done: 1, of: 3 });
		const on = mk(v.plates as never, { h: st({ status: 'Printing', printingComps: [2, 3, 4] }) });
		expect(platePartProgress(on, 2, 'h')?.status).toBe('Printing');
		expect(platePartProgress(on, 1, 'h')?.status).toBe('To print');
	});
});

describe('expandPlateRun', () => {
	const v = mk([plate(1, ['h', 'x'], { h: [0, 1] }), plate(2, ['h'], { h: [2, 3, 4] })], {
		h: st(),
		x: st({ slug: 'x' })
	});
	it('splits a plate run into a piece run and a run of the other parts; the first row keeps the figures', () => {
		const rows = expandPlateRun(v, input({}));
		expect(rows).toHaveLength(2);
		expect(rows[0]).toMatchObject({
			partSlug: null,
			partSlugs: ['x'],
			grams: 50,
			hours: 2,
			note: 'n'
		});
		expect(rows[1]).toMatchObject({
			partSlug: 'h',
			comps: [0, 1],
			grams: null,
			hours: null,
			note: ''
		});
	});
	it('leaves a run of a plate with no split part, a Partial and a part-narrowed run alone', () => {
		const plain = input({ plateNumber: 9 });
		expect(expandPlateRun(v, plain)).toEqual([plain]);
		const part = input({ result: 'Partial' });
		expect(expandPlateRun(v, part)).toEqual([part]);
		const narrowed = input({ partSlug: 'x' });
		expect(expandPlateRun(v, narrowed)).toEqual([narrowed]);
	});
	it('a single split part gives one piece run; replaying the rows ticks and recomputes the same', () => {
		const rows = expandPlateRun(v, input({ plateNumber: 2 }));
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ partSlug: 'h', comps: [2, 3, 4], grams: 50 });
		const patch = applyRun(v, rows[0], new Date())[0];
		expect(patch.comps).toMatchObject({ '2': true, '3': true, '4': true });
		const runs = [{ ...rows[0], id: 'r1', userId: null, userName: null }] as PrintRun[];
		const rec = recomputeParts({ ...v, runs: [] } as BuildView, runs, ['h']);
		expect(rec[0]?.comps).toMatchObject({ '2': true, '3': true, '4': true });
	});
});

describe('startPrinting on a plate', () => {
	const v = mk([plate(1, ['h'], { h: [0, 1] }), plate(2, ['h'], { h: [2, 3, 4] })], {
		h: st({ comps: { '0': true } })
	});
	it('puts only the plate unticked pieces on the printer; no plate number is the whole part', () => {
		expect(startPrinting(v, ['h'], new Date(), null, null, 1)[0].printingComps).toEqual([1]);
		expect(startPrinting(v, ['h'], new Date(), null, null, 2)[0].printingComps).toEqual([2, 3, 4]);
		expect(startPrinting(v, ['h'], new Date())[0].printingComps).toBeUndefined();
	});
});

describe('prunePartPieces', () => {
	it('drops slugs a plate no longer holds', () => {
		expect(prunePartPieces(['h'], { h: [0], x: [1], e: [] })).toEqual({ h: [0] });
		expect(prunePartPieces(['h'], null)).toEqual({});
	});
});
