import { expect, test } from './fixtures';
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
import type { Page } from '@playwright/test';

// Print planner Phase 3c: the Plan view on the Print tab. The plan is computed in the browser from the
// printers (here: Not connected ones, nothing is ever contacted) and typed times per printer. Editors
// pin and move plates (a plate's planned printer follows the live plan, there is nothing to accept); viewers
// see it read-only and the API refuses them. Manual moves and printer preferences: plan-move / plan-prefs specs.

const settled = (page: Page) => page.waitForLoadState('networkidle');

async function orgOf(page: Page, buildId: string) {
	return (
		(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
			organizationId: string;
		}
	).organizationId;
}
const originOf = (page: Page) => new URL(page.url()).origin;

async function addManual(page: Page, org: string, name: string): Promise<string> {
	const r = await page.request.post('/api/printers', {
		data: { organizationId: org, name, kind: 'manual' },
		headers: { origin: originOf(page) }
	});
	expect(r.ok()).toBe(true);
	return ((await r.json()) as { printer: { id: string } }).printer.id;
}

async function typeTime(
	page: Page,
	buildId: string,
	plate: number,
	printerId: string,
	sec: number
) {
	const r = await page.request.put(`/api/builds/${buildId}/plates/${plate}/printer-time`, {
		data: { printerId, seconds: sec },
		headers: { origin: originOf(page) }
	});
	expect(r.ok()).toBe(true);
}

/** Owner, a build, two Not connected printers and typed times for plates 1 to 3 on both. */
async function setup(page: Page, label: string) {
	const { buildId, chapterUrl } = await ownerWithBuild(page, label);
	const org = await orgOf(page, buildId);
	const tag = Date.now().toString(36);
	const a = `Alpha ${tag}`;
	const b = `Bravo ${tag}`;
	const idA = await addManual(page, org, a);
	const idB = await addManual(page, org, b);
	for (const n of [1, 2, 3]) {
		await typeTime(page, buildId, n, idA, 3 * 3600 + n * 600);
		await typeTime(page, buildId, n, idB, 5 * 3600 + n * 600);
	}
	return { buildId, chapterUrl, a, b, idA, idB };
}

async function openPlan(page: Page, buildId: string) {
	await page.goto(`/builds/${buildId}/print`);
	await settled(page);
	await page.getByTestId('print-view-plan').click();
	await expect(page.getByTestId('plan-view')).toBeVisible();
	await expect(page.getByTestId('plan-printer').first()).toBeVisible();
}

test('the Plan view proposes rows per printer and remembers the segment; the plates follow the live plan with nothing to accept', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, a } = await setup(page, 'planview');

	await openPlan(page, buildId);
	await expect(page.getByTestId('plan-printer')).toHaveCount(2);
	await expect(page.getByTestId('plan-printer').filter({ hasText: a })).toContainText('Free now');
	await expect(page.getByTestId('plan-row').first()).toBeVisible();
	await expect(page.getByTestId('plan-projected')).toContainText('Projected: all plates done');
	// There is no accept step any more.
	await expect(page.getByTestId('plan-accept')).toHaveCount(0);

	// The segment is remembered per build.
	await page.reload();
	await settled(page);
	await expect(page.getByTestId('plan-view')).toBeVisible();

	// Without accepting anything the plates already carry their planned printer, and no activity row says "accepted".
	await page.getByTestId('print-view-parts').click();
	await expect(page.getByTestId('plate-planned').first()).toBeVisible();
	await page.goto(`/builds/${buildId}/activity`);
	await settled(page);
	await expect(page.locator('.activity')).not.toContainText(/accepted the plan/i);
});

test('pin to a printer keeps a plate there, Move to pins to another printer, Start opens the printer question', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, a, b, idB } = await setup(page, 'planpin');
	await openPlan(page, buildId);

	const row = page.getByTestId('plan-row').first();
	const plate = await row.getAttribute('data-plate');
	await row.getByTestId('plan-pin').click();
	// Pinned: the row offers Unpin instead.
	await expect(
		page
			.locator(`[data-testid="plan-row"][data-plate="${plate}"]`)
			.first()
			.getByTestId('plan-unpin')
	).toBeVisible();

	// Move it: "Move to…" opens the move sheet, the printer and place picked pin it there (a manual printer
	// has no bed size, so the move asks for a yes first).
	const moving = page.locator(`[data-testid="plan-row"][data-plate="${plate}"]`).first();
	await moving.getByTestId('plan-move').click();
	const pop = page.getByTestId('plan-tl-pop');
	await expect(pop).toBeVisible();
	await pop.locator(`[data-testid="plan-move-printer"][data-printer="${idB}"]`).click();
	await pop.locator(`[data-testid="plan-move-position"][data-printer="${idB}"]`).first().click();
	await page.getByTestId('plan-move-confirm-go').click();
	await expect(pop).toBeHidden();
	await expect(
		page
			.getByTestId('plan-printer')
			.filter({ hasText: b })
			.locator(`[data-testid="plan-row"][data-plate="${plate}"]`)
			.first()
			.getByTestId('plan-hand')
	).toBeVisible();
	await expect(
		page.getByTestId('plan-printer').filter({ hasText: a }).locator(`[data-plate="${plate}"]`)
	).toHaveCount(0);

	// Start… on a free printer asks where it is printing (nothing is sent anywhere); cancel closes it.
	const start = page.getByTestId('plan-start').first();
	await expect(start).toBeVisible();
	await start.click();
	await expect(page.getByTestId('where-printing')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByTestId('where-printing')).toBeHidden();
});

test('a viewer sees the plan read-only and the API refuses their write', async ({
	page,
	browser
}) => {
	test.setTimeout(150_000);
	const { buildId, chapterUrl, idA } = await setup(page, 'planro');
	await page.goto(chapterUrl);
	const email = uniqueEmail('planro-v');
	const link = await invite(page, email, 'viewer');
	const v = await joinViaInvite(browser, link, 'Vera Viewer', email);
	try {
		await v.page.goto(`/builds/${buildId}/print`);
		await settled(v.page);
		await v.page.getByTestId('print-view-plan').click();
		await expect(v.page.getByTestId('plan-row').first()).toBeVisible();
		await expect(v.page.getByTestId('plan-projected')).toBeVisible();
		for (const id of ['plan-pin', 'plan-unpin', 'plan-move', 'plan-start'])
			await expect(v.page.getByTestId(id)).toHaveCount(0);
		const r = await v.page.request.post(`/api/builds/${buildId}/plan/move`, {
			data: { plate: 1, printerId: idA, confirm: true },
			headers: { origin: originOf(v.page) }
		});
		expect(r.status()).toBe(403);
	} finally {
		await v.context.close();
	}
});

test('the Parts view shows "Next up" from the plan: a Start button, a link to the plate, "+N more", and a chip on the plate', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, a, b } = await setup(page, 'plannext');
	const org = await orgOf(page, buildId);
	await addManual(page, org, `Charlie ${Date.now().toString(36)}`);
	await page.goto(`/builds/${buildId}/print`);
	await settled(page);

	const strip = page.getByTestId('next-up');
	await expect(strip).toBeVisible();
	await expect(page.getByTestId('next-up-row')).toHaveCount(2);
	await expect(strip).toContainText(/start now/);
	await expect(page.getByTestId('next-up-more')).toContainText('+1 more printer');
	await expect(page.getByTestId('plate-next-chip').first()).toContainText(/Next on /);

	// The line's InfoTip opens on a click and closes on Escape.
	const tipButton = page.getByRole('button', { name: /^About next up on / }).first();
	await tipButton.click();
	const tip = page
		.getByRole('note')
		.filter({ hasText: /This is the plan's next plate/ })
		.first();
	await expect(tip).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(tip).toBeHidden();

	// The same plate as the Plan view's first row for that printer.
	const first = page.getByTestId('next-up-row').first();
	const plate = await first.getByTestId('next-up-plate').getAttribute('data-plate');
	await first.getByTestId('next-up-plate').click();
	await expect(page.locator(`#plate-${plate}`)).toBeInViewport();

	// Start… opens the printer question; "+N more" opens the Plan view.
	await first.getByTestId('next-up-start').click();
	await expect(page.getByTestId('where-printing')).toBeVisible();
	await page.keyboard.press('Escape');
	await page.getByTestId('next-up-more').click();
	await expect(page.getByTestId('plan-view')).toBeVisible();
	await expect(page.getByTestId('next-up')).toHaveCount(0);
	void a;
	void b;
});

test('the chip, Next up and the Print filter follow the live plan: nothing to accept, and the plan moves them when it changes', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, idA, idB, a, b } = await setup(page, 'planlive');
	const chip = (n: number) => plateBlock(page, n).getByTestId('plate-planned');
	await page.goto(`/builds/${buildId}/print`);
	await settled(page);
	await setGroupBy(page, 'plate');

	// The slower printer is never first choice: plate 1 is planned on the faster one without any accepting.
	await expect(page.getByTestId('next-up')).toBeVisible();
	await expect(page.getByTestId('next-up-changed')).toHaveCount(0);
	await expect(chip(1)).toContainText(a);

	// Pin plates 1 to 3 on the other printer: the chips, "Next on" and the printer filter follow at once.
	const pin = await page.request.put(`/api/builds/${buildId}/plan/assign`, {
		data: { plates: [1, 2, 3], printerId: idB, pinned: true },
		headers: { origin: originOf(page) }
	});
	expect(pin.ok()).toBe(true);
	await page.reload();
	await settled(page);
	await setGroupBy(page, 'plate');
	for (const n of [1, 2, 3]) await expect(chip(n)).toContainText(b);
	await expect(page.getByTestId('plate-next-chip').first()).toContainText(`Next on ${b}`);
	// The printer filter is in the Filter sheet.
	const filter = await openFilter(page);
	await filter.getByTestId('print-printer-filter').selectOption(idB);
	await expect(page.locator('#plate-1')).toBeVisible();
	await filter.getByTestId('print-printer-filter').selectOption(idA);
	await expect(page.locator('#plate-1')).toHaveCount(0);
	await closeFilter(page);

	// The Plan view has no "plan has changed" note, and the apply route is gone.
	await page.getByTestId('print-view-plan').click();
	await expect(page.getByTestId('plan-view')).toBeVisible();
	await expect(page.getByTestId('plan-changed')).toHaveCount(0);
	const gone = await page.request.post(`/api/builds/${buildId}/plan/apply`, {
		data: { assignments: [{ plate: 1, printerId: idA }] },
		headers: { origin: originOf(page) }
	});
	expect(gone.status()).toBe(404);
});

test('the projected finish keeps a space before the "plates that can be planned" note', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, idA, idB } = await setup(page, 'planproj');
	// Tight windows leave some plates beyond the planning horizon, so the plan is not complete.
	for (const id of [idA, idB]) {
		const r = await page.request.put(`/api/printers/${id}/schedule`, {
			data: {
				schedule: {
					tz: 'America/Chicago',
					windows: [
						{ days: [1, 2, 3, 4, 5], start: '07:00', end: '08:00' },
						{ days: [1, 2, 3, 4, 5, 6, 0], start: '18:00', end: '22:00' }
					],
					tpu: false
				}
			},
			headers: { origin: originOf(page) }
		});
		expect(r.ok()).toBe(true);
	}
	for (const n of [4, 5, 6, 7, 8, 9]) {
		await typeTime(page, buildId, n, idA, 3 * 3600 + n * 900);
		await typeTime(page, buildId, n, idB, 5 * 3600 + n * 900);
	}
	await openPlan(page, buildId);
	await expect(page.getByTestId('plan-projected')).toContainText('(plates that can be planned)');
	const projected = ((await page.getByTestId('plan-projected').textContent()) ?? '')
		.replace(/\s+/g, ' ')
		.trim();
	// The clock follows the viewer's locale (24 h, or "8:00 PM"), so accept either before the space.
	expect(projected).toMatch(/\d{1,2}:\d{2}(?:\s[AP]M)? \(plates that can be planned\)/);
});
