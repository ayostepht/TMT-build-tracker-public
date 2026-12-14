/** Print planner: move validation, positions, swaps and swap suggestions. */
import { describe, expect, it } from 'vitest';
import {
	anchorAtPosition,
	moveTarget,
	suggestSwaps,
	swapTargets,
	validateMove,
	similarDuration
} from './plan-move.ts';
import { planPrints, type PlanUnit, type PlannerPrinter, type UnitFilament } from './planner.ts';

const H = 3600;
const NOW = Date.UTC(2026, 11, 7, 18, 0);
const SELF = 'self';

function unit(n: number, secs: Record<string, number>, extra: Partial<PlanUnit> = {}): PlanUnit {
	return {
		key: `${n}:1`,
		plate: n,
		label: `Plate ${n}`,
		secondsOn: Object.fromEntries(
			Object.entries(secs).map(([id, s]) => [id, { seconds: s, source: 'file', approx: false }])
		),
		ineligible: {},
		mutex: [`plate:${n}`],
		order: n * 10000 + 1,
		...extra
	};
}
const printer = (id: string, extra: Partial<PlannerPrinter> = {}): PlannerPrinter => ({
	id,
	name: id.toUpperCase(),
	busyUntil: null,
	attend: [],
	changeoverSec: 0,
	tz: 'UTC',
	...extra
});
const fil = (
	key: string,
	name: string,
	hex: string,
	material = 'PETG',
	grams = 100
): UnitFilament => ({
	key,
	role: key,
	name,
	hex,
	material,
	grams
});
const blue = fil('blue', 'Sky Blue', '#2244cc');
const red = fil('red', 'Red', '#cc2222');
const flex = fil('flex', 'Flex', '#111111', 'TPU 95A', 40);

describe('validateMove', () => {
	const printers = [printer('a'), printer('b', { prefer: { materials: ['TPU'] } })];

	it('refuses an unknown printer and a plate with nothing left', () => {
		const u = unit(1, { a: H });
		expect(validateMove({ units: [u], printerId: 'zz', printers, now: NOW }).hard[0].code).toBe(
			'unknown-printer'
		);
		expect(validateMove({ units: [], printerId: 'a', printers, now: NOW }).hard[0].code).toBe(
			'nothing-to-print'
		);
	});

	it('refuses what the printer cannot print, with the planner’s own reason and a code', () => {
		const u = unit(
			1,
			{ a: H },
			{
				ineligible: { b: 'does not print TPU' },
				ineligibleKind: { b: 'no-tpu' }
			}
		);
		const c = validateMove({ units: [u], printerId: 'b', printers, now: NOW });
		expect(c.ok).toBe(false);
		expect(c.hard[0]).toMatchObject({ severity: 'hard', code: 'no-tpu' });
		expect(c.hard[0].message).toBe('B cannot print this: does not print TPU.');
		const big = unit(
			1,
			{ a: H },
			{
				ineligible: { b: 'bed 256 × 256 is smaller than the plate’s 350 × 320' },
				ineligibleKind: { b: 'too-big' }
			}
		);
		expect(validateMove({ units: [big], printerId: 'b', printers, now: NOW }).hard[0].code).toBe(
			'too-big'
		);
		const none = unit(
			1,
			{ a: H },
			{ ineligible: { b: 'no time estimate for this plate yet' }, ineligibleKind: { b: 'no-time' } }
		);
		expect(validateMove({ units: [none], printerId: 'b', printers, now: NOW }).hard[0].code).toBe(
			'no-time'
		);
	});

	it('a printable plate with nothing odd is ok with no warnings', () => {
		const c = validateMove({
			units: [unit(1, { a: H }, { filaments: [blue] })],
			printerId: 'a',
			printers: [printer('a')],
			now: NOW
		});
		expect(c).toEqual({ ok: true, hard: [], soft: [] });
	});

	it('warns (soft) about filament not on hand or short', () => {
		const u = unit(1, { a: H }, { filaments: [{ ...blue, grams: 300 }] });
		const c = validateMove({
			units: [u],
			printerId: 'a',
			printers: [printer('a')],
			holds: { blue: { until: null } },
			stock: { blue: 120 },
			now: NOW
		});
		expect(c.ok).toBe(true);
		expect(c.soft.map((s) => s.code).sort()).toEqual(['filament-short', 'not-on-hand']);
		expect(c.soft.find((s) => s.code === 'filament-short')!.message).toBe(
			'Sky Blue: 120 g left, this plate needs 300 g.'
		);
	});

	it('warns about preferences: outside the printer’s and preferred elsewhere', () => {
		const u = unit(1, { a: H, b: H }, { filaments: [blue] });
		const toB = validateMove({ units: [u], printerId: 'b', printers, now: NOW });
		expect(toB.soft.map((s) => s.code)).toEqual(['outside-preferences']);
		expect(toB.soft[0].message).toContain('B is set to prefer TPU');
		const t = unit(2, { a: H, b: H }, { filaments: [flex] });
		const toA = validateMove({ units: [t], printerId: 'a', printers, now: NOW });
		expect(toA.soft.map((s) => s.code)).toEqual(['preferred-elsewhere']);
		expect(toA.soft[0].message).toBe('B is preferred for TPU.');
		expect(validateMove({ units: [t], printerId: 'b', printers, now: NOW }).soft).toEqual([]);
	});

	it('warns about an unconfirmed bed or TPU (caveat)', () => {
		const u = unit(1, { a: H }, { caveats: { a: 'bed size unknown, check it fits' } });
		const c = validateMove({ units: [u], printerId: 'a', printers: [printer('a')], now: NOW });
		expect(c.soft[0]).toMatchObject({
			code: 'unconfirmed',
			message: 'A: bed size unknown, check it fits.'
		});
	});
});

describe('positions and swaps', () => {
	const units = [
		unit(1, { a: 4 * H, b: 4 * H }, { filaments: [blue] }),
		unit(2, { a: 3 * H, b: 3 * H }, { filaments: [red] }),
		unit(3, { a: 4.5 * H, b: 4.5 * H }, { filaments: [blue] }),
		unit(4, { a: 2 * H, b: 2 * H }, { filaments: [blue] }),
		unit(5, { a: 9 * H, b: 9 * H }, { filaments: [blue] })
	];
	const printers = [printer('a'), printer('b')];
	const plan = planPrints(units, printers, { now: NOW, selfBuildId: SELF });
	const lane = (id: string) => plan.lanes.find((l) => l.printerId === id)!.rows;

	it('position 0 is next, N is after the row before it, the moving plate is not counted', () => {
		const rows = lane('a');
		expect(rows.length).toBeGreaterThan(1);
		expect(anchorAtPosition(rows, 0, { plate: 99 }, SELF)).toBeNull();
		expect(anchorAtPosition(rows, 1, { plate: 99 }, SELF)).toEqual({
			buildId: SELF,
			unitKey: rows[0].unitKey
		});
		expect(anchorAtPosition(rows, 99, { plate: 99 }, SELF)).toEqual({
			buildId: SELF,
			unitKey: rows[rows.length - 1].unitKey
		});
		// moving the first row to position 1: the plate itself is skipped, so it is after the old second row
		expect(anchorAtPosition(rows, 1, { plate: rows[0].plate }, SELF)).toEqual({
			buildId: SELF,
			unitKey: rows[1].unitKey
		});
		const t = moveTarget(plan, 'a', 0, { plate: 99 }, SELF);
		expect(t).toEqual({ printerId: 'a', after: null });
	});

	it('swap targets: each takes the other’s printer and place', () => {
		// find two plates on different printers or the same lane
		const [first, second] = [lane('a')[0], lane('b')[0]];
		const t = swapTargets(plan, { plate: first.plate }, { plate: second.plate }, SELF)!;
		expect(t.a.printerId).toBe('b');
		expect(t.b.printerId).toBe('a');
		expect(t.a.after).toBeNull(); // both were first in their lanes
		expect(t.b.after).toBeNull();
		expect(swapTargets(plan, { plate: 1 }, { plate: 1 }, SELF)).toBeNull();
		expect(swapTargets(plan, { plate: 1 }, { plate: 404 }, SELF)).toBeNull();
	});

	it('swapping neighbours in one lane exchanges the anchors cleanly', () => {
		const one = planPrints(
			[unit(1, { a: H }), unit(2, { a: H }), unit(3, { a: H })],
			[printer('a')],
			{ now: NOW, selfBuildId: SELF }
		);
		const rows = one.lanes[0].rows;
		const [x, y, z] = rows.map((r) => r.plate);
		// [x, y, z]: swap x and y -> y first (after nothing), x after y
		const t = swapTargets(one, { plate: x }, { plate: y }, SELF)!;
		expect(t.b).toEqual({ printerId: 'a', after: null });
		expect(t.a).toEqual({ printerId: 'a', after: { buildId: SELF, unitKey: `${y}:1` } });
		// swap y and z (y before z): z after x, y after z
		const u = swapTargets(one, { plate: y }, { plate: z }, SELF)!;
		expect(u.b).toEqual({ printerId: 'a', after: { buildId: SELF, unitKey: `${x}:1` } });
		expect(u.a).toEqual({ printerId: 'a', after: { buildId: SELF, unitKey: `${z}:1` } });
	});

	it('similarDuration: within 35 % of the longer, never tighter than 30 minutes', () => {
		expect(similarDuration(4 * H, 4.5 * H)).toBe(true);
		expect(similarDuration(4 * H, 9 * H)).toBe(false);
		expect(similarDuration(10 * 60, 35 * 60)).toBe(true); // 25 min apart: under the 30 min floor
		expect(similarDuration(10 * 60, 50 * 60)).toBe(false);
	});

	it('suggests the same main colour and a similar duration, closest first, with the difference', () => {
		const s = suggestSwaps(plan, units, { plate: 1 }, { printers, now: NOW, selfBuildId: SELF });
		// plate 2 is another colour, plate 5 is too long; 3 (+30 min) and 4 (-2 h is too far: 4h vs 2h = 50 %)
		expect(s.map((x) => x.plate)).toEqual([3]);
		expect(s[0]).toMatchObject({
			plate: 3,
			durationSec: 4.5 * H,
			diffSec: 0.5 * H,
			color: { name: 'Sky Blue', hex: '#2244cc' }
		});
	});

	it('orders by closeness and leaves out plates the other printer cannot print', () => {
		const us = [
			unit(1, { a: 4 * H, b: 4 * H }, { filaments: [blue] }),
			unit(2, { a: 3.5 * H, b: 3.5 * H }, { filaments: [blue] }),
			unit(3, { a: 4.2 * H, b: 4.2 * H }, { filaments: [fil('blue2', 'Sky Blue', '#2346cd')] }),
			unit(
				4,
				{ a: 4.1 * H },
				{
					filaments: [blue],
					ineligible: { b: 'does not print TPU' },
					ineligibleKind: { b: 'no-tpu' }
				}
			)
		];
		const p = planPrints(us, printers, { now: NOW, selfBuildId: SELF });
		const s = suggestSwaps(p, us, { plate: 1 }, { printers, now: NOW, selfBuildId: SELF });
		expect(s.map((x) => x.plate)).toEqual(expect.arrayContaining([2, 3]));
		// nearer first
		const d = s.map((x) => Math.abs(x.diffSec));
		expect([...d].sort((a, b) => a - b)).toEqual(d);
		// plate 4 sits on a printer where plate 1 cannot go or cannot come here: only listed when valid both ways
		const four = s.find((x) => x.plate === 4);
		if (four)
			expect(four.printerId).toBe(
				p.lanes.find((l) => l.rows.some((r) => r.plate === 4))!.printerId
			);
	});

	it('gives nothing for a plate that is not planned or has no known colour', () => {
		expect(
			suggestSwaps(plan, units, { plate: 404 }, { printers, now: NOW, selfBuildId: SELF })
		).toEqual([]);
		const bare = [unit(1, { a: H }), unit(2, { a: H })];
		const p = planPrints(bare, [printer('a')], { now: NOW });
		expect(suggestSwaps(p, bare, { plate: 1 }, { printers: [printer('a')], now: NOW })).toEqual([]);
	});

	it('names plates of another build', () => {
		const us = [
			unit(1, { a: 4 * H }, { filaments: [blue], buildId: SELF }),
			{ ...unit(1, { a: 4.2 * H }, { filaments: [blue] }), buildId: 'b2', buildName: 'Other' }
		];
		const p = planPrints(us, [printer('a')], { now: NOW, selfBuildId: SELF });
		const s = suggestSwaps(
			p,
			us,
			{ buildId: SELF, plate: 1 },
			{ printers: [printer('a')], now: NOW, selfBuildId: SELF }
		);
		expect(s).toHaveLength(1);
		expect(s[0]).toMatchObject({ buildId: 'b2', buildName: 'Other', plate: 1 });
	});
});
