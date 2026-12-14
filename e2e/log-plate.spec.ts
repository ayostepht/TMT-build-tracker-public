import { expect, test } from './fixtures';
import {
	expectHidePrinted,
	keepPrintedVisible,
	ownerWithBuild,
	plateBlock,
	rows,
	setGroupBy
} from './helpers';
import {
	loggablePlates,
	logSheet,
	offers,
	openPartSheet,
	plateMenu,
	plateNo
} from './status-helpers';
import type { Page } from '@playwright/test';

/** Open the Print tab once the page is hydrated: an early click on the link can be lost. */
async function openPrint(page: Page) {
	await page.waitForLoadState('networkidle');
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	await expect(page).toHaveURL(/\/print$/);
	await page.waitForLoadState('networkidle');
}

/**
 * Print tab grouped by Plate; returns the first plate block that still offers Log a print… (from its
 * "more" menu), its number and `open()`, which opens the log sheet through that menu.
 */
async function firstPlateLog(page: Page, buildId: string) {
	await keepPrintedVisible(page, buildId);
	await openPrint(page);
	await expect(page.getByTestId('ready-to-print')).toHaveCount(0);
	await setGroupBy(page, 'plate');
	const first = loggablePlates(page).first();
	await expect(first).toBeVisible();
	const plate = await plateNo(first);
	const block = plateBlock(page, plate);
	return { plate, block, open: () => plateMenu(block, 'plate-log') };
}

test('Log plate printed from a plate group: one-tap Success and undo', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page);
	const { plate, block, open } = await firstPlateLog(page, buildId);
	const more = block.getByTestId('plate-more');

	await open();
	const sheet = logSheet(page);
	await expect(sheet).toBeVisible();
	// Success is preselected, so Save works straight away.
	await expect(sheet.getByRole('button', { name: 'Success' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await expect(sheet).toContainText('printed');
	const save = sheet.getByRole('button', { name: 'Save', exact: true });
	await expect(save).toBeEnabled();
	await save.click();
	await expect(sheet).toBeHidden();
	await expect(page.locator('.toasts')).toContainText(`Logged plate ${plate} · Success`);
	// The plate is done: its heading reads Printed and its menu no longer offers the log.
	await expect(block.getByTestId('plate-status')).toHaveAttribute('data-status', 'Printed');
	await expect.poll(() => offers(more, 'plate-log')).toBe(false);
	await expect(rows(page, 'Printed').first()).toBeVisible();

	// Undo brings the plate back.
	await page.locator('.toasts').getByRole('button', { name: 'Undo' }).click();
	await expect(block.getByTestId('plate-status')).not.toHaveAttribute('data-status', 'Printed');
	await expect.poll(() => offers(more, 'plate-log')).toBe(true);

	await page.getByRole('link', { name: 'Overview' }).click();
	await expect(page.getByTestId('header-kpi-parts')).toHaveAttribute(
		'aria-label',
		/Parts printed: \d+ of 33/
	);
});

test('A plate run shows in the Print log of a part on that plate, tagged with the plate', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page);
	const { plate, open } = await firstPlateLog(page, buildId);
	await open();
	await logSheet(page).getByRole('button', { name: 'Save', exact: true }).click();
	await expect(logSheet(page)).toBeHidden();

	const part = plateBlock(page, plate).locator('[data-s="Printed"]').first();
	const sheet = await openPartSheet(page, (await part.getAttribute('data-id')) as string);
	await expect(sheet.locator('table')).toContainText(new RegExp(`Plate ${plate} · `));
	await expect(sheet).not.toContainText('No prints logged yet');
});

test('A part detail offers Log plate printed and logs the run', async ({ page }) => {
	await ownerWithBuild(page);
	await openPrint(page);
	// Grouped by filament there is no plate heading: the part's sheet carries the plate's own control.
	await setGroupBy(page, 'role');
	const todo = rows(page, 'To print').first();
	const sheet = await openPartSheet(page, (await todo.getAttribute('data-id')) as string);
	const log = sheet.getByRole('button', { name: /^Log a print on plate \d+$/ });
	await expect(log).toBeVisible();
	await log.click();
	await expect(logSheet(page).getByRole('button', { name: 'Success' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
});

test('Choosing Failed does not prefill the plate grams (empty counts as 0 g)', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'failedgrams');
	const { open } = await firstPlateLog(page, buildId);
	await open();
	const sheet = logSheet(page);
	const grams = sheet.getByLabel('Filament used (g)');
	await sheet.getByRole('button', { name: 'Failed', exact: true }).click();
	await expect(grams).toHaveValue('');
	await expect(grams).toHaveAttribute('placeholder', 'optional');
	await expect(sheet).toContainText('Left empty it counts as 0 g');
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(sheet).toBeHidden();
	await expect(rows(page, 'Reprint').first()).toBeVisible();
});

test('a plate printed during this visit stays visible, marked, until reload (Hide printed on)', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'justnow');
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	await setGroupBy(page, 'plate');
	await plateMenu(loggablePlates(page).first(), 'plate-log');
	await logSheet(page).getByRole('button', { name: 'Save', exact: true }).click();
	await expect(logSheet(page)).toBeHidden();
	// The build is now under way, so Printed parts are hidden by default, but not the ones just done.
	await expectHidePrinted(page, true);
	await expect(page.getByTestId('printed-just-now').first()).toBeVisible();
	await page.reload();
	await expect(page.getByTestId('printed-just-now')).toHaveCount(0);
	await expect(rows(page, 'Printed')).toHaveCount(0);
});

test('A fractional slicer estimate prefills a value the field takes, and Save works untouched', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'fraction');
	const { plate } = await firstPlateLog(page, buildId);
	const r = await page.request.patch(`/api/builds/${buildId}/plates/${plate}`, {
		data: { slicerGrams: 162.52 },
		headers: { origin: new URL(page.url()).origin }
	});
	expect(r.ok()).toBe(true);
	await page.reload();
	await page.waitForLoadState('networkidle');
	await setGroupBy(page, 'plate');
	await plateMenu(plateBlock(page, plate), 'plate-log');
	const sheet = logSheet(page);
	await expect(sheet.getByLabel('Filament used (g)')).toHaveValue('162.52');
	await sheet.getByRole('button', { name: 'Success', exact: true }).click();
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(sheet).toBeHidden();
	const v = (await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as {
		runs: { grams: number | null }[];
	};
	expect(v.runs.map((x) => x.grams)).toEqual([162.52]);
});

test('Grams that are not a number keep the sheet open with the message; a decimal comma is accepted', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'badgrams');
	const { open } = await firstPlateLog(page, buildId);
	await open();
	const sheet = logSheet(page);
	const grams = sheet.getByLabel('Filament used (g)');
	const save = sheet.getByRole('button', { name: 'Save', exact: true });
	const msg = sheet.getByText('Enter the grams as a number, 0 or more');
	for (const bad of ['abc', '-5']) {
		await grams.fill(bad);
		await expect(msg).toBeVisible();
		await save.click();
		await expect(sheet).toBeVisible();
		await expect(grams).toBeFocused();
	}
	await grams.fill('162,5');
	await expect(msg).toHaveCount(0);
	await save.click();
	await expect(sheet).toBeHidden();
	const v = (await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as {
		runs: { grams: number | null }[];
	};
	expect(v.runs.map((x) => x.grams)).toEqual([162.5]);
});

test('A one-part-per-run plate taken off the printer after run 1 reads Partly printed, not To print', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'rimstop');
	const headers = { origin: new URL(page.url()).origin };
	const post = (path: string, data: unknown) =>
		page.request.post(`/api/builds/${buildId}/${path}`, { data, headers });
	expect(
		(
			await post('runs', {
				plateNumber: 13,
				partSlug: 'rims-1-4',
				date: '2026-11-03',
				result: 'Success'
			})
		).ok()
	).toBe(true);
	expect((await post('printing', { action: 'start', slugs: ['rims-1-4'] })).ok()).toBe(true);
	expect((await post('printing', { action: 'stop', slugs: ['rims-1-4'] })).ok()).toBe(true);
	const v = (await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as {
		state: Record<string, { status: string; startedAt: string | null }>;
	};
	expect(v.state['rims-1-4']).toMatchObject({ status: 'Printing', startedAt: null });

	// The page loaded before the API calls above: reload so the client holds the new state.
	await page.reload();
	await keepPrintedVisible(page, buildId);
	await openPrint(page);
	await setGroupBy(page, 'plate');
	await expect(plateBlock(page, 13).getByTestId('plate-status')).toHaveAttribute(
		'data-status',
		'Partly printed'
	);
});
