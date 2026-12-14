import { expect, test } from './fixtures';
import {
	expectGroupBy,
	expectHidePrinted,
	ownerWithBuild,
	rows,
	setGroupBy,
	setHidePrinted
} from './helpers';
import type { Page } from '@playwright/test';
import { loggablePlates, logSheet, plateMenu, plateNo, setPartStatus } from './status-helpers';

/** Logs the first plate group on the Print tab; returns its number. */
async function logFirstPlate(page: Page): Promise<string> {
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	await setGroupBy(page, 'plate');
	const block = loggablePlates(page).first();
	await expect(block).toBeVisible();
	const plate = await plateNo(block);
	await plateMenu(block, 'plate-log');
	await logSheet(page).getByRole('button', { name: 'Save', exact: true }).click();
	await expect(logSheet(page)).toBeHidden();
	return plate;
}

test('A plate in the Activity feed links to its plate group on the Print tab', async ({ page }) => {
	await ownerWithBuild(page);
	const plate = await logFirstPlate(page);
	await page.getByRole('link', { name: 'Activity', exact: true }).click();

	await page
		.locator('.activity')
		.getByRole('link', { name: `plate ${plate}` })
		.first()
		.click();
	await expect(page).toHaveURL(new RegExp(`/print#plate-${plate}$`));
	const group = page.locator(`#plate-${plate}`);
	await expect(group).toBeInViewport();
	await expect(group).toHaveClass(/flash/);
	await expect(group).not.toHaveClass(/flash/, { timeout: 5000 });

	// Grouping is a per-visit override: set Role, follow the link again, Role comes back on reload.
	await setGroupBy(page, 'role');
	await expect(page.locator('section h2').first()).not.toHaveText(/^Plate/);
	await page.getByRole('link', { name: 'Activity', exact: true }).click();
	await page
		.locator('.activity')
		.getByRole('link', { name: `plate ${plate}` })
		.first()
		.click();
	await expectGroupBy(page, 'plate');
	await expect(page.locator(`#plate-${plate}`)).toBeInViewport();
	// A reload keeps the hash (and so the override); a plain Print tab visit shows the saved toolbar.
	await page.goto(page.url().split('#')[0]);
	await expectGroupBy(page, 'role');
});

test('A hash link shows the plate despite filters, without saving the overrides', async ({
	page
}) => {
	await ownerWithBuild(page);
	const plate = await logFirstPlate(page);
	// Hide printed would hide the just-printed plate; the link still lands on it.
	await setHidePrinted(page, true);
	await setGroupBy(page, 'role');
	await page.getByRole('link', { name: 'Activity', exact: true }).click();
	await page
		.locator('.activity')
		.getByRole('link', { name: `plate ${plate}` })
		.first()
		.click();
	await expect(page.locator(`#plate-${plate}`)).toBeInViewport();
	await expectHidePrinted(page, false);
	// A reload keeps the hash (and so the override); a plain Print tab visit shows the saved toolbar.
	await page.goto(page.url().split('#')[0]);
	await expectHidePrinted(page, true);
	await expectGroupBy(page, 'role');
});

test('A part name in the Activity feed opens its detail on the Print tab', async ({ page }) => {
	await ownerWithBuild(page);
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	// A part with pieces: the link expands its tick boxes (a part without pieces only flashes).
	const row = rows(page, 'To print')
		.filter({ has: page.getByTestId('part-pieces') })
		.first();
	const slug = (await row.getAttribute('data-id')) as string;
	await setPartStatus(page, slug, 'Printing');
	await page.getByRole('link', { name: 'Activity', exact: true }).click();

	await page.locator(`.activity a[href$="#part-${slug}"]`).first().click();
	const target = page.locator(`#part-${slug}`);
	await expect(target).toBeInViewport();
	await expect(target.getByRole('checkbox').first()).toBeVisible();
	await expect(target).toHaveClass(/flash/);
});

test('Unknown plate and part hashes do nothing', async ({ page }) => {
	await ownerWithBuild(page);
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	const url = page.url();
	await page.goto(`${url}#plate-9999`);
	await expect(page.locator('.flash')).toHaveCount(0);
	await page.goto(`${url}#part-nope`);
	await expect(page.locator('.flash')).toHaveCount(0);
	await expect(
		page.getByTestId('print-part-row').and(page.locator('[aria-expanded="true"]'))
	).toHaveCount(0);
});

test('The Activity tab lists more than the 12 entries the Overview teaser shows', async ({
	page
}) => {
	test.setTimeout(120_000);
	await ownerWithBuild(page);
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	await setGroupBy(page, 'plate');
	for (let i = 0; i < 14; i++) {
		await plateMenu(loggablePlates(page).first(), 'plate-log');
		await logSheet(page).getByRole('button', { name: 'Save', exact: true }).click();
		await expect(logSheet(page)).toBeHidden();
	}
	await page.getByRole('link', { name: 'Activity', exact: true }).click();
	await expect(page.locator('.activity li').nth(12)).toBeVisible();
	expect(await page.locator('.activity li').count()).toBeGreaterThan(12);
	await expect(page.getByRole('heading', { name: 'Recent activity' })).toHaveCount(0);
});
