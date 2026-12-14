import { describe, expect, it } from 'vitest';
import { makeView } from './fixtures.ts';
import {
	backOnMs,
	combineStock,
	planInputs,
	stockEntries,
	stockKeyOf,
	type PlanInputPrinter,
	type StockEntry
} from './plan-input.ts';
import { planPrints, type PlanUnit, type PlannerPrinter, type UnitFilament } from './planner.ts';
import type { BuildView, PartDef, PartState, Plate } from './types.ts';

// Print planner, filament: running totals, unknown stock, "not on hand" with and without a date, and
// two entries sharing one stock key (combineStock is key-agnostic; the hosted edition only has per-build keys).

const H = 3600;
const NOW = Date.UTC(2026, 11, 7, 18, 0); // Mon 2026-12-07 18:00 UTC
const OPTS = { now: NOW };

const fil = (key: string, grams: number, name = 'Galaxy Black'): UnitFilament => ({
	key,
	role: 'primary',
	name,
	grams
});
function unit(key: string, filaments: UnitFilament[], extra: Partial<PlanUnit> = {}): PlanUnit {
	const plate = Number(key.split(':')[0]);
	return {
		key,
		plate,
		label: `Plate ${plate}`,
		secondsOn: { a: { seconds: 2 * H, source: 'file', approx: false } },
		ineligible: {},
		mutex: [`plate:${plate}`],
		order: plate * 10000 + Number(key.split(':').pop()),
		filaments,
		...extra
	};
}
const printer = (id = 'a'): PlannerPrinter => ({
	id,
	name: id.toUpperCase(),
	busyUntil: null,
	attend: [],
	changeoverSec: 600,
	tz: 'UTC'
});
const placed = (r: ReturnType<typeof planPrints>) =>
	r.lanes.flatMap((l) => l.rows).map((x) => x.unitKey);

describe('stock depletion', () => {
	it('keeps a running total and moves the plate that would run the filament out to waiting', () => {
		const units = [
			unit('1:1', [fil('k', 200)]),
			unit('2:1', [fil('k', 200)]),
			unit('3:1', [fil('k', 340)])
		];
		const r = planPrints(units, [printer()], { ...OPTS, stock: { k: 520 } });
		expect(placed(r)).toEqual(['1:1', '2:1']);
		expect(r.waiting).toEqual([
			expect.objectContaining({
				unitKey: '3:1',
				kind: 'stock',
				role: 'primary',
				reason: 'Galaxy Black: 120 g left, this plate needs 340 g'
			})
		]);
		expect(r.unplaced).toEqual([]);
		expect(r.beyondHorizon).toEqual([]);
	});

	it('tells a block which filament, how much it needs and what is left, and the other short filament', () => {
		const accent = { ...fil('j', 900, 'Accent PETG'), role: 'accent' };
		const r = planPrints([unit('3:1', [fil('k', 900), accent])], [printer()], {
			...OPTS,
			stock: { k: 500, j: 600 }
		});
		expect(r.waiting).toEqual([
			expect.objectContaining({ key: 'k', needG: 900, leftG: 500, also: ['Accent PETG'] })
		]);
	});

	it('a smaller plate later still uses what is left', () => {
		const units = [
			unit('1:1', [fil('k', 300)]),
			unit('2:1', [fil('k', 300)]),
			unit('3:1', [fil('k', 80)])
		];
		const r = planPrints(units, [printer()], { ...OPTS, stock: { k: 400 } });
		expect(placed(r)).toEqual(['1:1', '3:1']);
		expect(r.waiting.map((w) => w.unitKey)).toEqual(['2:1']);
	});

	it('uses the printer-specific grams when a figure exists for the printer', () => {
		const units = [
			unit('1:1', [{ ...fil('k', 500), gramsOn: { a: 90 } }], {
				secondsOn: {
					a: { seconds: 2 * H, source: 'file', approx: false }
				}
			})
		];
		const r = planPrints(units, [printer('a')], { ...OPTS, stock: { k: 100 } });
		expect(placed(r)).toEqual(['1:1']);
		expect(r.waiting).toEqual([]);
	});

	it('unknown stock never blocks', () => {
		const units = [unit('1:1', [fil('k', 9999)]), unit('2:1', [fil('other', 50)])];
		const stocks: (Record<string, number | null> | undefined)[] = [
			undefined,
			{},
			{ k: null },
			{ other: 10 }
		];
		for (const stock of stocks) {
			const r = planPrints(units, [printer()], { ...OPTS, stock });
			if (stock && 'other' in stock) {
				expect(placed(r)).toEqual(['1:1']);
				expect(r.waiting.map((w) => w.unitKey)).toEqual(['2:1']);
			} else {
				expect(placed(r)).toEqual(['1:1', '2:1']);
				expect(r.waiting).toEqual([]);
			}
		}
	});

	it('a unit with unknown grams is planned', () => {
		const r = planPrints([unit('1:1', [fil('k', 0)])], [printer()], { ...OPTS, stock: { k: 0 } });
		expect(placed(r)).toEqual(['1:1']);
	});
});

describe('not on hand', () => {
	it('with no date the plate waits for filament, whatever the stock', () => {
		const units = [unit('1:1', [fil('k', 10)]), unit('2:1', [fil('x', 10, 'Other')])];
		const r = planPrints(units, [printer()], { ...OPTS, holds: { k: { until: null } } });
		expect(placed(r)).toEqual(['2:1']);
		expect(r.waiting).toEqual([
			expect.objectContaining({
				unitKey: '1:1',
				kind: 'not-on-hand',
				reason: 'Not on hand: Galaxy Black'
			})
		]);
	});

	it('a plate held by two filaments waits under the first, noting the other', () => {
		const u = unit('1:1', [fil('k', 1), { ...fil('j', 1, 'Accent PETG'), role: 'accent' }]);
		const r = planPrints([u], [printer()], {
			...OPTS,
			holds: { k: { until: null }, j: { until: null } }
		});
		expect(r.waiting).toEqual([expect.objectContaining({ key: 'k', also: ['Accent PETG'] })]);
	});

	it('with a date the plate is planned from that day', () => {
		const until = Date.UTC(2026, 11, 10, 0, 0);
		const r = planPrints([unit('1:1', [fil('k', 10)])], [printer()], {
			...OPTS,
			holds: { k: { until } }
		});
		expect(r.waiting).toEqual([]);
		expect(r.lanes[0].rows[0].start).toBe(until);
	});

	it('a date that has passed is no hold', () => {
		const r = planPrints([unit('1:1', [fil('k', 10)])], [printer()], {
			...OPTS,
			holds: { k: { until: NOW - H * 1000 } }
		});
		expect(r.lanes[0].rows[0].start).toBe(NOW);
	});

	it('a date beyond the safety cap is reported as starting after it', () => {
		const r = planPrints([unit('1:1', [fil('k', 10)])], [printer()], {
			...OPTS,
			holds: { k: { until: NOW + 400 * 86400_000 } }
		});
		expect(placed(r)).toEqual([]);
		expect(r.beyondHorizon).toHaveLength(1);
	});
});

describe('two entries, one stock key', () => {
	const sm = (buildId: string, extra: Partial<StockEntry> = {}): StockEntry => ({
		key: 'pool:7',
		role: 'primary',
		name: 'Galaxy Black',
		haveG: 500,
		usedG: 0,
		notOnHand: false,
		backOn: null,
		...extra,
		...(buildId ? {} : {})
	});

	it('draw from one pool: what each build has not yet deducted comes off it', () => {
		const { stock } = combineStock([sm('a', { usedG: 100 }), sm('b', { usedG: 50 })], NOW, 'UTC');
		expect(stock['pool:7']).toBe(350);
	});

	it("count each build separately when the stock is the build's own", () => {
		const { stock } = combineStock(
			[
				{ ...sm('a'), key: 'b:A:primary', haveG: 300 },
				{ ...sm('b'), key: 'b:B:primary', haveG: 300 }
			],
			NOW,
			'UTC'
		);
		expect(stock).toEqual({ 'b:A:primary': 300, 'b:B:primary': 300 });
	});

	it('a shared pool is spent by both builds, in placement order', () => {
		const { stock } = combineStock([sm('a'), sm('b')], NOW, 'UTC');
		const units = [
			unit('1:1', [{ ...fil('pool:7', 300) }], { buildId: 'A', buildName: 'A', priority: 0 }),
			unit('1:1', [{ ...fil('pool:7', 300) }], { buildId: 'B', buildName: 'B', priority: 1 })
		];
		const r = planPrints(units, [printer()], { ...OPTS, stock });
		expect(r.lanes[0].rows.map((x) => x.buildId)).toEqual(['A']);
		expect(r.waiting).toEqual([
			expect.objectContaining({
				buildId: 'B',
				reason: 'Galaxy Black: 200 g left, this plate needs 300 g'
			})
		]);
	});

	it('either build marking the shared filament not on hand holds both', () => {
		const { holds } = combineStock([sm('a'), sm('b', { notOnHand: true })], NOW, 'UTC');
		expect(holds).toEqual({ 'pool:7': { until: null } });
		const units = [
			unit('1:1', [fil('pool:7', 10)], { buildId: 'A', buildName: 'A', priority: 0 }),
			unit('1:1', [fil('pool:7', 10)], { buildId: 'B', buildName: 'B', priority: 1 })
		];
		const r = planPrints(units, [printer()], { ...OPTS, holds });
		expect(placed(r)).toEqual([]);
		expect(r.waiting.map((w) => w.buildId).sort()).toEqual(['A', 'B']);
	});

	it("a mark on one build's own filament holds only that build", () => {
		const { holds } = combineStock(
			[
				{ ...sm('a'), key: 'b:A:primary', notOnHand: true },
				{ ...sm('b'), key: 'b:B:primary' }
			],
			NOW,
			'UTC'
		);
		expect(Object.keys(holds)).toEqual(['b:A:primary']);
	});

	it('of two holds the later date wins and an open one beats any date', () => {
		const e = (backOn: string | null) => sm('x', { notOnHand: true, backOn });
		const dated = combineStock([e('2026-12-10'), e('2026-12-12')], NOW, 'UTC').holds['pool:7'];
		expect(dated.until).toBe(Date.UTC(2026, 11, 12));
		expect(combineStock([e('2026-12-10'), e(null)], NOW, 'UTC').holds['pool:7'].until).toBeNull();
	});

	it('unknown stock in any entry makes the pool unknown', () => {
		expect(
			combineStock([sm('a'), sm('b', { haveG: null })], NOW, 'UTC').stock['pool:7']
		).toBeNull();
	});
});

describe('hold dates', () => {
	it("read at local midnight in the viewer's zone", () => {
		expect(backOnMs('2026-12-12', 'UTC')).toBe(Date.UTC(2026, 11, 12));
		expect(backOnMs('2026-12-12', 'America/Chicago')).toBe(Date.UTC(2026, 11, 12, 6));
		expect(backOnMs('nope', 'UTC')).toBeNull();
	});

	it('a date already reached ends the hold', () => {
		const h = combineStock(
			[
				{
					key: 'k',
					role: 'primary',
					name: 'X',
					haveG: 1,
					usedG: 0,
					notOnHand: true,
					backOn: '2026-12-07'
				}
			],
			NOW,
			'UTC'
		).holds;
		expect(h).toEqual({});
	});
});

// ---- from a build -----------------------------------------------------------------------------------

function part(slug: string, role: string, bomGrams: number): PartDef {
	return { ...makeView().parts[0], slug, name: slug, role, components: [], bomGrams, qty: 1 };
}
function plate(n: number, parts: string[], extra: Partial<Plate> = {}): Plate {
	return {
		number: n,
		name: `Plate ${n}`,
		estSeconds: 2 * H,
		runs: 1,
		runNote: null,
		perPartRuns: false,
		parts,
		slicerGrams: null,
		slicerByPart: {},
		thumbnailPath: null,
		filamentGrams: {},
		source: 'arranged',
		...extra
	};
}
function build(
	id: string,
	parts: PartDef[],
	plates: Plate[],
	role: Partial<BuildView['filaments'][0]> = {}
): BuildView {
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
		build: { ...v.build, id },
		filaments: [
			{
				...v.filaments[0],
				key: 'primary',
				name: 'Galaxy Black',
				tpu: false,
				material: 'PETG',
				spools: 1,
				spoolAdds: [],
				...role
			}
		],
		parts,
		allParts: parts,
		state,
		plates,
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
const P1: PlanInputPrinter = {
	id: 'a',
	name: 'A',
	catalogId: 'x',
	bed: { bedX: 256, bedY: 256 },
	slots: 1,
	tpu: false
};

describe('from a build', () => {
	it("units carry the grams per filament and a private key for the build's own stock", () => {
		const v = build('B1', [part('a', 'primary', 340)], [plate(1, ['a'])]);
		const [u] = planInputs(v, [P1], OPTS).units;
		expect(u.filaments).toEqual([
			{
				key: 'b:B1:primary',
				role: 'primary',
				name: 'Galaxy Black',
				material: 'PETG',
				hex: '#034E89',
				grams: 340
			}
		]);
	});

	it("uses the plate's own grams over its parts' and a printer's figure on that printer", () => {
		const v = build(
			'B1',
			[part('a', 'primary', 340)],
			[
				plate(1, ['a'], {
					slicerGrams: 250,
					printerFigures: {
						a: {
							estSeconds: 3 * H,
							grams: 275,
							filamentGrams: { primary: 270 },
							source: 'file',
							fileName: null
						}
					}
				})
			]
		);
		const [u] = planInputs(v, [P1], OPTS).units;
		expect(u.filaments![0].grams).toBe(250);
		expect(u.filaments![0].gramsOn).toEqual({ a: 270 });
	});

	it("stock is the card's own: spools minus what is used; a build nobody counted is unknown", () => {
		const counted = build('B1', [part('a', 'primary', 100)], [plate(1, ['a'])]);
		expect(stockEntries(counted)[0]).toMatchObject({ haveG: 1000, usedG: 0, key: 'b:B1:primary' });
		const none = build('B2', [part('a', 'primary', 100)], [plate(1, ['a'])], { spools: 0 });
		expect(stockEntries(none)[0].haveG).toBeNull();
	});

	it('the key is private to the build slot (no shared pools without Spoolman)', () => {
		const v = build('B1', [part('a', 'primary', 100)], [plate(1, ['a'])]);
		expect(stockKeyOf('B1', v.filaments[0])).toBe('b:B1:primary');
	});

	it('plans end to end: the third plate waits', () => {
		const v = build(
			'B1',
			[part('a', 'primary', 400), part('b', 'primary', 400), part('c', 'primary', 400)],
			[plate(1, ['a']), plate(2, ['b']), plate(3, ['c'])]
		);
		const inp = planInputs(v, [P1], OPTS);
		const { stock, holds } = combineStock(stockEntries(v), NOW, 'UTC');
		const r = planPrints(inp.units, inp.printers, { ...OPTS, stock, holds });
		expect(placed(r)).toEqual(['1:1', '2:1']);
		expect(r.waiting[0].reason).toBe('Galaxy Black: 200 g left, this plate needs 400 g');
	});
});
