import { describe, expect, it } from 'vitest';
import {
	checkUploadPieces,
	filePlatePieces,
	matchFilePlates,
	matchPlateBySet,
	keepPlatePieces,
	matchedPlates,
	matchesOwnPlate,
	matchPieceIndex,
	prefillPieces,
	splitCandidates,
	type PiecePart,
	type PieceRow
} from './upload-pieces';
import type { BuildView, PartState, PrintRun } from './types';

const names = [
	'Harness Right',
	'Harness Left',
	'Buckle Holder ×5',
	'Harness Strap Long',
	'Harness Strap Medium',
	'Harness Strap Short',
	'Lap Strap',
	'Storage Strap',
	'Footrest Strap ×3'
];
const harness: PiecePart = {
	slug: 'harness',
	name: 'Harness and Straps',
	components: names.map((name) => ({ name }))
};
const wing: PiecePart = { slug: 'wing', name: 'Wing', components: [] };
const parts = [harness, wing];
const row = (number: number, p: string[], runs = 1, perPartRuns = false): PieceRow => ({
	number,
	parts: p,
	runs,
	perPartRuns
});
const obj = (plate: number, name: string, count = 1, slug = 'harness') => ({
	plate,
	name,
	count,
	slug
});

describe('matchPieceIndex', () => {
	it('matches the kit file names to the nine harness pieces', () => {
		const file = [
			'TMT3D - HARNESS RIGHT',
			'TMT3D - HARNESS LEFT',
			'TMT3D - BUCKLE HOLDER.step',
			'3DTMT - HARNESS STRAP LONG',
			'3DTMT - HARNESS STRAP MEDIUM',
			'3DTMT - HARNESS STRAP SHORT',
			'3DTMT - LAP STRAP',
			'3DTMT - STORAGE STRAP',
			'3DTMT - FOOTREST STRAP'
		];
		expect(file.map((n) => matchPieceIndex(n, harness.components))).toEqual([
			0, 1, 2, 3, 4, 5, 6, 7, 8
		]);
		// Elegoo writes underscores
		expect(matchPieceIndex('Harness_Strap_Long', harness.components)).toBe(3);
	});
	it('does not match names that are not exactly a piece', () => {
		expect(matchPieceIndex('Harness Strap', harness.components)).toBeNull();
		expect(matchPieceIndex('Cube', harness.components)).toBeNull();
		expect(matchPieceIndex('', harness.components)).toBeNull();
	});
});

describe('splitCandidates', () => {
	it('lists a part with pieces that is on two or more plates', () => {
		const rows = [row(1, ['harness']), row(2, ['wing']), row(3, ['harness', 'wing'])];
		expect(splitCandidates(parts, rows)).toEqual([{ slug: 'harness', plates: [1, 3] }]);
	});
	it('none for a part on one plate, no pieces, or a plate printed several times / per part', () => {
		expect(splitCandidates(parts, [row(1, ['harness']), row(2, ['wing'])])).toEqual([]);
		expect(splitCandidates(parts, [row(1, ['wing']), row(2, ['wing'])])).toEqual([]);
		expect(splitCandidates(parts, [row(1, ['harness']), row(2, ['harness'], 2)])).toEqual([]);
		expect(splitCandidates(parts, [row(1, ['harness']), row(2, ['harness'], 1, true)])).toEqual([]);
	});
	it('never a custom part', () => {
		const custom = { ...harness, slug: 'c', custom: { pieceId: 'x' } };
		expect(splitCandidates([custom], [row(1, ['c']), row(2, ['c'])])).toEqual([]);
	});
});

describe('prefillPieces', () => {
	const cands = [{ slug: 'harness', plates: [1, 2] }];
	it('puts each piece on the plate whose object is named like it', () => {
		const out = prefillPieces(parts, cands, [
			obj(1, 'TMT3D - HARNESS RIGHT'),
			obj(1, 'TMT3D - HARNESS LEFT'),
			obj(1, 'TMT3D - BUCKLE HOLDER.step', 5),
			obj(2, '3DTMT - HARNESS STRAP LONG'),
			obj(2, '3DTMT - LAP STRAP')
		]);
		expect(out).toEqual({ 1: { harness: [0, 1, 2] }, 2: { harness: [3, 6] } });
	});
	it('a ×N piece counts with the plate holding most copies; a tie goes to the lower plate', () => {
		const out = prefillPieces(parts, cands, [
			obj(1, 'Buckle Holder', 2),
			obj(2, 'Buckle Holder', 3),
			obj(1, 'Lap Strap', 1),
			obj(2, 'Lap Strap', 1)
		]);
		expect(out[2].harness).toEqual([2]);
		expect(out[1].harness).toEqual([6]);
	});
	it('leaves what it cannot match unticked and ignores other parts and non-candidate plates', () => {
		const out = prefillPieces(parts, cands, [
			obj(1, 'Mystery blob'),
			obj(2, 'Lap Strap', 1, 'wing'),
			obj(9, 'Lap Strap')
		]);
		expect(out).toEqual({ 1: { harness: [] }, 2: { harness: [] } });
	});
});

describe('checkUploadPieces', () => {
	const rows = [row(1, ['harness']), row(2, ['harness'])];
	const A = [0, 1, 2, 3];
	const B = [4, 5, 6, 7, 8];
	it('accepts every piece on exactly one plate and returns sorted lists', () => {
		const r = checkUploadPieces(parts, rows, { 1: { harness: [3, 1, 0, 2] }, 2: { harness: B } });
		expect(r.ok).toBe(true);
		expect(r.assignment).toEqual({ 1: { harness: A }, 2: { harness: B } });
	});
	it('names a missing piece', () => {
		const r = checkUploadPieces(parts, rows, { 1: { harness: A }, 2: { harness: [4, 5, 6, 7] } });
		expect(r.ok).toBe(false);
		expect(r.messages.join(' ')).toMatch(/on no plate \(Footrest Strap ×3\)/);
		expect(r.assignment).toEqual({});
	});
	it('names a doubled piece', () => {
		const r = checkUploadPieces(parts, rows, { 1: { harness: [...A, 4] }, 2: { harness: B } });
		expect(r.messages.join(' ')).toMatch(/Harness Strap Medium is on plates 1 and 2/);
	});
	it('names a plate with no piece, also when the part is left out entirely', () => {
		const r = checkUploadPieces(parts, rows, { 1: { harness: [...A, ...B] } });
		expect(r.messages.join(' ')).toMatch(/plate 2 has no piece/);
		const none = checkUploadPieces(parts, rows, {});
		expect(none.ok).toBe(false);
	});
	it('refuses a list for a part that is on one plate, or on a multi-run plate', () => {
		const one = checkUploadPieces(parts, [row(1, ['harness']), row(2, ['wing'])], {
			1: { harness: A }
		});
		expect(one.ok).toBe(false);
		const multi = checkUploadPieces(parts, [row(1, ['harness']), row(2, ['harness'], 2)], {
			1: { harness: A },
			2: { harness: B }
		});
		expect(multi.ok).toBe(false);
	});
	it('nothing to check, nothing to say', () => {
		const r = checkUploadPieces(parts, [row(1, ['harness']), row(2, ['wing'])], {});
		expect(r).toEqual({ ok: true, messages: [], assignment: {} });
	});
});

// ---- "Keep my plates": pieces on the build's own plates

describe('matchesOwnPlate / matchedPlates', () => {
	const own = (over = {}) => ({
		number: 1,
		parts: ['harness', 'wing'],
		runs: 1,
		perPartRuns: false,
		source: 'upload:u1',
		...over
	});
	const file = { number: 1, parts: ['wing', 'harness'], runs: 1, perPartRuns: false };
	it('is the same number, an uploaded plate, the same parts, runs and per-part runs', () => {
		expect(matchesOwnPlate(own(), file)).toBe(true);
		expect(matchesOwnPlate(own({ perPartRuns: null }), file)).toBe(true);
		expect(matchesOwnPlate(own({ number: 2 }), file)).toBe(false);
		expect(matchesOwnPlate(own({ source: 'arranged' }), file)).toBe(false);
		expect(matchesOwnPlate(own({ source: null }), file)).toBe(false);
		expect(matchesOwnPlate(own({ parts: ['harness'] }), file)).toBe(false);
		expect(matchesOwnPlate(own({ runs: 2 }), file)).toBe(false);
		expect(matchesOwnPlate(own({ perPartRuns: true }), file)).toBe(false);
	});
	it('collects the numbers of the plates some file plate stands for', () => {
		const plates = [own(), own({ number: 2 }), own({ number: 3, source: 'layout:x' })];
		expect(matchedPlates(plates, [file, { ...file, number: 3 }])).toEqual(new Set([1]));
		expect(matchedPlates(plates, [])).toEqual(new Set());
	});
});

describe('keepPlatePieces', () => {
	const flat = harness.components.map((c) => ({ ...c, settings: '' }));
	const st = (over: Partial<PartState> = {}) =>
		({ status: 'To print', comps: {}, ...over }) as PartState;
	const pl = (number: number, ps: string[], over: Record<string, unknown> = {}) => ({
		number,
		name: `P${number}`,
		runs: 1,
		perPartRuns: false,
		parts: ps,
		partPieces: {},
		source: 'upload:u1',
		...over
	});
	const mk = (
		plates: ReturnType<typeof pl>[],
		state: Record<string, PartState> = { harness: st() },
		runs: Partial<PrintRun>[] = []
	) =>
		({
			parts: [
				{ slug: 'harness', name: 'Harness and Straps', components: flat },
				{ slug: 'wing', name: 'Wing', components: [] },
				{ slug: 'custom1', name: 'Mine', components: flat, custom: { pieceId: 'c' } }
			],
			plates,
			state,
			runs
		}) as unknown as BuildView;
	const two = [pl(1, ['harness']), pl(2, ['harness'])];
	const run = (over: Partial<PrintRun>): Partial<PrintRun> => ({
		plateNumber: 1,
		partSlug: null,
		partSlugs: null,
		result: 'Success' as const,
		...over
	});
	const none = new Set<string>();

	it('offers a part on two matched plates that nothing has been done with', () => {
		const r = keepPlatePieces(mk(two), new Set([1, 2]), none);
		expect(r.notes).toEqual([]);
		expect(r.offered).toEqual([
			{ slug: 'harness', name: 'Harness and Straps', plates: [1, 2], current: null }
		]);
	});
	it('says nothing about a part the file does not touch, or a part on one plate', () => {
		expect(keepPlatePieces(mk(two), new Set(), none)).toEqual({ offered: [], notes: [] });
		expect(
			keepPlatePieces(mk([pl(1, ['harness']), pl(2, ['wing'])]), new Set([1, 2]), none)
		).toEqual({
			offered: [],
			notes: []
		});
	});
	it('leaves custom parts and parts without pieces alone', () => {
		const v = mk([pl(1, ['custom1', 'wing']), pl(2, ['custom1', 'wing'])], {});
		expect(keepPlatePieces(v, new Set([1, 2]), none)).toEqual({ offered: [], notes: [] });
	});
	it('a holding plate the file does not match: a note on the lowest matched plate', () => {
		const v = mk([pl(1, ['harness']), pl(2, ['harness']), pl(24, ['harness'])]);
		const r = keepPlatePieces(v, new Set([1, 2]), none);
		expect(r.offered).toEqual([]);
		expect(r.notes).toEqual([
			{
				slug: 'harness',
				plate: 1,
				message:
					'Harness and Straps is also on plate 24, which this file does not match, so its pieces are not changed here.'
			}
		]);
		const two24 = keepPlatePieces(
			mk([pl(1, ['harness']), pl(24, ['harness']), pl(25, ['harness'])]),
			new Set([1]),
			none
		);
		expect(two24.notes[0].message).toMatch(/also on plates 24 and 25,/);
	});
	it('a plate that prints more than once, per part, or from an old multi-run plate', () => {
		for (const over of [{ runs: 2 }, { perPartRuns: true }, { legacyRuns: 3 }]) {
			const r = keepPlatePieces(
				mk([pl(1, ['harness']), pl(2, ['harness'], over)]),
				new Set([1, 2]),
				none
			);
			expect(r.offered).toEqual([]);
			expect(r.notes[0].message).toMatch(/plate 2, which prints more than once/);
		}
	});
	it('a part that is printing, on a live job, printed, ticked, or logged', () => {
		const ask = (state: PartState, runs: Partial<PrintRun>[] = [], live = none) =>
			keepPlatePieces(mk(two, { harness: state }, runs), new Set([1, 2]), live);
		const said = (r: ReturnType<typeof ask>) => r.notes.map((n) => n.message).join('|');
		expect(said(ask(st({ status: 'Printing' })))).toMatch(/printing now.*Pieces on this plate/);
		expect(said(ask(st(), [], new Set(['harness'])))).toMatch(/printing now/);
		expect(said(ask(st({ status: 'Printed' })))).toMatch(/already marked printed/);
		expect(said(ask(st({ comps: { '0': true } })))).toMatch(/partly ticked off/);
		expect(said(ask(st({ comps: {}, logTicks: [2] })))).toMatch(/partly ticked off/);
		expect(said(ask(st(), [run({ plateNumber: 2, result: 'Failed' })]))).toMatch(/print log/);
		expect(said(ask(st(), [run({ plateNumber: null, partSlug: 'harness' })]))).toMatch(/print log/);
		expect(said(ask(st(), [run({ plateNumber: 1, partSlug: 'harness', comps: [0] })]))).toMatch(
			/print log/
		);
		// a log of another part on the same plate is not this part's
		expect(ask(st(), [run({ plateNumber: 1, partSlug: 'wing' })]).offered).toHaveLength(1);
		// Reprint with nothing logged or ticked is still offered
		expect(ask(st({ status: 'Reprint' })).offered).toHaveLength(1);
	});
	it('an existing split is the current assignment when it covers every plate', () => {
		const split = mk([
			pl(1, ['harness'], { partPieces: { harness: [0, 1, 2, 3] } }),
			pl(2, ['harness'], { partPieces: { harness: [4, 5, 6, 7, 8] } })
		]);
		expect(keepPlatePieces(split, new Set([1, 2]), none).offered[0].current).toEqual({
			1: [0, 1, 2, 3],
			2: [4, 5, 6, 7, 8]
		});
		const half = mk([
			pl(1, ['harness'], { partPieces: { harness: [0, 1, 2, 3] } }),
			pl(2, ['harness'])
		]);
		expect(keepPlatePieces(half, new Set([1, 2]), none).offered[0].current).toBeNull();
	});
});

describe('matchPlateBySet / matchFilePlates (times for another printer)', () => {
	const own = (number: number, parts: string[], extra = {}) => ({
		number,
		parts,
		runs: 1,
		perPartRuns: false,
		...extra
	});
	const file = (number: number, parts: string[], extra = {}) => ({
		number,
		parts,
		runs: 1,
		perPartRuns: false,
		...extra
	});

	it('matches by content, not by number, whatever the plate source', () => {
		const plates = [own(1, ['a']), own(6, ['b', 'c'], { source: 'arranged' })];
		expect(matchPlateBySet(file(4, ['c', 'b']), plates)).toBe(6);
		expect(matchPlateBySet(file(1, ['b']), plates)).toBeNull();
	});

	it('needs the same runs and per-part runs', () => {
		const plates = [own(1, ['a'], { runs: 2 }), own(2, ['a'], { perPartRuns: true })];
		expect(matchPlateBySet(file(1, ['a']), plates)).toBeNull();
		expect(matchPlateBySet(file(1, ['a'], { runs: 2 }), plates)).toBe(1);
		expect(matchPlateBySet(file(2, ['a'], { perPartRuns: true }), plates)).toBe(2);
	});

	it('needs the same pieces when recorded', () => {
		const plates = [
			own(1, ['h'], { partPieces: { h: [0, 1] } }),
			own(2, ['h'], { partPieces: { h: [2] } })
		];
		expect(matchPlateBySet(file(9, ['h'], { partPieces: { h: [2] } }), plates)).toBe(2);
		expect(matchPlateBySet(file(9, ['h']), plates)).toBeNull();
		expect(matchPlateBySet(file(9, ['h'], { partPieces: { h: [0, 1, 2] } }), plates)).toBeNull();
		// a build plate that records no pieces does not hold the file's pieces against it
		expect(matchPlateBySet(file(9, ['h'], { partPieces: { h: [2] } }), [own(4, ['h'])])).toBe(4);
	});

	it('uses the number only to break ties between identical plates', () => {
		const plates = [own(3, ['t']), own(7, ['t']), own(8, ['t'])];
		expect(matchPlateBySet(file(7, ['t']), plates)).toBe(7);
		expect(matchPlateBySet(file(5, ['t']), plates)).toBe(3);
		expect(matchPlateBySet(file(6, ['t']), plates)).toBe(7);
		expect(matchPlateBySet(file(7, ['t']), plates, new Set([7]))).toBe(8);
	});

	it('maps identical file plates to identical build plates once each', () => {
		const plates = [own(3, ['t']), own(7, ['t']), own(9, ['x'])];
		const m = matchFilePlates([file(1, ['t']), file(7, ['t']), file(2, ['y'])], plates);
		expect([...m]).toEqual([
			[7, 7],
			[1, 3]
		]);
	});
});

describe('filePlatePieces', () => {
	it('reads the pieces from the object names, leaving whole or unnamed parts out', () => {
		const objs = (...n: string[]) => n.map((name) => ({ slug: 'harness', name }));
		expect(filePlatePieces([harness], objs('Harness Right', 'Lap Strap'))).toEqual({
			harness: [0, 6]
		});
		expect(filePlatePieces([harness], objs('Harness Right', 'Mystery'))).toEqual({});
		expect(filePlatePieces([harness], objs(...names))).toEqual({});
	});
});
