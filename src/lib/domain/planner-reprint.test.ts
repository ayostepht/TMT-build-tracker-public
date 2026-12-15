/** Reprint priority: a plate waiting for a reprint after a failed print is planned before plates not yet started. */
import { describe, expect, it } from 'vitest';
import { makeView } from './fixtures.ts';
import { planInputs, type PlanInputPrinter } from './plan-input.ts';
import {
	planPrints,
	plannedRanks,
	type PlanResult,
	type PlanUnit,
	type PlannerPrinter
} from './planner.ts';
import type { BuildView, PartDef, PartState, Plate, PrintRun } from './types.ts';

const H = 3600;
const NOW = Date.UTC(2026, 11, 7, 18, 0);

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
	changeoverSec: 600,
	tz: 'UTC',
	...extra
});
const lane = (r: PlanResult, id: string) =>
	r.lanes.find((l) => l.printerId === id)!.rows.map((x) => x.unitKey);
const OPTS = { now: NOW };

describe('planPrints: reprint priority', () => {
	it('plans a reprint before plates not started, even a long one that sorts first', () => {
		const r = planPrints(
			[
				unit('1:1', { a: 46 * H }),
				unit('2:1', { a: 3 * H }),
				unit('11:1', { a: 1 * H }, { reprintAt: NOW - 5 * H })
			],
			[printer('a')],
			OPTS
		);
		expect(lane(r, 'a')[0]).toBe('11:1');
		expect(lane(r, 'a')).toHaveLength(3);
	});

	it('without a reprint the order is unchanged (longest first)', () => {
		const r = planPrints(
			[unit('1:1', { a: 46 * H }), unit('2:1', { a: 3 * H }), unit('11:1', { a: 1 * H })],
			[printer('a')],
			OPTS
		);
		expect(lane(r, 'a')).toEqual(['1:1', '2:1', '11:1']);
	});

	it('orders several reprints oldest failure first; an unknown failure time goes last of them', () => {
		const r = planPrints(
			[
				unit('1:1', { a: 9 * H }),
				unit('5:1', { a: 1 * H }, { reprintAt: NOW - 1 * H }),
				unit('6:1', { a: 2 * H }, { reprintAt: NOW - 30 * H }),
				unit('7:1', { a: 2 * H }, { reprintAt: Number.MAX_SAFE_INTEGER })
			],
			[printer('a')],
			OPTS
		);
		expect(lane(r, 'a')).toEqual(['6:1', '5:1', '7:1', '1:1']);
	});

	it('keeps a hand-moved (manual pin) plate in its place; the reprint goes first among the rest', () => {
		const r = planPrints(
			[
				unit('1:1', { a: 3 * H }, { pinned: 'a', pinPos: 0 }),
				unit('2:1', { a: 9 * H }),
				unit('3:1', { a: 1 * H }, { reprintAt: NOW - H })
			],
			[printer('a')],
			OPTS
		);
		expect(lane(r, 'a')).toEqual(['1:1', '3:1', '2:1']);
	});

	it('a reprint does not jump a "print after" anchor chain', () => {
		const r = planPrints(
			[
				unit('2:1', { a: 5 * H }),
				unit(
					'1:1',
					{ a: 3 * H },
					{ pinned: 'a', pinPos: 0, pinAfter: { buildId: '', unitKey: '2:1' } }
				),
				unit('3:1', { a: 1 * H }, { reprintAt: NOW - H })
			],
			[printer('a')],
			{ ...OPTS, selfBuildId: '' }
		);
		// 1:1 is held back until 2:1 is placed; the automatic reprint still goes before 2:1
		expect(lane(r, 'a')).toEqual(['3:1', '2:1', '1:1']);
	});

	it('a pinned reprint stays on its printer', () => {
		const r = planPrints(
			[
				unit('1:1', { a: 2 * H, b: 2 * H }),
				unit('3:1', { a: 1 * H, b: 1 * H }, { reprintAt: NOW - H, pinned: 'b' })
			],
			[printer('a'), printer('b')],
			OPTS
		);
		expect(lane(r, 'b')).toEqual(['3:1']);
		expect(lane(r, 'a')).toEqual(['1:1']);
	});

	it('never puts a reprint on a printer that cannot print it', () => {
		const r = planPrints(
			[
				unit('1:1', { a: 2 * H, b: 2 * H }),
				unit('3:1', { b: 1 * H }, { reprintAt: NOW - H, ineligible: { a: 'does not print TPU' } })
			],
			[printer('a'), printer('b')],
			OPTS
		);
		expect(lane(r, 'a')).not.toContain('3:1');
		expect(lane(r, 'b')[0]).toBe('3:1');
	});

	it('a reprint nobody can print is unplaced as before, and does not block the rest', () => {
		const r = planPrints(
			[
				unit('1:1', { a: 2 * H }),
				unit('3:1', {}, { reprintAt: NOW - H, ineligible: { a: 'does not print TPU' } })
			],
			[printer('a')],
			OPTS
		);
		expect(lane(r, 'a')).toEqual(['1:1']);
		expect(r.unplaced.map((m) => m.unitKey)).toEqual(['3:1']);
	});

	it('a reprint that waits for filament waits as before', () => {
		const fil = { key: 'k', role: 'primary', name: 'Black', grams: 500 };
		const r = planPrints(
			[
				unit('1:1', { a: 2 * H }),
				unit('3:1', { a: 1 * H }, { reprintAt: NOW - H, filaments: [fil] })
			],
			[printer('a')],
			{ ...OPTS, stock: { k: 100 } }
		);
		expect(lane(r, 'a')).toEqual(['1:1']);
		expect(r.waiting.map((w) => w.unitKey)).toEqual(['3:1']);
	});

	const order = (r: PlanResult) => r.lanes[0].rows.map((x) => `${x.buildId}${x.unitKey}`);

	it("a lower-priority build's reprint goes before a higher-priority build's unstarted plates", () => {
		const r = planPrints(
			[
				unit('1:1', { a: 4 * H }, { buildId: 'A', priority: 0 }),
				unit('2:1', { a: 3 * H }, { buildId: 'A', priority: 0 }),
				unit('1:1', { a: 2 * H }, { buildId: 'B', priority: 1, reprintAt: NOW - H })
			],
			[printer('a')],
			OPTS
		);
		expect(order(r)).toEqual(['B1:1', 'A1:1', 'A2:1']);
	});

	it('reprints of several builds go oldest failure first, then by build priority', () => {
		const r = planPrints(
			[
				unit('1:1', { a: 4 * H }, { buildId: 'A', priority: 0 }),
				unit('2:1', { a: 1 * H }, { buildId: 'A', priority: 0, reprintAt: NOW - H }),
				unit('1:1', { a: 2 * H }, { buildId: 'B', priority: 1, reprintAt: NOW - 40 * H }),
				unit('3:1', { a: 2 * H }, { buildId: 'C', priority: 2, reprintAt: NOW - H })
			],
			[printer('a')],
			OPTS
		);
		expect(order(r)).toEqual(['B1:1', 'A2:1', 'C3:1', 'A1:1']);
	});

	it("a hand-moved plate of a higher-priority build still wins over another build's reprint", () => {
		const r = planPrints(
			[
				unit('1:1', { a: 3 * H }, { buildId: 'A', priority: 0, pinned: 'a', pinPos: 0 }),
				unit('2:1', { a: 9 * H }, { buildId: 'A', priority: 0 }),
				unit('1:1', { a: 1 * H }, { buildId: 'B', priority: 1, reprintAt: NOW - H })
			],
			[printer('a')],
			OPTS
		);
		expect(order(r)).toEqual(['A1:1', 'B1:1', 'A2:1']);
	});

	it('a reprint of another build does not jump a "print after" anchor chain', () => {
		const r = planPrints(
			[
				unit('2:1', { a: 5 * H }, { buildId: 'A', priority: 0 }),
				unit(
					'1:1',
					{ a: 3 * H },
					{
						buildId: 'A',
						priority: 0,
						pinned: 'a',
						pinPos: 0,
						pinAfter: { buildId: 'A', unitKey: '2:1' }
					}
				),
				unit('3:1', { a: 1 * H }, { buildId: 'B', priority: 1, reprintAt: NOW - H })
			],
			[printer('a')],
			{ ...OPTS, selfBuildId: 'A' }
		);
		expect(order(r)).toEqual(['B3:1', 'A2:1', 'A1:1']);
	});

	it("a lower-priority build's reprint never goes to a printer that cannot print it", () => {
		const r = planPrints(
			[
				unit('1:1', { a: 2 * H, b: 2 * H }, { buildId: 'A', priority: 0 }),
				unit(
					'1:1',
					{ b: 1 * H },
					{ buildId: 'B', priority: 1, reprintAt: NOW - H, ineligible: { a: 'does not print TPU' } }
				)
			],
			[printer('a'), printer('b')],
			OPTS
		);
		expect(r.lanes.find((l) => l.printerId === 'a')!.rows.map((x) => x.buildId)).toEqual(['A']);
		expect(r.lanes.find((l) => l.printerId === 'b')!.rows.map((x) => x.buildId)).toEqual(['B']);
	});
});

describe('plannedRanks', () => {
	it('gives each plate its earliest row position on its printer', () => {
		const r = planPrints(
			[unit('1:1', { a: 2 * H }), unit('2:1', { a: 1 * H }, { reprintAt: NOW - H })],
			[printer('a')],
			OPTS
		);
		expect(plannedRanks(r)).toEqual([
			{ buildId: '', plate: 2, printerId: 'a', rank: 0 },
			{ buildId: '', plate: 1, printerId: 'a', rank: 1 }
		]);
	});
});

describe('planInputs: flags a reprint', () => {
	const part = (slug: string): PartDef => ({
		...makeView().parts[0],
		slug,
		name: slug,
		role: 'primary',
		components: []
	});
	const plate = (number: number, parts: string[]): Plate => ({
		number,
		name: `Plate ${number}`,
		estSeconds: 2 * H,
		runs: 1,
		runNote: null,
		perPartRuns: false,
		parts,
		slicerGrams: null,
		slicerByPart: {},
		thumbnailPath: null,
		filamentGrams: {},
		source: 'arranged'
	});
	const run = (slug: string, createdAt: number | null, date: string): PrintRun => ({
		id: `r${slug}`,
		plateNumber: null,
		partSlug: slug,
		partSlugs: null,
		date,
		result: 'Failed',
		grams: null,
		hours: null,
		printer: null,
		userId: null,
		userName: null,
		note: '',
		createdAt
	});
	const P: PlanInputPrinter = {
		id: 'p1',
		name: 'P1S',
		catalogId: 'p1s',
		bed: { bedX: 256, bedY: 256 },
		slots: 1,
		tpu: true
	};
	function build(): BuildView {
		const parts = [part('a'), part('b')];
		const v = makeView();
		const state: Record<string, PartState> = {};
		for (const p of parts)
			state[p.slug] = {
				slug: p.slug,
				status: 'To print',
				startedAt: null,
				printedOn: null,
				runEstSeconds: null,
				comps: {},
				assigneeUserId: null,
				updatedAt: new Date(NOW).toISOString()
			};
		return {
			...v,
			filaments: [{ ...v.filaments[0], key: 'primary', material: 'PETG', tpu: false }],
			parts,
			allParts: parts,
			state,
			plates: [plate(1, ['a']), plate(2, ['b'])],
			runs: [],
			variantGroups: [],
			variantChoices: {},
			printer: {
				catalogId: 'x',
				name: 'T',
				bedX: 256,
				bedY: 256,
				bedZ: 256,
				mmSlots: 1,
				nozzle: 0.4,
				margin: 5,
				spacing: 8
			},
			liveJobPlates: []
		};
	}
	it('marks only the plate with a Reprint part, with the time of its latest failed run', () => {
		const v = build();
		v.state.b.status = 'Reprint';
		v.runs = [run('b', NOW - 7 * H, '2026-12-07')];
		const u = planInputs(v, [P], { now: NOW }).units;
		expect(u.find((x) => x.plate === 1)!.reprintAt).toBeUndefined();
		expect(u.find((x) => x.plate === 2)!.reprintAt).toBe(NOW - 7 * H);
	});
	it('falls back to the run date, then to "unknown" (sorted after dated failures)', () => {
		const v = build();
		v.state.a.status = 'Reprint';
		v.state.b.status = 'Reprint';
		v.runs = [run('a', null, '2026-12-05')];
		const u = planInputs(v, [P], { now: NOW }).units;
		expect(u.find((x) => x.plate === 1)!.reprintAt).toBe(Date.parse('2026-12-05T00:00:00Z'));
		expect(u.find((x) => x.plate === 2)!.reprintAt).toBe(Number.MAX_SAFE_INTEGER);
	});
	it('plans the reprint plate first through planPrints', () => {
		const v = build();
		v.state.b.status = 'Reprint';
		v.runs = [run('b', NOW - H, '2026-12-07')];
		const inp = planInputs(v, [P], { now: NOW });
		const r = planPrints(inp.units, inp.printers, { now: NOW });
		expect(r.lanes[0].rows[0].plate).toBe(2);
	});
});
