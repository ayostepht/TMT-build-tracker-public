import { describe, expect, it } from 'vitest';
import { arrangedPartPieces, pieceToComponent } from './arranged-pieces';

const comps = ['Harness Right', 'Harness Left', 'Buckle Holder ×5', 'Storage Strap'].map(
	(name) => ({ name })
);
const fpNames = [
	'TMT3D - HARNESS RIGHT',
	'TMT3D - HARNESS LEFT',
	'TMT3D - BUCKLE HOLDER.step',
	'3DTMT - STORAGE STRAP'
];
const part = { slug: 'harness', name: 'Harness', components: comps };
const fps = (names = fpNames) =>
	new Map([['harness', { pieces: names.map((name) => ({ name })) }]]);
const plate = (number: number, pieces: number[], extra = {}) => ({
	number,
	parts: ['harness'],
	runs: 1,
	items: pieces.map((piece) => ({ slug: 'harness', piece })),
	...extra
});

describe('pieceToComponent', () => {
	it('pairs footprint pieces with components by name, in either order', () => {
		expect(pieceToComponent(fpNames, comps)).toEqual([0, 1, 2, 3]);
		expect(pieceToComponent([...fpNames].reverse(), comps)).toEqual([3, 2, 1, 0]);
	});
	it('null when the lists do not pair one to one', () => {
		expect(pieceToComponent(fpNames.slice(1), comps)).toBeNull();
		expect(pieceToComponent([...fpNames.slice(0, 3), 'Something else'], comps)).toBeNull();
		expect(pieceToComponent([fpNames[0], fpNames[0], fpNames[2], fpNames[3]], comps)).toBeNull();
	});
});

describe('arrangedPartPieces', () => {
	it('records the pieces of a part that the arranger spread over two plates', () => {
		const out = arrangedPartPieces([plate(1, [0, 1, 2]), plate(2, [3])], [part], fps());
		expect(out).toEqual({ 1: { harness: [0, 1, 2] }, 2: { harness: [3] } });
	});
	it('maps by name, not by position', () => {
		const out = arrangedPartPieces(
			[plate(1, [0]), plate(2, [1, 2, 3])],
			[part],
			fps([...fpNames].reverse())
		);
		expect(out).toEqual({ 1: { harness: [3] }, 2: { harness: [0, 1, 2] } });
	});
	it('nothing for a part on one plate', () => {
		expect(arrangedPartPieces([plate(1, [0, 1, 2, 3])], [part], fps())).toEqual({});
	});
	it('nothing when the names do not pair', () => {
		expect(
			arrangedPartPieces([plate(1, [0, 1]), plate(2, [2, 3])], [part], fps(['a', 'b', 'c', 'd']))
		).toEqual({});
	});
	it('nothing when a plate is printed several times, or the part has no footprint', () => {
		expect(
			arrangedPartPieces([plate(1, [0, 1, 2]), plate(2, [3], { runs: 2 })], [part], fps())
		).toEqual({});
		expect(arrangedPartPieces([plate(1, [0, 1, 2]), plate(2, [3])], [part], new Map())).toEqual({});
	});

	it('a piece cut over plates goes to the plate with most copies; a tie to the lower plate', () => {
		// Buckle Holder (footprint 2): 1 copy on plate 1, 4 on plate 2
		const out = arrangedPartPieces([plate(1, [0, 1, 2]), plate(2, [2, 2, 2, 2, 3])], [part], fps());
		expect(out).toEqual({ 1: { harness: [0, 1] }, 2: { harness: [2, 3] } });
		const tie = arrangedPartPieces([plate(1, [0, 2, 2]), plate(2, [2, 2, 3, 1])], [part], fps());
		expect(tie).toEqual({ 1: { harness: [0, 2] }, 2: { harness: [1, 3] } });
	});
	it('nothing when a plate is left with no piece after that', () => {
		// plate 2 holds only one minority copy of the Buckle Holder
		expect(arrangedPartPieces([plate(1, [0, 1, 2, 2, 3]), plate(2, [2])], [part], fps())).toEqual(
			{}
		);
	});
});
