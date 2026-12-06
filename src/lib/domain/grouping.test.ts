import { describe, expect, it } from 'vitest';
import { groupParts } from './index.ts';
import { makeView } from './fixtures.ts';

const all = { role: 'all', hidePrinted: false } as const;

/** A view where the part on the first plate also sits on the last plate (a part split over two plates). */
function splitView() {
	const v = makeView();
	const first = v.plates[0];
	const last = v.plates[v.plates.length - 1];
	const slug = first.parts[0];
	last.parts = [...last.parts, slug];
	return { v, slug, first, last };
}

describe('groupParts: a part on several plates', () => {
	it('lists the part under every plate that holds it', () => {
		const { v, slug, first, last } = splitView();
		const groups = groupParts(v, 'plate', all);
		const holding = groups.filter((g) => g.parts.some((p) => p.slug === slug)).map((g) => g.key);
		expect(holding).toEqual([String(first.number), String(last.number)]);
		// each part appears once per plate it is on, nowhere else
		const count = groups.reduce((a, g) => a + g.parts.length, 0);
		expect(count).toBe(v.plates.reduce((a, p) => a + p.parts.length, 0));
	});

	it('counts printed per group over the parts of that group', () => {
		const { v, slug, first, last } = splitView();
		v.state[slug].status = 'Printed';
		const groups = groupParts(v, 'plate', all);
		const g1 = groups.find((g) => g.key === String(first.number))!;
		const g2 = groups.find((g) => g.key === String(last.number))!;
		expect(g1.meta).toBe(`1/${first.parts.length} printed`);
		expect(g2.meta).toBe(`1/${last.parts.length} printed`);
	});

	it('hide printed hides it in both plate groups', () => {
		const { v, slug } = splitView();
		v.state[slug].status = 'Printed';
		const groups = groupParts(v, 'plate', { role: 'all', hidePrinted: true });
		expect(groups.some((g) => g.parts.some((p) => p.slug === slug))).toBe(false);
	});

	it('role and section grouping still list each part once', () => {
		const { v } = splitView();
		for (const by of ['role', 'section'] as const) {
			const groups = groupParts(v, by, all);
			expect(groups.reduce((a, g) => a + g.parts.length, 0)).toBe(v.parts.length);
		}
	});

	it('a part on no plate goes to Other', () => {
		const { v, slug, first, last } = splitView();
		for (const pl of [first, last]) pl.parts = pl.parts.filter((s) => s !== slug);
		const other = groupParts(v, 'plate', all).find((g) => g.key === 'other')!;
		expect(other.title).toBe('Other');
		expect(other.parts.map((p) => p.slug)).toContain(slug);
	});
});
