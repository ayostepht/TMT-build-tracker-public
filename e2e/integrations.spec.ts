import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { invite, joinViaInvite, ownerWithBuild, uniqueEmail, shot, SHOTS_ON } from './helpers';
import {
	addManualPrinter,
	gotoAddPrinter,
	gotoPrinterPage,
	gotoPrinters,
	openConnectionSheet,
	openPrinterForm
} from './integrations-helpers';

/**
 * Adding and editing printers on the one Printers place (the Integrations page was merged into it:
 * the list, one page per printer and the add flow at /printers/new). A printer is reached through
 * an OctoEverywhere link or is not connected at all. Link printers are saved DISABLED and never
 * tested: a link is a made-up name that must never be looked up or dialled by the suite.
 */
const LINK = 'https://shared-e2eintegr12345678.octoeverywhere.com';

const CARDS = ['octoeverywhere', 'manual'];

test('the chooser renders every option from the options endpoint with its two labels', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const { chapterUrl } = await ownerWithBuild(page, 'ig-chooser');
	await gotoPrinters(page, chapterUrl);
	// No printers yet: the empty state leads to the add page. Nothing about addresses on your own
	// network or Spoolman on the hosted site.
	await expect(page.getByTestId('printers-empty')).toBeVisible();
	await expect(page.getByTestId('hosted-note')).toHaveCount(0);
	await expect(page.getByTestId('team-spoolman')).toHaveCount(0);
	await page.getByTestId('add-printer').click();
	await expect(page).toHaveURL(/\/printers\/new$/);
	const chooser = page.getByTestId('printer-chooser');
	await expect(chooser).toBeVisible();
	await expect(chooser.getByRole('heading', { level: 3 })).toHaveText([
		'Through OctoEverywhere',
		'Not connected'
	]);
	for (const id of CARDS) await expect(page.getByTestId(`option-${id}`)).toBeVisible();
	await expect(chooser.locator('button[data-testid^="option-"]')).toHaveCount(CARDS.length);

	// No row is tagged Experimental (the link form tags the unverified printer types itself).
	await expect(chooser.getByTestId('experimental-tag')).toHaveCount(0);
	await expect(chooser.getByTestId('experimental-note')).toHaveCount(0);
	await expect(chooser.getByTestId('issues-link')).toHaveCount(0);
	for (const id of CARDS) {
		const row = page.getByTestId(`option-${id}`);
		await expect(row).toBeEnabled();
		await expect(row.getByTestId('hosted-label')).toHaveCount(0);
		await expect(row.getByTestId('verified-label')).toHaveCount(0);
	}
	// Short descriptions.
	await expect(page.getByTestId('option-octoeverywhere')).toContainText(
		'For Elegoo, Klipper or OctoPrint, from anywhere'
	);
	await expect(page.getByTestId('option-manual')).toContainText('A name only, for logging by hand');
	// Compact two-line rows (name over its short description): 44 px minimum, at most 64 px.
	const heights = async () =>
		Promise.all(
			CARDS.map(async (id) => (await page.getByTestId(`option-${id}`).boundingBox())!.height)
		);
	for (const h of await heights()) {
		expect(h).toBeGreaterThanOrEqual(44);
		expect(h).toBeLessThanOrEqual(64);
	}
	await shot(page, 'r49-shots-integrations/chooser-390-light.png', { fullPage: true });
	await page.setViewportSize({ width: 1440, height: 900 });
	for (const h of await heights()) {
		expect(h).toBeGreaterThanOrEqual(44);
		expect(h).toBeLessThanOrEqual(64);
	}
	// The whole chooser fits one desktop screen.
	const box = (await chooser.boundingBox())!;
	expect(box.y + box.height).toBeLessThanOrEqual(900);
	await page.setViewportSize({ width: 390, height: 844 });
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	// The back link leads to the list.
	await page.getByRole('link', { name: 'Printers', exact: true }).last().click();
	await expect(page).toHaveURL(/\/printers$/);
});

test('choosing an option shows only its fields and its setup steps', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const { chapterUrl } = await ownerWithBuild(page, 'ig-forms');
	await gotoAddPrinter(page, chapterUrl);
	const has = async (...ids: string[]) => {
		for (const id of ids) await expect(page.getByTestId(id), id).toHaveCount(1);
	};
	const hasNot = async (...ids: string[]) => {
		for (const id of ids) await expect(page.getByTestId(id), id).toHaveCount(0);
	};
	const steps = async (guide: RegExp) => {
		const n = await page.getByTestId('pf-steps').locator('li').count();
		expect(n).toBeGreaterThanOrEqual(3);
		expect(n).toBeLessThanOrEqual(5);
		await expect(page.getByTestId('pf-guide')).toHaveAttribute(
			'href',
			/^https:\/\/github\.com\/.+\/docs\/guides\/printers\.md#/
		);
		await expect(page.getByTestId('pf-guide')).toHaveAttribute('href', guide);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			390
		);
	};
	const open = async (id: string) => {
		await page.getByTestId(`option-${id}`).click();
		await expect(page.getByTestId('printer-form')).toBeVisible();
	};
	// Cancel in the form goes back to the kinds.
	const cancel = async () => {
		await page.getByTestId('printer-form').getByRole('button', { name: 'Cancel' }).click();
		await expect(page.getByTestId('printer-chooser')).toBeVisible();
	};

	// OctoEverywhere: one card, a "Printer type" select inside, no address or port.
	await open('octoeverywhere');
	const type = page.getByTestId('pf-link-type');
	await expect(type.locator('option')).toHaveText(['Elegoo', 'Klipper', 'OctoPrint']);
	await has('pf-shareLink', 'pf-camera-via-link');
	await hasNot('pf-host', 'pf-port', 'pf-camera-url', 'pf-discover', 'pf-apiKey', 'pf-mainboardId');
	await expect(page.getByTestId('pf-shareLink')).toHaveAttribute('required', '');
	await steps(/#through-an-octoeverywhere-shared-link$/);
	await shot(page, 'r49-shots-integrations/form-octoeverywhere-elegoo-390-light.png', {
		fullPage: true
	});
	await hasNot('pf-experimental'); // Elegoo has been run on a real printer
	await type.selectOption({ label: 'Klipper' });
	await has('pf-shareLink', 'pf-apiKey');
	await hasNot('pf-experimental'); // Klipper through a link has been run on a real printer
	await expect(page.getByTestId('pf-apiKey')).not.toHaveAttribute('required', '');
	await steps(/#klipper-moonraker-through-an-octoeverywhere-shared-link$/);
	await shot(page, 'r49-shots-integrations/form-octoeverywhere-klipper-390-light.png', {
		fullPage: true
	});
	await type.selectOption({ label: 'OctoPrint' });
	await has('pf-experimental');
	await expect(page.getByTestId('pf-experimental')).toContainText('Experimental');
	await expect(page.getByTestId('pf-experimental').getByRole('link')).toHaveAttribute(
		'href',
		/\/issues\/new\?template=printer-report\.yml$/
	);
	await expect(page.getByTestId('pf-apiKey')).toHaveAttribute('required', '');
	await steps(/#octoprint-through-an-octoeverywhere-shared-link$/);
	await hasNot('pf-host');
	await cancel();

	await open('manual');
	await hasNot(
		'pf-host',
		'pf-port',
		'pf-test',
		'pf-camera',
		'pf-shareLink',
		'pf-apiKey',
		'pf-kind',
		'pf-enabled'
	);
	await expect(page.getByLabel('Model (optional)')).toBeVisible();
	await steps(/#a-printer-that-is-not-connected$/);
	await shot(page, 'r49-shots-integrations/form-manual-390-light.png', { fullPage: true });
	await cancel();
});

async function orgOf(page: Page, buildId: string): Promise<string> {
	const r = await page.request.get(`/api/builds/${buildId}/printer-jobs`);
	return ((await r.json()) as { organizationId: string }).organizationId;
}

test('a link printer of each type and a manual printer are created through the UI', async ({
	page
}) => {
	test.setTimeout(150_000);
	await page.setViewportSize({ width: 390, height: 844 });
	const { chapterUrl, buildId } = await ownerWithBuild(page, 'ig-create');
	const org = await orgOf(page, buildId);
	await gotoPrinters(page, chapterUrl);

	// Automatic logging needs a connected printer: until then, one muted line.
	await expect(page.getByTestId('autolog-hint')).toBeVisible();
	await expect(page.getByTestId('autolog')).toHaveCount(0);

	// Manual printer: a name is enough. Saving opens the new printer's page.
	await openPrinterForm(page, chapterUrl, 'manual');
	await page.getByLabel('Name', { exact: true }).fill('Garage printer');
	await page.getByTestId('pf-save').click();
	await expect(page).toHaveURL(/\/printers\/[^/]+$/);
	await expect(page.getByRole('heading', { level: 2, name: 'Garage printer' })).toBeVisible();
	await expect(page.getByTestId('row-connection')).toHaveText('Not connected');
	await expect(page.getByTestId('row-state')).toHaveText('Logged by hand');
	await expect(page.getByTestId('toggle-printer')).toHaveCount(0);
	await expect(page.getByTestId('camera-open')).toHaveCount(0);

	// One link printer per type, saved disabled (never dialled).
	for (const [type, name, key] of [
		['Elegoo', 'Link Elegoo', ''],
		['Klipper', 'Link Klipper', 'KEY'],
		['OctoPrint', 'Link OctoPrint', 'KEY']
	]) {
		await openPrinterForm(page, chapterUrl, 'octoeverywhere');
		await page.getByTestId('pf-link-type').selectOption({ label: type });
		await page.getByLabel('Name', { exact: true }).fill(name);
		await page.getByTestId('pf-shareLink').fill(LINK);
		if (key) await page.getByTestId('pf-apiKey').fill(key);
		await page.getByTestId('pf-enabled').uncheck();
		await page.getByTestId('pf-save').click();
		await expect(page).toHaveURL(/\/printers\/[^/]+$/);
		await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
		await expect(page.getByTestId('row-connection')).toHaveText(`${type} · OctoEverywhere link`);
		await expect(page.getByTestId('row-state')).toHaveText('Monitoring stopped');
		await expect(page.getByTestId('toggle-printer')).toHaveText('Resume monitoring');
	}

	// The list: one card per printer; a connected printer exists now, so the setting appears.
	await gotoPrinters(page, chapterUrl);
	await expect(page.getByTestId('printer-card')).toHaveCount(4);
	await expect(page.getByTestId('printer-link')).toHaveCount(4);
	await expect(page.getByTestId('autolog')).toBeVisible();
	await expect(page.getByTestId('autolog-hint')).toHaveCount(0);
	await expect(page.getByTestId('add-printer')).toHaveCount(1);
	const manual = page.getByTestId('printer-card').filter({ hasText: 'Garage printer' });
	await expect(manual.getByTestId('printer-state')).toHaveText('Not connected');
	await expect(manual).not.toContainText(/offline|connecting/i);
	await expect(manual.getByTestId('printer-state')).toHaveClass(/ds-state--todo/);
	await expect(manual.getByTestId('printer-state')).not.toHaveClass(/ds-state--(bad|warn)/);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

	// Secrets are never rendered back or returned.
	const raw = await (await page.request.get(`/api/printers?org=${org}`)).text();
	expect(raw).not.toMatch(/shared-|octoeverywhere\.com|KEY/);
	await gotoPrinterPage(page, chapterUrl, 'Link Klipper');
	const sheet = await openConnectionSheet(page);
	await expect(sheet.getByTestId('pf-shareLink')).toHaveValue('');
	await expect(sheet.getByTestId('pf-shareLink')).toHaveAttribute('placeholder', /Saved/);
	await expect(sheet.getByTestId('pf-link-type')).toHaveCount(0); // the printer type is fixed once saved
	expect(await page.content()).not.toContain('e2eintegr');
	await sheet.getByRole('button', { name: 'Cancel' }).click();
	await expect(sheet).toBeHidden();

	// Remove through the shared dialog: back on the list with one card fewer.
	await page.getByTestId('remove-printer').click();
	await page.getByTestId('ask-confirm').click();
	await expect(page).toHaveURL(/\/printers$/);
	await expect(page.getByTestId('printer-card')).toHaveCount(3);
});

test('a printer changes its connection type and keeps its page', async ({ page }) => {
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 390, height: 844 });
	const { chapterUrl } = await ownerWithBuild(page, 'ig-switch');
	const shots = 'integrations';
	const save = async () => {
		await page.getByTestId('pf-save').click();
		await expect(page.getByTestId('connection-sheet')).toBeHidden();
	};

	// An Elegoo link printer, saved disabled (never dialled).
	await openPrinterForm(page, chapterUrl, 'octoeverywhere');
	await page.getByLabel('Name', { exact: true }).fill('Shop printer');
	await page.getByTestId('pf-shareLink').fill(LINK);
	await page.getByTestId('pf-enabled').uncheck();
	await page.getByTestId('pf-save').click();
	await expect(page.getByTestId('printer-settings')).toBeVisible();
	const printerUrl = page.url();
	await expect(page.getByTestId('row-connection')).toHaveText('Elegoo · OctoEverywhere link');

	// Elegoo link to Klipper link: the saved link is reused, nothing is asked for again.
	await openConnectionSheet(page);
	await expect(page.getByTestId('pf-type-now')).toHaveText('Elegoo · OctoEverywhere link');
	await expect(page.getByTestId('pf-switch-type')).toHaveCount(0);
	await page.getByTestId('pf-switch-start').click();
	await expect(page.getByTestId('pf-switch-type').locator('option')).toHaveText([
		'OctoEverywhere link (Elegoo) (current)',
		'OctoEverywhere link (Klipper)',
		'OctoEverywhere link (OctoPrint)',
		'Not connected'
	]);
	await page.getByTestId('pf-switch-type').selectOption({ label: 'OctoEverywhere link (Klipper)' });
	await expect(page.getByTestId('pf-type-now')).toContainText('(not saved yet)');
	await expect(page.getByTestId('pf-switch-text')).toContainText(
		'saved OctoEverywhere link is reused'
	);
	await expect(page.getByTestId('pf-switch-text')).toContainText(
		'keeps its name, print history and plate links'
	);
	await expect(page.getByTestId('pf-switch-experimental')).toHaveCount(0); // Klipper has been run
	await expect(page.getByTestId('pf-shareLink')).toHaveAttribute(
		'placeholder',
		'Saved link is reused'
	);
	await expect(page.getByTestId('pf-shareLink')).not.toHaveAttribute('required', '');
	await expect(page.getByTestId('pf-apiKey')).not.toHaveAttribute('placeholder', /Saved/);
	await expect(page.getByTestId('pf-steps')).toContainText('OctoEverywhere');
	if (SHOTS_ON) {
		await shot(page, `${shots}/switch-link-390-light.png`, { fullPage: true });
		await page.setViewportSize({ width: 1440, height: 900 });
		await shot(page, `${shots}/switch-link-1440-light.png`, { fullPage: true });
		await page.emulateMedia({ colorScheme: 'dark' });
		await shot(page, `${shots}/switch-link-1440-dark.png`, { fullPage: true });
		await page.emulateMedia({ colorScheme: 'light' });
		await page.setViewportSize({ width: 390, height: 844 });
	}
	// The undo goes back to the saved type.
	await page.getByTestId('pf-switch-undo').click();
	await expect(page.getByTestId('pf-switch-note')).toHaveCount(0);
	await expect(page.getByTestId('pf-type-now')).toHaveText('Elegoo · OctoEverywhere link');
	await page.getByTestId('pf-switch-start').click();
	await page.getByTestId('pf-switch-type').selectOption({ label: 'OctoEverywhere link (Klipper)' });
	await save();
	await expect(page).toHaveURL(printerUrl);
	await expect(page.getByTestId('row-connection')).toHaveText('Klipper · OctoEverywhere link');
	await expect(page.getByTestId('row-state')).toHaveText('Monitoring stopped');

	// The link is still stored (and never shown), the response holds no link text.
	const raw = await (await page.request.get('/api/printers/mine')).text();
	expect(raw).not.toMatch(/shared-|octoeverywhere\.com|e2eintegr/);
	const mine = (
		JSON.parse(raw) as { workspaces: { printers: { name: string; secretsSet: string[] }[] }[] }
	).workspaces
		.flatMap((w) => w.printers)
		.filter((p) => p.name === 'Shop printer');
	expect(mine).toHaveLength(1);
	expect(mine[0].secretsSet).toEqual(['shareLink']);

	// To Not connected: the connection details go, the page stays.
	await openConnectionSheet(page);
	await page.getByTestId('pf-switch-start').click();
	await page.getByTestId('pf-switch-type').selectOption({ label: 'Not connected' });
	await expect(page.getByTestId('pf-switch-text')).toContainText('will no longer be contacted');
	await expect(page.getByTestId('pf-shareLink')).toHaveCount(0);
	await expect(page.getByTestId('pf-camera')).toHaveCount(0);
	await save();
	await expect(page.getByTestId('row-connection')).toHaveText('Not connected');
	await expect(page.getByTestId('row-state')).toHaveText('Logged by hand');
	await expect(page.getByTestId('toggle-printer')).toHaveCount(0);

	// From Not connected to a link type: the link is asked for.
	await openConnectionSheet(page);
	await page.getByTestId('pf-switch-start').click();
	await page
		.getByTestId('pf-switch-type')
		.selectOption({ label: 'OctoEverywhere link (OctoPrint)' });
	await expect(page.getByTestId('pf-switch-experimental')).toBeVisible(); // OctoPrint has not
	await expect(page.getByTestId('pf-shareLink')).toHaveAttribute('required', '');
	await expect(page.getByTestId('pf-shareLink')).not.toHaveAttribute('placeholder', /Saved/);
	await expect(page.getByTestId('pf-apiKey')).toHaveAttribute('required', '');
	await page.getByTestId('pf-shareLink').fill(LINK);
	await page.getByTestId('pf-apiKey').fill('KEY');
	await page.getByTestId('pf-enabled').uncheck(); // never dialled by the suite
	await save();
	await expect(page).toHaveURL(printerUrl);
	await expect(page.getByTestId('row-connection')).toHaveText('OctoPrint · OctoEverywhere link');
	await expect(page.getByTestId('row-state')).toHaveText('Monitoring stopped');
	// A sanity check on the saved page: the name never changed.
	await expect(page.getByRole('heading', { level: 2, name: 'Shop printer' })).toBeVisible();
});

test('the Printers pages for a viewer: read-only, nothing to add, change or remove', async ({
	page,
	browser
}) => {
	test.setTimeout(120_000);
	const { chapterUrl } = await ownerWithBuild(page, 'ig-viewer');
	await addManualPrinter(page, chapterUrl, 'Garage printer');
	await page.goto(chapterUrl);
	const viewerEmail = uniqueEmail('ig-viewer');
	const link = await invite(page, viewerEmail, 'viewer');
	const { context, page: v } = await joinViaInvite(browser, link, 'Vera Viewer', viewerEmail);
	const base = new URL(chapterUrl).pathname;
	await v.goto(`${base}/printers`);
	await expect(v.getByTestId('printer-card')).toHaveCount(1);
	await expect(v.getByTestId('printer-card')).toContainText('Garage printer');
	for (const id of ['add-printer', 'edit-printer', 'remove-printer', 'toggle-printer'])
		await expect(v.getByTestId(id), id).toHaveCount(0);
	await v.getByTestId('printer-link').click();
	await expect(v.getByTestId('printer-settings')).toBeVisible();
	for (const id of ['edit-printer', 'remove-printer', 'toggle-printer', 'schedule-open'])
		await expect(v.getByTestId(id), id).toHaveCount(0);
	await context.close();
});

test('the Printers list: empty state with a way to add; viewers are told to ask', async ({
	page,
	browser
}) => {
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 390, height: 844 });
	const { chapterUrl } = await ownerWithBuild(page, 'ig-empty');
	await gotoPrinters(page, chapterUrl);
	await expect(page.getByTestId('printers-empty')).toContainText('No printers yet');
	await expect(page.getByTestId('add-printer')).toHaveText('Add a printer');
	await expect(page.getByTestId('add-printer')).toHaveAttribute('href', /\/printers\/new$/);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	await shot(page, 'r49-shots-integrations/printers-empty-390-light.png', { fullPage: true });
	await page.goto(chapterUrl);
	const viewerEmail = uniqueEmail('ig-empty');
	const link = await invite(page, viewerEmail, 'viewer');
	const { context, page: v } = await joinViaInvite(browser, link, 'Vera', viewerEmail);
	await v.goto(`${new URL(chapterUrl).pathname}/printers`);
	await expect(v.getByTestId('printers-empty')).toContainText('Ask an owner or editor');
	await expect(v.getByTestId('add-printer')).toHaveCount(0);
	await context.close();
});
