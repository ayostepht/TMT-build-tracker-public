import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { newClientContext } from './fixtures';
import {
	expect,
	type Browser,
	type BrowserContext,
	type Locator,
	type Page
} from '@playwright/test';

let counter = 0;
export function uniqueEmail(label: string): string {
	counter += 1;
	return `${label}-${Date.now().toString(36)}-${counter}@example.com`;
}

/** Forms are plain HTML until hydration; wait for it so clicks run the JS handlers. */
async function settled(page: Page) {
	await page.waitForLoadState('networkidle');
}

const ORIGIN = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${process.env.E2E_PORT ?? 4173}`;

/**
 * Signs `page` in as a user with a verified email, creating the account on first use, through the
 * test-only sign-in route (see playwright.config.ts: there is no email/password sign-in). With a
 * `redirect` it then opens that path (an invitation link, say); without one it lands on the
 * user's own team page.
 */
export async function signUp(page: Page, name: string, email: string, redirect?: string) {
	const res = await page.request.post('/api/auth/test/sign-in', {
		headers: { origin: ORIGIN },
		data: { name, email }
	});
	expect(res.ok(), `test sign-in: ${res.status()} ${await res.text()}`).toBe(true);
	await page.goto(redirect ?? '/workspace');
	await settled(page);
	if (!redirect) await expect(page).toHaveURL(/\/teams\//);
}

/** Creates a chapter from the create-a-chapter page (reached from the account menu). */
export async function createChapter(page: Page, name: string) {
	if (!/\/onboarding/.test(page.url())) await page.goto('/onboarding');
	await settled(page);
	await page.getByLabel('Team name').fill(name);
	await page.getByRole('button', { name: 'Create team' }).click();
	await expect(page).toHaveURL(/\/teams\//);
	await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

/** On phones the nav links and menus sit behind the menu button: open it (a no-op on desktop). */
export async function openNav(page: Page) {
	const toggle = page.getByTestId('nav-toggle');
	if ((await toggle.isVisible()) && (await toggle.getAttribute('aria-expanded')) !== 'true')
		await toggle.click();
}

/** The MakeGood tuned layout the helpers pick unless a spec asks for another one. */
export const TUNED_LAYOUT = 'Bambu X1 / P1 / A1 (24 plates)';

/**
 * From a workspace page: New build > name > Create build. Lands in the setup wizard; returns the
 * build id. Specs for the wizard itself use this and walk the steps.
 */
export async function startBuild(page: Page, name: string): Promise<string> {
	await settled(page);
	await page.getByTestId('new-build').click();
	await expect(page).toHaveURL(/\/builds\/new/);
	await settled(page);
	await page.getByLabel('Name', { exact: true }).fill(name);
	await page.getByRole('button', { name: 'Create build' }).click();
	await expect(page).toHaveURL(/\/builds\/[^/]+\/setup/);
	return new URL(page.url()).pathname.split('/')[2];
}

/**
 * Creates a build from the workspace page and gets past the setup wizard (Skip setup), then picks
 * the MakeGood tuned plates (most specs assume them; `layout` null keeps the template default).
 * Ends on the build's Overview. Returns the build id.
 */
export async function createBuild(
	page: Page,
	name: string,
	layout: string | null = TUNED_LAYOUT
): Promise<string> {
	const id = await startBuild(page, name);
	await settled(page);
	await page.getByTestId('skip-setup').click();
	await expect(page).toHaveURL(new RegExp(`/builds/${id}$`));
	if (layout) {
		await page.goto(`/builds/${id}/files`);
		await settled(page);
		await page.getByTestId('plate-layout').selectOption({ label: layout });
		await expect(page.getByTestId('layout-name')).toContainText("MakeGood's");
		await page.goto(`/builds/${id}`);
	}
	return id;
}

/** Owner on a chapter page creates an invite and returns its link. */
export async function invite(page: Page, email: string, role: 'viewer' | 'editor') {
	await page.getByRole('link', { name: 'Members', exact: true }).click();
	await expect(page).toHaveURL(/\/members$/);
	await settled(page);
	const form = page.locator('form[action="?/invite"]');
	await form.getByLabel('Email').fill(email);
	await form.getByLabel('Role').selectOption(role);
	await form.getByRole('button', { name: 'Create invite link' }).click();
	const link = page.locator('input[readonly]').first();
	await expect(link).toHaveValue(/\/invite\//);
	return link.inputValue();
}

/** New browser context: sign up through an invite link and accept it. */
export async function joinViaInvite(
	browser: Browser,
	link: string,
	name: string,
	email: string
): Promise<{ context: BrowserContext; page: Page }> {
	const context = await newClientContext(browser);
	const page = await context.newPage();
	const path = new URL(link).pathname;
	// Signed out, the invitation page asks to sign in and sends the person back here afterwards.
	await page.goto(path);
	await expect(page.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
		'href',
		`/login?redirect=${encodeURIComponent(path)}`
	);
	await signUp(page, name, email, path);
	await expect(page).toHaveURL(new RegExp(`${path}$`));
	await page.getByRole('button', { name: 'Accept' }).click();
	await expect(page).toHaveURL(/\/teams\//);
	return { context, page };
}

/** Owner signs up, makes a chapter and a build. */
export async function ownerWithBuild(page: Page, label = 'owner') {
	await signUp(page, 'Olive Owner', uniqueEmail(label));
	await createChapter(page, `Chapter ${label} ${Date.now().toString(36)}`);
	const chapterUrl = page.url();
	const buildId = await createBuild(page, 'Test chair');
	return { chapterUrl, buildId };
}

/**
 * The Print tab hides Printed parts by default once a build is under way. Specs that look at a part
 * after it was printed keep them visible (the choice is stored per build; call before opening Print).
 */
export async function keepPrintedVisible(page: Page, buildId: string) {
	await page.evaluate((id) => {
		const k = `tmt-ui:${id}`;
		const u = JSON.parse(localStorage.getItem(k) ?? '{}');
		u.hide = false;
		localStorage.setItem(k, JSON.stringify(u));
	}, buildId);
}

/** A part's row wrapper on the Print tab (`data-id`, `data-s` = its status); holds its tick boxes and details sheet. */
export function row(page: Page, slug: string) {
	return page.locator(`[data-id="${slug}"][data-s]`);
}

/** Every part row on the Print tab, optionally of one status (`data-s`). */
export function rows(page: Page, status?: string) {
	return page.locator(status ? `[data-id][data-s="${status}"]` : '[data-id][data-s]');
}

/** The part's name from its row button ("Details for X"). */
export async function rowName(r: Locator): Promise<string> {
	const label =
		(await r.getByRole('button', { name: /^Details for / }).getAttribute('aria-label')) ?? '';
	return label.replace(/^Details for /, '');
}

/** A plate's block on the Print tab (grouped by Plate): heading, parts, history. */
export function plateBlock(page: Page, n: number | string) {
	return page.locator(`section#plate-${n}`);
}

/** Print tab: open the Filter sheet (filament, Hide printed, Printer, Group by); returns it. */
export async function openFilter(page: Page) {
	await page.getByTestId('print-filter-open').click();
	const sheet = page.getByRole('dialog', { name: 'Filter parts' });
	await expect(sheet).toBeVisible();
	return sheet;
}

/** Close the Filter sheet with Done. */
export async function closeFilter(page: Page) {
	await page
		.getByRole('dialog', { name: 'Filter parts' })
		.getByRole('button', { name: 'Done' })
		.click();
	await expect(page.getByRole('dialog', { name: 'Filter parts' })).toBeHidden();
}

/** Print tab: choose how the parts are grouped, through the Filter sheet. */
export async function setGroupBy(page: Page, by: 'plate' | 'role' | 'section') {
	const sheet = await openFilter(page);
	await sheet.getByLabel('Group by').selectOption(by);
	await closeFilter(page);
}

/** Print tab: set "Hide printed" through the Filter sheet. */
export async function setHidePrinted(page: Page, on: boolean) {
	const sheet = await openFilter(page);
	await sheet.getByLabel('Hide printed').setChecked(on);
	await closeFilter(page);
}

/** The site admin of the e2e server (`ADMIN_EMAILS` in playwright.config.ts). */
export const ADMIN_EMAIL = 'e2e-admin@example.test';

/**
 * Signs `page` in as the fixed site admin, creating the account on first use. Works in any spec
 * order: the account is admin through `ADMIN_EMAILS`, not by being the first user.
 */
export async function signInAsAdmin(page: Page) {
	await signUp(page, 'Ada Admin', ADMIN_EMAIL);
	const res = await page.goto('/admin/templates');
	expect(res?.status(), 'ADMIN_EMAILS must contain the e2e admin').toBe(200);
}

/** On the Files tab: Arrange for my bed > Pick my printer > Elegoo Centauri Carbon with CANVAS. */
export async function arrangeForCentauri(page: Page) {
	await page.getByTestId('plate-layout').selectOption({ label: 'Arrange for my bed' });
	await page.getByTestId('bed-pick-printer').click();
	await page.getByTestId('printer-brand').selectOption('Elegoo');
	await page.getByTestId('printer-model').selectOption({ label: 'Centauri Carbon' });
	await page.getByTestId('printer-mm').selectOption({ index: 1 });
	await page.getByTestId('arrange-bed').click();
	// The arranged layout is persisted a moment after the picker closes. Return only once the heading
	// says so and the plate count on screen matches the server's, so callers never read the old layout.
	await expect(page.getByTestId('bed-compact')).toBeVisible();
	await expect(page.getByTestId('layout-name')).toContainText('Arranged for');
	const buildId = /\/builds\/([^/?#]+)/.exec(new URL(page.url()).pathname)?.[1];
	if (buildId) {
		await expect
			.poll(async () => {
				const res = await page.request.get(`/api/builds/${buildId}/view`);
				const view = (await res.json()) as { plates: unknown[] };
				const shown = await page.locator('section.plate-card').count();
				return shown === view.plates.length || shown === 0;
			})
			.toBe(true);
	}
}

/** In the setup wizard: press Continue until `step` is showing (steps 2 to 5). */
export async function toSetupStep(page: Page, step: number) {
	for (let n = 1; n < step; n++) {
		await settled(page);
		await page.getByTestId('wizard-next').click();
		await expect(page).toHaveURL(new RegExp(`step=${n + 1}`));
	}
	await settled(page);
}

/** Plan view: open the Plan settings dialog on a tab (hours, printers, builds, filament, notplanned, how). */
export async function openPlanSettings(
	page: Page,
	tab: 'hours' | 'printers' | 'builds' | 'filament' | 'notplanned' | 'how' = 'hours'
) {
	const dlg = page.getByTestId('plan-settings');
	if (!(await dlg.isVisible())) await page.getByTestId('plan-settings-open').click();
	await expect(dlg).toBeVisible();
	await page.getByTestId(`ps-tab-${tab}`).click();
	return dlg;
}

/** Close the Plan settings dialog with its Done button. */
export async function closePlanSettings(page: Page) {
	await page.getByTestId('plan-settings-done').click();
	await expect(page.getByTestId('plan-settings')).toBeHidden();
}

/** Print tab: assert the Group by choice (read in the Filter sheet, which is closed again). */
export async function expectGroupBy(page: Page, by: 'plate' | 'role' | 'section') {
	const sheet = await openFilter(page);
	await expect(sheet.getByLabel('Group by')).toHaveValue(by);
	await closeFilter(page);
}

/** Print tab: assert the Hide printed choice (read in the Filter sheet, which is closed again). */
export async function expectHidePrinted(page: Page, on: boolean) {
	const sheet = await openFilter(page);
	if (on) await expect(sheet.getByLabel('Hide printed')).toBeChecked();
	else await expect(sheet.getByLabel('Hide printed')).not.toBeChecked();
	await closeFilter(page);
}

/**
 * Overview: the button row of a filament (`filament-tile`) that expands its spools, stock, on-hand
 * switch. The Print time row has no such button.
 */
const FILAMENT_ROW = /Show spools and stock/;
export function filamentRow(tile: Locator) {
	return tile.getByRole('button', { name: FILAMENT_ROW });
}

/**
 * Overview: expand a filament row (one row is open at a time; a no-op when it already is). A tap
 * before hydration is lost, so retry until the row reports it is open.
 */
export async function openFilament(tile: Locator) {
	const btn = filamentRow(tile);
	await expect(async () => {
		if ((await btn.getAttribute('aria-expanded')) !== 'true') await btn.click();
		await expect(btn).toHaveAttribute('aria-expanded', 'true', { timeout: 1500 });
	}).toPass();
}

/** Overview: collapse a filament row again (a no-op when it is closed). */
export async function closeFilament(tile: Locator) {
	const btn = filamentRow(tile);
	if ((await btn.getAttribute('aria-expanded')) === 'true') await btn.click();
	await expect(btn).toHaveAttribute('aria-expanded', 'false');
}

/**
 * Overview: the text of every "parts without weight" note. They sit inside the filament rows and only
 * one row is open at a time, so each row is opened in turn.
 */
export async function unknownWeightNotes(page: Page): Promise<{ text: string; hrefs: string[] }[]> {
	const tiles = page
		.getByTestId('filament-tile')
		.filter({ has: page.getByRole('button', { name: FILAMENT_ROW }) });
	const out: { text: string; hrefs: string[] }[] = [];
	for (let i = 0; i < (await tiles.count()); i++) {
		const tile = tiles.nth(i);
		await openFilament(tile);
		const note = tile.getByTestId('unknown-weights');
		if (await note.count())
			out.push({
				text: await note.innerText(),
				hrefs: await note
					.locator('a')
					.evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href))
			});
		await closeFilament(tile);
	}
	return out;
}

/**
 * Open an info tip ("i" button, see InfoTip) by its accessible name and return its note, which is
 * visible afterwards. Click it again or press Escape to close it.
 */
export async function openTip(page: Page, label: string): Promise<Locator> {
	const btn = page.getByRole('button', { name: label, exact: true }).first();
	const note = page.locator(`[id="${(await btn.getAttribute('aria-controls')) ?? ''}"]`);
	await expect(async () => {
		if ((await btn.getAttribute('aria-expanded')) !== 'true') await btn.click();
		await expect(note).toBeVisible({ timeout: 1500 });
	}).toPass();
	return note;
}

/** Close the info tip opened with `openTip` (Escape). */
export async function closeTip(page: Page, note: Locator) {
	await page.keyboard.press('Escape');
	await expect(note).toBeHidden();
}

/**
 * Overview "Now printing" card: press Edit so the run's Started / Slicer grams / Slicer time fields
 * show (they are in the page while closed, so `toHaveValue` works either way; `fill` needs them
 * visible). The button reads Done while open.
 */
export async function openRunFields(card: Locator) {
	const btn = card.getByRole('button', { name: /^(Edit|Done)$/ });
	await expect(btn).toBeVisible();
	if ((await btn.getAttribute('aria-expanded')) !== 'true') await btn.click();
	await expect(btn).toHaveAttribute('aria-expanded', 'true');
}

/**
 * Screenshots are opt-in: set `SHOTS_DIR` (relative to the repo root, or absolute on your machine) to
 * write pictures for a review. Unset or empty, `shot()` does nothing, so a default run (local and CI)
 * writes no image files. Specs never build a path of their own and never call `.screenshot({ path })`.
 */
export const SHOTS_ON = !!process.env.SHOTS_DIR?.trim();

/** The folder `shot()` writes into, or null when screenshots are off. */
export function shotsDir(): string | null {
	const dir = process.env.SHOTS_DIR?.trim();
	return dir ? resolve(dir) : null;
}

export type ShotOptions = Omit<NonNullable<Parameters<Page['screenshot']>[0]>, 'path'>;

/**
 * Save a picture of a page or a locator as `<SHOTS_DIR>/<name>` (`.png` is added when missing; `name`
 * may hold sub-folders such as `stage4b/before/overview-1440`). No-op without `SHOTS_DIR`.
 */
export async function shot(target: Page | Locator, name: string, options: ShotOptions = {}) {
	const dir = shotsDir();
	if (!dir) return;
	if (!name || isAbsolute(name) || name.split(/[\\/]/).includes('..')) {
		throw new Error(`shot(): the name must be relative and stay inside SHOTS_DIR, got "${name}"`);
	}
	const path = resolve(dir, name.endsWith('.png') ? name : `${name}.png`);
	mkdirSync(dirname(path), { recursive: true });
	await (target as Page).screenshot({ ...options, path });
}
