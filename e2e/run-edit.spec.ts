import { expect, test } from './fixtures';
import { keepPrintedVisible, ownerWithBuild, row, rowName, rows, shot, SHOTS_ON } from './helpers';
import { offers, openSheetOf, partBadge, plateMenu, printLog } from './status-helpers';

test.use({ viewport: { width: 390, height: 844 } });

test('a past print log can be edited or deleted and part statuses follow', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'runedit');
	await keepPrintedVisible(page, buildId);
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	await expect(page).toHaveURL(/\/print$/);
	const parts = rows(page);
	const slugA = (await parts.nth(0).getAttribute('data-id')) as string;
	const nameA = await rowName(parts.nth(0));
	const slugB = (await parts.nth(1).getAttribute('data-id')) as string;

	const logSheet = page.getByRole('dialog', { name: /Log print/ });
	const editSheet = page.getByRole('dialog', { name: 'Edit print log' });

	async function logOnPart(slug: string, result: string, grams?: string) {
		// The part's log lives in its details sheet.
		const sheet = await openSheetOf(row(page, slug));
		await sheet.getByRole('button', { name: 'Log a print…' }).click();
		await expect(logSheet).toBeVisible();
		await logSheet.getByRole('button', { name: result, exact: true }).click();
		if (grams) await logSheet.getByLabel('Filament used (g)').fill(grams);
		await logSheet.getByRole('button', { name: 'Save' }).click();
		await expect(logSheet).toBeHidden();
	}

	// Mistaken Success on part A -> Printed, then delete the log from the edit sheet.
	await logOnPart(slugA, 'Success');
	await expect(row(page, slugA)).toHaveAttribute('data-s', 'Printed');
	const sheetA = await openSheetOf(row(page, slugA));
	await expect(printLog(sheetA).locator('tbody tr')).toHaveCount(1);

	await sheetA.getByRole('button', { name: 'Edit entry' }).click();
	await expect(editSheet).toBeVisible();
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
	await expect(editSheet.getByRole('button', { name: 'Success', exact: true })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await editSheet.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(editSheet).toContainText(`Delete this log? ${nameA} goes back to To print.`);
	// The inline confirmation takes focus (on the safe button); Escape cancels it, not the sheet.
	const confirm = editSheet.getByRole('alertdialog', { name: 'Confirm delete' });
	await expect(confirm.getByRole('button', { name: 'Keep it' })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(editSheet).toBeVisible();
	await expect(confirm).toBeHidden();
	await expect(editSheet.getByRole('button', { name: 'Delete', exact: true })).toBeFocused();
	await editSheet.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(confirm.getByRole('button', { name: 'Keep it' })).toBeFocused();
	await editSheet.getByRole('button', { name: 'Delete log' }).click();
	await expect(editSheet).toBeHidden();
	await expect(row(page, slugA)).toHaveAttribute('data-s', 'To print');
	await expect(printLog(sheetA).locator('tbody tr')).toHaveCount(0);

	// Editing grams and note on another log changes the values only.
	await logOnPart(slugB, 'Failed', '10');
	await expect(row(page, slugB)).toHaveAttribute('data-s', 'Reprint');
	const sheetB = await openSheetOf(row(page, slugB));
	await sheetB.getByRole('button', { name: 'Edit entry' }).click();
	await expect(editSheet).toBeVisible();
	await editSheet.getByLabel('Filament used (g)').fill('77');
	await editSheet.getByLabel('Notes').fill('Stringy');
	await editSheet.getByRole('button', { name: 'Save' }).click();
	await expect(editSheet).toBeHidden();
	const log = printLog(sheetB).locator('tbody tr');
	await expect(log).toHaveCount(1);
	await expect(log).toContainText('77');
	await expect(log).toContainText('Stringy');
	await expect(row(page, slugB)).toHaveAttribute('data-s', 'Reprint');

	// Changing the result to Success prints the part.
	await sheetB.getByRole('button', { name: 'Edit entry' }).click();
	await editSheet.getByRole('button', { name: 'Success', exact: true }).click();
	await editSheet.getByRole('button', { name: 'Save' }).click();
	await expect(editSheet).toBeHidden();
	await expect(row(page, slugB)).toHaveAttribute('data-s', 'Printed');
});

test('plate History on the Print tab shows the runs and deletes one after an in-app confirmation', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'platehistory');
	await keepPrintedVisible(page, buildId);
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	// Plate is the default grouping; on a phone the Group by control lives in the Filter sheet.
	const head = page.locator('section[id^="plate-"]').first();
	const plate = ((await head.getAttribute('id')) as string).replace('plate-', '');
	const more = head.getByTestId('plate-more');
	// The history is an item of the plate's "more" menu: none while nothing is logged.
	expect(await offers(more, 'plate-history-toggle')).toBe(false);

	// A failed and a successful run on the plate.
	await plateMenu(head, 'plate-log');
	const sheet = page.getByRole('dialog');
	await sheet.getByRole('button', { name: 'Failed', exact: true }).click();
	await sheet.getByLabel('Notes').fill('Lifted at the corner');
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(sheet).toBeHidden();
	await plateMenu(head, 'plate-log');
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(sheet).toBeHidden();

	// The menu item names the count, and says Hide once the panel is open.
	const historyItem = async () => {
		await more.click();
		const text = await page.getByTestId('plate-history-toggle').innerText();
		await page.keyboard.press('Escape');
		return text.trim();
	};
	await expect.poll(historyItem).toBe('Print history (2)');
	const panel = page.getByTestId(`plate-history-${plate}`);
	await expect(panel).toHaveCount(0);
	await plateMenu(head, 'plate-history-toggle');
	await expect(panel).toBeVisible();
	await expect.poll(historyItem).toBe('Hide print history');
	const table = panel.locator('table').first();
	await expect(table.locator('tbody tr')).toHaveCount(2);
	await expect(table).toContainText('Failed');
	await expect(table).toContainText('Success');
	await expect(table).toContainText('Lifted at the corner');
	const noScroll = () =>
		page.evaluate(
			() => document.documentElement.scrollWidth <= document.documentElement.clientWidth
		);
	expect(await noScroll()).toBe(true);
	const SHOTS = 'run-edit';
	if (SHOTS_ON) {
		await head.scrollIntoViewIfNeeded();
		await page.evaluate(() => window.scrollBy(0, 150));
		await shot(page, `${SHOTS}/history-390-light.png`);
	}

	// Delete: asks inside the app (no browser confirm), then the run is gone.
	let nativeDialog = false;
	page.on('dialog', (d) => {
		nativeDialog = true;
		void d.dismiss();
	});
	await table.getByRole('button', { name: 'Delete entry' }).first().click();
	const alert = page.getByRole('alertdialog', { name: 'Confirm delete' });
	await expect(alert).toBeVisible();
	await expect(alert).toContainText('Delete this log?');
	if (SHOTS_ON) await shot(page, `${SHOTS}/delete-confirm-390-light.png`);
	await alert.getByRole('button', { name: 'Keep it' }).click();
	await page
		.getByRole('dialog')
		.getByRole('button', { name: 'Cancel', exact: true })
		.last()
		.click();
	await expect(page.getByRole('dialog')).toBeHidden();
	await expect(table.locator('tbody tr')).toHaveCount(2);
	await table.getByRole('button', { name: 'Delete entry' }).first().click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Delete log' }).click();
	await expect(page.getByRole('dialog')).toBeHidden();
	await expect(table.locator('tbody tr')).toHaveCount(1);
	expect(nativeDialog).toBe(false);
	// Hiding the panel brings the count back into the menu item.
	await plateMenu(head, 'plate-history-toggle');
	await expect(panel).toHaveCount(0);
	await expect.poll(historyItem).toBe('Print history (1)');

	if (SHOTS_ON) {
		await page.setViewportSize({ width: 1440, height: 900 });
		// The panel was hidden above: open it again for the picture.
		await plateMenu(head, 'plate-history-toggle');
		await expect(panel).toBeVisible();
		const table1440 = panel.locator('table').first();
		await shot(page, `${SHOTS}/history-1440-light.png`);
		await table1440.getByRole('button', { name: 'Delete entry' }).first().click();
		await expect(page.getByRole('alertdialog')).toBeVisible();
		await shot(page, `${SHOTS}/delete-confirm-1440-light.png`);
	}
});

test('sheets are labelled and give focus back; the status control is a keyboard group', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'sheetfocus');
	await keepPrintedVisible(page, buildId);
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	await expect(page).toHaveURL(/\/print$/);

	// Filter sheet (phone): labelled, Escape returns focus to the Filter button.
	const filterBtn = page.getByTestId('print-filter-open');
	await filterBtn.click();
	await expect(page.getByRole('dialog', { name: 'Filter parts' })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog', { name: 'Filter parts' })).toBeHidden();
	await expect(filterBtn).toBeFocused();

	// Status badge: a menu button named by the part and its status (text, not colour alone),
	// operable with the keyboard: open, arrow, Enter picks; Escape closes and returns focus.
	// (a part's status badge lives in its details sheet now)
	const first = rows(page).first();
	const partSheet = await openSheetOf(first);
	const badge = partBadge(partSheet);
	await expect(badge).toHaveAttribute('aria-haspopup', 'menu');
	await expect(badge).toHaveAttribute('aria-expanded', 'false');
	await expect(badge).toHaveAccessibleName(/ status: To print\. Change status$/);
	await expect(badge).toHaveText(/To print/);
	await badge.focus();
	await page.keyboard.press('Enter');
	const menu = page.getByTestId('status-menu');
	await expect(menu).toBeVisible();
	await expect(badge).toHaveAttribute('aria-expanded', 'true');
	await expect(menu.getByRole('menuitemradio', { name: 'To print', checked: true })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();
	await expect(badge).toBeFocused();
	await page.keyboard.press('Enter');
	await page.keyboard.press('ArrowDown');
	await expect(menu.getByRole('menuitemradio', { name: 'Printing' })).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(menu).toBeHidden();
	await expect(badge).toHaveAttribute('data-status', 'Printing');
	await expect(badge).toBeFocused();

	// Log sheet: labelled, Escape returns focus to the button that opened it.
	const opener = partSheet.getByRole('button', { name: 'Log a print…' });
	await opener.focus();
	await page.keyboard.press('Enter');
	const sheet = page.getByRole('dialog', { name: /^Log print/ });
	await expect(sheet).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(sheet).toBeHidden();
	await expect(opener).toBeFocused();
});
