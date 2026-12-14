import { expect, test } from './fixtures';
import { closeTip, openTip, signInAsAdmin } from './helpers';
import { checkPlacementEditor } from './kit-admin-helpers';
import type { Page } from '@playwright/test';

// Read-only checks of the kit admin pages (/admin/templates and a kit page): nothing is saved.

const VIEWPORTS = [
	{ width: 390, height: 844 },
	{ width: 1440, height: 900 }
];

const STATE_WORD: Record<string, string> = {
	ok: 'Ready',
	partial: 'Needs attention',
	missing: 'Missing',
	info: 'Optional'
};

async function noOverflow(page: Page, what: string) {
	const over = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth
	);
	expect(over, `${what}: horizontal overflow`).toBeLessThanOrEqual(0);
}

test('kits list: one link row per kit, intro behind a tip, no overflow', async ({ page }) => {
	await signInAsAdmin(page);
	for (const vp of VIEWPORTS) {
		await page.setViewportSize(vp);
		await page.goto('/admin/templates');
		await page.waitForLoadState('networkidle');
		await expect(page).toHaveTitle(/^Kits · TMT Build Tracker/);
		const rows = page.locator('a[href^="/admin/templates/"]');
		expect(await rows.count()).toBeGreaterThan(0);
		for (const row of await rows.all()) {
			await expect(row).toContainText(/parts/);
			await expect(row).toContainText(/option groups/);
			await expect(row).toContainText(/3D chair ready|No 3D chair yet/);
		}
		await noOverflow(page, `kits list at ${vp.width}`);

		const intro = page.getByText('Templates installed on this server');
		await expect(intro).toBeHidden();
		const note = await openTip(page, 'About kits');
		await expect(note).toContainText('Templates installed on this server');
		await closeTip(page, note);
		await expect(intro).toBeHidden();
	}
});

test('kit page: state words match, tips hold more lines, no overflow', async ({ page }) => {
	await signInAsAdmin(page);
	await page.goto('/admin/templates');
	await page.waitForLoadState('networkidle');
	const href = (await page.locator('a[href^="/admin/templates/"]').first().getAttribute('href'))!;
	for (const vp of VIEWPORTS) {
		await page.setViewportSize(vp);
		await page.goto(href);
		await page.waitForLoadState('networkidle');
		const status = page.getByTestId('kit-status');
		const rows = status.locator('[data-testid^="kit-row-"]');
		await expect(rows.first()).toBeVisible();
		const n = await rows.count();
		expect(n).toBeGreaterThan(0);
		let tipped = 0;
		for (let i = 0; i < n; i++) {
			const row = rows.nth(i);
			const state = (await row.getAttribute('data-state'))!;
			expect(STATE_WORD[state], `unknown state ${state}`).toBeTruthy();
			await expect(row.locator('.ds-state').first()).toHaveText(STATE_WORD[state]);
			const tip = row.getByRole('button', { name: /^About the .* files$/ });
			if ((await tip.count()) === 0) continue;
			tipped++;
			const label = (await tip.first().getAttribute('aria-label'))!;
			const note = await openTip(page, label);
			expect((await note.innerText()).trim().length).toBeGreaterThan(0);
			await closeTip(page, note);
		}
		console.log(`kit rows: ${n}, with a tip: ${tipped} at ${vp.width}`);
		await noOverflow(page, `kit page at ${vp.width}`);
	}
});

test('part placement: closed until opened; the editor when a model exists', async ({ page }) => {
	await signInAsAdmin(page);
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto('/admin/templates');
	await page.waitForLoadState('networkidle');
	const href = (await page.locator('a[href^="/admin/templates/"]').first().getAttribute('href'))!;
	await page.goto(href);
	await page.waitForLoadState('networkidle');

	const adv = page.getByTestId('advanced-placement');
	await expect(adv).toHaveJSProperty('open', false);
	await expect(page.getByRole('group', { name: 'Filter parts' })).toHaveCount(0);

	const hasModel = await page.getByTestId('kit-row-model').getAttribute('data-state');
	if (hasModel === 'ok') {
		await checkPlacementEditor(page);
		return;
	}
	// No model on a fresh e2e database: the editor is covered in kit-import.spec.ts.
	test.info().annotations.push({
		type: 'coverage',
		description: 'Placement editor and row tips are exercised in e2e/kit-import.spec.ts'
	});
	await adv.getByRole('button', { name: 'About part placement', exact: true }).click();
	await expect(adv).toHaveJSProperty('open', false); // the tip does not toggle the details
	await page.keyboard.press('Escape');
	await adv.locator('summary h2').click();
	await expect(adv).toHaveJSProperty('open', true);
	await expect(adv.getByText('The 3D chair is not installed yet')).toBeVisible();
	await expect(page.getByRole('group', { name: 'Filter parts' })).toHaveCount(0);
});
