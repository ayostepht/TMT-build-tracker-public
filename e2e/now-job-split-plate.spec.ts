import { withE2eDb } from './db';
import { expect, test } from './fixtures';
import { keepPrintedVisible, ownerWithBuild, plateBlock, shot, SHOTS_ON } from './helpers';
import type { Locator, Page } from '@playwright/test';

/**
 * A live linked printer job always has a "Now printing" card on the Overview: the normal card while one
 * of its plate's parts is Printing (the second plate of a part split over two plates included), a
 * "job-only" card (the `now-job-only` sentence, the live printer tile with "Not this plate", no plate
 * status control, no run line, no "Started" input) once the plate was logged while the
 * printer kept running.
 *
 * How the job exists: this edition has only OctoEverywhere link printers and "Not connected" printers,
 * and no way to produce a printer job in e2e (no mock LAN printer, no test-only job route, no status
 * injection; see tire-counts-printer.spec.ts). The team gets a "Not connected" printer through the real
 * API (the server never dials it), and ONE `printer_jobs` row (status printing, progress 42, no build)
 * is inserted straight into the e2e database with `withE2eDb`, which is what the supervisor would have
 * recorded. It is then linked through the real route (`POST /api/printers/jobs/<id>` with
 * `{action:'link'}`), so marking the plate's parts Printing, the piece list of a split plate and the
 * "Not this plate" unlink (`{action:'unlink'}`) all run the real server code. No printer row with a link
 * or host is ever written and nothing connects out.
 *
 * Sibling scenarios covered: all three of the sibling's now-job-split-plate tests (second plate of a
 * split part as a normal card; job-only card after the plate is logged on a split plate, "Not this plate"
 * removes it; the same on an ordinary plate).
 * Not covered: the job being created by a live printer (the supervisor / file-name link), the live
 * status line of the printer (layer, time left, temperatures: a "Not connected" printer has no status,
 * only the stored progress), and the camera tile (no link camera). Those are covered by the unit tests
 * under src/lib/server/printers/.
 *
 * Set SHOTS_DIR to also write screenshots of the job-only card (to SHOTS_DIR/now-job-split-plate) (390 light and dark, 1440 light,
 * and the team landing at 390).
 */

const SLUG = 'harness';
const A = 17;
const B = 18;
const PIECES_A = [0, 1, 2, 3];
const PIECES_B = [4, 5, 6, 7, 8];
const N = 9;
const SHOTS = 'now-job-split-plate';

interface ViewJson {
	plates: {
		number: number;
		parts: string[];
		runs: number;
		perPartRuns?: boolean;
	}[];
	runs: { plateNumber: number | null; result: string }[];
}
interface JobsJson {
	organizationId: string;
	jobs: { id: string; status: string; plateNumber: number | null; buildId: string | null }[];
}

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });
const view = async (page: Page, id: string) =>
	(await (await page.request.get(`/api/builds/${id}/view`)).json()) as ViewJson;
const jobs = async (page: Page, id: string) =>
	(await (await page.request.get(`/api/builds/${id}/printer-jobs`)).json()) as JobsJson;
const heading = (n: number) => new RegExp(`Plate ${n}(?!\\d)`);

/** Adds the harness to plate 17 of this build (its other parts stay), as print-split-plate-pieces does. */
async function putOnPlateA(buildId: string) {
	await withE2eDb(async (sql) => {
		const [r] = await sql<{ parts: string[] }[]>`
			select parts from build_plates where build_id = ${buildId} and number = ${A}`;
		const parts = r.parts.includes(SLUG) ? r.parts : [...r.parts, SLUG];
		await sql`
			update build_plates set parts = ${sql.json(parts)}
			where build_id = ${buildId} and number = ${A}`;
	});
}

/** A build with a "Not connected" printer; `split` puts the harness on plates 17 and 18 with pieces assigned. */
async function setup(page: Page, label: string, split: boolean) {
	const { buildId, chapterUrl } = await ownerWithBuild(page, label);
	if (split) {
		await putOnPlateA(buildId);
		const res = await page.request.post(`/api/builds/${buildId}/plates/pieces`, {
			headers: origin(page),
			data: { slug: SLUG, assignment: { [A]: PIECES_A, [B]: PIECES_B } }
		});
		expect(res.ok(), await res.text()).toBe(true);
	}
	const { organizationId } = await jobs(page, buildId);
	const created = await page.request.post('/api/printers', {
		headers: origin(page),
		data: { organizationId, name: 'Split Centauri', kind: 'manual' }
	});
	expect(created.ok(), await created.text()).toBe(true);
	const printerId = ((await created.json()) as { printer: { id: string } }).printer.id;
	expect(printerId).toBeTruthy();
	return { buildId, chapterUrl, organizationId, printerId };
}

/** The one seam: a live, unlinked job on that printer, as the supervisor would have recorded it. */
async function insertLiveJob(printerId: string, fileName: string) {
	const id = crypto.randomUUID();
	await withE2eDb(async (sql) => {
		await sql`
			insert into printer_jobs (id, printer_id, file_name, status, progress, started_at)
			values (${id}, ${printerId}, ${fileName}, 'printing', 42, now())`;
	});
	return id;
}

async function link(page: Page, jobId: string, buildId: string, plateNumber: number) {
	const res = await page.request.post(`/api/printers/jobs/${jobId}`, {
		headers: origin(page),
		data: { action: 'link', buildId, plateNumber }
	});
	expect(res.ok(), await res.text()).toBe(true);
}

async function logSuccess(page: Page, buildId: string, plateNumber: number) {
	const res = await page.request.post(`/api/builds/${buildId}/runs`, {
		headers: origin(page),
		data: {
			plateNumber,
			date: new Date().toISOString().slice(0, 10),
			result: 'Success',
			grams: 30,
			hours: 2
		}
	});
	expect(res.ok(), await res.text()).toBe(true);
}

async function noOverflow(page: Page, width: number) {
	await page.setViewportSize({ width, height: 844 });
	const w = await page.evaluate(() => ({
		scroll: document.documentElement.scrollWidth,
		client: document.documentElement.clientWidth
	}));
	expect(w.scroll, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(w.client);
}

async function snap(page: Page, name: string, width: number, scheme: 'light' | 'dark') {
	if (!SHOTS_ON) return;
	await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
	await page.emulateMedia({ colorScheme: scheme });
	await page.evaluate(() => document.fonts.ready);
	await shot(page, `${SHOTS}/${name}-${width}-${scheme}.png`, { fullPage: true });
}

async function expectJobOnly(card: Locator) {
	await expect(card.getByTestId('now-job-only')).toBeVisible();
	await expect(card.getByTestId('printer-live')).toBeVisible({ timeout: 20_000 });
	await expect(card.getByTestId('printer-live')).toContainText('Split Centauri');
	await expect(card.getByTestId('live-pct')).toHaveText('42%');
	await expect(card.locator('.plate-control')).toHaveCount(0);
	await expect(card.getByTestId('now-run-line')).toHaveCount(0);
	await expect(card.getByLabel('Started')).toHaveCount(0);
}

test("a job on the second plate of a split part is that plate's normal Now printing card", async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, printerId } = await setup(page, 'njsplit', true);
	const jobId = await insertLiveJob(printerId, 'second-plate.gcode');
	await link(page, jobId, buildId, B);

	await page.goto(`/builds/${buildId}`);
	const cards = page.getByTestId('now-card');
	await expect(cards).toHaveCount(1, { timeout: 20_000 });
	const card = cards.first();
	await expect(card).toContainText(heading(B));
	await expect(card).not.toContainText(heading(A));
	await expect(card.getByTestId('now-job-only')).toHaveCount(0);
	await expect(card.getByTestId('printer-live')).toBeVisible({ timeout: 20_000 });
	await expect(card).toContainText(`${PIECES_B.length} of ${N} pieces`);
	await expect(card).not.toContainText(`${PIECES_A.length} of ${N} pieces`);
	// The run sentence (it replaced the "Sent to printer" step) is there while parts are on the printer.
	await expect(card.getByTestId('now-run-line')).toContainText('Started');
	await expect(card.locator('.plate-control')).toBeVisible();

	// Print tab: plate 18's harness row is Printing, plate 17's is not.
	await keepPrintedVisible(page, buildId);
	await page.evaluate((id) => {
		const k = `tmt-ui:${id}`;
		const u = JSON.parse(localStorage.getItem(k) ?? '{}');
		u.group = 'plate';
		localStorage.setItem(k, JSON.stringify(u));
	}, buildId);
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	const harnessRow = (n: number) => plateBlock(page, n).locator(`[data-id="${SLUG}"][data-s]`);
	await expect(harnessRow(B)).toHaveAttribute('data-s', 'Printing');
	await expect(harnessRow(A)).not.toHaveAttribute('data-s', 'Printing');
});

test('a plate logged while the job still runs keeps a job-only card; Not this plate removes it (split plate)', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, printerId } = await setup(page, 'njsplitlog', true);
	const jobId = await insertLiveJob(printerId, 'second-plate-log.gcode');
	await link(page, jobId, buildId, B);
	await logSuccess(page, buildId, B);
	expect(
		(await view(page, buildId)).runs.filter((r) => r.plateNumber === B && r.result === 'Success')
	).toHaveLength(1);

	await page.goto(`/builds/${buildId}`);
	const cards = page.getByTestId('now-card');
	await expect(cards).toHaveCount(1, { timeout: 20_000 });
	const card = cards.first();
	await expect(card).toContainText(heading(B));
	await expectJobOnly(card);

	// Phone widths: the card does not push the page sideways.
	await noOverflow(page, 390);
	await noOverflow(page, 360);
	await page.setViewportSize({ width: 1280, height: 720 });

	await card.getByRole('button', { name: 'Not this plate' }).click();
	await expect(page.getByTestId('now-card')).toHaveCount(0, { timeout: 15_000 });
	const j = (await jobs(page, buildId)).jobs.find((x) => x.id === jobId);
	expect(j?.buildId ?? null).toBeNull();
});

test('the same on an ordinary plate: logged while the job runs, job-only card, Not this plate', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, chapterUrl, printerId } = await setup(page, 'njplain', false);
	const v = await view(page, buildId);
	const plate = v.plates.find(
		(p) => p.number !== A && p.number !== B && p.parts.length > 0 && p.runs === 1 && !p.perPartRuns
	)!;
	expect(plate).toBeTruthy();
	const jobId = await insertLiveJob(printerId, 'plain-plate.gcode');
	await link(page, jobId, buildId, plate.number);

	await page.goto(`/builds/${buildId}`);
	const card = page.getByTestId('now-card');
	await expect(card).toHaveCount(1, { timeout: 20_000 });
	await expect(card).toContainText(new RegExp(`Plate ${plate.number}(?!\\d)`));
	await expect(card.getByTestId('now-job-only')).toHaveCount(0);
	await expect(card.getByTestId('printer-live')).toBeVisible({ timeout: 20_000 });
	await expect(card.locator('.plate-control')).toBeVisible();

	await logSuccess(page, buildId, plate.number);
	await expect(card.getByTestId('now-job-only')).toBeVisible({ timeout: 15_000 });
	await expect(page.getByTestId('now-card')).toHaveCount(1);
	await expectJobOnly(card);
	await noOverflow(page, 390);

	if (SHOTS_ON) {
		await snap(page, 'job-only', 390, 'light');
		await snap(page, 'job-only', 390, 'dark');
		await snap(page, 'job-only', 1440, 'light');
		await page.goto(chapterUrl);
		await expect(page.getByTestId('landing-now-card')).toBeVisible({ timeout: 20_000 });
		await snap(page, 'landing', 390, 'light');
		await page.goto(`/builds/${buildId}`);
		await page.setViewportSize({ width: 1280, height: 720 });
		await page.emulateMedia({ colorScheme: 'light' });
	}

	await card.getByRole('button', { name: 'Not this plate' }).click();
	await expect(page.getByTestId('now-card')).toHaveCount(0, { timeout: 15_000 });
});
