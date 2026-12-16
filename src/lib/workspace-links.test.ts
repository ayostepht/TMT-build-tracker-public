import { describe, expect, it, vi } from 'vitest';

vi.mock('$app/paths', () => ({
	resolve: (route: string, params: Record<string, string>) =>
		route.replace('/(app)', '').replace(/\[(\w+)\]/g, (_, k: string) => params[k])
}));

const { addPrinterHref, addPrinterHrefFor, printerHref, printersHrefFor } =
	await import('./workspace-links.ts');

describe('workspace links', () => {
	const teams = [{ id: 'o1', slug: 'chapter-a' }];

	it('builds the printer addresses', () => {
		expect(printerHref('chapter-a', 'p1')).toBe('/teams/chapter-a/printers/p1');
		expect(addPrinterHref('chapter-a')).toBe('/teams/chapter-a/printers/new');
	});

	it('finds the owning workspace from the team list', () => {
		expect(printersHrefFor(teams, 'o1')).toBe('/teams/chapter-a/printers');
		expect(addPrinterHrefFor(teams, 'o1')).toBe('/teams/chapter-a/printers/new');
		expect(addPrinterHrefFor(teams, 'zz')).toBeNull();
		expect(addPrinterHrefFor(undefined, 'o1')).toBeNull();
	});
});
