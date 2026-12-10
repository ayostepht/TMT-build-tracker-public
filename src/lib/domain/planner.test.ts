import { describe, expect, it } from 'vitest';
import { planPrints, type PlanResult, type PlanUnit, type PlannerPrinter } from './planner.ts';
import { attendedIntervals } from './schedule-windows.ts';

const H = 3600;
const ALL = [0, 1, 2, 3, 4, 5, 6];
// Monday 2026-12-07, 18:00 UTC; every schedule below is in UTC so clock times in reasons are plain
const NOW = Date.UTC(2026, 11, 7, 18, 0);
const at = (d: number, h: number, m = 0) => Date.UTC(2026, 11, d, h, m);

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

function printer(
	id: string,
	windows?: { start: string; end: string }[],
	extra = {}
): PlannerPrinter {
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
		tz: 'UTC',
		...extra
	};
}

const rows = (r: PlanResult, id: string) => r.lanes.find((l) => l.printerId === id)!.rows;
const placedKeys = (r: PlanResult) => r.lanes.flatMap((l) => l.rows.map((x) => x.unitKey)).sort();
const OPTS = { now: NOW };

describe('planPrints basics', () => {
	it('empty input', () => {
		const r = planPrints([], [printer('a')], OPTS);
		expect(r.lanes).toEqual([{ printerId: 'a', name: 'A', rows: [] }]);
		expect(r.unplaced).toEqual([]);
		expect(r.beyondHorizon).toEqual([]);
		expect(r.projectedFinish).toBeNull();
		expect(r.complete).toBe(true);
		expect(planPrints([unit('1:1', { a: H })], [], OPTS).unplaced).toHaveLength(1);
	});

	it('a printer with no schedule prints back to back, changeover between', () => {
		const r = planPrints(
			[unit('1:1', { a: 2 * H }), unit('2:1', { a: 1 * H }), unit('3:1', { a: 3 * H })],
			[printer('a')],
			OPTS
		);
		const lane = rows(r, 'a');
		expect(lane).toHaveLength(3);
		expect(lane[0].start).toBe(NOW);
		for (let i = 1; i < lane.length; i++) expect(lane[i].start).toBe(lane[i - 1].end + 600_000);
		// no idle to minimise: longest first
		expect(lane.map((x) => x.unitKey)).toEqual(['3:1', '1:1', '2:1']);
		expect(r.projectedFinish).toBe(lane[2].end);
		expect(lane[0].reason).toMatch(/^back to back: done 21:00/);
		expect(r.complete).toBe(true);
	});

	it('is deterministic and independent of input order', () => {
		const us = [
			unit('1:1', { a: 2 * H, b: 3 * H }),
			unit('2:1', { a: 4 * H, b: 4 * H }),
			unit('3:1', { a: 2 * H, b: 2 * H }),
			unit('4:1', { b: 5 * H })
		];
		const ps = [printer('a'), printer('b')];
		const one = planPrints(us, ps, OPTS);
		expect(planPrints(us, ps, OPTS)).toEqual(one);
		expect(planPrints([...us].reverse(), ps, OPTS)).toEqual(one);
	});

	it('respects busyUntil', () => {
		const r = planPrints(
			[unit('1:1', { a: H })],
			[printer('a', undefined, { busyUntil: NOW + 5 * H })],
			OPTS
		);
		expect(rows(r, 'a')[0].start).toBe(NOW + 5 * H);
		// the busy print also counts toward the finish when nothing else is planned
		const idle = planPrints([], [printer('a', undefined, { busyUntil: NOW + 5 * H })], OPTS);
		expect(idle.projectedFinish).toBe(NOW + 5 * H);
	});

	it('a unit with notBefore waits for it', () => {
		const r = planPrints([unit('1:2', { a: H }, { notBefore: NOW + 3 * H })], [printer('a')], OPTS);
		expect(rows(r, 'a')[0].start).toBe(NOW + 3 * H);
	});
});

describe('speeds and eligibility', () => {
	it('sends a plate to the faster printer even when the slow one is free first', () => {
		const r = planPrints(
			[unit('1:1', { slow: 6 * H, fast: 3 * H })],
			[printer('slow'), printer('fast')],
			OPTS
		);
		expect(rows(r, 'slow')).toHaveLength(0);
		const row = rows(r, 'fast')[0];
		expect(row.start).toBe(NOW);
		expect(row.reason).toContain('FAST is 3.0 h faster than SLOW');
	});

	it('uses both printers when waiting for the fast one would finish later', () => {
		const us = [
			unit('1:1', { slow: 4 * H, fast: 3 * H }),
			unit('2:1', { slow: 4 * H, fast: 3 * H })
		];
		const r = planPrints(us, [printer('slow'), printer('fast')], OPTS);
		expect(rows(r, 'slow')).toHaveLength(1);
		expect(rows(r, 'fast')).toHaveLength(1);
		expect(placedKeys(r)).toEqual(['1:1', '2:1']);
	});

	it('a plate only one printer can print goes there; ineligible everywhere is unplaced with reasons', () => {
		const big = unit(
			'1:1',
			{ fast: H },
			{ ineligible: { slow: "bed 180 × 180 is smaller than the plate's 256 × 256" } }
		);
		const none = unit(
			'2:1',
			{},
			{ ineligible: { slow: 'does not print TPU', fast: 'needs 2 filaments, has 1 slot' } }
		);
		const r = planPrints([big, none], [printer('slow'), printer('fast')], OPTS);
		expect(rows(r, 'fast').map((x) => x.unitKey)).toEqual(['1:1']);
		expect(r.unplaced).toHaveLength(1);
		expect(r.unplaced[0].unitKey).toBe('2:1');
		expect(r.unplaced[0].reason).toContain('SLOW: does not print TPU');
		expect(r.unplaced[0].reason).toContain('FAST: needs 2 filaments, has 1 slot');
		expect(r.complete).toBe(false);
	});
});

describe('windows', () => {
	const evening = [
		{ start: '18:00', end: '22:00' },
		{ start: '07:00', end: '08:00' }
	];

	it('short plates take the evening, the long plate starts at the last start and lands overnight', () => {
		const r = planPrints(
			[unit('1:1', { a: 10 * H }), unit('2:1', { a: 2 * H }), unit('3:1', { a: 1 * H })],
			[printer('a', evening)],
			OPTS
		);
		const lane = rows(r, 'a');
		expect(lane.map((x) => [x.unitKey, x.start])).toEqual([
			['2:1', at(7, 18)],
			['3:1', at(7, 20, 10)],
			['1:1', at(7, 21, 20)]
		]);
		// 10 h from 21:20 ends 07:20: the maker is back
		expect(lane[2].end).toBe(at(8, 7, 20));
		expect(lane[2].reason).toBe('fits Tue morning: done 07:20');
		expect(lane[0].reason).toBe('fits this evening: done 20:00');
	});

	it('says "fills the night" when the print ends while the maker is away and returns soon after', () => {
		const now = at(7, 21, 20);
		const win = evening.map((w) => ({ days: ALL, ...w }));
		const p = {
			...printer('a', evening),
			attend: attendedIntervals({ tz: 'UTC', windows: win }, now, now + 17 * 86400_000)
		};
		const r = planPrints([unit('1:1', { a: 9.5 * H })], [p], { now });
		expect(rows(r, 'a')[0].reason).toBe("fills the night: ends 06:50, you're back at 07:00");
		const long = planPrints([unit('1:1', { a: 4 * H })], [p], { now });
		expect(rows(long, 'a')[0].reason).toBe(
			"waits for you: ends 01:20, you're back at 07:00 (5.5 h idle)"
		);
	});

	it('picks the unit whose end lands right when the morning window opens', () => {
		// 20:00 start; 11 h plate ends 07:00 sharp (+10 min changeover = 07:10, attended): idle 0
		const now = at(7, 20);
		const p = {
			...printer('a', evening),
			attend: attendedIntervals(
				{ tz: 'UTC', windows: evening.map((w) => ({ days: ALL, ...w })) },
				now,
				now + 17 * 86400_000
			)
		};
		const r = planPrints(
			[unit('1:1', { a: 11 * H }), unit('2:1', { a: 1 * H }), unit('3:1', { a: 6 * H })],
			[p],
			{ now }
		);
		const first = rows(r, 'a')[0];
		expect(first.unitKey).toBe('1:1');
		expect(first.start).toBe(now);
		expect(first.reason).toBe('fits Tue morning: done 07:00');
	});

	it('short plates fill a window, then the long one waits for the next', () => {
		const now = at(8, 7); // Tue 07:00, a 1 h window
		const win = [{ start: '07:00', end: '08:00' }];
		const p = {
			...printer('a', win),
			attend: attendedIntervals(
				{ tz: 'UTC', windows: win.map((w) => ({ days: ALL, ...w })) },
				now,
				now + 17 * 86400_000
			)
		};
		const r = planPrints([unit('1:1', { a: 25 * 60 }), unit('2:1', { a: 25 * 60 })], [p], { now });
		const lane = rows(r, 'a');
		expect(lane[0].start).toBe(now);
		expect(lane[0].reason).toContain('fits this morning: done 07:25');
		// 07:25 + 10 min = 07:35 is still attended: the second starts in the same window
		expect(lane[1].start).toBe(at(8, 7, 35));
	});

	it('a start that would fall in a closed period waits for the next window', () => {
		const r = planPrints(
			[unit('1:1', { a: 3 * H }), unit('2:1', { a: 3 * H })],
			[printer('a', evening)],
			OPTS
		);
		const lane = rows(r, 'a');
		expect(lane[0].start).toBe(NOW);
		// 21:10 free, attended: second starts then; its end 00:10 is unattended
		expect(lane[1].start).toBe(at(7, 21, 10));
		expect(lane[1].reason).toMatch(/waits for you|fills the night/);
		const third = planPrints(
			[unit('1:1', { a: 3 * H }), unit('2:1', { a: 3 * H }), unit('3:1', { a: 3 * H })],
			[printer('a', evening)],
			OPTS
		);
		// 00:20 is closed: the third waits for 07:00
		expect(rows(third, 'a')[2].start).toBe(at(8, 7));
	});
});

describe('mutex groups', () => {
	it('runs of one plate never overlap, even on two printers', () => {
		const us = [1, 2, 3, 4].map((r) => unit(`7:${r}`, { a: 2 * H, b: 2 * H }));
		const r = planPrints(us, [printer('a'), printer('b')], OPTS);
		const all = r.lanes.flatMap((l) => l.rows).sort((x, y) => x.start - y.start);
		expect(all).toHaveLength(4);
		for (let i = 1; i < all.length; i++)
			expect(all[i].start).toBeGreaterThanOrEqual(all[i - 1].end);
		// and the second printer still helps by taking alternate runs
		expect(new Set(all.map((x) => x.printerId)).size).toBe(2);
	});

	it('copies of one part (tires) on two plates never overlap', () => {
		const m = ['copies:tires'];
		const us = [
			unit('10:1', { a: 2 * H, b: 2 * H }, { mutex: ['plate:10', ...m] }),
			unit('11:1', { a: 2 * H, b: 2 * H }, { mutex: ['plate:11', ...m] })
		];
		const r = planPrints(us, [printer('a'), printer('b')], OPTS);
		const all = r.lanes.flatMap((l) => l.rows).sort((x, y) => x.start - y.start);
		expect(all[1].start).toBeGreaterThanOrEqual(all[0].end);
	});

	it('plates sharing a split part never overlap, others still run in parallel', () => {
		const us = [
			unit('3:1', { a: 2 * H, b: 2 * H }, { mutex: ['plate:3', 'split:straps'] }),
			unit('4:1', { a: 2 * H, b: 2 * H }, { mutex: ['plate:4', 'split:straps'] }),
			unit('5:1', { a: 2 * H, b: 2 * H })
		];
		const r = planPrints(us, [printer('a'), printer('b')], OPTS);
		const by = new Map(r.lanes.flatMap((l) => l.rows).map((x) => [x.unitKey, x]));
		const a = by.get('3:1')!;
		const b = by.get('4:1')!;
		expect(a.end <= b.start || b.end <= a.start).toBe(true);
		expect(by.get('5:1')!.start).toBe(NOW); // not held up by the group
		expect(placedKeys(r)).toEqual(['3:1', '4:1', '5:1']);
	});

	it('a printer waits for a mutex to release when it has nothing else', () => {
		const us = [unit('7:1', { a: 2 * H }), unit('7:2', { a: 2 * H })];
		const r = planPrints(us, [printer('a')], OPTS);
		expect(rows(r, 'a')[1].start).toBe(NOW + (2 * H + 600) * 1000);
	});
});

describe('pins and horizon', () => {
	it('a pinned unit goes only to its printer, even if the other is faster', () => {
		const u = unit('1:1', { a: 6 * H, b: 2 * H }, { pinned: 'a' });
		const r = planPrints([u], [printer('b'), printer('a')], OPTS);
		expect(rows(r, 'b')).toHaveLength(0);
		expect(rows(r, 'a')[0].reason).toContain('pinned to A');
	});

	it('a pin on a printer that cannot print it, or that is gone, is unplaced with a reason', () => {
		const bad = unit('1:1', { b: H }, { pinned: 'a', ineligible: { a: 'does not print TPU' } });
		const gone = unit('2:1', { b: H }, { pinned: 'zzz' });
		const r = planPrints([bad, gone], [printer('a'), printer('b')], OPTS);
		expect(r.unplaced.map((m) => m.unitKey)).toEqual(['1:1', '2:1']);
		expect(r.unplaced[0].reason).toContain('does not print TPU');
		expect(r.unplaced[1].reason).toContain('no longer');
		expect(placedKeys(r)).toEqual([]);
	});

	it('units that would start after the horizon are beyondHorizon', () => {
		const us = [1, 2, 3].map((n) => unit(`${n}:1`, { a: 24 * H }));
		const r = planPrints(us, [printer('a')], { now: NOW, horizonMs: 2 * 86400_000 });
		// starts at 0 h, 24 h 10 min, 48 h 20 min: the third is past the 48 h horizon
		expect(rows(r, 'a')).toHaveLength(2);
		expect(r.beyondHorizon.map((m) => m.unitKey)).toEqual(['3:1']);
		expect(r.beyondHorizon[0].reason).toContain('2 days');
		expect(r.complete).toBe(false);
	});

	it('a window schedule that runs out of attended time pushes the rest beyond the horizon', () => {
		const p = printer('a', [{ start: '07:00', end: '08:00' }]);
		const us = [1, 2, 3, 4, 5].map((n) => unit(`${n}:1`, { a: 50 * 60 }));
		const r = planPrints(us, [p], { now: NOW, horizonMs: 2 * 86400_000 });
		// one 50 min print per morning window: Tue 07:00 and Wed 07:00 are inside 48 h; Thu is not
		expect(rows(r, 'a').map((x) => x.start)).toEqual([at(8, 7), at(9, 7)]);
		expect(r.beyondHorizon).toHaveLength(3);
	});
});

describe('the whole build is planned', () => {
	it('a full kit on one printer that is attended 1 h a day plans past two weeks, quickly', () => {
		const t0 = performance.now();
		const p: PlannerPrinter = {
			id: 'a',
			name: 'A',
			busyUntil: null,
			attend: attendedIntervals(
				{ tz: 'UTC', windows: [{ days: ALL, start: '18:00', end: '19:00' }] },
				NOW,
				NOW + 368 * 86400_000
			),
			changeoverSec: 600,
			tz: 'UTC'
		};
		const us = Array.from({ length: 33 }, (_, i) => unit(`${i + 1}:1`, { a: 20 * H }));
		const r = planPrints(us, [p], OPTS);
		const ms = performance.now() - t0;
		expect(rows(r, 'a')).toHaveLength(33);
		expect(r.beyondHorizon).toEqual([]);
		expect(r.complete).toBe(true);
		// one print a day: the last starts about a month out, well past the old 14-day limit
		expect(rows(r, 'a')[32].start - NOW).toBeGreaterThan(30 * 86400_000);
		expect(r.projectedFinish).toBe(rows(r, 'a')[32].end);
		expect(ms).toBeLessThan(100);
	});

	it('the safety cap still stops a plan that never gets attended time', () => {
		const p = {
			...printer('a'),
			attend: [[NOW + 400 * 86400_000, NOW + 401 * 86400_000]] as [number, number][]
		};
		const r = planPrints([unit('1:1', { a: H })], [p], OPTS);
		expect(rows(r, 'a')).toHaveLength(0);
		expect(r.beyondHorizon).toHaveLength(1);
		expect(r.beyondHorizon[0].reason).toContain('Too far out');
		expect(r.complete).toBe(false);
	});
});
