import type { Locator } from '@playwright/test';
import { expect, test } from './fixtures';
import { ownerWithBuild, shot } from './helpers';

const SHOTS = 'shots-tabs';

// Tab bar on Overview, Print, Files and Activity: the active tab is visible (scrolled into view on
// phones) and marked current; screenshots at 360, 390 and 1440, light and dark.
test('build tab bar: order, active tab in view, screenshots', async ({ page }) => {
	await ownerWithBuild(page, 'tabbar');
	const buildUrl = page.url();
	const nav = page.getByRole('navigation', { name: 'Build sections' });
	for (const width of [360, 390, 1440]) {
		await page.setViewportSize({ width, height: 800 });
		for (const scheme of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme: scheme });
			for (const [tab, path, label] of [
				['overview', '', 'Overview'],
				['print', '/print', 'Print'],
				['files', '/files', 'Files'],
				['activity', '/activity', 'Activity']
			]) {
				await page.goto(buildUrl.replace(/\/$/, '') + path);
				// On phones the nav is display: contents (the bar inside it is fixed to the bottom).
				await expect(nav.getByRole('link').first()).toBeVisible();
				const active = nav.locator('[aria-current="page"]');
				await expect(active).toHaveCount(1);
				await expect(active).toHaveText(label);
				await expect
					.poll(async () =>
						active.evaluate((el) => {
							const a = el.getBoundingClientRect();
							const p = el.parentElement!.getBoundingClientRect();
							// Desktop: the strip is the nav (its row wrapper is display: contents).
							const n = p.width ? p : el.closest('nav')!.getBoundingClientRect();
							return a.left >= n.left - 1 && a.right <= n.right + 1;
						})
					)
					.toBe(true);
				await shot(page, `${SHOTS}/tabs-${tab}-${width}-${scheme}.png`);
			}
		}
	}
});

// Members and the Printers pages each set their own space under the team tab bar (the layout puts
// none): all of them leave the same 18 px (--sp-9), so moving between tabs does not shift the page.
// Builds is no fair reference: its landing board sits above the h2.
for (const width of [390, 1440]) {
	test(`Members and Printers leave the same space under the team tabs at ${width} px`, async ({
		page
	}) => {
		test.setTimeout(90_000);
		await page.setViewportSize({ width, height: 900 });
		const { chapterUrl, buildId } = await ownerWithBuild(page, `mem-gap-${width}`);
		const base = chapterUrl.replace(/\/$/, '');
		const jobs = await page.request.get(`/api/builds/${buildId}/printer-jobs`);
		const organizationId = ((await jobs.json()) as { organizationId: string }).organizationId;
		const made = await page.request.post('/api/printers', {
			headers: { origin: new URL(page.url()).origin },
			data: { organizationId, name: 'Gap printer', kind: 'manual' }
		});
		expect(made.ok(), await made.text()).toBe(true);
		const printerId = ((await made.json()) as { printer: { id: string } }).printer.id;

		/** Distance from the tab bar's bottom edge to the top of the first thing in the page. */
		const gap = async (path: string, first: Locator) => {
			await page.goto(`${base}${path}`);
			await expect(first).toBeVisible();
			await page.waitForLoadState('networkidle');
			const nav = await page.getByRole('navigation', { name: 'Team sections' }).boundingBox();
			const box = await first.boundingBox();
			return Math.round(box!.y - (nav!.y + nav!.height));
		};
		const h2 = (name: string) => page.getByRole('heading', { level: 2, name, exact: true });
		const members = await gap('/members', h2('Members'));
		const list = await gap('/printers', h2('Printers'));
		const detail = await gap(`/printers/${printerId}`, page.getByTestId('printer-back'));
		const add = await gap('/printers/new', page.getByRole('link', { name: /Printers/ }).last());
		expect(members, 'Members gap under the tab bar').toBeGreaterThanOrEqual(16);
		expect(members, 'Members gap under the tab bar').toBeLessThanOrEqual(20);
		expect(list, 'Printers list gap equals the Members gap').toBe(members);
		// A printer's page and the add flow start with a back link, a few px off a heading's top.
		for (const [name, g] of Object.entries({ detail, add })) {
			expect(Math.abs(g - members), `${name} gap vs Members`).toBeLessThanOrEqual(6);
		}
		await page.goto(`${base}/members`);
		await expect(h2('Members')).toBeVisible();
		await page.emulateMedia({ colorScheme: 'light' });
		await shot(page, `${SHOTS}/members-${width}.png`);
	});
}
