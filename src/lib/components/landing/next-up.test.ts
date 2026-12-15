import { describe, expect, it } from 'vitest';
import type { BuildView } from '#lib/domain/types.ts';
import { planPrints, plannedRanks } from '#lib/domain/planner.ts';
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

describe('the plan decides what is next (a reprint jumps the queue)', () => {
	const demo = () => {
		const v = view(
			[
				{ n: 11, parts: ['seat'] },
				{ n: 23, parts: ['tires'] },
				{ n: 24, parts: ['frame'] }
			],
			{ seat: 'Reprint', tires: 'To print', frame: 'To print' }
		);
		for (const p of v.plates) p.plannedPrinterId = 'demo';
		v.planPrinters = [{ id: 'demo', name: 'Demo printer' }] as BuildView['planPrinters'];
		return v;
	};
	const rank = (v: BuildView, ranks: Record<number, number>) => {
		for (const p of v.plates) p.plannedRank = ranks[p.number];
		return v;
	};
	it("takes the plan's first plate for the printer, not the lowest plate number", () => {
		const v = rank(demo(), { 23: 0, 24: 1, 11: 2 });
		expect(nextUpByPrinter(v).map((e) => e.plate.number)).toEqual([23]);
	});
	it('without a plan rank a reprint comes first, then plate number', () => {
		const v = demo();
		expect(nextUpByPrinter(v).map((e) => e.plate.number)).toEqual([11]);
		v.state.seat = { status: 'To print' } as never;
		v.state.frame = { status: 'Reprint' } as never;
		expect(nextUpByPrinter(v).map((e) => e.plate.number)).toEqual([24]);
		expect(nextUpPlate(v)?.number).toBe(24);
		expect(nextUpPlate(v, 'demo')?.number).toBe(24);
	});
	it('agrees with the plan (what the Print tab line reads: the first row of the printer)', () => {
		const unit = (plate: number, sec: number, extra = {}) => ({
			key: `${plate}:1`,
			plate,
			label: `Plate ${plate}`,
			secondsOn: { demo: { seconds: sec, source: 'file', approx: false } },
			ineligible: {},
			mutex: [`plate:${plate}`],
			order: plate * 10000 + 1,
			...extra
		});
		const now = Date.UTC(2026, 11, 15, 9, 0);
		const plan = planPrints(
			[unit(11, 3600, { reprintAt: now - 3600_000 }), unit(23, 46 * 3600), unit(24, 7200)],
			[
				{
					id: 'demo',
					name: 'Demo printer',
					busyUntil: null,
					attend: [],
					changeoverSec: 0,
					tz: 'UTC'
				}
			],
			{ now }
		);
		const v = demo();
		for (const r of plannedRanks(plan))
			v.plates.find((p) => p.number === r.plate)!.plannedRank = r.rank;
		const printLine = plan.lanes[0].rows[0].plate;
		expect(printLine).toBe(11);
		expect(nextUpByPrinter(v).map((e) => e.plate.number)).toEqual([printLine]);
		expect(nextUpPlate(v, 'demo')?.number).toBe(printLine);
	});
});
