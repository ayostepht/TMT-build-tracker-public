import { expect, type Page } from '@playwright/test';
import { closeTip, openTip } from './helpers';

/** Open each kit row's "About the … files" tip and check it holds text. Returns how many rows had one. */
export async function checkKitRowTips(page: Page): Promise<number> {
	const rows = page.getByTestId('kit-status').locator('[data-testid^="kit-row-"]');
	await expect(rows.first()).toBeVisible();
	let tipped = 0;
	for (let i = 0; i < (await rows.count()); i++) {
		const tip = rows.nth(i).getByRole('button', { name: /^About the .* files$/ });
		if ((await tip.count()) === 0) continue;
		tipped++;
		const note = await openTip(page, (await tip.first().getAttribute('aria-label'))!);
		expect((await note.innerText()).trim().length).toBeGreaterThan(0);
		await closeTip(page, note);
	}
	return tipped;
}

/**
 * On a kit page whose 3D model is installed: Part placement opens, the editor mounts, the filter
 * adds up, a part can be selected and nudged and Revert undoes it. Saves nothing.
 */
export async function checkPlacementEditor(page: Page) {
	const adv = page.getByTestId('advanced-placement');
	const filter = page.getByRole('group', { name: 'Filter parts' });
	await expect(adv).toHaveJSProperty('open', false);
	await expect(filter).toHaveCount(0);

	// A click on the tip must not open the details.
	await adv.getByRole('button', { name: 'About part placement', exact: true }).click();
	await expect(adv).toHaveJSProperty('open', false);
	await page.keyboard.press('Escape');

	await adv.locator('summary h2').click();
	await expect(adv).toHaveJSProperty('open', true);
	await expect(filter).toBeVisible({ timeout: 30_000 });

	const count = adv.getByText(/^\d+ shown$/);
	const shown = async () => Number((await count.innerText()).split(' ')[0]);
	const total = await shown();
	expect(total).toBeGreaterThan(0);
	const btn = (name: string) => filter.getByRole('button', { name, exact: true });
	await btn('Placed').click();
	await expect(btn('Placed')).toHaveAttribute('aria-pressed', 'true');
	const placed = await shown();
	await btn('Not placed').click();
	await expect(btn('Not placed')).toHaveAttribute('aria-pressed', 'true');
	const notPlaced = await shown();
	expect(placed + notPlaced).toBe(total);
	await btn('All').click();
	await expect(count).toHaveText(`${total} shown`);

	// A part with 3D geometry (its state word is not "no 3D").
	const part = adv.locator('button.pe-part').filter({ hasNotText: /no 3D/ }).first();
	await expect(part).toBeVisible();
	const name = (await part.locator('.pe-part-name').innerText()).trim();
	await part.click();
	await expect(part).toHaveAttribute('aria-pressed', 'true');
	await expect(adv.getByRole('heading', { level: 3, name })).toBeVisible();

	const save = adv.getByRole('button', { name: 'Save', exact: true });
	const revert = adv.getByRole('button', { name: 'Revert', exact: true });
	await expect(save).toBeDisabled();
	await expect(revert).toBeDisabled();
	await adv.getByRole('button', { name: 'X plus', exact: true }).first().click();
	await expect(save).toBeEnabled();
	await expect(revert).toBeEnabled();
	await revert.click(); // never save
	await expect(save).toBeDisabled();
	await expect(revert).toBeDisabled();
}
