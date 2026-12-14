import { expect, type Locator, type Page, type Response } from '@playwright/test';
import { row } from './helpers';

/**
 * Open a status badge or menu button and pick one of its status items: the Overview's `plate-status`
 * badge, the Print tab's plate "more" button (`plate-more`) or a part's `part-status` badge (inside
 * its details sheet, see `openPartSheet`).
 */
export async function chooseStatus(badge: Locator, status: string) {
	await badge.click();
	await badge.page().getByTestId(`status-option-${status}`).click();
}

/**
 * Open a status badge and click one of the actions below its statuses ("Print some parts…",
 * "Print some pieces…": `plate-print-some`, `plate-print-some-pieces`, `part-print-some`).
 */
export async function chooseExtra(badge: Locator, testid: string) {
	await badge.click();
	await badge.page().getByTestId('status-menu').getByTestId(testid).click();
}

/**
 * Is the action offered in the badge's menu? Opens the menu, looks, closes it again (Escape). A viewer's
 * badge is a plain label with no menu: nothing is offered. Poll it: `expect.poll(() => offers(...))`.
 */
export async function offers(badge: Locator, testid: string): Promise<boolean> {
	// A viewer has no menu button (`plate-more`) or a plain badge: nothing is offered.
	if (!(await badge.count()) || (await badge.getAttribute('aria-haspopup')) !== 'menu')
		return false;
	const page = badge.page();
	await badge.click();
	const menu = page.getByTestId('status-menu');
	await expect(menu).toBeVisible();
	const found = (await menu.getByTestId(testid).count()) > 0;
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();
	return found;
}

/** Pick an item of a plate's "more" menu on the Print tab (`plate-log`, `plate-skip`, `plate-plan`, `plate-history-toggle`, ...). */
export async function plateMenu(block: Locator, testid: string) {
	await block.getByTestId('plate-more').click();
	await block.page().getByTestId('status-menu').getByTestId(testid).click();
}

/** The plate blocks on the Print tab (grouped by Plate) that are still To print, Partly printed or Reprint: they offer "Log a print…". */
export function loggablePlates(page: Page) {
	return page.locator('section[id^="plate-"]').filter({
		has: page.locator(
			'[data-testid="plate-status"]:not([data-status="Printed"]):not([data-status="Printing"])'
		)
	});
}

/** The plate blocks on the Print tab (grouped by Plate) whose state word is To print: each offers the primary Start button. */
export function toPrintPlates(page: Page) {
	return page
		.locator('section[id^="plate-"]')
		.filter({ has: page.locator('[data-testid="plate-status"][data-status="To print"]') });
}

/** The plate number of a plate block (its `plate-N` id). */
export async function plateNo(block: Locator): Promise<string> {
	return ((await block.getAttribute('id')) ?? '').replace('plate-', '');
}

/**
 * Open a part's details sheet from its row on the Print tab and return it. A part with pieces first
 * expands its tick boxes (the row is the toggle) and then opens the sheet from "Guide and files";
 * a part without pieces opens the sheet directly. Close it with `closePartSheet`.
 */
export async function openPartSheet(page: Page, slug: string): Promise<Locator> {
	return openSheetOf(row(page, slug));
}

/** `openPartSheet` for a part row you already hold (a part listed under two plates has two rows). */
export async function openSheetOf(r: Locator): Promise<Locator> {
	const sheet = r.getByTestId('part-details');
	// Already open (a spec that opens it twice): keep it. Another part's sheet is closed first.
	if (await sheet.isVisible()) return sheet;
	await closeSheets(r.page());
	const btn = r.getByRole('button', { name: /^Details for / });
	const expanded = await btn.getAttribute('aria-expanded');
	if (expanded === 'false') await btn.click();
	if (expanded !== null) await r.getByRole('button', { name: 'Guide and files' }).click();
	else await btn.click();
	await expect(sheet).toBeVisible();
	return sheet;
}

/** Close a part's details sheet with its Close button. */
export async function closePartSheet(sheet: Locator) {
	await sheet.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(sheet).toBeHidden();
}

/** The status badge of the part whose row is `r`: opens the part's details sheet (the badge lives there). */
export async function badgeOf(r: Locator): Promise<Locator> {
	return partBadge(await openSheetOf(r));
}

/** Close every part details sheet that is open (a modal over the page: its toasts and rows are out of reach). */
export async function closeSheets(page: Page) {
	const open = page.getByTestId('part-details').and(page.locator('[open]'));
	while (await open.count()) await closePartSheet(open.first());
}

/** The "Print log" section of a part's details sheet (the sheet's piece table has rows too). */
export function printLog(sheet: Locator) {
	return sheet
		.locator('section')
		.filter({ has: sheet.page().getByRole('heading', { name: 'Print log' }) });
}

/** The part's status badge in its (open) details sheet. */
export function partBadge(sheet: Locator) {
	return sheet.getByTestId('part-status');
}

/** Open a part's sheet, choose its status, close the sheet again (a pick that opens a dialog of its own: do it by hand). */
export async function setPartStatus(page: Page, slug: string, status: string) {
	const sheet = await openPartSheet(page, slug);
	await chooseStatus(partBadge(sheet), status);
	if (await sheet.isVisible()) await closePartSheet(sheet);
}

/**
 * The log sheet (Finish & log, Log a print, Log print, Edit print log). A part's details sheet can be
 * open underneath it, so `getByRole('dialog')` alone is ambiguous: use this one.
 */
export function logSheet(page: Page) {
	return page.getByRole('dialog', { name: /^(Finish|Log|Edit print log)/ });
}

/** "Where is it printing?": the dialog behind choosing Printing when a printer is connected. */
export async function confirmWhere(page: Page, printer: 'none' | 'first' = 'none') {
	const dlg = page.getByTestId('where-printing');
	await expect(dlg).toBeVisible();
	if (printer === 'none') await dlg.getByTestId('where-none').check();
	await dlg.getByTestId('where-confirm').click();
	await expect(dlg).toBeHidden();
}

/**
 * "Where is it printing?" > the first printer: waits until the start and the printer's expectation
 * (`POST /api/printers/:id/expect`) are saved and the page has reloaded the jobs. A job that already
 * runs when the expectation lands is linked at once (no confirm), so a mock printer must not start
 * its job before this returns.
 */
export async function confirmOnPrinter(page: Page) {
	// `waitForLoadState('networkidle')` cannot be the signal: it is sticky once the document reached
	// it, so it returns at once on a fast machine. The page's own follow-up is the job refetch that
	// comes after the expectation is saved (it links a job that already runs), so wait for that.
	let expectOk: boolean | null = null;
	const reloaded = new Promise<void>((resolve) => {
		const onResponse = (r: Response) => {
			const path = new URL(r.url()).pathname;
			if (r.request().method() === 'POST' && /^\/api\/printers\/[^/]+\/expect$/.test(path)) {
				expectOk = r.ok();
			} else if (
				expectOk !== null &&
				r.request().method() === 'GET' &&
				/^\/api\/builds\/[^/]+\/printer-jobs$/.test(path)
			) {
				page.off('response', onResponse);
				resolve();
			}
		};
		page.on('response', onResponse);
	});
	await confirmWhere(page, 'first');
	await reloaded;
	expect(expectOk).toBe(true);
}
