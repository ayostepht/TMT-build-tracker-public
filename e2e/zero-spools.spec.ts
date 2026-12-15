import { expect, test } from './fixtures';
import {
	createChapter,
	openFilament,
	signUp,
	startBuild,
	toSetupStep,
	uniqueEmail
} from './helpers';
import type { Locator, Page } from '@playwright/test';

/**
 * A new build starts with 0 spools per colour: setup step 3 and the Overview say how much is short
 * until the maker enters spools, and "I have N" saves the recommended count in one tap.
 */
const overflowFree = (page: Page) =>
	page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

/** Does the element, and everything inside it, end within the viewport? */
const fitsScreen = (el: Locator) =>
	el.evaluate((root) =>
		[root, ...root.querySelectorAll('*')].every(
			(e) => e.getBoundingClientRect().right <= window.innerWidth + 0.5
		)
	);

for (const { label, width, height } of [
	{ label: 'phone', width: 390, height: 844 },
	{ label: 'phone-360', width: 360, height: 780 },
	{ label: 'desktop', width: 1440, height: 900 }
]) {
	test(`${label}: a new build has no spools entered; "I have N" saves the recommended count`, async ({
		page
	}) => {
		test.setTimeout(150_000);
		await page.setViewportSize({ width, height });
		await signUp(page, 'Zora Zero', uniqueEmail(`zero-${label}`));
		await createChapter(page, `Zero ${label} ${Date.now().toString(36)}`);
		const buildId = await startBuild(page, `Zero spools ${label}`);

		// Setup step 3: every colour is short by what it needs.
		await toSetupStep(page, 3);
		const slot = page.locator('li.slot[data-role="primary"]');
		await expect(slot).toBeVisible();
		const need = slot.locator('.need');
		await expect(need).toContainText('no spools entered');
		await expect(need).toContainText(/short \d+(\.\d+)? kg/);
		await expect(need).not.toContainText('ok');
		await expect(slot.getByTestId('spool-suggestion')).toContainText(/Need about \d+ spools?/);
		await expect(slot.getByTestId('spool-suggestion-use')).toHaveText(/^I have \d+$/);
		// The slot's own text never pushes past the screen (the wizard's sticky Back/Continue bar is not
		// part of this check).
		expect(await fitsScreen(slot)).toBe(true);

		// One tap saves the recommended count: the line reads "have N kg" and the suggestion goes.
		const count = ((await slot.getByTestId('spool-suggestion-use').innerText()).match(/\d+/) ??
			[])[0];
		await slot.getByTestId('spool-suggestion-use').click();
		await expect(slot.getByTestId('spool-suggestion')).toHaveCount(0);
		await expect(need).toContainText(/have \d+(\.\d+)? kg/);
		await expect(need).not.toContainText('no spools entered');
		await expect(need).not.toContainText('short');
		await expect(need.locator('.ok')).toHaveText('ok');
		const view = (await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as {
			filaments: { key: string; spools: number }[];
		};
		expect(view.filaments.find((f) => f.key === 'primary')!.spools).toBe(Number(count));

		// The Overview of the same build: the colour that was not touched still says no spools entered,
		// and offers the recommended count without telling the maker to buy more.
		await page.goto(`/builds/${buildId}`);
		await page.waitForLoadState('networkidle');
		const tiles = page.getByTestId('filament-tile');
		const untouched = tiles.filter({ hasText: 'no spools entered' });
		await expect(untouched.first()).toBeVisible();
		await expect(untouched.first().getByTestId('filament-spare')).toContainText(/short /);
		await openFilament(untouched.first());
		await expect(untouched.first().getByTestId('spool-suggestion')).toContainText(
			/Need about \d+ spools?/
		);
		await expect(untouched.first().getByTestId('spool-suggestion-use')).toHaveText(/^I have \d+$/);
		await expect(untouched.first()).not.toContainText(/Get \d+ more spools?/);
		const done = page.locator('[data-testid="filament-tile"][data-role="primary"]');
		await expect(done).not.toContainText('no spools entered');
		await expect(done.getByTestId('filament-spare')).not.toContainText('short');
		expect(await overflowFree(page)).toBe(true);
	});
}
