import { describe, expect, it } from 'vitest';
import type { PlanUnit } from '#lib/domain/planner.ts';
import { makeView } from '#lib/domain/fixtures.ts';
import {
	COMMON_MATERIALS,
	draftOf,
	prefOptions,
	prefsFromDraft,
	samePrefs,
	toggled
} from './plan-prefs.ts';

describe('prefOptions', () => {
	it("offers the workspace builds' colors once each, the build's slots and parts", () => {
		const view = makeView();
		const units = [
			{
				filaments: [
					{
						key: 'b:x:primary',
						role: 'primary',
						name: 'Galaxy Black',
						material: 'PETG-CF',
						hex: '#111111',
						grams: 10
					},
					{ key: 'b:x:soft', role: 'soft', name: 'Dup', material: 'PLA', hex: '#111111', grams: 5 }
				]
			}
		] as unknown as PlanUnit[];
		const o = prefOptions(units, view);
		expect(o.materials).toEqual(expect.arrayContaining([...COMMON_MATERIALS]));
		expect(o.colors.filter((c) => c.hex === '#111111')).toHaveLength(1);
		expect(o.roles.map((r) => r.key)).toEqual(view.filaments.map((f) => f.key));
		expect(o.parts.length).toBe(view.parts.length);
	});
	it('works without a build (the printers page)', () => {
		const o = prefOptions([], null);
		expect(o.colors).toEqual([]);
		expect(o.roles).toEqual([]);
		expect(o.materials).toEqual(COMMON_MATERIALS);
	});
});

describe('draft', () => {
	it('toggles entries and turns an empty draft into null', () => {
		expect(toggled(['TPU'], 'TPU')).toEqual([]);
		expect(toggled(['TPU'], 'PETG')).toEqual(['TPU', 'PETG']);
		expect(prefsFromDraft(draftOf(null))).toEqual({ ok: true, prefs: null });
		const d = draftOf({ materials: ['TPU'] });
		expect(prefsFromDraft(d)).toEqual({ ok: true, prefs: { materials: ['TPU'] } });
	});
	it('refuses too many entries', () => {
		const d = draftOf(null);
		d.roles = Array.from({ length: 13 }, (_, i) => `r${i}`);
		const r = prefsFromDraft(d);
		expect(r.ok).toBe(false);
	});
	it('compares by meaning', () => {
		expect(samePrefs({ materials: ['TPU', 'PLA'] }, { materials: ['PLA', 'TPU'] })).toBe(true);
		expect(samePrefs({ materials: [] }, null)).toBe(true);
		expect(samePrefs({ materials: ['TPU'] }, null)).toBe(false);
	});
});
