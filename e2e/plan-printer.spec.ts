import { expect, newClientContext, test } from './fixtures';
import {
	closeFilter,
	invite,
	joinViaInvite,
	openFilter,
	ownerWithBuild,
	plateBlock,
	setGroupBy,
	uniqueEmail
} from './helpers';
import { chooseExtra, offers } from './status-helpers';
import type { Page } from '@playwright/test';

// Print planner, Phase 1: plan which workspace printer a plate goes on (a label for the team, nothing
// is sent to a printer). Plan sheet, chips, Print toolbar filter, Activity sentence, landing Next-up.
// Every test makes its own user, workspace, printers and build; no template-level data changes.
// A plate's chip follows the live plan (there is nothing to accept), so every plate carries one; "Plan for
// printer…" pins a plate to a printer, which is what these tests look for.

const settled = (page: Page) => page.waitForLoadState('networkidle');

async function orgOf(page: Page, buildId: string) {
	return (
		(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
			organizationId: string;
		}
	).organizationId;
}

async function addManual(page: Page, org: string, name: string): Promise<string> {
	const r = await page.request.post('/api/printers', {
		data: { organizationId: org, name, kind: 'manual' },
		headers: { origin: new URL(page.url()).origin }
	});
	expect(r.ok()).toBe(true);
	return ((await r.json()) as { printer: { id: string } }).printer.id;
}

/** The plate heading's "more" button: its menu offers "Plan for printer…" (solo plates too). */
const plateBadge = (page: Page, n: number) => plateBlock(page, n).getByTestId('plate-more');
/** The planned-printer chip in the heading's facts line (hidden at 760 px and below). */
const chip = (page: Page, n: number) => plateBlock(page, n).getByTestId('plate-planned');

async function openPrint(page: Page, buildId: string) {
	await page.goto(`/builds/${buildId}/print`);
	await settled(page);
	await setGroupBy(page, 'plate');
	await expect(page.locator('#plate-1')).toBeVisible();
}

/** Every plate carries its own (closed) plan sheet: the open one is the one under test. */
const openSheet = (page: Page) => page.locator('dialog[open][data-testid="plan-sheet"]');

/** plate number -> printer id of the plates pinned to a printer (the live plan's own choices are not pins). */
async function plannedPins(page: Page, buildId: string): Promise<Record<number, string>> {
	const v = (await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as {
		plates: { number: number; plannedPrinterId?: string | null; plannedPinned?: boolean }[];
	};
	const out: Record<number, string> = {};
	for (const p of v.plates)
		if (p.plannedPinned && p.plannedPrinterId) out[p.number] = p.plannedPrinterId;
	return out;
}

async function planPlate(page: Page, n: number, printerId: string) {
	await chooseExtra(plateBadge(page, n), 'plate-plan');
	const sheet = openSheet(page);
	await expect(sheet).toBeVisible();
	await sheet.locator(`[data-testid="plan-option"][data-printer="${printerId}"]`).click();
	await expect(sheet).toBeHidden();
}

/** Owner with a build, an invited editor in a second context, and two manual printers. */
async function setup(page: Page, browser: import('@playwright/test').Browser, label: string) {
	const { buildId, chapterUrl } = await ownerWithBuild(page, label);
	const org = await orgOf(page, buildId);
	const a = `Alpha ${label} ${Date.now().toString(36)}`;
	const b = `Bravo ${label} ${Date.now().toString(36)}`;
	const idA = await addManual(page, org, a);
	const idB = await addManual(page, org, b);
	await page.goto(chapterUrl);
	const email = uniqueEmail(`${label}-ed`);
	const link = await invite(page, email, 'editor');
	const editor = await joinViaInvite(browser, link, 'Eddie Editor', email);
	return { buildId, chapterUrl, org, a, b, idA, idB, editor };
}

test('an editor plans plates for two printers; chips persist, a second member sees them, Activity says so', async ({
	page,
	browser
}) => {
	test.setTimeout(150_000);
	const { buildId, a, b, idA, idB, editor } = await setup(page, browser, 'plan');
	try {
		// The owner watches the Print tab live in the other context.
		await openPrint(editor.page, buildId);
		expect(await plannedPins(editor.page, buildId)).toEqual({});

		await openPrint(page, buildId);
		await planPlate(page, 1, idA);
		await planPlate(page, 2, idB);
		await expect(chip(page, 1)).toContainText(a);
		await expect(chip(page, 2)).toContainText(b);
		expect(await plannedPins(page, buildId)).toEqual({ 1: idA, 2: idB });

		// Reload keeps them.
		await page.reload();
		await settled(page);
		await expect(chip(page, 1)).toContainText(a);
		await expect(chip(page, 2)).toContainText(b);

		// The second member sees the change live (no reload), the chip is a label for an editor too.
		await expect(chip(editor.page, 1)).toContainText(a);
		await expect(chip(editor.page, 2)).toContainText(b);

		// Activity tab names the printer.
		await page.goto(`/builds/${buildId}/activity`);
		await expect(page.locator('.activity')).toContainText(/planned plate 1 for/i);
		await expect(page.locator('.activity')).toContainText(a);
		await expect(page.locator('.activity')).toContainText(b);
	} finally {
		await editor.context.close();
	}
});

test('the Print tab filters by planned printer, and the choice survives a reload', async ({
	page,
	browser
}) => {
	test.setTimeout(150_000);
	const { buildId, idA, idB, editor } = await setup(page, browser, 'filter');
	try {
		await openPrint(page, buildId);
		await planPlate(page, 1, idA);
		await planPlate(page, 2, idB);
		const groups = page.locator('section[id^="plate-"]');
		await expect(groups.first()).toBeVisible();
		const all = await groups.count();
		expect(all).toBeGreaterThan(2);

		// The printer filter lives in the Filter sheet. The live plan fills the printers too, so a
		// printer's list holds its pinned plate and whatever the plan put there; the other printer's
		// pinned plate is not in it.
		const pick = async (value: string) => {
			const sheet = await openFilter(page);
			await sheet.getByTestId('print-printer-filter').selectOption(value);
			await closeFilter(page);
		};
		await pick(idA);
		await expect(page.locator('#plate-1')).toBeVisible();
		await expect(page.locator('#plate-2')).toHaveCount(0);

		// Survives a reload (and the Filter button counts it).
		await page.reload();
		await settled(page);
		await expect(page.getByTestId('print-filter-open')).toContainText('Filter · one printer');
		const sheet = await openFilter(page);
		await expect(sheet.getByTestId('print-printer-filter')).toHaveValue(idA);
		await closeFilter(page);
		await expect(page.locator('#plate-1')).toBeVisible();
		await expect(page.locator('#plate-2')).toHaveCount(0);

		await pick(idB);
		await expect(page.locator('#plate-2')).toBeVisible();
		await expect(page.locator('#plate-1')).toHaveCount(0);

		// "None": plates nobody planned. Both are planned, so neither is there.
		await pick('none');
		await expect(page.locator('#plate-1')).toHaveCount(0);
		await expect(page.locator('#plate-2')).toHaveCount(0);

		await pick('all');
		await expect(groups).toHaveCount(all);
	} finally {
		await editor.context.close();
	}
});

test('No planned printer clears the chip', async ({ page, browser }) => {
	test.setTimeout(150_000);
	const { buildId, idA, editor } = await setup(page, browser, 'clear');
	try {
		await openPrint(page, buildId);
		await planPlate(page, 1, idA);
		await expect(chip(page, 1)).toBeVisible();
		expect(await plannedPins(page, buildId)).toEqual({ 1: idA });

		await chooseExtra(plateBadge(page, 1), 'plate-plan');
		const sheet = openSheet(page);
		await expect(sheet).toBeVisible();
		await sheet.getByTestId('plan-none').click();
		await expect(sheet).toBeHidden();
		// No pin any more: the plan decides (the chip stays, it is the live plan's printer).
		await expect.poll(() => plannedPins(page, buildId)).toEqual({});

		await page.reload();
		await settled(page);
		expect(await plannedPins(page, buildId)).toEqual({});

		await page.goto(`/builds/${buildId}/activity`);
		await expect(page.locator('.activity')).toContainText(
			/cleared the planned printer of plate 1/i
		);
	} finally {
		await editor.context.close();
	}
});

test('a viewer sees the chip but cannot plan; the API refuses a viewer and a foreign printer', async ({
	page,
	browser
}) => {
	test.setTimeout(150_000);
	const { buildId, chapterUrl, a, idA, idB } = await setup(page, browser, 'perm');
	// A second user with their own workspace and printer: not ours.
	const other = await newClientContext(browser);
	const op = await other.newPage();
	let foreignId: string;
	try {
		const otherBuild = await ownerWithBuild(op, 'plan-foreign');
		foreignId = await addManual(op, await orgOf(op, otherBuild.buildId), 'Foreign printer');
	} finally {
		await other.close();
	}

	await openPrint(page, buildId);
	await planPlate(page, 1, idA);

	// The owner (an editor-level role) may plan; a printer of another workspace is not found.
	const origin = new URL(page.url()).origin;
	const foreign = await page.request.put(`/api/builds/${buildId}/plan/assign`, {
		data: { plates: [2], printerId: foreignId },
		headers: { origin }
	});
	expect(foreign.status()).toBe(404);

	await page.goto(chapterUrl);
	const email = uniqueEmail('plan-viewer');
	const link = await invite(page, email, 'viewer');
	const v = await joinViaInvite(browser, link, 'Vera Viewer', email);
	try {
		await v.page.goto(`/builds/${buildId}/print`);
		await settled(v.page);
		await setGroupBy(v.page, 'plate');
		await expect(chip(v.page, 1)).toContainText(a);
		// A viewer's heading has no "more" menu, so no "Plan for printer…".
		expect(await offers(plateBadge(v.page, 2), 'plate-plan')).toBe(false);
		await expect(v.page.getByTestId('plate-plan')).toHaveCount(0);

		const res = await v.page.request.put(`/api/builds/${buildId}/plan/assign`, {
			data: { plates: [2], printerId: idB },
			headers: { origin: new URL(v.page.url()).origin }
		});
		expect(res.status()).toBe(403);
		// Nothing changed.
		await v.page.reload();
		await settled(v.page);
		expect(await plannedPins(v.page, buildId)).toEqual({ 1: idA });
	} finally {
		await v.context.close();
	}
});

test('the landing Next-up card names the next plate on each printer', async ({ page, browser }) => {
	test.setTimeout(150_000);
	const { buildId, chapterUrl, a, b, idA, idB, editor } = await setup(page, browser, 'nextup');
	try {
		await openPrint(page, buildId);
		await planPlate(page, 1, idA);
		await planPlate(page, 2, idB);

		// The plan's own first row per printer, as the Print tab's "Next up" line names it.
		const planned = async (name: string) => {
			const line = page.getByTestId('next-up-row').filter({ hasText: `Next up on ${name}:` });
			await expect(line).toBeVisible();
			return Number(await line.getByTestId('next-up-plate').getAttribute('data-plate'));
		};
		await settled(page);
		const nextA = await planned(a);
		const nextB = await planned(b);

		// The landing card follows the same order: each printer's entry names that printer's own next plate.
		await page.goto(chapterUrl);
		await settled(page);
		const list = page.getByTestId('next-up-printers').first();
		await expect(list).toBeVisible();
		const entries = list.getByTestId('next-up-printer');
		await expect(entries).toHaveCount(2);
		const entry = (name: string) => entries.filter({ hasText: `Next on ${name}:` });
		await expect(entry(a)).toHaveAttribute('data-plate', String(nextA));
		await expect(entry(b)).toHaveAttribute('data-plate', String(nextB));
		await expect(entry(a)).toContainText(`Plate ${nextA}`);
		await expect(entry(b)).toContainText(`Plate ${nextB}`);
	} finally {
		await editor.context.close();
	}
});

for (const width of [390, 360]) {
	test(`phone ${width}px: planning works and nothing overflows sideways`, async ({
		page,
		browser
	}) => {
		test.setTimeout(150_000);
		const { buildId, chapterUrl, a, idA, editor } = await setup(page, browser, `ph${width}`);
		try {
			await page.setViewportSize({ width, height: 844 });
			await openPrint(page, buildId);
			await planPlate(page, 1, idA);
			await expect(chip(page, 1)).toContainText(a);
			// On a phone the heading drops the chip (the facts line is state, grams and time only).
			await expect(chip(page, 1)).toBeHidden();

			// The sheet itself fits.
			await chooseExtra(plateBadge(page, 2), 'plate-plan');
			const sheet = openSheet(page);
			await expect(sheet).toBeVisible();
			const m = await sheet.evaluate((el) => ({
				dlg: el.scrollWidth - el.clientWidth,
				page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
				right: el.getBoundingClientRect().right
			}));
			expect(m.dlg).toBeLessThanOrEqual(0);
			expect(m.page).toBeLessThanOrEqual(0);
			expect(m.right).toBeLessThanOrEqual(width);
			await page.keyboard.press('Escape');
			await expect(sheet).toBeHidden();

			// The Print tab (chip + toolbar) and the landing card fit the viewport.
			const overflow = (scope = 'body') =>
				page.evaluate((sel) => {
					const vw = document.documentElement.clientWidth;
					const out = [...document.querySelectorAll<HTMLElement>(`${sel} *`)]
						.filter((el) => {
							const r = el.getBoundingClientRect();
							return r.width > 0 && r.right > vw + 1 && !el.closest('[hidden], dialog:not([open])');
						})
						.slice(0, 5)
						.map((el) => {
							const r = el.getBoundingClientRect();
							return `${el.tagName}.${el.className}[${el.dataset.testid ?? ''}] "${(el.textContent ?? '').trim().slice(0, 40)}" right=${Math.round(r.right)}`;
						});
					return { out, scroll: document.documentElement.scrollWidth, client: vw };
				}, scope);
			let o = await overflow();
			expect(o.out, `overflowing on Print at ${width}px`).toEqual([]);
			expect(o.scroll).toBeLessThanOrEqual(o.client);

			// Hosted: the Next-up card lives on the team page (the workspace landing), not on `/`.
			await page.goto(chapterUrl);
			await settled(page);
			await expect(page.getByTestId('next-up-printers').first()).toBeVisible();
			// Only the Next-up card is ours; the page itself must not scroll sideways either.
			o = await overflow('[data-testid="next-up-card"]');
			expect(o.out, `overflowing on the landing at ${width}px`).toEqual([]);
			expect(o.scroll).toBeLessThanOrEqual(o.client);
		} finally {
			await editor.context.close();
		}
	});
}
