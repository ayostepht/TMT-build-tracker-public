import { expect, test } from './fixtures';
import { invite, joinViaInvite, ownerWithBuild, uniqueEmail } from './helpers';

// Print planner 3a: a printer's attended hours ("Hours" in its settings, on the printer's own page; the
// list's card shows the summary). Editors set it, viewers read the summary only. Printers are "Not connected" ones: nothing is contacted.

test('an editor sets a printer schedule, it survives a reload, a viewer only reads it', async ({
	page,
	browser
}) => {
	test.setTimeout(150_000);
	const { buildId, chapterUrl } = await ownerWithBuild(page, 'sched');
	const org = (
		(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
			organizationId: string;
		}
	).organizationId;
	const origin = new URL(page.url()).origin;
	const made = await page.request.post('/api/printers', {
		data: { organizationId: org, name: 'Bench printer', kind: 'manual' },
		headers: { origin }
	});
	expect(made.ok()).toBe(true);
	const printerId = ((await made.json()) as { printer: { id: string } }).printer.id;

	await page.goto(`${chapterUrl}/printers`);
	const listCard = page.getByTestId('printer-card').filter({ hasText: 'Bench printer' });
	await expect(listCard.getByTestId('schedule-summary')).toContainText('No schedule set');
	await expect(listCard.getByTestId('schedule-summary')).toContainText(
		'counts as always attended, so plates may be planned overnight'
	);
	// Hours are set on the printer's own page.
	await listCard.getByTestId('printer-link').click();
	const card = page.getByTestId('printer-settings');
	await expect(card.getByTestId('schedule-summary')).toHaveText('No schedule set');
	await expect(card.getByTestId('schedule-open')).toContainText('Hours');
	await card.getByTestId('schedule-open').click();
	const sheet = page.getByTestId('schedule-sheet');
	await expect(sheet).toBeVisible();
	// The zone starts from the browser; it is editable.
	await expect(sheet.getByTestId('schedule-tz')).not.toHaveValue('');
	await sheet.getByTestId('schedule-tz').fill('America/Chicago');

	// Invalid: a window with no day, nothing saved.
	await sheet.getByTestId('schedule-add').click();
	await sheet.getByTestId('schedule-day-1').click(); // off (the default is Mon-Fri)
	for (const d of [2, 3, 4, 5]) await sheet.getByTestId(`schedule-day-${d}`).click();
	await sheet.getByTestId('schedule-save').click();
	await expect(sheet.getByTestId('schedule-error')).toContainText('pick at least one day');

	// Weekdays 07:00-08:00 and 18:00-22:00.
	for (const d of [1, 2, 3, 4, 5]) await sheet.getByTestId(`schedule-day-${d}`).click();
	await sheet.getByTestId('schedule-start').fill('07:00');
	await sheet.getByTestId('schedule-end').fill('08:00');
	await sheet.getByTestId('schedule-add').click();
	await sheet.getByTestId('schedule-window').nth(1).getByTestId('schedule-start').fill('18:00');
	await sheet.getByTestId('schedule-window').nth(1).getByTestId('schedule-end').fill('22:00');
	await sheet.getByTestId('plan-tpu').locator('[data-value="yes"]').click();
	await sheet.getByTestId('schedule-save').click();
	await expect(sheet).toBeHidden();
	await expect(card.getByTestId('schedule-summary')).toHaveText(
		'Weekdays 07:00–08:00, 18:00–22:00'
	);
	// Closing the sheet puts focus back on the Hours line that opened it.
	await expect(card.getByTestId('schedule-open')).toBeFocused();

	await page.reload();
	await expect(page.getByTestId('schedule-summary')).toHaveText(
		'Weekdays 07:00–08:00, 18:00–22:00'
	);
	// ... and the list's card shows the same summary.
	await page.goto(`${chapterUrl}/printers`);
	await expect(
		page
			.getByTestId('printer-card')
			.filter({ hasText: 'Bench printer' })
			.getByTestId('schedule-summary')
	).toHaveText('Weekdays 07:00–08:00, 18:00–22:00');

	// The server refuses bad input too.
	const bad = await page.request.put(`/api/printers/${printerId}/schedule`, {
		data: { schedule: { tz: 'Mars/Olympus', windows: [] } },
		headers: { origin }
	});
	expect(bad.status()).toBe(400);

	// A viewer sees the summary and no button; the API refuses the write.
	const viewerEmail = uniqueEmail('sched-viewer');
	const link = await invite(page, viewerEmail, 'viewer');
	const v = await joinViaInvite(browser, link, 'Vera Viewer', viewerEmail);
	await v.page.goto(`${chapterUrl}/printers`);
	const vcard = v.page.getByTestId('printer-card').filter({ hasText: 'Bench printer' });
	await expect(vcard.getByTestId('schedule-summary')).toHaveText(
		'Weekdays 07:00–08:00, 18:00–22:00'
	);
	await expect(vcard.getByTestId('schedule-open')).toHaveCount(0);
	await vcard.getByTestId('printer-link').click();
	const vsettings = v.page.getByTestId('printer-settings');
	await expect(vsettings.getByTestId('schedule-summary')).toHaveText(
		'Weekdays 07:00–08:00, 18:00–22:00'
	);
	await expect(vsettings.getByTestId('schedule-open')).toHaveCount(0);
	const put = await v.page.request.put(`/api/printers/${printerId}/schedule`, {
		data: { schedule: null },
		headers: { origin }
	});
	expect(put.status()).toBe(403);
	await v.context.close();
});
