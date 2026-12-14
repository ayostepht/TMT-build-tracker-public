import { expect, test } from './fixtures';
import { ownerWithBuild, plateBlock, rows, setGroupBy } from './helpers';
import {
	closePartSheet,
	confirmWhere,
	logSheet,
	plateMenu,
	plateNo,
	toPrintPlates
} from './status-helpers';

// The Print tab's Parts view: a part row with pieces expands to tick boxes and opens the details
// sheet from "Guide and files"; a part without pieces opens the sheet directly; the plate's primary
// button follows its state, and "Log a print…" and the history sit in "more".

test('a part with pieces expands to tick boxes and "Guide and files" opens the sheet with the guide and the pieces table', async ({
	page
}) => {
	await ownerWithBuild(page, 'partspieces');
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	await expect(rows(page).first()).toBeVisible();

	// A row with pieces is a toggle (aria-expanded); a row without is just a button.
	const withPieces = page
		.locator('.pr')
		.filter({ has: page.locator('[data-testid="print-part-row"][aria-expanded]') })
		.first();
	const toggle = withPieces.getByTestId('print-part-row');
	await expect(toggle).toHaveAttribute('aria-expanded', 'false');
	await expect(withPieces.getByRole('checkbox').first()).toHaveCount(0);
	await toggle.click();
	await expect(toggle).toHaveAttribute('aria-expanded', 'true');
	expect(await withPieces.getByRole('checkbox').count()).toBeGreaterThan(1);
	// Expanding does not open the sheet.
	await expect(withPieces.getByTestId('part-details')).toBeHidden();

	await withPieces.getByRole('button', { name: 'Guide and files' }).click();
	const sheet = withPieces.getByTestId('part-details');
	await expect(sheet).toBeVisible();
	await expect(
		sheet.getByRole('heading', { level: 3, name: 'Print settings and files' })
	).toBeVisible();
	const table = sheet.getByRole('table').first();
	await expect(table.getByRole('columnheader', { name: 'Piece' })).toBeVisible();
	await expect(table.getByRole('columnheader', { name: 'Settings' })).toBeVisible();
	await expect(table.getByRole('columnheader', { name: 'STEP file' })).toBeVisible();
	await expect(sheet.getByRole('heading', { level: 3, name: 'Maker guide' })).toBeVisible();
	await closePartSheet(sheet);
});

test('a part without pieces opens its details sheet straight from the row', async ({ page }) => {
	await ownerWithBuild(page, 'partsnopieces');
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	await expect(rows(page).first()).toBeVisible();

	const plain = page
		.locator('.pr')
		.filter({ has: page.locator('[data-testid="print-part-row"]:not([aria-expanded])') })
		.first();
	await expect(plain.getByRole('button', { name: 'Guide and files' })).toHaveCount(0);
	await plain.getByTestId('print-part-row').click();
	const sheet = plain.getByTestId('part-details');
	await expect(sheet).toBeVisible();
	await expect(sheet.getByTestId('part-status')).toBeVisible();
	await closePartSheet(sheet);
});

test('the plate button follows its state: Start asks where it prints, then Log result; "more" holds Log a print and the history', async ({
	page
}) => {
	test.setTimeout(90_000);
	const { buildId } = await ownerWithBuild(page, 'platebtn');
	const org = (
		(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
			organizationId: string;
		}
	).organizationId;
	const made = await page.request.post('/api/printers', {
		data: { organizationId: org, name: 'Shelf printer', kind: 'manual' },
		headers: { origin: new URL(page.url()).origin }
	});
	expect(made.ok()).toBe(true);
	await page.goto(`/builds/${buildId}/print`);
	await setGroupBy(page, 'plate');

	const n = await plateNo(toPrintPlates(page).first());
	const block = plateBlock(page, n);
	await expect(block.getByTestId('plate-start')).toBeVisible();
	await expect(block.getByTestId('plate-log-result')).toHaveCount(0);

	// With a printer connected, Start leads to "Where is it printing?".
	await block.getByTestId('plate-start').click();
	await confirmWhere(page, 'none');
	await expect(block.getByTestId('plate-status')).toHaveAttribute('data-status', 'Printing');
	await expect(block.getByTestId('plate-log-result')).toBeVisible();
	await expect(block.getByTestId('plate-start')).toHaveCount(0);

	// Another plate: "Log a print…" and the history are reachable from "more".
	const other = plateBlock(page, await plateNo(toPrintPlates(page).first()));
	await other.getByTestId('plate-more').click();
	const menu = page.getByTestId('status-menu');
	await expect(menu.getByTestId('plate-log')).toBeVisible();
	// A plate with nothing logged has no history to open yet.
	await expect(menu.getByTestId('plate-history-toggle')).toHaveCount(0);
	await menu.getByTestId('plate-log').click();
	const sheet = logSheet(page);
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(sheet).toBeHidden();
	await plateMenu(other, 'plate-history-toggle');
	await expect(other.locator('[data-testid^="plate-history-"]').first()).toBeVisible();
});
