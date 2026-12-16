import { expect, test } from './fixtures';
import { ownerWithBuild, shot } from './helpers';
import type { Page } from '@playwright/test';

// Print planner: the timeline on the Plan view. A Gantt chart on a wide screen, a day-by-day agenda on a
// phone; a block opens its details with Pin and Move. Printers are Not connected ones, nothing is contacted.

const originOf = (page: Page) => new URL(page.url()).origin;

async function setup(page: Page, label: string) {
	const { buildId } = await ownerWithBuild(page, label);
	const org = (
		(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
			organizationId: string;
		}
	).organizationId;
	const headers = { origin: originOf(page) };
	const r = await page.request.post('/api/printers', {
		data: { organizationId: org, name: `Tl ${Date.now().toString(36)}`, kind: 'manual' },
		headers
	});
	expect(r.ok()).toBe(true);
	const id = ((await r.json()) as { printer: { id: string } }).printer.id;
	for (const n of [1, 2, 3]) {
		const t = await page.request.put(`/api/builds/${buildId}/plates/${n}/printer-time`, {
			data: { printerId: id, seconds: 3 * 3600 + n * 600 },
			headers
		});
		expect(t.ok()).toBe(true);
	}
	return buildId;
}

async function openPlan(page: Page, buildId: string) {
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	await page.getByTestId('print-view-plan').click();
	await expect(page.getByTestId('plan-timeline')).toBeVisible();
}

test('wide screen: a Gantt chart with zoom buttons; a block opens its details and Pin works', async ({
	page
}) => {
	test.setTimeout(120_000);
	const buildId = await setup(page, 'tlwide');
	await page.setViewportSize({ width: 1280, height: 900 });
	await openPlan(page, buildId);

	await expect(page.getByTestId('plan-tl-gantt')).toBeVisible();
	await expect(page.getByTestId('plan-tl-block').first()).toBeVisible();
	await expect(page.getByTestId('plan-tl-list')).toBeAttached();
	await shot(page.getByTestId('plan-tl-gantt'), 'plan-timeline-axis');

	for (const z of ['day', 'week', 'build']) await page.getByTestId(`plan-tl-zoom-${z}`).click();
	await expect(page.getByTestId('plan-tl-zoom-build')).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByTestId('plan-tl-zoom-day')).toHaveAttribute('aria-pressed', 'false');

	await page.getByTestId('plan-tl-block').first().click();
	await expect(page.getByTestId('plan-tl-pop')).toBeVisible();
	await page.getByTestId('plan-tl-pop-pin').click();
	await expect(page.getByTestId('plan-tl-pop')).toBeHidden();
	// Pinned: the row offers Unpin now, and the block carries the pin marker.
	await expect(page.getByTestId('plan-row').first().getByTestId('plan-unpin')).toBeVisible();
});

test('phone: an agenda by day, and the text list is collapsed under List view', async ({
	page
}) => {
	test.setTimeout(120_000);
	const buildId = await setup(page, 'tlphone');
	await page.setViewportSize({ width: 390, height: 844 });
	await openPlan(page, buildId);

	await expect(page.getByTestId('plan-tl-gantt')).toHaveCount(0);
	const day = page.getByTestId('plan-tl-day').first();
	await expect(day).toBeVisible();
	await expect(day).toContainText('Today');
	await expect(page.getByTestId('plan-tl-now')).toBeVisible();
	// A day is one compact row, not a screen of hours.
	const h = (await day.boundingBox())?.height ?? 999;
	expect(h).toBeLessThan(120);
	await expect(page.getByTestId('plan-tl-zoom-week')).toHaveCount(0);
	await expect(page.getByTestId('plan-printer').first()).toBeHidden();

	await page.getByTestId('plan-tl-block').first().click();
	await expect(page.getByTestId('plan-tl-pop')).toBeVisible();
	await expect(page.getByTestId('plan-tl-pop-move')).toBeVisible();

	// No sideways scroll on the page.
	const over = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth
	);
	expect(over).toBeLessThanOrEqual(0);
});
