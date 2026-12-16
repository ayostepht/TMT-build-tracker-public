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

// Members leaves 18 px (--sp-9) under the team tab bar (it once touched the rule). TODO: once the Printers
// rework lands, compare Members with Printers instead of a fixed number. Builds is no fair reference: its
// landing board sits above the h2.
for (const width of [390, 1440]) {
	test(`Members leaves the space under the team tabs at ${width} px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 900 });
		const { chapterUrl } = await ownerWithBuild(page, `mem-gap-${width}`);
		await page.goto(`${chapterUrl.replace(/\/$/, '')}/members`);
		const first = page.getByRole('heading', { level: 2, name: 'Members', exact: true });
		await expect(first).toBeVisible();
		await page.waitForLoadState('networkidle');
		const nav = await page.getByRole('navigation', { name: 'Team sections' }).boundingBox();
		const box = await first.boundingBox();
		const gap = box!.y - (nav!.y + nav!.height);
		expect(gap, 'Members gap under the tab bar').toBeGreaterThanOrEqual(16);
		expect(gap, 'Members gap under the tab bar').toBeLessThanOrEqual(20);
		await page.emulateMedia({ colorScheme: 'light' });
		await shot(page, `${SHOTS}/members-${width}.png`);
	});
}
