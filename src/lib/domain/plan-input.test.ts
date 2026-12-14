import { describe, expect, it } from 'vitest';
import { makeView } from './fixtures.ts';
import { planInputs, plateFitsBed, type PlanInputPrinter } from './plan-input.ts';
import { planPrints } from './planner.ts';
import type { BuildView, PartDef, Plate, PartState } from './types.ts';

const NOW = Date.UTC(2026, 11, 7, 18, 0);
const H = 3600;
const iso = (ms: number) => new Date(ms).toISOString();

function part(slug: string, role: string, extra: Partial<PartDef> = {}): PartDef {
	const base = makeView().parts[0];
	return { ...base, slug, name: slug, role, components: [], ...extra };
}
function plate(number: number, parts: string[], extra: Partial<Plate> = {}): Plate {
	return {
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
		source: 'arranged',
		...extra
	};
}

/** A small build: `plates` over `parts`, a 256 x 256 build printer, filaments primary (PETG) and tire (TPU). */
function build(parts: PartDef[], plates: Plate[], patch: Partial<BuildView> = {}): BuildView {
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
			updatedAt: iso(NOW)
		};
	return {
		...v,
		filaments: [
			{ ...v.filaments[0], key: 'primary', material: 'PETG', tpu: false },
			{ ...v.filaments[0], key: 'accent', material: 'PETG', tpu: false },
			{ ...v.filaments[0], key: 'tire', material: 'TPU 95A', tpu: true }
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
			name: 'Test',
			bedX: 256,
			bedY: 256,
			bedZ: 256,
			mmSlots: 1,
			nozzle: 0.4,
			margin: 5,
			spacing: 8
		},
		liveJobPlates: [],
		...patch
	};
}

const bed = (n: number) => ({ bedX: n, bedY: n });
const P1: PlanInputPrinter = {
	id: 'p1',
	name: 'P1S',
	catalogId: 'p1s',
	bed: bed(256),
	slots: 1,
	tpu: false
};
const CTR: PlanInputPrinter = {
	id: 'ctr',
	name: 'Centauri',
	catalogId: 'cc',
	bed: bed(256),
	slots: 1,
	tpu: true
};
const OPTS = { now: NOW };
const keys = (v: BuildView, ps: PlanInputPrinter[] = [P1], o = {}) =>
	planInputs(v, ps, { ...OPTS, ...o }).units.map((u) => u.key);

describe('plateFitsBed', () => {
	it('allows the same or a bigger bed, within half a millimetre', () => {
		expect(plateFitsBed(bed(256), bed(256))).toBe(true);
		expect(plateFitsBed(bed(180), bed(256))).toBe(true);
		expect(plateFitsBed({ bedX: 256.4, bedY: 256 }, bed(256))).toBe(true);
		expect(plateFitsBed({ bedX: 350, bedY: 320 }, bed(256))).toBe(false);
	});
});

describe('runs left', () => {
	it('one unit per run left, numbered after the runs already won', () => {
		const parts = [part('a', 'primary')];
		const v = build(parts, [plate(1, ['a'], { runs: 4 })]);
		expect(keys(v)).toEqual(['1:1', '1:2', '1:3', '1:4']);
		v.runs = [
			{
				id: 'r1',
				plateNumber: 1,
				partSlug: null,
				partSlugs: null,
				date: '2026-12-01',
				result: 'Success',
				grams: null,
				hours: null,
				printer: null,
				userId: null,
				userName: null,
				note: ''
			},
			{
				id: 'r2',
				plateNumber: 1,
				partSlug: null,
				partSlugs: null,
				date: '2026-12-02',
				result: 'Failed',
				grams: null,
				hours: null,
				printer: null,
				userId: null,
				userName: null,
				note: ''
			}
		];
		expect(keys(v)).toEqual(['1:2', '1:3', '1:4']);
	});

	it('a printed plate contributes nothing', () => {
		const v = build([part('a', 'primary')], [plate(1, ['a'])]);
		v.state.a.status = 'Printed';
		expect(keys(v)).toEqual([]);
	});

	it('a perPartRuns plate is one unit per part-run left', () => {
		const parts = [part('rim-a', 'primary'), part('rim-b', 'accent')];
		const v = build(parts, [plate(2, ['rim-a', 'rim-b'], { runs: 2, perPartRuns: true })]);
		v.runs = [
			{
				id: 'r1',
				plateNumber: 2,
				partSlug: 'rim-a',
				partSlugs: null,
				date: '2026-12-01',
				result: 'Success',
				grams: null,
				hours: null,
				printer: null,
				userId: null,
				userName: null,
				note: ''
			}
		];
		expect(keys(v)).toEqual(['2:rim-a:2', '2:rim-b:1', '2:rim-b:2']);
	});

	it('a copies-only plate with some pieces printed scales its time by the pieces left', () => {
		const comps = Array.from({ length: 8 }, (_, i) => ({ name: `Copy ${i + 1}`, settings: '' }));
		const tire = part('tire', 'tire', { components: comps, copies: 8 });
		const v = build([tire], [plate(5, ['tire'], { estSeconds: 4 * H })]);
		v.state.tire.comps = { '0': true, '1': true, '2': true, '3': true };
		const out = planInputs(v, [CTR], OPTS);
		expect(out.units).toHaveLength(1);
		expect(out.units[0].secondsOn.ctr.seconds).toBe(2 * H);
		expect(out.units[0].secondsOn.ctr.approx).toBe(true);
		expect(out.units[0].mutex).toEqual(['plate:5', 'copies:tire']);
	});
});

describe('busy plates', () => {
	it('a plate with a Printing part is no unit; a live job sets the printer busyUntil', () => {
		const parts = [part('a', 'primary'), part('b', 'primary')];
		const v = build(parts, [plate(1, ['a']), plate(2, ['b'])]);
		v.state.a.status = 'Printing';
		v.state.a.startedAt = iso(NOW - 3600_000);
		v.state.a.runEstSeconds = 3 * H;
		const out = planInputs(v, [P1, CTR], {
			...OPTS,
			jobs: [{ printerId: 'ctr', plate: 1, remainingSec: 2 * H }]
		});
		expect(out.units.map((u) => u.key)).toEqual(['2:1']);
		expect(out.printers.find((p) => p.id === 'ctr')!.busyUntil).toBe(NOW + 2 * H * 1000);
		expect(out.printers.find((p) => p.id === 'p1')!.busyUntil).toBeNull();
		expect(out.printingSomewhere).toEqual([]);
	});

	it('a manual start (no job) is "printing somewhere": no lane is busy', () => {
		const v = build([part('a', 'primary')], [plate(1, ['a'])]);
		v.state.a.status = 'Printing';
		v.state.a.startedAt = iso(NOW - 3600_000);
		v.state.a.runEstSeconds = 3 * H;
		const out = planInputs(v, [P1], OPTS);
		expect(out.units).toEqual([]);
		expect(out.printers[0].busyUntil).toBeNull();
		expect(out.printingSomewhere).toEqual([{ plate: 1, until: NOW + 2 * H * 1000 }]);
	});

	it('a multi-run plate on a printer keeps its later runs, held until the current one ends', () => {
		const v = build([part('a', 'primary')], [plate(1, ['a'], { runs: 3 })]);
		v.state.a.status = 'Printing';
		v.state.a.startedAt = iso(NOW - 600_000);
		v.state.a.runEstSeconds = 2 * H;
		const out = planInputs(v, [P1], {
			...OPTS,
			jobs: [{ printerId: 'p1', plate: 1, remainingSec: 3600 }]
		});
		expect(out.units.map((u) => u.key)).toEqual(['1:2', '1:3']);
		expect(out.units.every((u) => u.notBefore === NOW + 3600_000)).toBe(true);
		const plan = planPrints(out.units, out.printers, OPTS);
		expect(plan.lanes[0].rows[0].start).toBeGreaterThanOrEqual(NOW + 3600_000);
	});

	it('between runs of a multi-run plate (Printing, not on a printer) is not busy', () => {
		const v = build([part('a', 'primary')], [plate(1, ['a'], { runs: 2 })]);
		v.state.a.status = 'Printing';
		v.runs = [
			{
				id: 'r1',
				plateNumber: 1,
				partSlug: null,
				partSlugs: null,
				date: '2026-12-01',
				result: 'Success',
				grams: null,
				hours: null,
				printer: null,
				userId: null,
				userName: null,
				note: ''
			}
		];
		expect(keys(v)).toEqual(['1:2']);
	});

	it('printer busyUntil from another build counts', () => {
		const v = build([part('a', 'primary')], [plate(1, ['a'])]);
		const out = planInputs(v, [{ ...P1, busyUntil: NOW + 5 * H * 1000 }], OPTS);
		expect(out.printers[0].busyUntil).toBe(NOW + 5 * H * 1000);
	});
});

describe('a plate with only some pieces on the printer', () => {
	const tires = (extra: Partial<PartState> = {}, plates?: Plate[]) => {
		const comps = Array.from({ length: 8 }, (_, i) => ({ name: `Copy ${i + 1}`, settings: '' }));
		const tire = part('tire', 'tire', { components: comps, copies: 8 });
		const v = build([tire], plates ?? [plate(5, ['tire'], { estSeconds: 4 * H })]);
		v.state.tire = { ...v.state.tire, ...extra };
		return v;
	};
	const printing = (comps: Record<string, boolean>, on: number[]): Partial<PartState> => ({
		status: 'Printing',
		startedAt: iso(NOW - 3600_000),
		runEstSeconds: 4 * H,
		comps,
		printingComps: on
	});

	it('2 of 8 tires printing: the other 6 are one more run after it', () => {
		const v = tires(printing({}, [0, 1]));
		const out = planInputs(v, [CTR], {
			...OPTS,
			jobs: [{ printerId: 'ctr', plate: 5, remainingSec: 3 * H }]
		});
		expect(out.units).toHaveLength(1);
		const u = out.units[0];
		expect(u.key).toBe('5:1');
		expect(u.secondsOn.ctr.seconds).toBe(3 * H); // 6/8 of 4 h
		expect(u.secondsOn.ctr.approx).toBe(true);
		expect(u.notBefore).toBe(NOW + 3 * H * 1000);
		expect(u.mutex).toContain('plate:5');
		expect(out.printers[0].busyUntil).toBe(NOW + 3 * H * 1000);
		const plan = planPrints(out.units, out.printers, OPTS);
		expect(plan.lanes[0].rows[0].start).toBeGreaterThanOrEqual(NOW + 3 * H * 1000);
	});

	it('the same with a manual start: printing somewhere, the rest still planned', () => {
		const out = planInputs(tires(printing({}, [0, 1])), [CTR], OPTS);
		expect(out.printingSomewhere).toEqual([{ plate: 5, until: NOW + 3 * H * 1000 }]);
		expect(out.units.map((u) => u.secondsOn.ctr.seconds)).toEqual([3 * H]);
		expect(out.units[0].notBefore).toBe(NOW + 3 * H * 1000);
	});

	it('2 printed and 2 printing: 4 of 8 left', () => {
		const out = planInputs(tires(printing({ '4': true, '5': true }, [0, 1])), [CTR], OPTS);
		expect(out.units.map((u) => u.secondsOn.ctr.seconds)).toEqual([2 * H]);
	});

	it('2 printed, none printing: 6 of 8 left (already worked)', () => {
		const out = planInputs(tires({ comps: { '0': true, '1': true } }), [CTR], OPTS);
		expect(out.units.map((u) => u.secondsOn.ctr.seconds)).toEqual([3 * H]);
	});

	it('all pieces printed, or ticked plus printing: nothing more to plan', () => {
		const all = Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7].map((i) => [String(i), true]));
		expect(planInputs(tires({ status: 'Printed', comps: all }), [CTR], OPTS).units).toEqual([]);
		const rest = Object.fromEntries([2, 3, 4, 5, 6, 7].map((i) => [String(i), true]));
		const out = planInputs(tires(printing(rest, [0, 1])), [CTR], OPTS);
		expect(out.units).toEqual([]);
		expect(out.printingSomewhere).toHaveLength(1);
	});

	it('the whole part printing (no piece list) keeps the plate busy whole', () => {
		const v = tires({ status: 'Printing', startedAt: iso(NOW - 3600_000), runEstSeconds: 4 * H });
		expect(planInputs(v, [CTR], OPTS).units).toEqual([]);
	});

	it('a plate of several parts with one part printing stays busy whole', () => {
		const v = build([part('a', 'primary'), part('b', 'primary')], [plate(1, ['a', 'b'])]);
		v.state.a.status = 'Printing';
		v.state.a.startedAt = iso(NOW - 3600_000);
		v.state.a.runEstSeconds = 2 * H;
		expect(planInputs(v, [P1], OPTS).units).toEqual([]);
	});

	it('a perPartRuns plate is unchanged: only the printing part is held', () => {
		const v = build(
			[part('a', 'primary'), part('b', 'primary')],
			[plate(1, ['a', 'b'], { perPartRuns: true })]
		);
		v.state.a.status = 'Printing';
		v.state.a.startedAt = iso(NOW - 3600_000);
		v.state.a.runEstSeconds = 2 * H;
		expect(keys(v)).toEqual(['1:b:1']);
	});
});

describe('mutex groups', () => {
	it('plate, copies and split groups', () => {
		const comps = Array.from({ length: 2 }, (_, i) => ({ name: `Piece ${i}`, settings: '' }));
		const strap = part('straps', 'primary', { components: comps });
		const tire = part('tire', 'tire', { components: comps, copies: 2 });
		const v = build(
			[strap, tire],
			[
				plate(3, ['straps'], { partPieces: { straps: [0] } }),
				plate(4, ['straps'], { partPieces: { straps: [1] } }),
				plate(5, ['tire'])
			]
		);
		const out = planInputs(v, [CTR], OPTS);
		const by = Object.fromEntries(out.units.map((u) => [u.plate, u.mutex]));
		expect(by[3]).toEqual(['plate:3', 'split:straps']);
		expect(by[4]).toEqual(['plate:4', 'split:straps']);
		expect(by[5]).toEqual(['plate:5', 'copies:tire']);
	});
});

describe('eligibility', () => {
	it('bed fit, with a reason; a per-printer figure proves the fit', () => {
		const small: PlanInputPrinter = {
			id: 's',
			name: 'Mini',
			catalogId: 'mini',
			bed: bed(180),
			slots: 1,
			tpu: false
		};
		const v = build([part('a', 'primary')], [plate(1, ['a'], { printerFigures: undefined })]);
		let u = planInputs(v, [P1, small], OPTS).units[0];
		expect(Object.keys(u.secondsOn)).toEqual(['p1']);
		expect(u.ineligible.s).toBe("bed 180 × 180 is smaller than the plate's 256 × 256");
		v.plates[0].printerFigures = {
			s: { estSeconds: 3 * H, grams: null, filamentGrams: {}, source: 'file', fileName: null }
		};
		u = planInputs(v, [P1, small], OPTS).units[0];
		expect(Object.keys(u.secondsOn).sort()).toEqual(['p1', 's']);
		expect(u.secondsOn.s).toMatchObject({ seconds: 3 * H, source: 'file', approx: false });
		expect(u.secondsOn.p1).toMatchObject({ seconds: 2 * H, approx: true });
	});

	it('an unknown bed is eligible with a caveat', () => {
		const manual: PlanInputPrinter = { id: 'm', name: 'Manual', catalogId: null };
		const u = planInputs(build([part('a', 'primary')], [plate(1, ['a'])]), [manual], OPTS).units[0];
		expect(u.secondsOn.m.seconds).toBe(2 * H);
		expect(u.caveats?.m).toBe('bed size unknown, check it fits');
	});

	it('TPU needs a printer that prints it; slots must cover the roles', () => {
		const v = build(
			[part('tire', 'tire'), part('body', 'primary'), part('trim', 'accent')],
			[plate(1, ['tire']), plate(2, ['body', 'trim'])]
		);
		const out = planInputs(v, [P1, CTR], OPTS).units;
		expect(out[0].ineligible.p1).toBe('does not print TPU');
		expect(Object.keys(out[0].secondsOn)).toEqual(['ctr']);
		expect(out[1].ineligible.p1).toBe('needs 2 filaments, has 1 slot');
		expect(Object.keys(out[1].secondsOn)).toEqual([]);
		const four = planInputs(v, [{ ...P1, slots: 4 }], OPTS).units;
		expect(Object.keys(four[1].secondsOn)).toEqual(['p1']);
	});

	it('the schedule overrides the catalog for slots and TPU; unknown TPU is a caveat', () => {
		const v = build([part('tire', 'tire')], [plate(1, ['tire'])]);
		const sched = { tz: 'UTC', windows: [], tpu: true };
		expect(
			Object.keys(planInputs(v, [{ ...P1, schedule: sched }], OPTS).units[0].secondsOn)
		).toEqual(['p1']);
		const unknown = planInputs(v, [{ ...P1, tpu: null }], OPTS).units[0];
		expect(unknown.secondsOn.p1).toBeDefined();
		expect(unknown.caveats?.p1).toContain('TPU not confirmed');
	});

	it('a schedule without tpu is "not set": the catalog default applies, else unknown (caveat, still placed)', () => {
		const v = build([part('tire', 'tire')], [plate(1, ['tire'])]);
		const sched = { tz: 'UTC', windows: [] }; // tpu absent
		const unknown = planInputs(v, [{ ...P1, tpu: null, schedule: sched }], OPTS).units[0];
		expect(unknown.secondsOn.p1).toBeDefined();
		expect(unknown.ineligible.p1).toBeUndefined();
		expect(unknown.caveats?.p1).toContain('TPU not confirmed');
		const catalogYes = planInputs(v, [{ ...P1, tpu: true, schedule: sched }], OPTS).units[0];
		expect(catalogYes.secondsOn.p1).toBeDefined();
		expect(catalogYes.caveats?.p1).toBeUndefined();
		const catalogNo = planInputs(v, [{ ...P1, tpu: false, schedule: sched }], OPTS).units[0];
		expect(catalogNo.ineligibleKind?.p1).toBe('no-tpu');
		// an explicit schedule value beats the catalog both ways
		const yes = planInputs(v, [{ ...P1, tpu: false, schedule: { ...sched, tpu: true } }], OPTS);
		expect(yes.units[0].secondsOn.p1).toBeDefined();
		const no = planInputs(v, [{ ...P1, tpu: true, schedule: { ...sched, tpu: false } }], OPTS);
		expect(no.units[0].ineligibleKind?.p1).toBe('no-tpu');
	});

	it('no time estimate: ineligible with a reason', () => {
		const v = build([part('a', 'primary')], [plate(1, ['a'], { estSeconds: null })]);
		const u = planInputs(v, [P1], OPTS).units[0];
		expect(u.ineligible.p1).toBe('no time estimate for this plate yet');
		const plan = planPrints([u], planInputs(v, [P1], OPTS).printers, OPTS);
		expect(plan.unplaced[0].reason).toContain('no time estimate');
	});

	it('uses the printer speed factor for plates without its own figure', () => {
		const v = build([part('a', 'primary')], [plate(1, ['a'])]);
		const u = planInputs(v, [{ ...P1, speedFactor: 0.5 }], OPTS).units[0];
		expect(u.secondsOn.p1).toMatchObject({ seconds: H, source: 'scaled', approx: true });
	});
});

describe('pins and printers', () => {
	it('plannedPinned plates carry their printer; an unpinned plan is only a label', () => {
		const v = build(
			[part('a', 'primary'), part('b', 'primary')],
			[
				plate(1, ['a'], { plannedPrinterId: 'ctr', plannedPinned: true }),
				plate(2, ['b'], { plannedPrinterId: 'ctr', plannedPinned: false })
			]
		);
		const us = planInputs(v, [P1, CTR], OPTS).units;
		expect(us[0].pinned).toBe('ctr');
		expect(us[1].pinned).toBeUndefined();
	});

	it('printers get attended intervals from their schedule, changeover and zone', () => {
		const v = build([part('a', 'primary')], [plate(1, ['a'])]);
		const sched = {
			tz: 'America/Chicago',
			windows: [{ days: [0, 1, 2, 3, 4, 5, 6], start: '07:00', end: '08:00' }],
			changeoverMin: 5
		};
		const out = planInputs(v, [{ ...P1, schedule: sched }, CTR], OPTS);
		const [a, b] = out.printers;
		expect(a.attend[0]).toEqual([Date.UTC(2026, 11, 8, 13, 0), Date.UTC(2026, 11, 8, 14, 0)]);
		expect(a.changeoverSec).toBe(300);
		expect(a.tz).toBe('America/Chicago');
		expect(b.attend).toEqual([]);
		expect(b.changeoverSec).toBe(600);
	});

	it('date overrides: away days leave gaps, all-away is unreachable not "always"', () => {
		const v = build([part('a', 'primary')], [plate(1, ['a'])]);
		const chi = 'America/Chicago';
		const only = {
			tz: chi,
			windows: [],
			overrides: [{ date: '2026-12-07', windows: [] as { start: string; end: string }[] }]
		};
		const [a] = planInputs(v, [{ ...P1, schedule: only }], OPTS).printers;
		// no weekly windows: attended every day but the 7th (NOW is that day), so it starts on the 8th
		expect(a.attend[0][0]).toBe(Date.UTC(2026, 11, 8, 6, 0));
		const days = Array.from({ length: 40 }, (_, i) => ({
			date: new Date(Date.UTC(2026, 11, 7 + i)).toISOString().slice(0, 10),
			windows: []
		}));
		const [b] = planInputs(v, [{ ...P1, schedule: { tz: chi, windows: [], overrides: days } }], {
			...OPTS,
			horizonMs: 30 * 86400_000
		}).printers;
		expect(b.attend).toEqual([[Infinity, Infinity]]);
	});

	it('end to end: two printers share the plates', () => {
		const parts = [part('a', 'primary'), part('b', 'primary'), part('c', 'primary')];
		const v = build(parts, [plate(1, ['a']), plate(2, ['b']), plate(3, ['c'])]);
		const out = planInputs(v, [P1, CTR], OPTS);
		const plan = planPrints(out.units, out.printers, OPTS);
		expect(plan.complete).toBe(true);
		expect(plan.lanes.every((l) => l.rows.length >= 1)).toBe(true);
		expect(planPrints(out.units, out.printers, OPTS)).toEqual(plan);
	});
});
