import { expect, test } from './fixtures';
import { ownerWithBuild } from './helpers';
import type { Page } from '@playwright/test';

// The Plan list view (design refresh part 3): on a phone every row has one "⋯" menu (Move…, Pin here /
// Unpin, Why here?), on a desktop a row is one line with an icon-only pin and Move…. The plan itself
// (moves, drags, timeline) is covered by plan-view, plan-move, plan-timeline and plan-drag.

const settled = (page: Page) => page.waitForLoadState('networkidle');
const originOf = (page: Page) => new URL(page.url()).origin;

/** Owner, a build, two Not connected printers and typed times for plates 1 to 3 on both. */
async function setup(page: Page, label: string) {
	const { buildId } = await ownerWithBuild(page, label);
	const { organizationId } = (await (
		await page.request.get(`/api/builds/${buildId}/printer-jobs`)
	).json()) as { organizationId: string };
	const tag = Date.now().toString(36);
	const ids: string[] = [];
	for (const name of [`Alpha ${tag}`, `Bravo ${tag}`]) {
		const r = await page.request.post('/api/printers', {
			data: { organizationId, name, kind: 'manual' },
			headers: { origin: originOf(page) }
		});
		expect(r.ok()).toBe(true);
		ids.push(((await r.json()) as { printer: { id: string } }).printer.id);
	}
	for (const [i, id] of ids.entries()) {
		for (const n of [1, 2, 3]) {
			const r = await page.request.put(`/api/builds/${buildId}/plates/${n}/printer-time`, {
				data: { printerId: id, seconds: (3 + i * 2) * 3600 + n * 600 },
				headers: { origin: originOf(page) }
			});
			expect(r.ok()).toBe(true);
		}
	}
	return { buildId };
}

async function openPlan(page: Page, buildId: string) {
	await page.goto(`/builds/${buildId}/print`);
	await settled(page);
	await page.getByTestId('print-view-plan').click();
	await expect(page.getByTestId('plan-view')).toBeVisible();
	await expect(page.getByTestId('plan-printer').first()).toBeAttached();
}

test('phone: the row menu offers Move, Pin and Why here; pinning works and nothing overflows', async ({
	page
}) => {
	test.setTimeout(120_000);
	const { buildId } = await setup(page, 'planlist-ph');
	for (const w of [390, 360]) {
		await page.setViewportSize({ width: w, height: 844 });
		await openPlan(page, buildId);
		// The text list is collapsed on a phone, open it.
		await page.getByText('List view', { exact: true }).click();
		const row = page.getByTestId('plan-row').first();
		await expect(row).toBeVisible();

		// The desktop buttons are hidden, the menu stands in.
		for (const id of ['plan-pin', 'plan-unpin', 'plan-move'])
			await expect(row.getByTestId(id)).toBeHidden();
		const menu = row.getByTestId('plan-row-menu');
		await expect(menu).toBeVisible();
		await expect(menu).toHaveAccessibleName(/^Actions: /);
		await menu.click();
		await expect(row.getByTestId('plan-menu-move')).toHaveText('Move…');
		await expect(row.getByTestId('plan-menu-pin')).toHaveText('Pin here');
		await expect(row.getByTestId('plan-menu-why')).toHaveText('Why here?');
		await expect(row.getByTestId('plan-menu-unpin')).toHaveCount(0);

		// Why here? shows the reason under the row.
		await expect(row.getByTestId('plan-why-text')).toHaveCount(0);
		await row.getByTestId('plan-menu-why').click();
		await expect(row.getByTestId('plan-why-text')).toBeVisible();
		await expect(row.getByTestId('plan-why-text')).not.toHaveText('');

		// Pin through the menu: the menu now offers Unpin.
		await menu.click();
		await row.getByTestId('plan-menu-pin').click();
		await menu.click();
		await expect(row.getByTestId('plan-menu-unpin')).toHaveText('Unpin');
		await expect(row.getByTestId('plan-menu-pin')).toHaveCount(0);
		// Leave the plan as found: unpin again.
		await row.getByTestId('plan-menu-unpin').click();
		await menu.click();
		await expect(row.getByTestId('plan-menu-pin')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(row.getByTestId('plan-menu-pin')).toBeHidden();

		const over = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth
		);
		expect(over, `overflow at ${w}px`).toBeLessThanOrEqual(0);
	}
});

test('desktop: a row is one line with an icon pin and Move…, the reason sits behind a tip', async ({
	page
}) => {
	test.setTimeout(120_000);
	const { buildId } = await setup(page, 'planlist-dt');
	await page.setViewportSize({ width: 1440, height: 900 });
	await openPlan(page, buildId);
	const row = page.getByTestId('plan-row').first();
	await expect(row).toBeVisible();

	const line = row.locator('.plv-row');
	const h = (await line.boundingBox())?.height ?? 999;
	expect(h, 'row height').toBeLessThan(64);

	const pin = row.getByTestId('plan-pin');
	await expect(pin).toBeVisible();
	await expect(pin).toHaveAccessibleName('Pin here');
	await expect(pin).toHaveAttribute('aria-pressed', 'false');
	await expect(pin).toHaveText('');
	await expect(row.getByTestId('plan-move')).toHaveText('Move…');
	await expect(row.getByTestId('plan-row-menu')).toBeHidden();
	await expect(row.getByRole('button', { name: /^Why here: / })).toBeVisible();

	await pin.click();
	const unpin = row.getByTestId('plan-unpin');
	await expect(unpin).toHaveAccessibleName('Unpin');
	await expect(unpin).toHaveAttribute('aria-pressed', 'true');
	await unpin.click();
	await expect(row.getByTestId('plan-pin')).toBeVisible();

	const over = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth
	);
	expect(over).toBeLessThanOrEqual(0);
});
