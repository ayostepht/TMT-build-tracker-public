/** planInputs: what manual pins and printer preferences put on units and printers. */
import { describe, expect, it } from 'vitest';
import { makeView } from './fixtures.ts';
import { planInputs, type PlanInputPrinter } from './plan-input.ts';
import type { PartDef, PartState, Plate } from './types.ts';

const NOW = Date.UTC(2026, 11, 7, 18, 0);
const part = (slug: string, role: string): PartDef => ({
	...makeView().parts[0],
	slug,
	name: slug,
	role,
	components: []
});
const plate = (number: number, parts: string[], extra: Partial<Plate> = {}): Plate => ({
	number,
	name: `Plate ${number}`,
	estSeconds: 7200,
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
});
function view(plates: Plate[], parts: PartDef[]) {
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
		filaments: [
			{ ...v.filaments[0], key: 'primary', material: 'PETG', tpu: false },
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
const P = (id: string, extra: Partial<PlanInputPrinter> = {}): PlanInputPrinter => ({
	id,
	name: id.toUpperCase(),
	catalogId: null,
	bed: { bedX: 256, bedY: 256 },
	slots: 1,
	tpu: true,
	...extra
});

describe('planInputs: manual pins', () => {
	const parts = [part('a', 'primary'), part('t', 'tire')];
	it('carries the pin place onto the units of a pinned plate only', () => {
		const v = view(
			[
				plate(1, ['a'], {
					plannedPrinterId: 'p1',
					plannedPinned: true,
					plannedPinPos: -2,
					plannedPinAfter: { buildId: 'b9', unitKey: '4:1' }
				}),
				plate(2, ['a'], { plannedPrinterId: 'p1', plannedPinned: true }),
				plate(3, ['a'], { plannedPrinterId: 'p1', plannedPinned: false, plannedPinPos: 3 })
			],
			parts
		);
		const u = planInputs(v, [P('p1')], { now: NOW }).units;
		expect(u.find((x) => x.plate === 1)).toMatchObject({
			pinned: 'p1',
			pinPos: -2,
			pinAfter: { buildId: 'b9', unitKey: '4:1' }
		});
		const plain = u.find((x) => x.plate === 2)!;
		expect(plain.pinned).toBe('p1');
		expect(plain.pinPos).toBeUndefined();
		expect(u.find((x) => x.plate === 3)!.pinned).toBeUndefined();
		expect(u.find((x) => x.plate === 3)!.pinPos).toBeUndefined();
	});
	it('gives units their part slugs, filament material and colour, and why a printer cannot print them', () => {
		const v = view([plate(1, ['t'])], parts);
		const [u] = planInputs(v, [P('p1', { tpu: false }), P('p2')], { now: NOW }).units;
		expect(u.slugs).toEqual(['t']);
		expect(u.filaments![0]).toMatchObject({ role: 'tire', material: 'TPU 95A' });
		expect(u.filaments![0].hex).toBeTruthy();
		expect(u.ineligible.p1).toBe('does not print TPU');
		expect(u.ineligibleKind).toEqual({ p1: 'no-tpu' });
	});
	it('puts a printer’s preferences on the planner printer', () => {
		const v = view([plate(1, ['a'])], parts);
		const prefer = { materials: ['TPU'] };
		const r = planInputs(v, [P('p1', { schedule: { tz: 'UTC', windows: [], prefer } }), P('p2')], {
			now: NOW
		});
		expect(r.printers.find((p) => p.id === 'p1')!.prefer).toEqual(prefer);
		expect(r.printers.find((p) => p.id === 'p2')!.prefer).toBeUndefined();
	});
});
