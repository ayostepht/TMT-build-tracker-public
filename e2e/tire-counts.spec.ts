import { expect, test } from './fixtures';
import {
	invite,
	joinViaInvite,
	keepPrintedVisible,
	ownerWithBuild,
	plateBlock,
	row,
	setGroupBy,
	uniqueEmail
} from './helpers';
import { badgeOf, closeSheets, logSheet, plateMenu } from './status-helpers';
import type { Locator, Page } from '@playwright/test';

/**
 * Parts that are N identical copies (the Tires: 16 of one piece, plate 23) and a plate's number of
 * prints.
 *
 * - Tires: "Printing" (and "Print some pieces…") in the row's status menu asks "How many tires in this
 *   print?" instead of showing a checkbox per piece; the pieces are "Copy n of 16" and the first ones
 *   left are taken. A finished Success print ticks them, a Failed one ticks nothing and flags Reprint.
 * - Number of prints: a multi-run plate says "Print N times · x of N done" in its Print-tab heading, and
 *   "Number of prints…" (plate heading menu) changes N while the plate's time and grams totals stay.
 *   Plate 12 (Connectors, Front Caster Mount, Hub Caps) is the plate used here: shared, not a twin plate,
 *   not arranged, no part split over plates. The tires plate itself is refused (its pieces decide).
 *
 * The team has no printer, so Printing is a direct mark.
 */

// A click made before the page has hydrated is lost (and `networkidle` is not a reliable signal), so the
// first menu action retries until the menu is really open; nothing else waits on time.
async function chooseStatus(badge: Locator, status: string) {
	const option = badge.page().getByTestId(`status-option-${status}`);
	await expect(async () => {
		await badge.click();
		await expect(option).toBeVisible({ timeout: 1500 });
	}).toPass({ timeout: 15_000 });
	await option.click();
}
async function chooseExtra(badge: Locator, testid: string) {
	const item = badge.page().getByTestId('status-menu').getByTestId(testid);
	await expect(async () => {
		await badge.click();
		await expect(item).toBeVisible({ timeout: 1500 });
	}).toPass({ timeout: 15_000 });
	await item.click();
}

const TIRES = 'tires';
const N = 16;
const TIRE_PLATE = 23;
const PLATE = 12;

interface ViewJson {
	plates: {
		number: number;
		parts: string[];
		runs: number;
		perPartRuns: boolean;
		estSeconds: number | null;
		slicerGrams: number | null;
	}[];
	runs: {
		id: string;
		plateNumber: number | null;
		partSlug: string | null;
		result: string;
		comps?: number[] | null;
	}[];
	state: Record<
		string,
		{ status: string; comps: Record<string, boolean>; printingComps?: number[] | null }
	>;
}

const view = async (page: Page, buildId: string) =>
	(await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as ViewJson;

const ticks = (v: ViewJson, slug = TIRES) =>
	Object.values(v.state[slug].comps).filter(Boolean).length;

const write = (page: Page, method: 'post' | 'patch', url: string, data: unknown) =>
	page.request[method](url, { data, headers: { origin: new URL(page.url()).origin } });

const head = (page: Page, plate: number) => plateBlock(page, plate);

/**
 * The plate heading's facts line: the state word, then the count ("2/16 pieces") once something is
 * done; no test id on it yet (wanted: `group-meta`), so its text is read from the heading element.
 */
const headMeta = (page: Page, plate: number) => head(page, plate).locator('header').first();

/** The grouping control is behind the Filter button at every width. */
async function groupByPlate(page: Page) {
	await setGroupBy(page, 'plate');
}

/** Print tab grouped by plate, Printed parts kept visible; returns the plate's heading. */
async function openPrint(page: Page, buildId: string, plate: number) {
	await keepPrintedVisible(page, buildId);
	await page.goto(`/builds/${buildId}/print`);
	await groupByPlate(page);
	const h = head(page, plate);
	await expect(h).toBeVisible();
	return h;
}

const tires = (page: Page) => row(page, TIRES);
const tag = (page: Page) => tires(page).getByTestId('part-pieces');

/** Tires: the count sheet from the row's status menu ("Printing"). */
async function openCount(page: Page) {
	await chooseStatus(await badgeOf(tires(page)), 'Printing');
	const dlg = tires(page).getByTestId('piece-pick');
	await expect(dlg).toBeVisible();
	await expect(dlg.getByTestId('piece-pick-count')).toBeVisible();
	return dlg;
}

/** The count sheet's number field, left as typed. */
async function enter(dlg: Locator, value: string) {
	await dlg.getByTestId('piece-pick-count').fill(value);
}

/** Finish the printing tires from the row: Printed opens the Finish & log sheet. */
async function finish(page: Page, result: 'Success' | 'Failed') {
	await chooseStatus(await badgeOf(tires(page)), 'Printed');
	const sheet = page.getByRole('dialog', { name: /Finish & log|Log a print/ });
	await expect(sheet).toBeVisible();
	await sheet.getByRole('button', { name: result, exact: true }).click();
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(sheet).toBeHidden();
}

test.describe('Tires: how many pieces in this print', () => {
	test('2, then 6 logged directly, then the rest: 2/16, 8/16, Printed', async ({ page }) => {
		const { buildId } = await ownerWithBuild(page, 'tirecount');
		await openPrint(page, buildId, TIRE_PLATE);
		await expect(tires(page)).toHaveAttribute('data-s', 'To print');
		await expect(tag(page)).toHaveText(`0/${N} pieces`);
		// the plate heading counts pieces too, not "0/1 printed" next to "Print twice": a zero count
		// is left out (the state word says To print), a count shows once something is done
		await expect(headMeta(page, TIRE_PLATE)).not.toContainText('0/1 printed');
		await expect(headMeta(page, TIRE_PLATE)).not.toContainText(`0/${N} pieces`);
		const v0 = await view(page, buildId);
		expect(v0.plates.find((p) => p.number === TIRE_PLATE)?.parts).toEqual([TIRES]);

		// The sheet asks for a number (no checkbox per tire), all 16 by default.
		let dlg = await openCount(page);
		await expect(dlg).toContainText('How many tires in this print?');
		await expect(dlg).toContainText(`of ${N} left`);
		await expect(dlg.getByTestId('piece-pick-item')).toHaveCount(0);
		await expect(dlg.getByTestId('piece-pick-count')).toHaveValue(String(N));
		await expect(dlg.getByTestId('piece-pick-confirm')).toHaveText(`Mark all ${N} pieces printing`);

		// Nothing outside 1..16 can be submitted.
		const confirm = dlg.getByTestId('piece-pick-confirm');
		const log = dlg.getByTestId('piece-pick-log');
		for (const bad of ['0', '17', '99', '', 'abc', '-1', '2.5']) {
			await enter(dlg, bad);
			await expect(confirm, `value "${bad}"`).toBeDisabled();
			await expect(log, `value "${bad}"`).toBeDisabled();
			await expect(dlg.getByRole('alert')).toContainText(`from 1 to ${N}`);
		}
		await enter(dlg, '16');
		await expect(confirm).toBeEnabled();
		await expect(dlg.getByRole('alert')).toHaveCount(0);

		// Two tires: marked printing.
		await enter(dlg, '2');
		await expect(confirm).toHaveText(`Mark 2 of ${N} pieces printing`);
		await expect(log).toHaveText('Log 2 pieces instead…');
		await confirm.click();
		await expect(dlg).toBeHidden();
		await expect(tires(page)).toHaveAttribute('data-s', 'Printing');
		await expect(tag(page)).toHaveText(`0/${N} pieces · 2 printing`);
		// the heading leaves a zero count out, so the "2 printing" count is asserted on the row's tag here and
		// on the heading once a count is done (next test); the heading's state word says Printing
		await expect(head(page, TIRE_PLATE).getByTestId('plate-status')).toHaveAttribute(
			'data-status',
			'Printing'
		);
		let v = await view(page, buildId);
		expect(v.state[TIRES].status).toBe('Printing');
		expect(v.state[TIRES].printingComps).toEqual([0, 1]);

		// Now printing on the Overview names the 2 of 16.
		await closeSheets(page);
		await page.getByRole('link', { name: 'Overview', exact: true }).click();
		await expect(page).toHaveURL(new RegExp(`/builds/${buildId}$`));
		const card = page.getByTestId('now-card');
		await expect(card).toHaveCount(1);
		await expect(card.getByTestId('now-pieces')).toContainText(`2 of ${N} pieces`);
		await expect(card.getByTestId('now-subset')).toContainText(`2 of ${N} pieces`);

		// Finish it as a Success: 2/16, back to To print, the next sheet has 14 left.
		await closeSheets(page);
		await page.getByRole('link', { name: 'Print', exact: true }).click();
		await expect(page).toHaveURL(/\/print$/);
		await groupByPlate(page);
		await finish(page, 'Success');
		await expect(tires(page)).toHaveAttribute('data-s', 'To print');
		await expect(tag(page)).toHaveText(`2/${N} pieces`);
		await expect(headMeta(page, TIRE_PLATE)).toContainText(`2/${N} pieces`);
		v = await view(page, buildId);
		expect(ticks(v)).toBe(2);
		expect(v.state[TIRES].status).toBe('To print');
		expect(v.runs).toHaveLength(1);
		expect(v.runs[0]).toMatchObject({ result: 'Success', partSlug: TIRES, comps: [0, 1] });

		// A second print of 6, logged straight away ("Log 6 pieces instead…").
		dlg = await openCount(page);
		await expect(dlg).toContainText(`of ${N - 2} left`);
		await expect(dlg.getByTestId('piece-pick-count')).toHaveValue(String(N - 2));
		await enter(dlg, String(N - 1));
		await expect(dlg.getByTestId('piece-pick-confirm')).toBeDisabled();
		await enter(dlg, '6');
		await expect(dlg.getByTestId('piece-pick-confirm')).toHaveText(
			`Mark 6 of ${N - 2} pieces printing`
		);
		await dlg.getByTestId('piece-pick-log').click();
		const logSheet = page.getByRole('dialog', { name: /Log a print/ });
		await expect(logSheet).toBeVisible();
		await expect(logSheet.getByTestId('log-pieces')).toContainText(`6 of ${N} pieces`);
		await logSheet.getByRole('button', { name: 'Success', exact: true }).click();
		await logSheet.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(logSheet).toBeHidden();
		await expect(tag(page)).toHaveText(`8/${N} pieces`);
		await expect(tires(page)).toHaveAttribute('data-s', 'To print');
		v = await view(page, buildId);
		expect(ticks(v)).toBe(8);
		expect(v.runs).toHaveLength(2);

		// The remaining 8, with the default value, marked printing. All that are left are on the printer,
		// so finishing asks "How many tires in this print?" again (prefilled, "Log all 8 tires…"), then logs.
		dlg = await openCount(page);
		await expect(dlg).toContainText(`of ${N - 8} left`);
		await expect(dlg.getByTestId('piece-pick-count')).toHaveValue(String(N - 8));
		await expect(dlg.getByTestId('piece-pick-confirm')).toHaveText(
			`Mark all ${N - 8} pieces printing`
		);
		await dlg.getByTestId('piece-pick-confirm').click();
		await expect(dlg).toBeHidden();
		await expect(tires(page)).toHaveAttribute('data-s', 'Printing');
		// all that are left are printing: no "n printing" suffix
		await expect(tag(page)).toHaveText(`8/${N} pieces`);
		await expect(headMeta(page, TIRE_PLATE)).toContainText(`8/${N} pieces`);
		await chooseStatus(await badgeOf(tires(page)), 'Printed');
		// the solo plate's heading control renders a closed copy of this sheet too: take the open one
		const ask = page.locator('dialog[open][data-testid="copies-pick-log"]');
		await expect(ask).toBeVisible();
		await expect(ask).toContainText(`of ${N - 8} left`);
		await expect(ask.getByTestId('copies-pick-log-count')).toHaveValue(String(N - 8));
		await ask.getByTestId('copies-pick-log-confirm').click();
		const last = page.getByRole('dialog', { name: /Finish & log/ });
		await expect(last).toBeVisible();
		await last.getByRole('button', { name: 'Success', exact: true }).click();
		await last.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(last).toBeHidden();
		await expect(tires(page)).toHaveAttribute('data-s', 'Printed');
		await expect(tag(page)).toHaveText(`${N}/${N} pieces`);
		v = await view(page, buildId);
		expect(ticks(v)).toBe(N);
		expect(v.state[TIRES].status).toBe('Printed');
	});

	test('"Print some pieces…" opens the same count sheet', async ({ page }) => {
		const { buildId } = await ownerWithBuild(page, 'tiremenu');
		await openPrint(page, buildId, TIRE_PLATE);
		await chooseExtra(await badgeOf(tires(page)), 'part-print-some');
		const dlg = tires(page).getByTestId('piece-pick');
		await expect(dlg).toBeVisible();
		await expect(dlg.getByTestId('piece-pick-count')).toBeVisible();
		await expect(dlg).toContainText('How many tires in this print?');
		await enter(dlg, '3');
		await dlg.getByTestId('piece-pick-confirm').click();
		await expect(dlg).toBeHidden();
		await expect(tag(page)).toHaveText(`0/${N} pieces · 3 printing`);
		expect((await view(page, buildId)).state[TIRES].printingComps).toEqual([0, 1, 2]);
	});

	test('The plate heading shows the piece count and the "n printing" count once a count is done', async ({
		page
	}) => {
		const { buildId } = await ownerWithBuild(page, 'tirehead');
		await openPrint(page, buildId, TIRE_PLATE);
		// 2 tires printed and logged: the heading now carries the count.
		let dlg = await openCount(page);
		await enter(dlg, '2');
		await dlg.getByTestId('piece-pick-confirm').click();
		await expect(dlg).toBeHidden();
		await finish(page, 'Success');
		await expect(tag(page)).toHaveText(`2/${N} pieces`);
		await expect(headMeta(page, TIRE_PLATE)).toContainText(`2/${N} pieces`);
		// 3 more are printing: the row's tag and the plate heading both say so.
		dlg = await openCount(page);
		await enter(dlg, '3');
		await dlg.getByTestId('piece-pick-confirm').click();
		await expect(dlg).toBeHidden();
		await expect(tires(page)).toHaveAttribute('data-s', 'Printing');
		await expect(tag(page)).toHaveText(`2/${N} pieces · 3 printing`);
		await expect(headMeta(page, TIRE_PLATE)).toContainText(`2/${N} pieces · 3 printing`);
		await expect(head(page, TIRE_PLATE).getByTestId('plate-status')).toHaveAttribute(
			'data-status',
			'Printing'
		);
	});

	test('A failed 2-piece print ticks nothing and flags Reprint', async ({ page }) => {
		const { buildId } = await ownerWithBuild(page, 'tirefail');
		await openPrint(page, buildId, TIRE_PLATE);
		const dlg = await openCount(page);
		await enter(dlg, '2');
		await dlg.getByTestId('piece-pick-confirm').click();
		await expect(dlg).toBeHidden();
		await expect(tires(page)).toHaveAttribute('data-s', 'Printing');
		await finish(page, 'Failed');
		await expect(tires(page)).toHaveAttribute('data-s', 'Reprint');
		await expect(tag(page)).toHaveText(`0/${N} pieces`);
		const v = await view(page, buildId);
		expect(ticks(v)).toBe(0);
		expect(v.state[TIRES].status).toBe('Reprint');
		expect(v.runs).toHaveLength(1);
		expect(v.runs[0]).toMatchObject({ result: 'Failed', comps: [0, 1] });
		// All 16 are still to print.
		const again = await openCount(page);
		await expect(again).toContainText(`of ${N} left`);
	});

	test('"Log a print on plate 23" from the plate heading asks how many tires too', async ({
		page
	}) => {
		const { buildId } = await ownerWithBuild(page, 'tireplatelog');
		const h = await openPrint(page, buildId, TIRE_PLATE);
		// "Log a print…" sits in the plate heading's menu.
		const ask = page.locator('dialog[open][data-testid="copies-pick-log"]');
		await expect(async () => {
			await plateMenu(h, 'plate-log');
			await expect(ask).toBeVisible({ timeout: 1500 });
		}).toPass({ timeout: 15_000 });
		await expect(ask).toContainText('How many tires in this print?');
		await expect(ask).toContainText(`of ${N} left`);
		await expect(ask.getByTestId('copies-pick-log-count')).toHaveValue(String(N));
		await ask.getByTestId('copies-pick-log-count').fill('3');
		await expect(ask.getByTestId('copies-pick-log-confirm')).toHaveText(`Log 3 of ${N} tires…`);
		await ask.getByTestId('copies-pick-log-confirm').click();
		const sheet = page.getByRole('dialog', { name: /Finish & log|Log a print/ });
		await expect(sheet).toBeVisible();
		await expect(sheet).toContainText(`3 of ${N} pieces`);
		await sheet.getByRole('button', { name: 'Success', exact: true }).click();
		await sheet.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(sheet).toBeHidden();
		await expect(tag(page)).toHaveText(`3/${N} pieces`);
		const v = await view(page, buildId);
		expect(ticks(v)).toBe(3);
		expect(v.runs).toHaveLength(1);
		expect(v.runs[0]).toMatchObject({ result: 'Success', comps: [0, 1, 2] });
	});

	for (const width of [390, 360]) {
		test(`Phone ${width}px: the count sheet does not overflow and its buttons are reachable`, async ({
			page
		}) => {
			const { buildId } = await ownerWithBuild(page, `tirephone${width}`);
			await page.setViewportSize({ width, height: 800 });
			await openPrint(page, buildId, TIRE_PLATE);
			const dlg = await openCount(page);
			await enter(dlg, '4');
			const confirm = dlg.getByTestId('piece-pick-confirm');
			const log = dlg.getByTestId('piece-pick-log');
			await expect(confirm).toBeVisible();
			await confirm.scrollIntoViewIfNeeded();
			for (const el of [confirm, log, dlg.getByTestId('piece-pick-count')]) {
				const box = await el.boundingBox();
				expect(box).not.toBeNull();
				expect(box!.x).toBeGreaterThanOrEqual(0);
				expect(box!.x + box!.width).toBeLessThanOrEqual(width);
			}
			// The error line also fits.
			await enter(dlg, '99');
			await expect(dlg.getByRole('alert')).toBeVisible();
			const overflow = await dlg.evaluate((el) => {
				const body = el.querySelector('.ds-modal__body') as HTMLElement;
				return {
					dlg: el.scrollWidth - el.clientWidth,
					body: body.scrollWidth - body.clientWidth,
					page: document.documentElement.scrollWidth - document.documentElement.clientWidth
				};
			});
			expect(overflow.dlg).toBeLessThanOrEqual(0);
			expect(overflow.body).toBeLessThanOrEqual(0);
			expect(overflow.page).toBeLessThanOrEqual(0);

			await enter(dlg, '4');
			await confirm.click();
			await expect(tires(page)).toHaveAttribute('data-s', 'Printing');
		});
	}
});

test.describe('Number of prints for a plate', () => {
	const runsText = (n: number, done: number) => `Print ${n} times · ${done} of ${n} done`;
	const plate = (v: ViewJson) => v.plates.find((p) => p.number === PLATE)!;

	test('change it, totals stay, log prints, the minimum is the logged prints', async ({ page }) => {
		const { buildId } = await ownerWithBuild(page, 'plateruns');
		const patched = await write(page, 'patch', `/api/builds/${buildId}/plates/${PLATE}`, {
			slicerGrams: 300
		});
		expect(patched.ok()).toBe(true);
		const v0 = await view(page, buildId);
		const before = plate(v0);
		expect(before.runs).toBe(1);
		expect(before.perPartRuns).toBe(false);
		const totalSec = (before.estSeconds ?? 0) * before.runs;
		const totalG = (before.slicerGrams ?? 0) * before.runs;
		expect(totalSec).toBeGreaterThan(0);
		expect(totalG).toBe(300);

		const h = await openPrint(page, buildId, PLATE);
		// One print: no "Print N times" text.
		await expect(h.getByTestId('plate-runs')).toHaveCount(0);

		await expect(h.getByTestId('plate-time')).toHaveText(/^~12 h$/);
		await expect(h.getByTestId('plate-grams')).toContainText('300 g');
		await chooseExtra(h.getByTestId('plate-more'), 'plate-runs-menu');
		// Every plate has its own (closed) sheet in the page: take the open one.
		const sheet = page.locator('dialog[open][data-testid="plate-runs-sheet"]');
		await expect(sheet).toBeVisible();
		await expect(sheet.getByRole('heading')).toHaveText(`Number of prints for plate ${PLATE}`);
		const input = sheet.getByTestId('plate-runs-input');
		const save = sheet.getByTestId('plate-runs-save');
		await expect(input).toHaveValue('1');
		await expect(save).toHaveText('Done');
		// Out of range or not a number: cannot be saved.
		for (const bad of ['0', '21', '', 'x']) {
			await input.fill(bad);
			await expect(save, `value "${bad}"`).toBeDisabled();
		}
		await input.fill('3');
		await expect(save).toHaveText('Save');
		await expect(save).toBeEnabled();
		await expect(sheet.getByTestId('plate-runs-each')).toContainText('Each of the 3 prints');
		await save.click();
		await expect(sheet).toBeHidden();

		await expect(h.getByTestId('plate-runs')).toHaveText(runsText(3, 0));
		// Per print it is a third; the totals are what they were.
		await expect(h.getByTestId('plate-time')).toContainText('4.0 h per run');
		await expect(h.getByTestId('plate-time')).toContainText('12 h total');
		await expect(h.getByTestId('plate-grams')).toContainText('100 g per run');
		await expect(h.getByTestId('plate-grams')).toContainText('300 g total');
		let v = await view(page, buildId);
		expect(plate(v).runs).toBe(3);
		// The plate's total time and grams are the same, shared out between 3 prints.
		expect((plate(v).estSeconds ?? 0) * 3).toBeCloseTo(totalSec, -1);
		expect((plate(v).slicerGrams ?? 0) * 3).toBeCloseTo(totalG, 1);

		// Activity: one line for the change.
		await closeSheets(page);
		await page.getByRole('link', { name: 'Activity', exact: true }).click();
		await expect(page).toHaveURL(/\/activity$/);
		const changed = page.locator('.activity li').filter({ hasText: /to 3 prints \(was 1\)/ });
		await expect(changed).toHaveCount(1);
		await expect(changed).toContainText(`plate ${PLATE}`);

		// Log one print: 1 of 3 done.
		await page.goto(`/builds/${buildId}/print`);
		await groupByPlate(page);
		const h2 = head(page, PLATE);
		await expect(h2.getByTestId('plate-runs')).toHaveText(runsText(3, 0));
		const logPlate = async (n: number) => {
			await plateMenu(h2, 'plate-log');
			const log = logSheet(page);
			await expect(log).toBeVisible();
			await log.getByRole('button', { name: 'Success', exact: true }).click();
			await log.getByRole('button', { name: 'Save', exact: true }).click();
			await expect(log).toBeHidden();
			await expect(h2.getByTestId('plate-runs')).toHaveText(runsText(3, n));
		};
		await logPlate(1);
		v = await view(page, buildId);
		expect(v.runs.filter((r) => r.plateNumber === PLATE && r.result === 'Success')).toHaveLength(1);

		await logPlate(2);

		// Two logged: the sheet's minimum is 2.
		await h2.getByTestId('plate-runs').click();
		await expect(sheet).toBeVisible();
		await expect(sheet.getByTestId('plate-runs-hint')).toContainText('2 prints already logged');
		await expect(sheet.getByTestId('plate-runs-hint')).toContainText('at least 2');
		await input.fill('1');
		await expect(save).toBeDisabled();
		await expect(sheet.getByRole('alert')).toContainText('from 2 to 20');
		await input.fill('2');
		await expect(save).toBeEnabled();
		// The server refuses it as well.
		const low = await write(page, 'patch', `/api/builds/${buildId}/plates/${PLATE}`, { runs: 1 });
		expect(low.status()).toBe(400);
		expect(await low.text()).toContain('at least 2');
		// Raise it to 4 from the sheet: the heading follows, the logged prints stay.
		await input.fill('4');
		await save.click();
		await expect(sheet).toBeHidden();
		await expect(h2.getByTestId('plate-runs')).toHaveText(runsText(4, 2));
		v = await view(page, buildId);
		expect(plate(v).runs).toBe(4);
		expect((plate(v).estSeconds ?? 0) * 4).toBeCloseTo(totalSec, -1);
		expect((plate(v).slicerGrams ?? 0) * 4).toBeCloseTo(totalG, 1);
	});

	test('the tires plate is refused: the pieces decide when it is done', async ({ page }) => {
		const { buildId } = await ownerWithBuild(page, 'tiresruns');
		const h = await openPrint(page, buildId, TIRE_PLATE);
		await expect(h.getByTestId('plate-runs')).toHaveCount(0);
		await expect.poll(() => tires(page).getByTestId('plate-runs-menu').count()).toBe(0);
		const res = await write(page, 'patch', `/api/builds/${buildId}/plates/${TIRE_PLATE}`, {
			runs: 3
		});
		expect(res.status()).toBe(409);
		expect((await view(page, buildId)).plates.find((p) => p.number === TIRE_PLATE)!.runs).toBe(1);
	});

	test('a viewer sees the text but cannot change it (403)', async ({ page, browser }) => {
		const { buildId, chapterUrl } = await ownerWithBuild(page, 'runsviewer');
		const ok = await write(page, 'patch', `/api/builds/${buildId}/plates/${PLATE}`, { runs: 2 });
		expect(ok.ok()).toBe(true);

		await page.goto(chapterUrl);
		const email = uniqueEmail('runsviewer');
		const link = await invite(page, email, 'viewer');
		const joiner = await joinViaInvite(browser, link, 'Vera Viewer', email);
		try {
			await joiner.page.goto(`/builds/${buildId}/print`);
			await groupByPlate(joiner.page);
			const h = head(joiner.page, PLATE);
			await expect(h).toBeVisible();
			const text = h.getByTestId('plate-runs');
			await expect(text).toHaveText(runsText(2, 0));
			// Text only: not a button.
			await expect(text).not.toHaveRole('button');
			await expect(joiner.page.locator('dialog[data-testid="plate-runs-sheet"]')).toHaveCount(0);
			const res = await joiner.page.request.patch(`/api/builds/${buildId}/plates/${PLATE}`, {
				data: { runs: 3 },
				headers: { origin: new URL(joiner.page.url()).origin }
			});
			expect(res.status()).toBe(403);
			expect(plate(await view(joiner.page, buildId)).runs).toBe(2);
		} finally {
			await joiner.context.close();
		}
	});
});
