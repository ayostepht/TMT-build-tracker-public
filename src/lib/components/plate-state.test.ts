import { describe, expect, it } from 'vitest';
import { makeView } from '#lib/domain/fixtures.ts';
import type { BuildView, PartStatus } from '#lib/domain/types.ts';
import { plateStatusWord, stateTone } from './plate-state.ts';

function withPlate(statuses: PartStatus[]): { view: BuildView; slugs: string[] } {
	const view = makeView();
	const slugs = view.parts.slice(0, statuses.length).map((p) => p.slug);
	view.plates = [
		{ ...(view.plates[0] ?? ({} as never)), number: 99, name: 'Test', parts: slugs, runs: 1 }
	] as BuildView['plates'];
	slugs.forEach((s, i) => (view.state[s] = { ...view.state[s], status: statuses[i] }));
	return { view, slugs };
}

describe('plateStatusWord', () => {
	it('says To print when nothing is done', () => {
		const { view } = withPlate(['To print', 'To print']);
		expect(plateStatusWord(view, view.plates[0])).toBe('To print');
	});
	it('Printing wins over everything', () => {
		const { view } = withPlate(['Printed', 'Printing', 'Reprint']);
		expect(plateStatusWord(view, view.plates[0])).toBe('Printing');
	});
	it('says Printed only when every part is', () => {
		const { view } = withPlate(['Printed', 'Printed']);
		expect(plateStatusWord(view, view.plates[0])).toBe('Printed');
	});
	it('says Reprint while a part awaits one, Partly printed once some are done', () => {
		const a = withPlate(['To print', 'Reprint']);
		expect(plateStatusWord(a.view, a.view.plates[0])).toBe('Reprint');
		const b = withPlate(['Printed', 'To print']);
		expect(plateStatusWord(b.view, b.view.plates[0])).toBe('Partly printed');
	});
	it('narrows to a scope', () => {
		const { view, slugs } = withPlate(['Printed', 'To print']);
		expect(plateStatusWord(view, view.plates[0], [slugs[0]])).toBe('Printed');
	});
});

describe('stateTone', () => {
	it('maps each word to a tone', () => {
		expect(stateTone('Printing')).toBe('ds-state--run');
		expect(stateTone('Printed')).toBe('ds-state--ok');
		expect(stateTone('Reprint')).toBe('ds-state--bad');
		expect(stateTone('Partly printed')).toBe('ds-state--warn');
		expect(stateTone('To print')).toBe('ds-state--todo');
	});
});
