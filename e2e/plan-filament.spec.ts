import { expect, test } from './fixtures';
import {
	openFilament,
	closePlanSettings,
	invite,
	joinViaInvite,
	openPlanSettings,
	ownerWithBuild,
	uniqueEmail
} from './helpers';
import type { Page } from '@playwright/test';

// Print planner, filament: the plan keeps a running total of grams and leaves a plate that would run a
// filament out in "Waiting for filament"; a colour marked "Not on hand" (Overview's Filament card or inline
// in that list) holds the prints that need it, until its date or, with none, until it is switched back.

const settled = (page: Page) => page.waitForLoadState('networkidle');
const originOf = (page: Page) => new URL(page.url()).origin;

async function send(page: Page, method: 'PATCH' | 'PUT', url: string, data: unknown) {
	return page.request.fetch(url, { method, data, headers: { origin: originOf(page) } });
}

interface View {
	filaments: { key: string; notOnHand: boolean; backOn: string | null }[];
	plates: { number: number; parts: string[] }[];
	parts: { slug: string; role: string }[];
	build: { organizationId: string };
}
const viewOf = async (page: Page, id: string) =>
	(await (await page.request.get(`/api/builds/${id}/view`)).json()) as View;

/** One manual printer with typed times for plates 1 to 3, and typed grams on them. */
async function setup(page: Page, label: string, gramsEach: number, spools: number) {
	const { buildId, chapterUrl } = await ownerWithBuild(page, label);
	const v = await viewOf(page, buildId);
	const printer = await page.request.post('/api/printers', {
		data: {
			organizationId: v.build.organizationId,
			name: `Solo ${Date.now().toString(36)}`,
			kind: 'manual'
		},
		headers: { origin: originOf(page) }
	});
	expect(printer.ok()).toBe(true);
	const printerId = ((await printer.json()) as { printer: { id: string } }).printer.id;
	for (const n of [1, 2, 3]) {
		const t = await send(page, 'PUT', `/api/builds/${buildId}/plates/${n}/printer-time`, {
			printerId,
			seconds: 2 * 3600
		});
		expect(t.ok()).toBe(true);
		const g = await send(page, 'PATCH', `/api/builds/${buildId}/plates/${n}`, {
			slicerGrams: gramsEach
		});
		expect(g.ok()).toBe(true);
	}
	for (const f of v.filaments) {
		const s = await send(page, 'PATCH', `/api/builds/${buildId}/filaments/${f.key}`, { spools });
		expect(s.ok()).toBe(true);
	}
	return { buildId, chapterUrl, v };
}

async function openPlan(page: Page, buildId: string) {
	await page.goto(`/builds/${buildId}/print`);
	await settled(page);
	await page.getByTestId('print-view-plan').click();
	await expect(page.getByTestId('plan-view')).toBeVisible();
	await expect(page.getByTestId('plan-printer').first()).toBeVisible();
}

/** The plate's name in "Waiting for filament" (one block per filament; the first three plates are in its line). */
const waitRow = (page: Page, plate: number) =>
	page.locator(`[data-testid="plan-wait-plate"][data-plate="${plate}"]`);
const groupOf = (page: Page, role: string) =>
	page.locator(`[data-testid="plan-wait-group"][data-role="${role}"]`);
const planRow = (page: Page, plate: number) =>
	page.locator(`[data-testid="plan-row"][data-plate="${plate}"]`);
/** The plate is in the plan: a row on a printer, or (the safety cap) in "Not planned: too far out"; not waiting. */
async function expectInPlan(page: Page, plate: number) {
	if (await planRow(page, plate).count()) return;
	await openPlanSettings(page, 'notplanned');
	await expect(page.locator(`[data-testid="plan-beyond"] li[data-plate="${plate}"]`)).toBeVisible();
	await closePlanSettings(page);
}
/** The plate is not in "Waiting for filament" (the dialog's Filament tab). */
async function expectNotWaiting(page: Page, plate: number) {
	await openPlanSettings(page, 'filament');
	await expect(waitRow(page, plate)).toHaveCount(0);
	await closePlanSettings(page);
}
/** Open every printer's full list of rows (a card shows its first three). */
async function showAll(page: Page) {
	for (const b of await page.getByTestId('plan-full').all())
		if ((await b.textContent())?.startsWith('Show full')) await b.click();
}

test('a plate that would run a filament out waits, with how much is left, and plans again with more stock', async ({
	page
}) => {
	test.setTimeout(150_000);
	// 400 g a plate against 300 g of every colour: nothing fits.
	const { buildId, v } = await setup(page, 'planfil-stock', 400, 0.3);
	await openPlan(page, buildId);

	// The Plan view says what is held back, and the count opens the dialog on that tab.
	await expect(page.getByTestId('count-filament')).toContainText(/waiting for filament/);
	await page.getByTestId('count-filament').click();
	await expect(page.getByTestId('ps-tab-filament')).toHaveAttribute('aria-selected', 'true');
	const waiting = page.getByTestId('plan-waiting');
	await expect(waiting).toBeVisible();
	await expect(waiting.getByRole('heading', { name: 'Waiting for filament' })).toBeVisible();
	const block = page.getByTestId('plan-wait-group').filter({ has: waitRow(page, 1) });
	await expect(block).toHaveCount(1);
	await expect(block.getByTestId('plan-wait-short')).toContainText(
		/\d+ g left · these plates need [\d,]+ g/
	);
	await expect(block.getByTestId('plan-wait-line')).toContainText(/plates? wait/);
	// A shortage has no switch, only the small text button.
	await expect(block.getByTestId('on-hand-toggle')).toHaveCount(0);
	await expect(block.getByTestId('plan-wait-mark')).toBeVisible();
	await closePlanSettings(page);
	await showAll(page);
	await expect(planRow(page, 1)).toHaveCount(0);

	// Unknown stock never blocks: a colour with no spools counted is not a shortage.
	for (const f of v.filaments)
		await send(page, 'PATCH', `/api/builds/${buildId}/filaments/${f.key}`, { spools: 0 });
	await page.reload();
	await settled(page);
	await expect(page.getByTestId('plan-row').first()).toBeVisible();
	await expectNotWaiting(page, 1);

	// Plenty of stock plans them again.
	for (const f of v.filaments)
		await send(page, 'PATCH', `/api/builds/${buildId}/filaments/${f.key}`, { spools: 20 });
	await page.reload();
	await settled(page);
	await showAll(page);
	await expectInPlan(page, 1);
	await openPlanSettings(page, 'filament');
	await expect(page.getByTestId('plan-waiting')).toHaveCount(0);
	await expect(page.getByTestId('plan-waiting-none')).toBeVisible();
	await closePlanSettings(page);
});

test('Not on hand on the Filament card holds the prints that need it; the list toggle puts it back', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, v } = await setup(page, 'planfil-hold', 100, 20);
	const role = v.parts.find((p) => p.slug === v.plates.find((x) => x.number === 1)!.parts[0])!.role;

	// Overview: the switch, its help line, and a date field once it is on.
	await page.goto(`/builds/${buildId}`);
	await settled(page);
	const tile = page.locator(`[data-testid="filament-tile"][data-role="${role}"]`);
	// The switch lives in the expanded row at every width.
	await openFilament(tile);
	await expect(tile.getByText("The plan skips prints that need it until it's back.")).toBeVisible();
	await tile.getByTestId('on-hand-toggle').check();
	await expect(tile.getByTestId('on-hand-date')).toBeVisible();
	// The badge on the row is plain text now (the switch above is the control).
	await expect(tile.getByTestId('filament-not-on-hand')).toBeVisible();
	expect(await tile.getByTestId('filament-not-on-hand').evaluate((e) => e.tagName)).toBe('SPAN');
	expect((await viewOf(page, buildId)).filaments.find((f) => f.key === role)).toMatchObject({
		notOnHand: true,
		backOn: null
	});

	// Plan: plate 1 waits, with "Not on hand" as the reason and a toggle right there.
	await openPlan(page, buildId);
	await openPlanSettings(page, 'filament');
	const block = groupOf(page, role);
	await expect(block).toHaveCount(1);
	await expect(block.getByTestId('plan-wait-state')).toContainText('Not on hand');
	// One switch for the whole block, however many plates wait on the colour.
	await expect(block.getByTestId('on-hand-toggle')).toHaveCount(1);
	await expect(block.getByTestId('plan-wait-line')).toContainText(/plates? wait/);
	await expect(waitRow(page, 1).first()).toBeAttached();
	await closePlanSettings(page);
	await showAll(page);
	await expect(planRow(page, 1)).toHaveCount(0);
	// A plate in the block opens it on the Parts view (and closes the dialog).
	await openPlanSettings(page, 'filament');
	await block.getByTestId('plan-wait-plate').first().click();
	await expect(page.getByTestId('plan-settings')).toBeHidden();
	await expect(page).toHaveURL(/#plate-\d+$/);
	await openPlan(page, buildId);
	await openPlanSettings(page, 'filament');
	await block.getByTestId('on-hand-toggle').uncheck();
	await expect(waitRow(page, 1)).toHaveCount(0);
	await closePlanSettings(page);
	await showAll(page);
	await expectInPlan(page, 1);
	expect((await viewOf(page, buildId)).filaments.find((f) => f.key === role)).toMatchObject({
		notOnHand: false,
		backOn: null
	});

	// The activity names it.
	await page.goto(`/builds/${buildId}/activity`);
	await expect(page.locator('.activity')).toContainText(/marked .+ as not on hand/);
	await expect(page.locator('.activity')).toContainText(/marked .+ as on hand again/);
});

test('with a date the prints are planned from that day; a past date is cleared; viewers cannot change it', async ({
	page,
	browser
}) => {
	test.setTimeout(150_000);
	const { buildId, chapterUrl, v } = await setup(page, 'planfil-date', 100, 20);
	const role = v.parts.find((p) => p.slug === v.plates.find((x) => x.number === 1)!.parts[0])!.role;
	const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
	const url = `/api/builds/${buildId}/filaments/${role}/on-hand`;

	expect((await send(page, 'PUT', url, { notOnHand: true, backOn: '2026-02-30' })).status()).toBe(
		400
	);
	expect((await send(page, 'PUT', url, { notOnHand: 'yes' })).status()).toBe(400);
	expect(
		(
			await send(page, 'PUT', `/api/builds/${buildId}/filaments/nope/on-hand`, { notOnHand: true })
		).status()
	).toBe(404);
	expect((await send(page, 'PUT', url, { notOnHand: true, backOn: day(-10) })).ok()).toBe(true);
	expect((await viewOf(page, buildId)).filaments.find((f) => f.key === role)).toMatchObject({
		notOnHand: true,
		backOn: null
	});

	// A date three days out: not waiting, and plate 1 does not start before it.
	expect((await send(page, 'PUT', url, { notOnHand: true, backOn: day(3) })).ok()).toBe(true);

	// Desktop Overview: the date badge never squeezes the colour name, and the row stays compact.
	for (const w of [1440, 1920]) {
		await page.setViewportSize({ width: w, height: 900 });
		await page.goto(`/builds/${buildId}`);
		await settled(page);
		const wideTile = page.locator(`[data-testid="filament-tile"][data-role="${role}"]`);
		await expect(wideTile.getByTestId('filament-not-on-hand')).toContainText(
			/^\s*Not on hand,\s*Back /
		);
		const name = wideTile.locator('.ft-name');
		expect(await name.evaluate((e) => e.scrollWidth <= e.clientWidth), `name whole at ${w}`).toBe(
			true
		);
		expect((await wideTile.boundingBox())!.height).toBeLessThanOrEqual(80);
	}
	await openPlan(page, buildId);
	await expectNotWaiting(page, 1);
	await showAll(page);
	await expectInPlan(page, 1);
	if (await planRow(page, 1).count())
		expect(await planRow(page, 1).first().innerText()).not.toMatch(/Today|Starts now/);

	// A viewer reads it but cannot change it.
	await page.goto(chapterUrl);
	const email = uniqueEmail('planfil-v');
	const link = await invite(page, email, 'viewer');
	const vw = await joinViaInvite(browser, link, 'Vera Viewer', email);
	try {
		const r = await vw.page.request.fetch(url, {
			method: 'PUT',
			data: { notOnHand: false },
			headers: { origin: originOf(vw.page) }
		});
		expect(r.status()).toBe(403);
		await vw.page.goto(`/builds/${buildId}`);
		await settled(vw.page);
		await openFilament(vw.page.locator(`[data-testid="filament-tile"][data-role="${role}"]`));
		await expect(vw.page.getByTestId('on-hand-toggle')).toHaveCount(0);
		// On the Plan view a viewer sees the waiting block, without a switch or a mark button.
		await send(page, 'PUT', url, { notOnHand: true });
		await openPlan(vw.page, buildId);
		await openPlanSettings(vw.page, 'filament');
		await expect(groupOf(vw.page, role)).toBeVisible();
		await expect(groupOf(vw.page, role)).toContainText('Not on hand');
		await expect(vw.page.getByTestId('on-hand-toggle')).toHaveCount(0);
		await expect(vw.page.getByTestId('plan-wait-mark')).toHaveCount(0);
	} finally {
		await vw.context.close();
	}
});
