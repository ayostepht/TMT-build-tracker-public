import { expect, test } from './fixtures';
import { keepPrintedVisible, ownerWithBuild, row } from './helpers';
import { chooseStatus, confirmWhere } from './status-helpers';
import type { Page } from '@playwright/test';

// A tires plate (plate 23: one part, 16 generated pieces) with only some pieces Printing must stay in the
// Plan: the pieces still to print are one more run after the running print. Earlier the whole plate
// dropped out of the Plan while the Print tab correctly showed the 14 others as not yet done. Every test makes its own
// user, workspace, printer and build; no template-level data changes.

const TIRES = 'tires';
const PLATE = 23;
const N = 16;

const originOf = (page: Page) => new URL(page.url()).origin;
const settled = (page: Page) => page.waitForLoadState('networkidle');

async function setup(page: Page, label: string) {
	const { buildId } = await ownerWithBuild(page, label);
	const org = (
		(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
			organizationId: string;
		}
	).organizationId;
	const created = await page.request.post('/api/printers', {
		data: { organizationId: org, name: `Partial ${Date.now().toString(36)}`, kind: 'manual' },
		headers: { origin: originOf(page) }
	});
	expect(created.ok()).toBe(true);
	const printerId = ((await created.json()) as { printer: { id: string } }).printer.id;
	// a typed time makes the plate's size on this printer known (4 h for all 16 tires)
	const t = await page.request.put(`/api/builds/${buildId}/plates/${PLATE}/printer-time`, {
		data: { printerId, seconds: 4 * 3600 },
		headers: { origin: originOf(page) }
	});
	expect(t.ok()).toBe(true);
	return { buildId };
}

/** Print tab, Tires row: Printing, with `n` tires in this print. */
async function setTiresPrinting(page: Page, buildId: string, n: number) {
	await keepPrintedVisible(page, buildId);
	await page.goto(`/builds/${buildId}/print`);
	const group = page.getByLabel('Group by').first();
	if (await group.isVisible()) await group.selectOption('plate');
	const tires = row(page, TIRES);
	await expect(tires).toBeVisible();
	await chooseStatus(tires.getByTestId('part-status'), 'Printing');
	await tires.getByTestId('piece-pick-count').fill(String(n));
	await tires.getByTestId('piece-pick-confirm').click();
	await confirmWhere(page, 'none'); // a printer exists: "Where is it printing?" > not on a printer
	await expect(tires).toHaveAttribute('data-s', 'Printing');
	return tires;
}

async function openPlan(page: Page, buildId: string) {
	await page.goto(`/builds/${buildId}/print`);
	await settled(page);
	await page.getByTestId('print-view-plan').click();
	await expect(page.getByTestId('plan-view')).toBeVisible();
	await expect(page.getByTestId('plan-printer').first()).toBeVisible();
	// the plan shows three rows per printer until expanded
	const full = page.getByTestId('plan-full').first();
	if ((await full.getAttribute('aria-expanded')) !== 'true') await full.click();
}

const tireRows = (page: Page) => page.locator(`[data-testid="plan-row"][data-plate="${PLATE}"]`);

test('2 of 16 tires Printing: the other 14 are still planned, after the running print', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId } = await setup(page, 'partplan');
	await page.setViewportSize({ width: 1440, height: 900 });
	const tires = await setTiresPrinting(page, buildId, 2);
	await expect(tires.getByTestId('part-pieces')).toHaveText(`0/${N} pieces · 2 printing`);

	await openPlan(page, buildId);
	// one unit for the rest of plate 23, labelled by the plate name, not "run n of N"
	await expect(tireRows(page)).toHaveCount(1);
	const unit = tireRows(page).first();
	await expect(unit.locator('.plv-r1 strong')).toHaveText('TPU 95A Tires'); // the plate's name
	await expect(unit.locator('.plv-r1 strong')).not.toContainText(/run \d+ of \d+/i);
	// it starts after the running print ends, not now
	await expect(unit.locator('.plv-r2')).not.toContainText('Starts now');
	await expect(unit.locator('.plv-r2')).toContainText('Starts');

	// the Print tab still shows 2 printing and the other 14 not yet done
	await page.getByTestId('print-view-parts').click();
	await expect(row(page, TIRES).getByTestId('part-pieces')).toHaveText(
		`0/${N} pieces · 2 printing`
	);
});

test('all 16 tires Printing: nothing more is planned for the plate', async ({ page }) => {
	test.setTimeout(150_000);
	const { buildId } = await setup(page, 'partall');
	await setTiresPrinting(page, buildId, N);
	await openPlan(page, buildId);
	await expect(page.getByTestId('plan-row').first()).toBeVisible();
	await expect(tireRows(page)).toHaveCount(0);
});
