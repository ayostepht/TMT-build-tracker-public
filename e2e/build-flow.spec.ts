import { expect, test } from './fixtures';
import {
	closeTip,
	keepPrintedVisible,
	openFilter,
	openTip,
	ownerWithBuild,
	row,
	rowName,
	rows
} from './helpers';
import { chooseStatus, closePartSheet, logSheet, openPartSheet, partBadge } from './status-helpers';

test('owner signs up, makes a chapter and build, and tracks a part to Printed', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page);
	await keepPrintedVisible(page, buildId);

	await expect(page.getByTestId('header-kpi-parts')).toHaveAttribute(
		'aria-label',
		/Parts printed: 0 of 33/
	);
	await expect(page.getByText('Nothing on the printer')).toBeVisible();

	await page.getByRole('link', { name: 'Print', exact: true }).click();
	await expect(page).toHaveURL(/\/print$/);
	const first = rows(page).first();
	const slug = (await first.getAttribute('data-id')) as string;
	const name = await rowName(first);

	// A part's own status lives in its details sheet now (the row shows a state word only when it
	// differs from its plate's).
	const startSheet = await openPartSheet(page, slug);
	await chooseStatus(partBadge(startSheet), 'Printing');
	await expect(row(page, slug)).toHaveAttribute('data-s', 'Printing');
	await closePartSheet(startSheet);

	await page.getByRole('link', { name: 'Overview' }).click();
	await expect(page.getByRole('heading', { name: 'Now printing' })).toBeVisible();
	await expect(page.getByTestId('now-card')).toContainText(name);
	const tip = await openTip(page, 'About this build');
	await expect(page.getByTestId('header-details-list')).toContainText('1 printing');
	await closeTip(page, tip);

	// Finishing opens the sheet with Success preselected (Save enabled); nothing is logged until saved.
	const plateNo = ((
		await page.getByTestId('now-card').first().getByRole('heading', { level: 3 }).innerText()
	).match(/Plate (\d+)/i) ?? [])[1];
	// The card's primary action finishes the plate (the "more" menu holds the other statuses).
	await page.getByTestId('now-card').getByTestId('plate-log-result').click();
	const sheet = logSheet(page);
	const save = sheet.getByRole('button', { name: 'Save', exact: true });
	await expect(sheet).toBeVisible();
	await expect(sheet.getByRole('button', { name: 'Success' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await expect(save).toBeEnabled();
	await sheet.getByRole('button', { name: 'Failed' }).click();
	await expect(sheet.getByRole('button', { name: 'Failed' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await expect(sheet.getByRole('button', { name: 'Success' })).toHaveAttribute(
		'aria-pressed',
		'false'
	);
	await expect(save).toBeEnabled();
	await sheet.getByLabel('Total print time').fill('2h 30m');
	await sheet.getByLabel('Filament used (g)').fill('120');
	await sheet.getByLabel('Notes').fill('Warped corner');
	await expect(sheet).toContainText('for reprint');
	await save.click();
	await expect(sheet).toBeHidden();
	await expect(page.locator('.toasts')).toContainText(`Logged plate ${plateNo} · Failed`);
	await expect(page.getByText('Nothing on the printer')).toBeVisible();

	await page.getByRole('link', { name: 'Files', exact: true }).click();
	const logged = page.getByRole('region', { name: `Plate ${plateNo}` }).locator('tbody tr');
	await expect(logged).toHaveCount(1);
	await expect(logged).toContainText('Failed');
	await expect(logged).toContainText('2.5');
	await expect(logged).toContainText('120');
	await expect(logged).toContainText('Warped corner');

	await page.getByRole('link', { name: 'Print', exact: true }).click();
	await expect(row(page, slug)).toHaveAttribute('data-s', 'Reprint');

	// Log a success from the part row (phone-sized: the sheet must fit without side scrolling).
	await page.setViewportSize({ width: 390, height: 844 });
	const partSheet = await openPartSheet(page, slug);
	await partSheet.getByRole('button', { name: 'Log a print…' }).click();
	await expect(sheet).toBeVisible();
	const fits = await page.evaluate(() => {
		const open = [...document.querySelectorAll<HTMLElement>('dialog[open]')];
		return {
			page: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
			dialog: open.every(
				(d) => d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().width <= 390
			)
		};
	});
	expect(fits).toEqual({ page: true, dialog: true });
	await sheet.getByRole('button', { name: 'Success' }).click();
	await save.click();
	await expect(row(page, slug)).toHaveAttribute('data-s', 'Printed');
	await expect(partBadge(partSheet)).toHaveAttribute('data-status', 'Printed');

	// Undo puts the previous status back and removes the run again (the toast sits behind the open
	// details sheet: close it first, then look at the part's log again).
	await closePartSheet(partSheet);
	await page.locator('.toasts').getByRole('button', { name: 'Undo' }).last().click();
	await expect(row(page, slug)).toHaveAttribute('data-s', 'Reprint');
	const again = await openPartSheet(page, slug);
	// Only the plate's earlier failed run is left in the part's log.
	await expect(again.locator('tbody tr')).toHaveCount(1);
	await expect(again.locator('tbody tr')).toContainText('Failed');

	await again.getByRole('button', { name: 'Log a print…' }).click();
	await sheet.getByRole('button', { name: 'Success' }).click();
	await save.click();
	await expect(row(page, slug)).toHaveAttribute('data-s', 'Printed');
	await closePartSheet(again);

	await page.getByRole('link', { name: 'Overview' }).click();
	await expect(page.getByTestId('header-kpi-parts')).toHaveAttribute(
		'aria-label',
		/Parts printed: 1 of 33/
	);
	await expect(page.getByText('Nothing on the printer')).toBeVisible();
	// Overview keeps only the latest change; the full list is on the Activity tab.
	await expect(page.getByTestId('last-change')).toContainText('Olive Owner');
	await expect(page.locator('.activity')).toHaveCount(0);
	await page.getByRole('link', { name: 'All activity' }).click();
	await expect(page).toHaveURL(/\/activity$/);
	await expect(page.locator('.activity')).toContainText('Olive Owner logged a successful print');
	await expect(page.locator('.activity')).toContainText('Olive Owner undid a successful print');
	await expect(page.locator('.activity')).toContainText(`Olive Owner put ${name} on the printer`);
});

test('filament labels do not repeat the material', async ({ page }) => {
	await ownerWithBuild(page, 'labels');
	await expect(page.locator('body')).not.toContainText(/PETG Primary PETG|TPU 95A Accent TPU/);
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	const filter = await openFilter(page);
	await expect(filter.getByRole('button', { name: /filament|PETG|TPU/ })).toHaveText([
		'All filament',
		'Accent PETG',
		'Primary PETG',
		'Primary TPU',
		'Accent TPU'
	]);
});
