import { expect, type Page } from '@playwright/test';

/**
 * Helpers for the one Printers place: the list (`/printers`), a printer's own page
 * (`/printers/<id>`) and the add flow (`/printers/new`). `chapterUrl` is a team's Builds URL.
 * (The file keeps its old name; the Integrations page it served is gone.)
 */

/** Open the Printers list of a team and wait for it to load its printers. */
export async function gotoPrinters(page: Page, chapterUrl: string) {
	await page.goto(`${chapterUrl}/printers`);
	await expect(
		page.getByRole('heading', { level: 2, name: 'Printers', exact: true })
	).toBeVisible();
	await expect(page.getByTestId('autolog-section')).toBeVisible();
	await page.waitForLoadState('networkidle');
}

/** Open the add-a-printer page (the kind chooser) of a team. */
export async function gotoAddPrinter(page: Page, chapterUrl: string) {
	await page.goto(`${chapterUrl}/printers/new`);
	await expect(page.getByTestId('printer-chooser')).toBeVisible();
	await page.waitForLoadState('networkidle');
}

/**
 * Open the add-a-printer page and choose a kind (`option-<id>`: `octoeverywhere` or `manual`).
 * Leaves the form open: its fields are the caller's to fill.
 */
export async function openPrinterForm(page: Page, chapterUrl: string, option: string) {
	await gotoAddPrinter(page, chapterUrl);
	await page.getByTestId(`option-${option}`).click();
	await expect(page.getByTestId('printer-form')).toBeVisible();
}

/** Open a printer's own page from the list by its name (the name link on its card). */
export async function gotoPrinterPage(page: Page, chapterUrl: string, name: string) {
	await gotoPrinters(page, chapterUrl);
	await page.getByTestId('printer-link').filter({ hasText: name }).click();
	await expect(page.getByTestId('printer-settings')).toBeVisible();
	await page.waitForLoadState('networkidle');
}

/** From the printer's page: open the Connection sheet (the edit form). */
export async function openConnectionSheet(page: Page) {
	await page.getByTestId('edit-printer').click();
	const sheet = page.getByTestId('connection-sheet');
	await expect(sheet.getByTestId('printer-form')).toBeVisible();
	return sheet;
}

/**
 * Add a "not connected" printer through the UI: the add page, its kind, a name, Save. Lands on the
 * new printer's page (waited for) and returns its id.
 */
export async function addManualPrinter(page: Page, chapterUrl: string, name: string) {
	await openPrinterForm(page, chapterUrl, 'manual');
	await page.getByLabel('Name', { exact: true }).fill(name);
	await page.getByTestId('pf-save').click();
	await expect(page).toHaveURL(/\/printers\/[^/]+$/);
	await expect(page.getByTestId('printer-settings')).toBeVisible();
	return new URL(page.url()).pathname.split('/').pop()!;
}
