import { describe, expect, it } from 'vitest';
import type { BuildView } from '#lib/domain/types.ts';
import { nextUpByPrinter, nextUpPlate } from './next-up.ts';

function view(plates: { n: number; parts: string[] }[], status: Record<string, string>) {
	return {
		plates: plates.map((p) => ({ number: p.n, parts: p.parts })),
		state: Object.fromEntries(Object.entries(status).map(([k, v]) => [k, { status: v }]))
	} as unknown as BuildView;
}

describe('nextUpPlate', () => {
	it('takes the lowest-numbered plate with a part still to do', () => {
		const v = view(
			[
				{ n: 2, parts: ['b'] },
				{ n: 1, parts: ['a'] },
				{ n: 3, parts: ['c'] }
			],
			{ a: 'Printed', b: 'Reprint', c: 'To print' }
		);
		expect(nextUpPlate(v)?.number).toBe(2);
	});
	it('skips plates on the printer', () => {
		const v = view(
			[
				{ n: 1, parts: ['a', 'b'] },
				{ n: 2, parts: ['c'] }
			],
			{ a: 'Printing', b: 'To print', c: 'To print' }
		);
		expect(nextUpPlate(v)?.number).toBe(2);
	});
	it('is null when everything is printed or printing', () => {
		const v = view([{ n: 1, parts: ['a'] }], { a: 'Printed' });
		expect(nextUpPlate(v)).toBeNull();
		expect(nextUpPlate(view([{ n: 1, parts: ['a'] }], { a: 'Printing' }))).toBeNull();
	});
});

describe('nextUpPlate with a printer', () => {
	const planned = (v: BuildView, plans: Record<number, string>) => {
		for (const p of v.plates) p.plannedPrinterId = plans[p.number] ?? null;
		return v;
	};
	const three = () =>
		view(
			[
				{ n: 1, parts: ['a'] },
				{ n: 2, parts: ['b'] },
				{ n: 3, parts: ['c'] }
			],
			{ a: 'To print', b: 'To print', c: 'To print' }
		);
	it('prefers the plate planned for that printer', () => {
		const v = planned(three(), { 3: 'p1', 2: 'p2' });
		expect(nextUpPlate(v, 'p1')?.number).toBe(3);
		expect(nextUpPlate(v, 'p2')?.number).toBe(2);
	});
	it('ignores the plan without a printer, and falls back when the printer has nothing left', () => {
		const v = planned(three(), { 3: 'p1' });
		expect(nextUpPlate(v)?.number).toBe(1);
		expect(nextUpPlate(v, 'p9')?.number).toBe(1);
		v.state.c = { status: 'Printed' } as never;
		expect(nextUpPlate(v, 'p1')?.number).toBe(1);
	});
	it('skips a planned plate that is on the printer', () => {
		const v = planned(three(), { 2: 'p1' });
		v.state.b = { status: 'Printing' } as never;
		expect(nextUpPlate(v, 'p1')?.number).toBe(1);
	});
});

describe('nextUpByPrinter', () => {
	it('lists each planned printer with its first plate left, in printer order', () => {
		const v = view(
			[
				{ n: 1, parts: ['a'] },
				{ n: 2, parts: ['b'] },
				{ n: 3, parts: ['c'] },
				{ n: 4, parts: ['d'] }
			],
			{ a: 'Printed', b: 'To print', c: 'Reprint', d: 'To print' }
		);
		const plans: Record<number, string> = { 1: 'p1', 2: 'p2', 3: 'p1', 4: 'p1' };
		for (const p of v.plates) p.plannedPrinterId = plans[p.number];
		v.planPrinters = [
			{ id: 'p1', name: 'Workshop P1S' },
			{ id: 'p2', name: 'Garage' },
			{ id: 'p3', name: 'Idle' }
		] as BuildView['planPrinters'];
		expect(nextUpByPrinter(v).map((e) => [e.name, e.plate.number])).toEqual([
			['Workshop P1S', 3],
			['Garage', 2]
		]);
	});
	it('is empty when nothing is planned', () => {
		expect(nextUpByPrinter(view([{ n: 1, parts: ['a'] }], { a: 'To print' }))).toEqual([]);
	});
});
