/**
 * `ArrangePart.kitTotal` (planner 4): a one-piece part that carries its kit total is planned for all of it,
 * whichever way its footprint counts the copies. Flat layout only; nothing here turns a part.
 */
import { describe, expect, it } from 'vitest';
import { arrange, withKitTotal, type ArrangeInput, type ArrangePart } from './arrange.ts';
import { arrangeFromSource } from './arrange-source.ts';

const roles = [{ key: 'tire', name: 'Tire', material: 'TPU 95A', tpu: true }];
const printer = { bedX: 256, bedY: 256, margin: 1, spacing: 8, mmSlots: 1 };
const tires = (copies: number, extra: Partial<ArrangePart> = {}): ArrangePart => ({
	slug: 'tires',
	name: 'Tires',
	role: 'tire',
	units: 1,
	grams: 901,
	footprint: {
		slug: 'tires',
		unitsPerPlate: 1,
		pieces: [{ name: 'tires', w: 85.7, d: 60.5, h: 122.7, copies }]
	},
	...extra
});
const input = (p: ArrangePart): ArrangeInput => ({ parts: [p], roles, printer, unsized: [] });
const summary = (r: {
	plates: { items: unknown[]; runs: number; estGrams: Record<string, number> }[];
}) => r.plates.map((p) => [p.items.length, p.runs, p.estGrams.tire]);

describe('withKitTotal', () => {
	it('expands a footprint that counts one print to the copies the plate needs', () => {
		expect(withKitTotal(tires(8, { kitTotal: 16 })).footprint.pieces[0].copies).toBe(16);
		expect(withKitTotal(tires(8, { kitTotal: 16 }), 1).kitTotal).toBeUndefined();
	});
	it('leaves a plate that is printed often enough, a total already counted and other parts alone', () => {
		expect(withKitTotal(tires(8, { kitTotal: 16 }), 2).footprint.pieces[0].copies).toBe(8);
		expect(withKitTotal(tires(16, { kitTotal: 16 })).footprint.pieces[0].copies).toBe(16);
		expect(withKitTotal(tires(8, { kitTotal: 16, units: 2 })).footprint.pieces[0].copies).toBe(8);
		const two = tires(8, { kitTotal: 16 });
		two.footprint.pieces.push({ ...two.footprint.pieces[0], name: 'b' });
		expect(withKitTotal(two).footprint.pieces).toHaveLength(2);
		expect(withKitTotal(two).footprint.pieces[0].copies).toBe(8);
	});
	it('drops the author groups it no longer matches', () => {
		const p = tires(8, { kitTotal: 16 });
		p.footprint.groups = [{ v: 1 } as never];
		expect(withKitTotal(p).footprint.groups).toBeUndefined();
	});
});

describe('the arranger plans the kit total', () => {
	const seed = summary(arrange(input(tires(16))));
	it('arrange(): a kit-pack footprint with its total plans what the seed footprint plans', () => {
		expect(seed).toEqual([
			[8, 1, 450.5],
			[8, 1, 450.5]
		]);
		expect(summary(arrange(input(tires(8, { kitTotal: 16 }))))).toEqual(seed);
		expect(summary(arrange(input(tires(8))))).toEqual([[8, 1, 901]]); // without the total: as before
	});
	it('arrangeFromSource(): the plate printed once plans the total, the plate printed twice stays', () => {
		const once = [{ number: 23, name: 'Tires', runs: 1, parts: ['tires'] }];
		const twice = [{ number: 23, name: 'Tires', runs: 2, parts: ['tires'] }];
		expect(summary(arrangeFromSource(input(tires(8, { kitTotal: 16 })), once))).toEqual(seed);
		expect(summary(arrangeFromSource(input(tires(16)), once))).toEqual(seed);
		expect(summary(arrangeFromSource(input(tires(8, { kitTotal: 16 })), twice))).toEqual([
			[8, 2, 450.5]
		]);
		expect(summary(arrangeFromSource(input(tires(8)), twice))).toEqual([[8, 2, 450.5]]);
	});
});
