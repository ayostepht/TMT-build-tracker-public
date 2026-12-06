import { describe, expect, it } from 'vitest';
import {
	checkUploadPieces,
	matchPieceIndex,
	prefillPieces,
	splitCandidates,
	type PiecePart,
	type PieceRow
} from './upload-pieces';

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
