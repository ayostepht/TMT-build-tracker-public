import { expect, test } from './fixtures';
import {
	invite,
	joinViaInvite,
	ownerWithBuild,
	plateBlock,
	rows,
	setGroupBy,
	uniqueEmail
} from './helpers';
import { chooseStatus, plateMenu, toPrintPlates } from './status-helpers';
import type { Page } from '@playwright/test';

// r49 tracking: a "Not connected" printer in "Where is it printing?", the Printer select in the log
// sheet (prefilled from where the plate was started) and the quiet "Connect a printer" hint.

async function orgOf(page: Page, buildId: string) {
	return (
		(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
			organizationId: string;
		}
	).organizationId;
}
async function addManual(page: Page, org: string, name: string) {
	const r = await page.request.post('/api/printers', {
		data: { organizationId: org, name, kind: 'manual' },
		headers: { origin: new URL(page.url()).origin }
	});
	expect(r.ok()).toBe(true);
}
// The first plate still to print, and the first plate that is printing (its status menu opens
// the log sheet through "Printed").
const plateBadge = (page: Page) => toPrintPlates(page).first().getByTestId('plate-more');
const printingPlate = (page: Page) =>
	page
		.locator('section[id^="plate-"]')
		.filter({ has: page.locator('[data-testid="plate-status"][data-status="Printing"]') })
		.first();
async function openLog(page: Page) {
	// "Log result" is the heading's primary action while a plate is on the printer.
	await printingPlate(page).getByTestId('plate-log-result').click();
}

test('with no printer there is no dialog, and the hint links to the add-a-printer page and can be dismissed', async ({
	page,
	browser
}) => {
	test.setTimeout(150_000);
	const { buildId, chapterUrl } = await ownerWithBuild(page, 'hint');
	await page.goto(`/builds/${buildId}/print`);
	await setGroupBy(page, 'plate');
	const hint = page.getByTestId('printer-hint');
	await expect(hint).toBeVisible();
	await expect(hint).toContainText('Connect a printer to follow prints automatically');
	await expect(page.getByTestId('printer-hint-link')).toHaveAttribute(
		'href',
		/\/teams\/[^/]+\/printers\/new$/
	);

	// No printer at all: Printing starts the plate directly.
	await chooseStatus(plateBadge(page), 'Printing');
	await expect(page.getByTestId('where-printing')).toHaveCount(0);
	await expect(rows(page, 'Printing').first()).toBeVisible();

	await page.goto(`/builds/${buildId}/files`);
	await expect(hint).toBeVisible();
	await page.getByTestId('printer-hint-link').click();
	await expect(page).toHaveURL(/\/teams\/[^/]+\/printers\/new$/);
	await expect(page.getByTestId('printer-chooser')).toBeVisible();

	await page.goto(`/builds/${buildId}/print`);
	await expect(hint).toBeVisible();
	await hint.getByRole('button', { name: 'Dismiss' }).click();
	await expect(hint).toBeHidden();
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(hint).toHaveCount(0);
	await page.goto(`/builds/${buildId}/files`);
	await page.waitForLoadState('networkidle');
	await expect(hint).toHaveCount(0);

	// A viewer never sees it.
	await page.goto(chapterUrl);
	const viewerEmail = uniqueEmail('hintviewer');
	const link = await invite(page, viewerEmail, 'viewer');
	const v = await joinViaInvite(browser, link, 'Vera Viewer', viewerEmail);
	try {
		await v.page.goto(`/builds/${buildId}/print`);
		await v.page.waitForLoadState('networkidle');
		await expect(v.page.getByTestId('printer-hint')).toHaveCount(0);
		await v.page.goto(`/builds/${buildId}/files`);
		await v.page.waitForLoadState('networkidle');
		await expect(v.page.getByTestId('printer-hint')).toHaveCount(0);
	} finally {
		await v.context.close();
	}
});

test('a not-connected printer: dialog, no confirm prompt, prefilled log, saved name; Not set saves null', async ({
	page
}) => {
	test.setTimeout(180_000);
	const { buildId } = await ownerWithBuild(page, 'manual');
	const org = await orgOf(page, buildId);
	await addManual(page, org, 'Garage printer');

	await page.goto(`/builds/${buildId}/print`);
	await setGroupBy(page, 'plate');
	// The hint is for workspaces with no printer at all.
	await expect(page.getByTestId('printer-hint')).toHaveCount(0);

	const firstPlate = ((await toPrintPlates(page).first().getAttribute('id')) as string).replace(
		'plate-',
		''
	);
	await chooseStatus(plateBadge(page), 'Printing');
	const dlg = page.getByTestId('where-printing');
	await expect(dlg).toBeVisible();
	await expect(dlg).toContainText('Garage printer');
	await expect(dlg).toContainText('not connected');
	await expect(dlg.getByTestId('where-none')).toBeVisible();
	await expect(dlg).toContainText('Somewhere else');
	await dlg.getByTestId('where-confirm').click();
	await expect(dlg).toBeHidden();
	await expect(rows(page, 'Printing').first()).toBeVisible();
	// A manual printer never reports a job: no follow-up question and no live block.
	await expect(page.getByTestId('expected-confirm')).toHaveCount(0);
	await expect(page.getByTestId('printer-hint')).toHaveCount(0);

	// The log sheet prefills the printer the plate was started on; the run keeps its name.
	await openLog(page);
	const sheet = page.getByRole('dialog');
	await expect(sheet.getByTestId('log-printer')).toHaveValue('Garage printer');
	await sheet.getByRole('button', { name: 'Success', exact: true }).click();
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(sheet).toBeHidden();
	await plateMenu(plateBlock(page, firstPlate), 'plate-history-toggle');
	const table = page.getByTestId(`plate-history-${firstPlate}`).locator('table').first();
	await expect(table).toContainText('Garage printer');

	// The activity sentences name the printer too.
	await page.getByRole('link', { name: 'Activity', exact: true }).click();
	await expect(page.locator('body')).toContainText('on Garage printer');

	// "Somewhere else" starts plainly; the log sheet offers the printer but is not prefilled.
	await page.goto(`/builds/${buildId}/print`);
	await setGroupBy(page, 'plate');
	await chooseStatus(plateBadge(page), 'Printing');
	await expect(dlg).toBeVisible();
	await dlg.getByTestId('where-none').check();
	await dlg.getByTestId('where-confirm').click();
	await expect(dlg).toBeHidden();
	await openLog(page);
	await expect(sheet.getByTestId('log-printer')).toHaveValue('');
	await sheet.getByRole('button', { name: 'Success', exact: true }).click();
	// Choosing the printer by hand works too, and Not set clears it again.
	await sheet.getByTestId('log-printer').selectOption('Garage printer');
	await sheet.getByTestId('log-printer').selectOption('');
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(sheet).toBeHidden();
	const runs = (await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as {
		runs: { printer: string | null }[];
	};
	const saved = runs.runs.map((r) => r.printer);
	expect(saved).toHaveLength(2);
	expect(saved).toContain('Garage printer');
	expect(saved).toContain(null);
});
