import { describe, expect, it } from 'vitest';
import { platePiecesLabel } from './plate-pieces-label.ts';
import type { BuildView, PartState, Plate } from '#lib/domain/types.ts';

const comps = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `c${i}`, settings: '' }));
const plate = (number: number, parts: string[], over: Partial<Plate> = {}) =>
	({
		number,
		name: `P${number}`,
		runs: 1,
		perPartRuns: false,
		parts,
		partPieces: {},
		...over
	}) as Plate;
const st = (slug: string, ticked: number[] = [], status = 'To print'): PartState =>
	({
		slug,
		status,
		startedAt: null,
		printedOn: null,
		runEstSeconds: null,
		comps: Object.fromEntries(ticked.map((i) => [String(i), true]))
	}) as PartState;
function view(plates: Plate[], state: PartState[]): BuildView {
	return {
		parts: [
			{ slug: 'tire', name: 'Tire', copies: 16, components: comps(16) },
			{ slug: 'h', name: 'Harness', components: comps(5) },
			{ slug: 'x', name: 'Bracket', components: [] }
		],
		plates,
		runs: [],
		state: Object.fromEntries(state.map((s) => [s.slug, s]))
	} as unknown as BuildView;
}

describe('platePiecesLabel', () => {
	it('counts the copies of a tires-only plate like the Print tab', () => {
		const v = view([plate(1, ['tire'])], [st('tire', [0, 1, 2])]);
		expect(platePiecesLabel(v, v.plates[0])).toBe('3/16 pieces');
	});
	it('counts a split part by the pieces this plate carries', () => {
		const v = view(
			[
				plate(1, ['h'], { partPieces: { h: [0, 1] } }),
				plate(2, ['h'], { partPieces: { h: [2, 3, 4] } })
			],
			[st('h', [0, 1, 2])]
		);
		expect(platePiecesLabel(v, v.plates[0])).toBe('2 of 2 pieces');
		expect(platePiecesLabel(v, v.plates[1])).toBe('1 of 3 pieces');
	});
	it('says nothing for other plates', () => {
		const v = view(
			[plate(1, ['h']), plate(2, ['x', 'tire']), plate(3, ['tire'], { runs: 2 })],
			[st('h'), st('x'), st('tire')]
		);
		for (const p of v.plates) expect(platePiecesLabel(v, p)).toBeNull();
	});
});
