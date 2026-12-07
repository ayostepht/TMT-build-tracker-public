import { expect, test } from './fixtures';
import { keepPrintedVisible, ownerWithBuild, row } from './helpers';
import { confirmWhere } from './status-helpers';
import type { Locator, Page } from '@playwright/test';

/**
 * "How many tires in this print?" from the Overview's Now printing card, and the number question when a
 * print of the Tires plate (plate 23, 16 identical copies, alone on their plate) is finished. The team has
 * no printer, or only a "Not connected" one.
 *
 * - A part marked Printing on the Print tab shows "n of 16 pieces" with "Change…" on the card (the part's
 *   own list); "Change…" changes the number up and down.
 * - Finishing with a number chosen logs it directly (Finish & log names exactly those pieces); finishing a
 *   print of all that are left asks the number first ("Log 4 of 11 tires…").
 * - With a "Not connected" printer in the team, marking tires Printing asks "Where is it printing?" and
 *   names the count; nothing is queued for a printer.
 * - Phone 390 and 360 px: the "n of 16 pieces · Change…" line stays on one row, nothing overflows.
 *
 * Sibling scenarios NOT here, because this edition has only OctoEverywhere link printers and no e2e seam
 * that creates a printer job (no test-only job route, no status injection; a mock LAN printer does not
 * exist): linking a running job to the tires plate from the Overview ("Link to plate…" asks how many),
 * cancelling that question, a second job refused until the first is logged, a 2-tire job logging about
 * 2/16 of the plate grams, "Change…" on a card with a linked job, and a job linked by its file name
 * (16 of 16, log asks the number). The job link, expected-confirm and one-print-at-a-time paths are
 * covered by src/lib/server/printers/jobs.copies.test.ts.
 *
 * Set TIRE_SHOTS_DIR to also write screenshots there (TIRE_SHOTS_W width, TIRE_SHOTS_SCHEME light|dark).
 */

const TIRES = 'tires';
const N = 16;
const PLATE = 23;
const SHOTS = process.env.TIRE_SHOTS_DIR;
const SHOT_W = Number(process.env.TIRE_SHOTS_W ?? 1440);
const SHOT_SCHEME = process.env.TIRE_SHOTS_SCHEME === 'dark' ? 'dark' : 'light';

test.beforeEach(async ({ page }) => {
	if (!SHOTS) return;
	await page.setViewportSize({ width: SHOT_W, height: SHOT_W < 600 ? 844 : 900 });
	await page.emulateMedia({ colorScheme: SHOT_SCHEME });
});

interface ViewJson {
	runs: { partSlug: string | null; comps?: number[] | null }[];
	state: Record<
		string,
		{ status: string; comps: Record<string, boolean>; printingComps?: number[] | null }
	>;
}
interface JobsJson {
	organizationId: string;
	expected: unknown[];
}

const view = async (page: Page, id: string) =>
	(await (await page.request.get(`/api/builds/${id}/view`)).json()) as ViewJson;
const jobs = async (page: Page, id: string) =>
	(await (await page.request.get(`/api/builds/${id}/printer-jobs`)).json()) as JobsJson;
const ticks = (v: ViewJson) => Object.values(v.state[TIRES].comps).filter(Boolean).length;
const first = (n: number) => Array.from({ length: n }, (_, i) => i);

// A click made before the page has hydrated is lost, so open a menu by retrying until it shows.
async function chooseStatus(badge: Locator, status: string) {
	const option = badge.page().getByTestId(`status-option-${status}`);
	await expect(async () => {
		await badge.click();
		await expect(option).toBeVisible({ timeout: 1500 });
	}).toPass({ timeout: 15_000 });
	await option.click();
}

// Several controls render a closed copy of the same sheet: only the open dialog counts.
const sheet = (page: Page, kind: 'change' | 'log') =>
	page.locator(`dialog[open][data-testid="copies-pick-${kind}"]`);
const count = (page: Page, kind: 'change' | 'log') =>
	sheet(page, kind).getByTestId(`copies-pick-${kind}-count`);
const card = (page: Page) => page.getByTestId('now-card').filter({ hasText: `Plate ${PLATE}` });

async function shot(page: Page, name: string) {
	if (!SHOTS) return;
	await page.evaluate(() => document.fonts.ready);
	await page.screenshot({ path: `${SHOTS}/${name}-${SHOT_W}-${SHOT_SCHEME}.png`, fullPage: true });
}

/** Print tab grouped by plate (a phone already groups by plate); returns the Tires row. */
async function openPrint(page: Page, buildId: string) {
	await keepPrintedVisible(page, buildId);
	await page.goto(`/builds/${buildId}/print`);
	const group = page.getByLabel('Group by').first();
	if (await group.isVisible()) await group.selectOption('plate');
	await expect(row(page, TIRES)).toBeVisible();
	return row(page, TIRES);
}

/** Marks `n` tires Printing from the row's status menu (the team has no printer). */
async function markPrinting(page: Page, n: number) {
	const tires = row(page, TIRES);
	await chooseStatus(tires.getByTestId('part-status'), 'Printing');
	await tires.getByTestId('piece-pick-count').fill(String(n));
	await tires.getByTestId('piece-pick-confirm').click();
	await expect(tires).toHaveAttribute('data-s', 'Printing');
}

test('Without a printer: Change… on the card, and finishing an all-tires print asks the number', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId } = await ownerWithBuild(page, 'tcnoprinter');
	await openPrint(page, buildId);
	await markPrinting(page, 3);

	await page.goto(`/builds/${buildId}`);
	await expect(card(page).getByTestId('now-pieces')).toContainText(`3 of ${N} pieces`);
	const change = card(page).getByTestId('now-copies-change');
	await expect(async () => {
		await change.click();
		await expect(sheet(page, 'change')).toBeVisible({ timeout: 1500 });
	}).toPass({ timeout: 15_000 });
	await expect(count(page, 'change')).toHaveValue('3');
	await count(page, 'change').fill('5');
	await shot(page, 'stage4-overview-count-sheet');
	await sheet(page, 'change').getByTestId('copies-pick-change-confirm').click();
	await expect(card(page).getByTestId('now-pieces')).toContainText(`5 of ${N} pieces`);
	expect((await view(page, buildId)).state[TIRES].printingComps).toEqual(first(5));
	await shot(page, 'stage4-now-card-5-of-16');

	// A number was chosen: Printed goes straight to the log sheet, for exactly those 5.
	await chooseStatus(card(page).getByTestId('plate-status'), 'Printed');
	const log = page.getByRole('dialog', { name: /Finish & log/ });
	await expect(log).toBeVisible();
	await expect(log).toContainText(`5 of ${N} pieces`);
	await log.getByRole('button', { name: 'Success', exact: true }).click();
	await log.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(log).toBeHidden();
	expect(ticks(await view(page, buildId))).toBe(5);

	// All that are left (11) on the printer: finishing asks how many first.
	await openPrint(page, buildId);
	await chooseStatus(row(page, TIRES).getByTestId('part-status'), 'Printing');
	await expect(row(page, TIRES).getByTestId('piece-pick-count')).toHaveValue('11');
	await row(page, TIRES).getByTestId('piece-pick-confirm').click();
	await expect(row(page, TIRES)).toHaveAttribute('data-s', 'Printing');
	await page.goto(`/builds/${buildId}`);
	await expect(card(page).getByTestId('now-pieces')).toContainText('11 of 16 pieces');
	await chooseStatus(card(page).getByTestId('plate-status'), 'Printed');
	const ask = sheet(page, 'log');
	await expect(ask).toBeVisible();
	await expect(ask).toContainText('How many tires in this print?');
	await expect(ask).toContainText('of 11 left');
	await expect(count(page, 'log')).toHaveValue('11');
	await count(page, 'log').fill('4');
	await expect(ask.getByTestId('copies-pick-log-confirm')).toHaveText('Log 4 of 11 tires…');
	await shot(page, 'stage4-log-count-sheet');
	await ask.getByTestId('copies-pick-log-confirm').click();
	const log2 = page.getByRole('dialog', { name: /Finish & log/ });
	await expect(log2).toBeVisible();
	await expect(log2).toContainText(`4 of ${N} pieces`);
	await log2.getByRole('button', { name: 'Success', exact: true }).click();
	await log2.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(log2).toBeHidden();
	const v = await view(page, buildId);
	expect(ticks(v)).toBe(9);
	expect(
		v.runs
			.filter((r) => r.partSlug === TIRES)
			.map((r) => r.comps?.length)
			.sort()
	).toEqual([4, 5]);
});

test('A "Not connected" printer: marking 3 tires Printing asks where, then the card says 3 of 16', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId } = await ownerWithBuild(page, 'tcmanual');
	const { organizationId } = await jobs(page, buildId);
	const created = await page.request.post('/api/printers', {
		data: { organizationId, name: 'Tire Bench', kind: 'manual' },
		headers: { origin: new URL(page.url()).origin }
	});
	expect(created.ok()).toBe(true);

	const tires = await openPrint(page, buildId);
	await chooseStatus(tires.getByTestId('part-status'), 'Printing');
	await tires.getByTestId('piece-pick-count').fill('3');
	await tires.getByTestId('piece-pick-confirm').click();
	await confirmWhere(page, 'first');
	await expect(tires).toHaveAttribute('data-s', 'Printing');
	await expect(tires.getByTestId('part-pieces')).toHaveText(`0/${N} pieces · 3 printing`);
	expect((await view(page, buildId)).state[TIRES].printingComps).toEqual([0, 1, 2]);
	// a not-connected printer queues nothing
	expect((await jobs(page, buildId)).expected).toHaveLength(0);

	await page.goto(`/builds/${buildId}`);
	await expect(card(page).getByTestId('now-pieces')).toContainText(`3 of ${N} pieces`);
	await expect(card(page).getByTestId('now-copies-change')).toBeVisible();
});

for (const width of [390, 360]) {
	test(`Phone ${width}px: the Now printing pieces line stays on one line and does not overflow`, async ({
		page
	}) => {
		test.setTimeout(90_000);
		const { buildId } = await ownerWithBuild(page, `tcphone${width}`);
		await page.setViewportSize({ width, height: 844 });
		await openPrint(page, buildId);
		await markPrinting(page, 12);

		await page.goto(`/builds/${buildId}`);
		const line = card(page).getByTestId('now-pieces');
		await expect(line).toContainText(`12 of ${N} pieces`);
		const change = card(page).getByTestId('now-copies-change');
		await expect(change).toBeVisible();
		const m = await page.evaluate(() => {
			const el = document.querySelector('[data-testid="now-pieces"]')!;
			const strong = el.querySelector('strong')!.getBoundingClientRect();
			const btn = el.querySelector('button')!.getBoundingClientRect();
			return {
				sameRow: Math.abs(btn.top + btn.height / 2 - (strong.top + strong.height / 2)) < btn.height,
				btnRight: btn.right,
				vw: document.documentElement.clientWidth,
				scroll: document.documentElement.scrollWidth
			};
		});
		// "12 of 16 pieces · Change…": the button follows the count on its row, inside the screen.
		expect(m.sameRow, 'the Change button sits on the count row').toBe(true);
		expect(m.btnRight).toBeLessThanOrEqual(m.vw);
		expect(m.scroll, 'no sideways scroll').toBeLessThanOrEqual(m.vw);
	});
}
