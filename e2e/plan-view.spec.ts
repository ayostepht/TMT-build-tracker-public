import { expect, test } from './fixtures';
import { invite, joinViaInvite, ownerWithBuild, uniqueEmail } from './helpers';
import type { Page } from '@playwright/test';

// Print planner Phase 3c: the Plan view on the Print tab. The plan is computed in the browser from the
// printers (here: Not connected ones, nothing is ever contacted) and typed times per printer. Editors
// accept it (one activity row), pin and move plates; viewers see it read-only and the API refuses them.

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

test('the Plan view proposes rows per printer, remembers the segment, and accepting writes one activity row', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, a, b } = await setup(page, 'planview');

	await openPlan(page, buildId);
	await expect(page.getByTestId('plan-printer')).toHaveCount(2);
	await expect(page.getByTestId('plan-printer').filter({ hasText: a })).toContainText('Free now');
	await expect(page.getByTestId('plan-row').first()).toBeVisible();
	await expect(page.getByTestId('plan-projected')).toContainText('Projected: all plates done');

	// The segment is remembered per build.
	await page.reload();
	await settled(page);
	await expect(page.getByTestId('plan-view')).toBeVisible();

	// Accept: the plates get their planned printer, one activity row names the lot.
	const accept = page.getByTestId('plan-accept');
	await expect(accept).toBeEnabled();
	await accept.click();
	await expect(accept).toHaveText('Plan accepted');
	await page.getByTestId('print-view-parts').click();
	await expect(page.getByTestId('plate-planned').first()).toBeVisible();
	await page.goto(`/builds/${buildId}/activity`);
	await expect(page.locator('.activity')).toContainText(/accepted the plan for \d+ plates?/i);
	expect(
		await page
			.locator('.activity')
			.getByText(/accepted the plan/i)
			.count()
	).toBe(1);
	void b;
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
	await expect(
		page.locator(`[data-testid="plan-row"][data-plate="${plate}"]`).first().getByTestId('plan-pin')
	).toContainText('Pinned here');

	// Move it: the sheet pins it to the printer picked.
	const moving = page.locator(`[data-testid="plan-row"][data-plate="${plate}"]`).first();
	await moving.getByTestId('plan-move').click();
	const sheet = page.locator('dialog[open][data-testid="plan-sheet"]');
	await expect(sheet).toBeVisible();
	await sheet.locator(`[data-testid="plan-option"][data-printer="${idB}"]`).click();
	await expect(sheet).toBeHidden();
	await expect(
		page
			.getByTestId('plan-printer')
			.filter({ hasText: b })
			.locator(`[data-testid="plan-row"][data-plate="${plate}"]`)
			.first()
			.getByTestId('plan-pin')
	).toContainText('Pinned here');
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
		for (const id of ['plan-accept', 'plan-pin', 'plan-move', 'plan-start'])
			await expect(v.page.getByTestId(id)).toHaveCount(0);
		const r = await v.page.request.post(`/api/builds/${buildId}/plan/apply`, {
			data: { assignments: [{ plate: 1, printerId: idA }] },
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

test('"The plan has changed" shows when an accepted plate would now go elsewhere, Accept the new plan clears it, pinned plates never count', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, idA, idB } = await setup(page, 'planchanged');
	const apply = async (assignments: { plate: number; printerId: string }[]) => {
		const r = await page.request.post(`/api/builds/${buildId}/plan/apply`, {
			data: { assignments },
			headers: { origin: originOf(page) }
		});
		expect(r.ok()).toBe(true);
	};
	// Everything accepted on the slower printer: the live plan would move some of it to the faster one.
	await apply([1, 2, 3].map((plate) => ({ plate, printerId: idB })));
	await page.goto(`/builds/${buildId}/print`);
	await settled(page);
	await expect(page.getByTestId('next-up-changed')).toBeVisible();
	await page.getByTestId('print-view-plan').click();
	const note = page.getByTestId('plan-changed');
	await expect(note).toContainText('The plan has changed since it was accepted');
	await page.getByTestId('plan-changed-show').click();
	await expect(page.getByTestId('plan-changed-list')).toContainText(/Plate \d+: .* to /);
	await page.getByTestId('plan-changed-accept').click();
	await expect(note).toHaveCount(0);

	// Pinned plates never count as a change.
	const pin = await page.request.put(`/api/builds/${buildId}/plan/assign`, {
		data: { plates: [1, 2, 3], printerId: idB, pinned: true },
		headers: { origin: originOf(page) }
	});
	expect(pin.ok()).toBe(true);
	await page.reload();
	await settled(page);
	await expect(page.getByTestId('plan-view')).toBeVisible();
	await expect(page.getByTestId('plan-changed')).toHaveCount(0);
	void idA;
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
	expect(projected).toMatch(/\d{2}:\d{2} \(plates that can be planned\)/);
});
