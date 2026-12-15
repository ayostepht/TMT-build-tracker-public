import { withE2eDb } from './db';
import { expect, test } from './fixtures';
import { keepPrintedVisible, ownerWithBuild, plateBlock, setGroupBy } from './helpers';
import {
	chooseStatus,
	loggablePlates,
	logSheet,
	plateMenu,
	plateNo,
	toPrintPlates
} from './status-helpers';
import type { Page } from '@playwright/test';

/**
 * Tracking UX batch: a failed save while offline is loud and visible on a phone, the offline strip and
 * header state follow the connection, "Which part?" names the part first, the Undo toast outlasts the
 * old 8 s, and the Now card keeps working with a failed camera.
 *
 * Printers: this edition has only OctoEverywhere link printers and "Not connected" printers, and no mock
 * LAN printer. The team gets a "Not connected" printer through the real API; the Now card's job is ONE
 * `printer_jobs` row inserted with `withE2eDb` (what the supervisor would have recorded) and linked
 * through the real route. The camera is a stub of the two camera routes, so nothing connects out.
 */

const NO_CONNECTION = 'No connection. Your change was not saved; try again.';

interface ViewJson {
	plates: { number: number; parts: string[]; perPartRuns: boolean; runs: number }[];
	parts: { slug: string; name: string }[];
}
interface JobsJson {
	organizationId: string;
}

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });
const view = async (page: Page, id: string) =>
	(await (await page.request.get(`/api/builds/${id}/view`)).json()) as ViewJson;

async function addManualPrinter(page: Page, buildId: string, name: string) {
	const { organizationId } = (await (
		await page.request.get(`/api/builds/${buildId}/printer-jobs`)
	).json()) as JobsJson;
	const created = await page.request.post('/api/printers', {
		headers: origin(page),
		data: { organizationId, name, kind: 'manual' }
	});
	expect(created.ok(), await created.text()).toBe(true);
	return ((await created.json()) as { printer: { id: string } }).printer.id;
}

async function openPrintByPlate(page: Page, buildId: string) {
	await keepPrintedVisible(page, buildId);
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	await setGroupBy(page, 'plate');
}

test('Offline: a failed status change shows a visible error, the offline strip and a not-Live header', async ({
	page,
	context
}) => {
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 390, height: 844 });
	const { buildId } = await ownerWithBuild(page, 'offline');
	await openPrintByPlate(page, buildId);

	// The last plate that can start, scrolled to so the top of the page is out of view.
	const blocks = toPrintPlates(page);
	const count = await blocks.count();
	expect(count).toBeGreaterThan(3);
	const last = blocks.nth(count - 1);
	const plate = await plateNo(last);
	const block = plateBlock(page, plate);
	await block.scrollIntoViewIfNeeded();
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
	await expect(page.getByTestId('sync-state')).toContainText('Live');

	await context.setOffline(true);
	await expect(page.getByTestId('offline-strip')).toBeVisible();
	await expect(page.getByTestId('offline-strip')).toContainText(
		'Offline, showing the last saved state'
	);
	await chooseStatus(block.getByTestId('plate-more'), 'Printing');

	const err = page.getByTestId('toast-error');
	await expect(err).toBeVisible();
	await expect(err).toContainText(NO_CONNECTION);
	await expect(err).toHaveAttribute('role', 'alert');
	await expect(err).toBeInViewport();
	// The page was not scrolled to the top to show it, and the plate went back to where it was.
	expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
	await expect(block.getByTestId('plate-status')).not.toHaveAttribute('data-status', 'Printing');
	await expect(page.getByTestId('sync-state')).not.toContainText('Live');

	// Back online: the strip goes away and the header reads Live again; the change can be redone.
	await context.setOffline(false);
	await expect(page.getByTestId('offline-strip')).toBeHidden({ timeout: 30_000 });
	await expect(page.getByTestId('sync-state')).toContainText('Live', { timeout: 30_000 });
	await err.getByRole('button', { name: 'Dismiss' }).click();
	await expect(err).toBeHidden();
	await chooseStatus(block.getByTestId('plate-more'), 'Printing');
	await expect(block.getByTestId('plate-status')).toHaveAttribute('data-status', 'Printing');
});

test('The Undo toast after logging a print is still there after 9 seconds', async ({ page }) => {
	test.setTimeout(90_000);
	const { buildId } = await ownerWithBuild(page, 'undo9');
	await openPrintByPlate(page, buildId);
	const first = loggablePlates(page).first();
	await expect(first).toBeVisible();
	const plate = await plateNo(first);
	await plateMenu(plateBlock(page, plate), 'plate-log');
	const sheet = logSheet(page);
	await expect(sheet).toBeVisible();
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	const toast = page.locator('.toasts').filter({ hasText: `Logged plate ${plate} · Success` });
	await expect(toast).toBeVisible();
	const undo = toast.getByRole('button', { name: 'Undo' });
	const t0 = Date.now();
	await expect.poll(() => Date.now() - t0, { timeout: 15_000 }).toBeGreaterThan(9000);
	await expect(undo).toBeVisible();
});

test('"Which part?" names the part first and the filament after', async ({ page }) => {
	test.setTimeout(150_000);
	await page.setViewportSize({ width: 390, height: 844 });
	const { buildId } = await ownerWithBuild(page, 'whichpart');
	const printerId = await addManualPrinter(page, buildId, 'Which Centauri');
	const v = await view(page, buildId);
	const plate = v.plates.find((p) => p.perPartRuns && p.parts.length > 1);
	expect(plate, 'the kit has a plate that prints one part per run').toBeTruthy();
	const nameOf = (slug: string) => v.parts.find((p) => p.slug === slug)!.name;

	await openPrintByPlate(page, buildId);
	await chooseStatus(plateBlock(page, plate!.number).getByTestId('plate-more'), 'Printing');
	const dlg = page.getByTestId('where-printing');
	await expect(dlg).toBeVisible();
	await expect(dlg.getByTestId(`where-printer-${printerId}`)).toBeChecked();
	for (const slug of plate!.parts) {
		const opt = dlg.getByTestId(`where-part-${slug}`);
		await expect(opt).toBeVisible();
		// "Wheel Rims 1 and 4 · Sky PETG": the part's name, then a middle dot and the filament.
		const label = dlg.locator('label').filter({ has: page.getByTestId(`where-part-${slug}`) });
		await expect(label).toContainText(new RegExp(`(?:^|\\s)${nameOf(slug)} · \\S`));
	}
	await dlg.getByRole('button', { name: 'Cancel' }).click();
	await expect(dlg).toBeHidden();
});

test('Now card with a plate printing: Log result shows, and a failed camera is one quiet line', async ({
	page
}) => {
	test.setTimeout(150_000);
	await page.setViewportSize({ width: 390, height: 844 });
	const { buildId } = await ownerWithBuild(page, 'nowcard');
	const printerId = await addManualPrinter(page, buildId, 'Now Centauri');
	const v = await view(page, buildId);
	const plate = v.plates.find((p) => !p.perPartRuns && p.runs <= 1 && p.parts.length >= 1)!;
	expect(plate).toBeTruthy();

	// A camera that is set up but whose snapshots fail: the two camera routes are stubbed.
	await page.route(`**/api/printers/${printerId}/camera`, (route) =>
		route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({ supported: true, enabled: true, available: true, origin: 'default' })
		})
	);
	await page.route(`**/api/printers/${printerId}/camera/snapshot*`, (route) =>
		route.fulfill({ status: 502, contentType: 'text/plain', body: 'camera offline' })
	);

	const jobId = crypto.randomUUID();
	await withE2eDb(async (sql) => {
		await sql`
			insert into printer_jobs (id, printer_id, file_name, status, progress, started_at)
			values (${jobId}, ${printerId}, 'benchy.gcode', 'printing', 12, now())`;
	});
	const linked = await page.request.post(`/api/printers/jobs/${jobId}`, {
		headers: origin(page),
		data: { action: 'link', buildId, plateNumber: plate.number }
	});
	expect(linked.ok(), await linked.text()).toBe(true);

	await page.goto(`/builds/${buildId}`);
	await page.waitForLoadState('networkidle');
	const now = page.getByTestId('now-card');
	await expect(now).toHaveCount(1, { timeout: 20_000 });
	await expect(now.getByTestId('printer-live')).toBeVisible({ timeout: 20_000 });
	await expect(now.getByTestId('plate-log-result')).toBeVisible();
	const err = page.getByTestId('camera-error');
	await expect(err).toBeVisible({ timeout: 20_000 });
	await expect(err).toContainText('Camera unavailable');
	await expect(page.getByTestId('camera-retry')).toBeVisible();
	// One line: the box is no taller than a text line plus padding.
	expect((await err.boundingBox())!.height).toBeLessThan(64);
	// On a phone the action row comes before the camera block, so Log result is not under the tab bar.
	const logBox = (await now.getByTestId('plate-log-result').boundingBox())!;
	const camBox = (await page.getByTestId('camera-tile').boundingBox())!;
	expect(logBox.y).toBeLessThan(camBox.y);
});
