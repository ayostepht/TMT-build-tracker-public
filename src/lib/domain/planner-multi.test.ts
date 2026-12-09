import { describe, expect, it } from 'vitest';
import {
	GAP_FILL_MS,
	planPrints,
	unitUid,
	type PlanResult,
	type PlanRow,
	type PlanUnit,
	type PlannerPrinter
} from './planner.ts';
import { attendedIntervals } from './schedule-windows.ts';

// One shared plan per workspace: several builds' units in one `planPrints` call (priority 0 = first).

const H = 3600;
const ALL = [0, 1, 2, 3, 4, 5, 6];
// Monday 2026-12-07, 18:00 UTC
const NOW = Date.UTC(2026, 11, 7, 18, 0);
const OPTS = { now: NOW };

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
const of = (buildId: string, priority: number, u: PlanUnit): PlanUnit => ({
	...u,
	buildId,
	buildName: `Build ${buildId}`,
	priority
});

function printer(id: string, windows?: { start: string; end: string }[]): PlannerPrinter {
	return {
		id,
		name: id.toUpperCase(),
		busyUntil: null,
		attend: windows
			? attendedIntervals(
					{ tz: 'UTC', windows: windows.map((w) => ({ days: ALL, ...w })) },
					NOW,
					NOW + 17 * 86400_000
				)
			: [],
		changeoverSec: 600,
		tz: 'UTC'
	};
}

const allRows = (r: PlanResult): (PlanRow & { printerId: string })[] =>
	r.lanes.flatMap((l) => l.rows);
const ofBuild = (r: PlanResult, b: string | undefined) => allRows(r).filter((x) => x.buildId === b);
const finish = (rows: PlanRow[]) => Math.max(...rows.map((x) => x.end));
const NIGHT = [
	{ start: '07:00', end: '08:00' },
	{ start: '18:00', end: '22:00' }
];

describe('planPrints with several builds', () => {
	it('a single build gives the same plan whatever priority it carries', () => {
		const units = [
			unit('1:1', { a: 2 * H, b: 3 * H }),
			unit('2:1', { a: 1 * H, b: 1 * H }),
			unit('3:1', { a: 5 * H, b: 6 * H }),
			unit('3:2', { a: 5 * H, b: 6 * H })
		];
		const printers = [printer('a', NIGHT), printer('b')];
		const plain = planPrints(units, printers, OPTS);
		const tagged = planPrints(
			units.map((u) => ({ ...u, priority: 0 })),
			printers,
			OPTS
		);
		expect(tagged).toEqual(plain);
	});

	it('the first build finishes no later than it would alone, and goes first', () => {
		const printers = [printer('a'), printer('b')];
		const one = [
			unit('1:1', { a: 3 * H, b: 3 * H }),
			unit('2:1', { a: 2 * H, b: 2 * H }),
			unit('3:1', { a: 4 * H, b: 4 * H }),
			unit('4:1', { a: 1 * H, b: 1 * H })
		];
		const two = [
			unit('1:1', { a: 6 * H, b: 6 * H }),
			unit('2:1', { a: 1 * H, b: 1 * H }),
			unit('3:1', { a: 3 * H, b: 3 * H })
		];
		const alone = planPrints(one, printers, OPTS);
		const both = planPrints(
			[...two.map((u) => of('B', 1, u)), ...one.map((u) => of('A', 0, u))],
			printers,
			OPTS
		);
		expect(finish(ofBuild(both, 'A'))).toBeLessThanOrEqual(alone.projectedFinish!);
		expect(ofBuild(both, 'A')).toHaveLength(4);
		expect(ofBuild(both, 'B')).toHaveLength(3);
		// the first prints of each printer are the first build's
		for (const l of both.lanes) expect(l.rows[0].buildId).toBe('A');
	});

	it('gap-fill: a night slot nothing of the first build fits well goes to the second build', () => {
		const printers = [printer('a', NIGHT)];
		const first = [1, 2, 3].map((n) => of('A', 0, unit(`${n}:1`, { a: 1.5 * H })));
		const long = of('B', 1, unit('1:1', { a: 10 * H }));
		const r = planPrints([...first, long], printers, OPTS);
		const night = ofBuild(r, 'B')[0];
		// starts in the evening window, after two of the first build's plates, and ends as the morning window opens
		expect(night.start).toBeGreaterThanOrEqual(Date.UTC(2026, 11, 7, 21, 0));
		expect(night.start).toBeLessThan(Date.UTC(2026, 11, 7, 22, 0));
		expect(night.end).toBeGreaterThanOrEqual(Date.UTC(2026, 11, 8, 7, 0) - 10 * 60_000);
		expect(ofBuild(r, 'A').filter((x) => x.start < night.start)).toHaveLength(2);
		// the first build's last plate waits for the morning (that is the gap-fill price)
		expect(Math.max(...ofBuild(r, 'A').map((x) => x.start))).toBeGreaterThan(night.end);
		expect(GAP_FILL_MS).toBe(3600_000);
	});

	it('no gap-fill when the lower build saves less than the threshold', () => {
		// no schedule: every candidate has zero idle, so the first build keeps every slot until it is done
		const printers = [printer('a')];
		const r = planPrints(
			[
				of('A', 0, unit('1:1', { a: 1 * H })),
				of('A', 0, unit('2:1', { a: 1 * H })),
				of('B', 1, unit('1:1', { a: 10 * H }))
			],
			printers,
			OPTS
		);
		const lane = r.lanes[0].rows;
		expect(lane.map((x) => x.buildId)).toEqual(['A', 'A', 'B']);
	});

	it('no two units overlap on one printer, even with the same unit keys in both builds', () => {
		const printers = [printer('a', NIGHT), printer('b'), printer('c', NIGHT)];
		const mk = (b: string, pr: number) =>
			[1, 2, 3, 4, 5].map((n) =>
				of(b, pr, unit(`${n}:1`, { a: (n + 1) * H, b: (n + 2) * H, c: (n + 1.5) * H }))
			);
		const r = planPrints([...mk('A', 0), ...mk('B', 1), ...mk('C', 2)], printers, OPTS);
		expect(r.complete).toBe(true);
		expect(allRows(r)).toHaveLength(15);
		for (const l of r.lanes) {
			const rs = [...l.rows].sort((x, y) => x.start - y.start);
			for (let i = 1; i < rs.length; i++)
				expect(rs[i].start).toBeGreaterThanOrEqual(rs[i - 1].freeAt);
		}
		expect(new Set(allRows(r).map(unitUid)).size).toBe(15);
	});

	it('mutex groups are per build: the same plate number of two builds may run together', () => {
		const printers = [printer('a'), printer('b')];
		const r = planPrints(
			[
				of('A', 0, unit('1:1', { a: 2 * H, b: 2 * H })),
				of('A', 0, unit('1:2', { a: 2 * H, b: 2 * H })),
				of('B', 1, unit('1:1', { a: 2 * H, b: 2 * H }))
			],
			printers,
			OPTS
		);
		const [a1, a2] = ofBuild(r, 'A').sort((x, y) => x.start - y.start);
		expect(a2.start).toBeGreaterThanOrEqual(a1.end); // runs of one plate of one build never overlap
		const b1 = ofBuild(r, 'B')[0];
		expect(b1.start).toBeLessThan(a1.end); // but build B's plate 1 runs beside build A's plate 1
	});

	it('a lower-priority unit does not hold up a first-build unit that frees up soon', () => {
		const printers = [printer('a'), printer('b')];
		const r = planPrints(
			[
				of('A', 0, unit('1:1', { a: 1800, b: 1800 })),
				of('A', 0, unit('1:2', { a: 1800, b: 1800 })),
				of('B', 1, unit('1:1', { a: 3 * H, b: 3 * H }))
			],
			printers,
			OPTS
		);
		const a = ofBuild(r, 'A').sort((x, y) => x.start - y.start);
		expect(a[0].start).toBe(NOW);
		expect(a[1].start).toBe(NOW + 1800_000); // on the other printer the moment plate 1 run 1 ends
	});

	it('is deterministic', () => {
		const printers = [printer('a', NIGHT), printer('b')];
		const units = [
			...[1, 2, 3].map((n) => of('A', 0, unit(`${n}:1`, { a: n * H, b: n * H }))),
			...[1, 2].map((n) => of('B', 1, unit(`${n}:1`, { a: 7 * n * H, b: 7 * n * H })))
		];
		expect(planPrints(units, printers, OPTS)).toEqual(
			planPrints([...units].reverse(), printers, OPTS)
		);
	});
});
