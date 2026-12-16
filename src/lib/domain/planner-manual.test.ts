/** Print planner: manual moves (pin and re-flow) and printer preferences. */
import { describe, expect, it } from 'vitest';
import {
	planPrints,
	PREFER_SLACK_MS,
	type PlanResult,
	type PlanUnit,
	type PlannerPrinter
} from './planner.ts';

const H = 3600;
const NOW = Date.UTC(2026, 11, 7, 18, 0); // Monday 18:00 UTC
const OPTS = { now: NOW, selfBuildId: 'self' };

function unit(key: string, secs: Record<string, number>, extra: Partial<PlanUnit> = {}): PlanUnit {
	const plate = Number(key.split(':')[0]);
	return {
		key,
		plate,
		label: `Plate ${plate}`,
		secondsOn: Object.fromEntries(
			Object.entries(secs).map(([id, s]) => [id, { seconds: s, source: 'file', approx: false }])
		),
		ineligible: {},
		mutex: [`plate:${plate}`],
		order: plate * 10000 + Number(key.split(':').pop()),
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
const lane = (r: PlanResult, id: string) => r.lanes.find((l) => l.printerId === id)!.rows;
const order = (r: PlanResult, id: string) => lane(r, id).map((x) => x.plate);
const tpu = {
	role: 'tire',
	name: 'Flex Black',
	material: 'TPU 95A',
	hex: '#111111',
	key: 'k:tire',
	grams: 50
};
const petg = {
	role: 'primary',
	name: 'Blue',
	material: 'PETG',
	hex: '#2244cc',
	key: 'k:blue',
	grams: 50
};

describe('manual moves (pin and re-flow)', () => {
	const A = [1, 2, 3, 4].map((n) => unit(`${n}:1`, { a: 2 * H }));

	it('a manual pin with no anchor prints next, ahead of the unpinned plates', () => {
		const base = planPrints(A, [printer('a')], OPTS);
		expect(order(base, 'a')).toEqual([1, 2, 3, 4]);
		const moved = A.map((u) => (u.plate === 3 ? { ...u, pinned: 'a', pinPos: 0 } : u));
		const r = planPrints(moved, [printer('a')], OPTS);
		expect(order(r, 'a')[0]).toBe(3);
		expect(lane(r, 'a')[0]).toMatchObject({ manual: true, pinned: true, pinPos: 0 });
		expect(lane(r, 'a')[0].reason).toContain('moved by hand to A: next');
		// everything else re-flows around it, none lost
		expect(order(r, 'a').sort()).toEqual([1, 2, 3, 4]);
		expect(r.complete).toBe(true);
	});

	it('a manual pin beats a higher-priority build', () => {
		const mine = unit('1:1', { a: 2 * H }, { priority: 0 });
		const other = unit(
			'9:1',
			{ a: 2 * H },
			{ buildId: 'b2', buildName: 'Other', priority: 1, pinned: 'a', pinPos: 0 }
		);
		const r = planPrints([mine, other], [printer('a')], OPTS);
		expect(lane(r, 'a')[0]).toMatchObject({ plate: 9, buildId: 'b2' });
	});

	it('manual pins of one printer go in pinPos order, smaller first', () => {
		const us = [
			unit('1:1', { a: H }, { pinned: 'a', pinPos: 5 }),
			unit('2:1', { a: H }, { pinned: 'a', pinPos: -2 }),
			unit('3:1', { a: H }, { pinned: 'a', pinPos: 0 }),
			unit('4:1', { a: H })
		];
		expect(order(planPrints(us, [printer('a')], OPTS), 'a')).toEqual([2, 3, 1, 4]);
	});

	it('"after plate N" holds the plate back until N is placed; unpinned plates flow in between', () => {
		const us = [
			unit('1:1', { a: 3 * H }),
			unit('2:1', { a: 2 * H }),
			unit('3:1', { a: 1 * H }),
			unit(
				'4:1',
				{ a: 1 * H },
				{ pinned: 'a', pinPos: 0, pinAfter: { buildId: 'self', unitKey: '2:1' } }
			)
		];
		const r = planPrints(us, [printer('a')], OPTS);
		const o = order(r, 'a');
		expect(o.indexOf(4)).toBe(o.indexOf(2) + 1); // directly after plate 2: it is due the moment 2 is placed
		expect(lane(r, 'a')[o.indexOf(4)].after).toMatchObject({ unitKey: '2:1', label: 'Plate 2' });
		expect(lane(r, 'a')[o.indexOf(4)].reason).toContain('after Plate 2');
	});

	it('an anchor naming another build resolves, and one that is gone means next', () => {
		const other = unit('7:1', { a: 2 * H }, { buildId: 'b2', buildName: 'Other', priority: 1 });
		const mine = unit(
			'1:1',
			{ a: H },
			{ pinned: 'a', pinPos: 0, pinAfter: { buildId: 'b2', unitKey: '7:1' } }
		);
		const r = planPrints([other, mine], [printer('a')], OPTS);
		expect(order(r, 'a')).toEqual([7, 1]);
		const gone = unit(
			'1:1',
			{ a: H },
			{ pinned: 'a', pinPos: 0, pinAfter: { buildId: 'b2', unitKey: '99:1' } }
		);
		const r2 = planPrints([other, gone], [printer('a')], OPTS);
		expect(order(r2, 'a')).toEqual([1, 7]);
		expect(lane(r2, 'a')[0].after).toBeUndefined();
	});

	it('anchors that never resolve (a cycle) are released, nothing is lost', () => {
		const us = [
			unit(
				'1:1',
				{ a: H },
				{ pinned: 'a', pinPos: 0, pinAfter: { buildId: 'self', unitKey: '2:1' } }
			),
			unit(
				'2:1',
				{ a: H },
				{ pinned: 'a', pinPos: 1, pinAfter: { buildId: 'self', unitKey: '1:1' } }
			)
		];
		const r = planPrints(us, [printer('a')], OPTS);
		expect(order(r, 'a')).toEqual([1, 2]);
		expect(r.complete).toBe(true);
	});

	it('a plain pin (no pinPos) still only fixes the printer', () => {
		const us = [unit('1:1', { a: H, b: H }, { pinned: 'b' }), unit('2:1', { a: H, b: H })];
		const r = planPrints(us, [printer('a'), printer('b')], OPTS);
		expect(order(r, 'b')).toContain(1);
		expect(lane(r, 'b').find((x) => x.plate === 1)).toMatchObject({ pinned: true });
		expect(lane(r, 'b').find((x) => x.plate === 1)!.manual).toBeUndefined();
	});

	it('a manual pin to a printer that cannot print it is reported, not placed', () => {
		const us = [
			unit('1:1', { a: H }, { pinned: 'b', pinPos: 0, ineligible: { b: 'does not print TPU' } })
		];
		const r = planPrints(us, [printer('a'), printer('b')], OPTS);
		expect(r.unplaced[0].reason).toContain('does not print TPU');
	});

	it('is deterministic for a fixed input', () => {
		const us = A.map((u) => (u.plate === 2 ? { ...u, pinned: 'a', pinPos: 0 } : u));
		const x = planPrints(us, [printer('a'), printer('b')], OPTS);
		const y = planPrints(us, [printer('a'), printer('b')], OPTS);
		expect(x).toEqual(y);
	});
});

describe('printer preferences', () => {
	const tpuUnit = (n: number, s: Record<string, number>, extra: Partial<PlanUnit> = {}) =>
		unit(`${n}:1`, s, { filaments: [tpu], ...extra });
	const petgUnit = (n: number, s: Record<string, number>, extra: Partial<PlanUnit> = {}) =>
		unit(`${n}:1`, s, { filaments: [petg], ...extra });

	it('a TPU plate goes to the printer that prefers TPU even when another is free first', () => {
		const garage = printer('garage', {
			busyUntil: NOW + 2 * H * 1000,
			prefer: { materials: ['TPU'] }
		});
		const bench = printer('bench');
		const r = planPrints([tpuUnit(1, { garage: 3 * H, bench: 3 * H })], [garage, bench], OPTS);
		expect(order(r, 'garage')).toEqual([1]);
		expect(order(r, 'bench')).toEqual([]);
		expect(lane(r, 'garage')[0].preferred).toEqual(['TPU']);
		expect(lane(r, 'garage')[0].reason).toContain('on GARAGE: preferred for TPU');
	});

	it('uses the other printer when the preferred one would finish MUCH later, and says why', () => {
		const late = PREFER_SLACK_MS / 1000 + 3 * H;
		const garage = printer('garage', {
			busyUntil: NOW + late * 1000,
			prefer: { materials: ['TPU'] }
		});
		const bench = printer('bench');
		const r = planPrints([tpuUnit(1, { garage: 3 * H, bench: 3 * H })], [garage, bench], OPTS);
		expect(order(r, 'bench')).toEqual([1]);
		const row = lane(r, 'bench')[0];
		expect(row.preferred).toBeUndefined();
		expect(row.preferredElsewhere).toMatchObject({ printerId: 'garage', labels: ['TPU'] });
		expect(row.reason).toMatch(/on BENCH: GARAGE preferred but busy until Tue \d\d:\d\d/);
	});

	it('words the weekday in the reason in the printer locale when one is given', () => {
		const late = PREFER_SLACK_MS / 1000 + 3 * H;
		const garage = printer('garage', {
			busyUntil: NOW + late * 1000,
			prefer: { materials: ['TPU'] }
		});
		const bench = { ...printer('bench'), tz: 'UTC', locale: 'de-DE' };
		const r = planPrints([tpuUnit(1, { garage: 3 * H, bench: 3 * H })], [garage, bench], OPTS);
		expect(lane(r, 'bench')[0].reason).toMatch(
			/on BENCH: GARAGE preferred but busy until (Mo|Di|Mi|Do|Fr|Sa|So) \d{1,2}:\d\d/
		);
	});

	it('keeps the preferred printer when it is busy for less than the slack', () => {
		const soon = PREFER_SLACK_MS / 1000 - 30 * 60;
		const garage = printer('garage', {
			busyUntil: NOW + soon * 1000,
			prefer: { materials: ['TPU'] }
		});
		const r = planPrints(
			[tpuUnit(1, { garage: 3 * H, bench: 3 * H })],
			[garage, printer('bench')],
			OPTS
		);
		expect(order(r, 'garage')).toEqual([1]);
	});

	it('a printer takes its preferred plates first, others fill after', () => {
		const garage = printer('garage', { prefer: { materials: ['TPU'] } });
		const us = [petgUnit(1, { garage: 5 * H }), tpuUnit(2, { garage: 1 * H })];
		const r = planPrints(us, [garage], OPTS);
		expect(order(r, 'garage')).toEqual([2, 1]);
	});

	it('matches by colour, colour slot and part', () => {
		const g = printer('g', { prefer: { colors: ['#2345cd'] } });
		expect(lane(planPrints([petgUnit(1, { g: H })], [g], OPTS), 'g')[0].preferred).toEqual([
			'Blue'
		]);
		const r2 = planPrints(
			[petgUnit(1, { g: H }, { slugs: ['harness-straps'] })],
			[printer('g', { prefer: { roles: ['primary'], parts: ['harness-straps'] } })],
			OPTS
		);
		expect(lane(r2, 'g')[0].preferred).toEqual(['the primary color', 'harness straps']);
	});

	it('a plate nobody prefers is unaffected, and preferences never make a plate unplaceable', () => {
		const garage = printer('garage', { prefer: { materials: ['TPU'] } });
		const r = planPrints([petgUnit(1, { garage: H })], [garage], OPTS);
		expect(order(r, 'garage')).toEqual([1]);
		expect(lane(r, 'garage')[0].preferred).toBeUndefined();
		// a preferred printer that cannot print it: not used
		const r2 = planPrints(
			[tpuUnit(1, { bench: H }, { ineligible: { garage: 'does not print TPU' } })],
			[garage, printer('bench')],
			OPTS
		);
		expect(order(r2, 'bench')).toEqual([1]);
	});
});
