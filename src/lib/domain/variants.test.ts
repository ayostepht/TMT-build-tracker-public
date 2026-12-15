import { describe, expect, it } from 'vitest';
import { replacedByPart, replacementsOf, standInMap } from './variants.ts';
import type { VariantGroup } from './types.ts';

// Modelled on the seed's seat group (slugs and keys), plus a "none" group.
const seat: VariantGroup = {
	key: 'seat',
	name: 'Seat',
	defaultOption: 'cushions',
	options: [
		{ key: 'cushions', name: 'Cushions', description: '', parts: ['cushion-top', 'cushion-base'] },
		{ key: 'bucket-seat', name: 'Bucket', description: '', parts: ['bucket-seat'] }
	]
};
const accessory: VariantGroup = {
	key: 'acc',
	name: 'Accessory',
	defaultOption: 'include',
	options: [
		{ key: 'include', name: 'With', description: '', parts: ['a', 'b'] },
		{ key: 'none', name: 'Without', description: '', parts: [] }
	]
};
const bucket = { seat: 'bucket-seat' };
const none = () => false;
const all = () => true;
const geoOf =
	(...have: string[]) =>
	(s: string) =>
		have.includes(s);

describe('replacementsOf', () => {
	it('is empty on defaults and on an unknown stored choice', () => {
		expect(replacementsOf([seat], {})).toEqual([]);
		expect(replacementsOf([seat], { seat: 'bogus' })).toEqual([]);
	});
	it('lists replacing and replaced parts for a non-default choice', () => {
		expect(replacementsOf([seat], bucket)).toEqual([
			{
				group: 'seat',
				option: 'bucket-seat',
				replacing: ['bucket-seat'],
				replaced: ['cushion-top', 'cushion-base']
			}
		]);
	});
	it('skips an option with no parts', () => {
		expect(replacementsOf([accessory], { acc: 'none' })).toEqual([]);
	});
	it('a part shared between options is neither replacing nor replaced', () => {
		const g: VariantGroup = {
			key: 'foot',
			name: 'Foot',
			defaultOption: 'two',
			options: [
				{ key: 'two', name: '', description: '', parts: ['grip', 'plate-a'] },
				{ key: 'one', name: '', description: '', parts: ['grip', 'one-piece'] }
			]
		};
		expect(replacementsOf([g], { foot: 'one' })).toEqual([
			{ group: 'foot', option: 'one', replacing: ['one-piece'], replaced: ['plate-a'] }
		]);
	});
	it('a slug kept active by another group is not replaced', () => {
		const other: VariantGroup = {
			key: 'other',
			name: '',
			defaultOption: 'x',
			options: [{ key: 'x', name: '', description: '', parts: ['cushion-top'] }]
		};
		const r = replacementsOf([seat, other], bucket);
		expect(r[0].replaced).toEqual(['cushion-base']);
	});
});

describe('standInMap', () => {
	it('default choice maps nothing', () => {
		expect(standInMap([seat], {}, none).size).toBe(0);
	});
	it('chosen part without geometry takes over the replaced parts', () => {
		const m = standInMap([seat], bucket, geoOf('cushion-top', 'cushion-base'));
		expect([...m]).toEqual([
			['cushion-top', 'bucket-seat'],
			['cushion-base', 'bucket-seat']
		]);
	});
	it('chosen part with geometry maps nothing', () => {
		expect(standInMap([seat], bucket, all).size).toBe(0);
	});
	it('an option with no parts maps nothing', () => {
		expect(standInMap([accessory], { acc: 'none' }, geoOf('a', 'b')).size).toBe(0);
	});
	it('a replacing part the build does not print still owns the stand-ins', () => {
		// "not printing" is build state the domain map never sees: the replaced shapes stay drawn.
		const m = standInMap([seat], bucket, geoOf('cushion-top'));
		expect([...m]).toEqual([['cushion-top', 'bucket-seat']]);
	});
	it('maps nothing when no part has geometry (no kit model, or slugs missing from the model)', () => {
		expect(standInMap([seat], bucket, none).size).toBe(0);
		expect(standInMap([seat], bucket, geoOf('other-slug')).size).toBe(0);
	});
	it('replaced parts without geometry are left out', () => {
		const m = standInMap([seat], bucket, geoOf('cushion-top'));
		expect([...m]).toEqual([['cushion-top', 'bucket-seat']]);
	});
	it('spreads several missing owners over the replaced parts in order', () => {
		const g: VariantGroup = {
			key: 'g',
			name: '',
			defaultOption: 'd',
			options: [
				{ key: 'd', name: '', description: '', parts: ['r1', 'r2', 'r3'] },
				{ key: 'n', name: '', description: '', parts: ['n1', 'n2', 'n3'] }
			]
		};
		const m = standInMap([g], { g: 'n' }, geoOf('r1', 'r2', 'r3', 'n2'));
		// owners without geometry: n1, n3
		expect([...m]).toEqual([
			['r1', 'n1'],
			['r2', 'n3'],
			['r3', 'n1']
		]);
	});
	it('with several owners the spread is the same whichever of them the build skips', () => {
		const g: VariantGroup = {
			key: 'g',
			name: '',
			defaultOption: 'd',
			options: [
				{ key: 'd', name: '', description: '', parts: ['r1', 'r2'] },
				{ key: 'n', name: '', description: '', parts: ['n1', 'n2'] }
			]
		};
		const m = standInMap([g], { g: 'n' }, geoOf('r1', 'r2'));
		expect([...m]).toEqual([
			['r1', 'n1'],
			['r2', 'n2']
		]);
	});
	describe('with a Not printing replacing part (isSkipped)', () => {
		const handle: VariantGroup = {
			key: 'handle',
			name: 'Handle',
			defaultOption: 'multi',
			options: [
				{ key: 'multi', name: '', description: '', parts: ['push-grip', 'h1', 'h2', 'h3'] },
				{ key: 'one', name: '', description: '', parts: ['push-grip', 'one-piece'] }
			]
		};
		const choice = { handle: 'one' };
		const skip =
			(...slugs: string[]) =>
			(s: string) =>
				slugs.includes(s);
		it('a skipped replacing part with its own model owns the replaced shapes', () => {
			const m = standInMap([handle], choice, all, skip('one-piece'));
			expect([...m]).toEqual([
				['h1', 'one-piece'],
				['h2', 'one-piece'],
				['h3', 'one-piece']
			]);
		});
		it('the same part not skipped maps nothing', () => {
			expect(standInMap([handle], choice, all, skip()).size).toBe(0);
			expect(standInMap([handle], choice, all).size).toBe(0);
		});
		it('a shared part is never an owner, skipped or not', () => {
			const m = standInMap([handle], choice, all, skip('push-grip'));
			expect(m.size).toBe(0);
		});
		it('an option with no parts still maps nothing when everything is skipped', () => {
			expect(standInMap([accessory], { acc: 'none' }, all, () => true).size).toBe(0);
		});
		const two: VariantGroup = {
			key: 'g',
			name: '',
			defaultOption: 'd',
			options: [
				{ key: 'd', name: '', description: '', parts: ['r1', 'r2', 'r3'] },
				{ key: 'n', name: '', description: '', parts: ['n1', 'n2'] }
			]
		};
		it('one printing and one skipped, both with models: the skipped one owns all', () => {
			const m = standInMap([two], { g: 'n' }, all, skip('n2'));
			expect([...m]).toEqual([
				['r1', 'n2'],
				['r2', 'n2'],
				['r3', 'n2']
			]);
		});
		it('one model-less and one skipped with a model: both own, spread in option order', () => {
			const m = standInMap([two], { g: 'n' }, geoOf('r1', 'r2', 'r3', 'n2'), skip('n2'));
			expect([...m]).toEqual([
				['r1', 'n1'],
				['r2', 'n2'],
				['r3', 'n1']
			]);
		});
	});
	it('an unknown stored choice falls back to default', () => {
		expect(standInMap([seat], { seat: 'bogus' }, none).size).toBe(0);
	});
});

describe('replacedByPart', () => {
	it('maps each non-default option part to the default parts it replaces', () => {
		expect([...replacedByPart([seat, accessory])]).toEqual([
			['bucket-seat', ['cushion-top', 'cushion-base']]
		]);
	});
	it('ignores shared parts', () => {
		const g: VariantGroup = {
			key: 'foot',
			name: '',
			defaultOption: 'two',
			options: [
				{ key: 'two', name: '', description: '', parts: ['grip', 'plate-a'] },
				{ key: 'one', name: '', description: '', parts: ['grip', 'one-piece'] }
			]
		};
		expect([...replacedByPart([g])]).toEqual([['one-piece', ['plate-a']]]);
	});
});
