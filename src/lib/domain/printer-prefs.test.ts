import { describe, expect, it } from 'vitest';
import {
	MAX_PREF_ITEMS,
	describePrefs,
	hasPrefs,
	materialKey,
	unitPrefMatches,
	validatePrefs
} from './printer-prefs.ts';
import { validateSchedule } from './schedule-windows.ts';

describe('validatePrefs', () => {
	it('normalises and de-duplicates', () => {
		const c = validatePrefs({
			materials: ['tpu 95a', 'TPU', 'PLA+'],
			colors: ['#FF0000', 'ff0000', '#00ff00'],
			roles: ['tire', ' primary '],
			parts: ['harness-straps'],
			junk: 1
		});
		expect(c).toEqual({
			ok: true,
			prefs: {
				materials: ['TPU', 'PLA'],
				colors: ['#ff0000', '#00ff00'],
				roles: ['tire', 'primary'],
				parts: ['harness-straps']
			}
		});
	});
	it('null, {} and empty lists clear', () => {
		for (const x of [null, undefined, {}, { materials: [] }, { colors: null }])
			expect(validatePrefs(x)).toEqual({ ok: true, prefs: null });
	});
	it('refuses bad shapes and sizes', () => {
		for (const x of [
			'TPU',
			[],
			{ materials: 'TPU' },
			{ materials: [1] },
			{ materials: ['123'] },
			{ colors: ['red'] },
			{ colors: ['#12345'] },
			{ roles: ['a'.repeat(41)] },
			{ parts: ['bad slug!'] },
			{ materials: Array.from({ length: MAX_PREF_ITEMS + 1 }, (_, i) => `M${'A'.repeat(i % 3)}`) }
		])
			expect(validatePrefs(x).ok, JSON.stringify(x)).toBe(false);
	});
	it('rides along with a schedule and survives validateSchedule', () => {
		const c = validateSchedule({ tz: 'UTC', windows: [], prefer: { materials: ['tpu'] } });
		expect(c).toMatchObject({ ok: true, schedule: { prefer: { materials: ['TPU'] } } });
		expect(validateSchedule({ tz: 'UTC', windows: [], prefer: { colors: ['x'] } }).ok).toBe(false);
		expect(validateSchedule({ tz: 'UTC', windows: [], prefer: {} })).toEqual({
			ok: true,
			schedule: { tz: 'UTC', windows: [] }
		});
	});
});

describe('matching', () => {
	const u = {
		slugs: ['wing-left'],
		filaments: [
			{ role: 'tire', name: 'Flex Black', material: 'TPU 95A', hex: '#111111' },
			{ role: 'primary', name: 'Sky', material: 'PLA+', hex: '#2244cc' }
		]
	};
	it('finds material families, near colours, slots and parts, in a stable order', () => {
		expect(
			unitPrefMatches(u, {
				materials: ['tpu', 'PETG'],
				colors: ['#2346cd'],
				roles: ['tire'],
				parts: ['wing-left']
			}).map((m) => `${m.kind}:${m.label}`)
		).toEqual(['material:TPU', 'color:Sky', 'role:the tire colour', 'part:wing left']);
	});
	it('no preferences, no match; a far colour is no match', () => {
		expect(unitPrefMatches(u, null)).toEqual([]);
		expect(unitPrefMatches(u, {})).toEqual([]);
		expect(unitPrefMatches(u, { colors: ['#cc2222'] })).toEqual([]);
	});
	it('helpers', () => {
		expect(materialKey('PETG-CF')).toBe('PETG');
		expect(materialKey('')).toBe('');
		expect(hasPrefs({ materials: [] })).toBe(false);
		expect(describePrefs({ materials: ['TPU'], roles: ['tire'] })).toBe('TPU and the tire colour');
	});
});
