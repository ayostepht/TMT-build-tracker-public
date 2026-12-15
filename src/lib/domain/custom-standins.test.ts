import { describe, expect, it } from 'vitest';
import { customPartColors, customStandInMap, customStandInPart } from './custom-standins.ts';
import type { CustomPiece, SkippedPart } from './types.ts';

const piece = (id: string, parts: string[], replaces: string[]): CustomPiece =>
	({ id, name: `Piece ${id}`, parts, replaces }) as unknown as CustomPiece;
const all = () => true;

describe('customStandInMap', () => {
	it('maps the skipped kit parts a custom piece replaces to its part', () => {
		const m = customStandInMap(
			[piece('a', ['custom-1'], ['push-top', 'push-bottom', 'push-brace', 'push-pin'])],
			['push-top', 'push-bottom', 'push-brace', 'push-pin'],
			all
		);
		expect([...m]).toEqual([
			['push-top', 'custom-1'],
			['push-bottom', 'custom-1'],
			['push-brace', 'custom-1'],
			['push-pin', 'custom-1']
		]);
	});
	it('draws a replaced part the maker set back to printing as itself', () => {
		const m = customStandInMap(
			[piece('a', ['custom-1'], ['push-top', 'push-pin'])],
			['push-top'],
			all
		);
		expect([...m]).toEqual([['push-top', 'custom-1']]);
	});
	it('leaves out parts that are not skipped (another reason hides them) and parts without geometry', () => {
		expect(customStandInMap([piece('a', ['custom-1'], ['x'])], [], all).size).toBe(0);
		expect(customStandInMap([piece('a', ['custom-1'], ['x'])], ['x'], () => false).size).toBe(0);
	});
	it('maps nothing for a piece that replaces nothing, or has no parts', () => {
		expect(customStandInMap([piece('a', ['custom-1'], [])], ['x'], all).size).toBe(0);
		expect(customStandInMap([piece('a', [], ['x'])], ['x'], all).size).toBe(0);
	});
	it('spreads over several parts so each is reachable', () => {
		const m = customStandInMap(
			[piece('a', ['custom-1', 'custom-2'], ['a', 'b', 'c'])],
			['a', 'b', 'c'],
			all
		);
		expect([...m]).toEqual([
			['a', 'custom-1'],
			['b', 'custom-2'],
			['c', 'custom-1']
		]);
	});
	it('first piece wins a kit part two pieces list', () => {
		const m = customStandInMap(
			[piece('a', ['custom-1'], ['x']), piece('b', ['custom-2'], ['x', 'y'])],
			['x', 'y'],
			all
		);
		expect([...m]).toEqual([
			['x', 'custom-1'],
			['y', 'custom-2']
		]);
	});
});

describe('customPartColors and customStandInPart', () => {
	const filaments = [
		{ key: 'primary', hex: '#112233' },
		{ key: 'accent', hex: '#445566' }
	];
	const parts = [{ slug: 'custom-1', role: 'accent', name: 'Handle', custom: { pieceId: 'a' } }];
	const skipped = [
		{ slug: 'custom-2', role: 'primary', name: 'Skipped handle', custom: true }
	] as unknown as SkippedPart[];
	const customPieces = [piece('a', ['custom-1'], []), piece('b', ['custom-2'], [])];
	const view = { filaments, parts, skipped, customPieces } as never;

	it('colours a printing custom part by its role and a skipped one by its skipped entry', () => {
		expect(customPartColors(view, ['custom-1', 'custom-2', 'nope'])).toEqual({
			'custom-1': '#445566',
			'custom-2': '#112233'
		});
	});
	it('builds a sheet stand-in for a printing or skipped custom part, never for a kit part', () => {
		expect(customStandInPart(view, 'custom-1')).toMatchObject({ slug: 'custom-1', role: 'accent' });
		expect(customStandInPart(view, 'custom-2')).toMatchObject({
			slug: 'custom-2',
			name: 'Skipped handle',
			custom: { pieceId: 'b' }
		});
		expect(customStandInPart(view, 'push-top')).toBeNull();
	});
});
