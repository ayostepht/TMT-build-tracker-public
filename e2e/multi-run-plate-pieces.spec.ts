import { expect, test } from './fixtures';
import { keepPrintedVisible, ownerWithBuild, plateBlock, row, setGroupBy } from './helpers';
import {
	logSheet,
	offers,
	partBadge,
	plateMenu,
	closeSheets,
	openPartSheet
} from './status-helpers';
import type { Page } from '@playwright/test';

/**
 * A part with several pieces on a plate that prints more than once. Connectors (slug `connectors`, 7
 * pieces) shares plate 12 of the tuned layout with two one-piece parts. The plate is set to print 3
 * times: after k whole-plate prints the part counts floor(k * 7 / 3) pieces (2, 4, then all 7 with the
 * last print, which makes it Printed). Undoing or deleting a print takes its share off again; a Failed
 * print ticks nothing; "Print some pieces…" is not offered on such a plate (the unit tests cover the
 * rules, `runShares` in domain/actions.ts; print-some-pieces.spec.ts covers single-print plates).
 */

const SLUG = 'connectors';
const N = 7;
const PLATE = 12;
const PRINTS = 3;
const TODAY = () => new Date().toISOString().slice(0, 10);

interface ViewJson {
	plates: { number: number; runs: number }[];
	runs: { id: string; plateNumber: number | null; result: string; comps?: number[] | null }[];
	state: Record<string, { status: string; comps: Record<string, boolean> }>;
}

const view = async (page: Page, buildId: string) =>
	(await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as ViewJson;

const ticked = (v: ViewJson) => Object.values(v.state[SLUG].comps).filter(Boolean).length;

const write = (page: Page, method: 'post' | 'patch', url: string, data: unknown) =>
	page.request[method](url, { data, headers: { origin: new URL(page.url()).origin } });

const logRun = (page: Page, buildId: string, result: 'Success' | 'Failed') =>
	write(page, 'post', `/api/builds/${buildId}/runs`, {
		plateNumber: PLATE,
		date: TODAY(),
		result,
		grams: 10,
		hours: 1
	});

const tag = (page: Page) => row(page, SLUG).getByTestId('part-pieces');

/** A build whose plate 12 prints `PRINTS` times; the Print tab grouped by plate, Printed parts kept. */
async function start(page: Page, label: string) {
	const { buildId } = await ownerWithBuild(page, label);
	const set = await write(page, 'patch', `/api/builds/${buildId}/plates/${PLATE}`, {
		runs: PRINTS
	});
	expect(set.ok(), await set.text()).toBe(true);
	await keepPrintedVisible(page, buildId);
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	await setGroupBy(page, 'plate');
	const head = plateBlock(page, PLATE);
	await expect(head).toBeVisible();
	await expect(head.getByTestId('plate-runs')).toHaveText(
		`Print ${PRINTS} times · 0 of ${PRINTS} done`
	);
	return { buildId, head };
}

test('each logged print ticks its share of the pieces; the last print finishes the part', async ({
	page
}) => {
	test.setTimeout(120_000);
	const { buildId, head } = await start(page, 'mrshare');
	await expect(tag(page)).toHaveText(`0/${N} pieces`);

	// Print 1 of 3, logged from the plate menu: floor(7/3) = 2 pieces.
	await plateMenu(head, 'plate-log');
	const sheet = logSheet(page);
	await expect(sheet).toBeVisible();
	await sheet.getByRole('button', { name: 'Success', exact: true }).click();
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(sheet).toBeHidden();
	await expect(head.getByTestId('plate-runs')).toHaveText(
		`Print ${PRINTS} times · 1 of ${PRINTS} done`
	);
	await expect(tag(page)).toHaveText(`2/${N} pieces`);
	let v = await view(page, buildId);
	expect(ticked(v)).toBe(2);
	expect(v.state[SLUG].status).not.toBe('Printed');
	// The run covers the whole plate: it names no pieces.
	expect(v.runs).toHaveLength(1);
	expect(v.runs[0].comps ?? null).toBeNull();

	// Print 2 of 3: floor(14/3) = 4 pieces, still not Printed.
	expect((await logRun(page, buildId, 'Success')).ok()).toBe(true);
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(tag(page)).toHaveText(`4/${N} pieces`);
	v = await view(page, buildId);
	expect(ticked(v)).toBe(4);
	expect(v.state[SLUG].status).not.toBe('Printed');

	// Print 3 of 3: every piece, and the part is Printed.
	expect((await logRun(page, buildId, 'Success')).ok()).toBe(true);
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(row(page, SLUG)).toHaveAttribute('data-s', 'Printed');
	await expect(tag(page)).toHaveText(`${N}/${N} pieces`);
	v = await view(page, buildId);
	expect(ticked(v)).toBe(N);
	expect(v.state[SLUG].status).toBe('Printed');
});

test('undo and delete of a print give its share of pieces back; a Failed print ticks nothing', async ({
	page
}) => {
	test.setTimeout(120_000);
	const { buildId, head } = await start(page, 'mrundo');

	// Log print 1 from the sheet, then Undo from the toast: back to 0 pieces and "0 of 3 done".
	await plateMenu(head, 'plate-log');
	const sheet = logSheet(page);
	await sheet.getByRole('button', { name: 'Success', exact: true }).click();
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(sheet).toBeHidden();
	await expect(tag(page)).toHaveText(`2/${N} pieces`);
	await page.locator('.toasts').getByRole('button', { name: 'Undo' }).click();
	await expect(tag(page)).toHaveText(`0/${N} pieces`);
	await expect(head.getByTestId('plate-runs')).toHaveText(
		`Print ${PRINTS} times · 0 of ${PRINTS} done`
	);
	let v = await view(page, buildId);
	expect(ticked(v)).toBe(0);
	expect(v.runs).toHaveLength(0);

	// Two prints (4 pieces), then a Failed one: the count stays, the plate still needs its prints.
	expect((await logRun(page, buildId, 'Success')).ok()).toBe(true);
	expect((await logRun(page, buildId, 'Success')).ok()).toBe(true);
	expect((await logRun(page, buildId, 'Failed')).ok()).toBe(true);
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(tag(page)).toHaveText(`4/${N} pieces`);
	await expect(head.getByTestId('plate-runs')).toHaveText(
		`Print ${PRINTS} times · 2 of ${PRINTS} done`
	);
	v = await view(page, buildId);
	expect(ticked(v)).toBe(4);
	expect(v.state[SLUG].status).not.toBe('Printed');

	// Deleting one successful print takes one share off: 1 print left = 2 pieces.
	const win = v.runs.find((r) => r.result === 'Success')!;
	const del = await page.request.delete(`/api/builds/${buildId}/runs/${win.id}`, {
		headers: { origin: new URL(page.url()).origin }
	});
	expect(del.ok(), await del.text()).toBe(true);
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(tag(page)).toHaveText(`2/${N} pieces`);
	await expect(head.getByTestId('plate-runs')).toHaveText(
		`Print ${PRINTS} times · 1 of ${PRINTS} done`
	);
	expect(ticked(await view(page, buildId))).toBe(2);
});

test('pieces cannot be printed on their own on a plate that prints more than once', async ({
	page
}) => {
	test.setTimeout(120_000);
	const { buildId } = await start(page, 'mrnopiece');
	// Not offered in the part's menu (one print: it is, see print-some-pieces.spec.ts)...
	const badge = partBadge(await openPartSheet(page, SLUG));
	await expect.poll(() => offers(badge, 'part-print-some')).toBe(false);
	await closeSheets(page);
	// ...and the server refuses a piece start and a piece log.
	const start1 = await write(page, 'post', `/api/builds/${buildId}/printing`, {
		action: 'start',
		slugs: [SLUG],
		comps: [0, 1]
	});
	expect(start1.status()).toBe(400);
	const log1 = await write(page, 'post', `/api/builds/${buildId}/runs`, {
		plateNumber: PLATE,
		partSlug: SLUG,
		comps: [0, 1],
		date: TODAY(),
		result: 'Success'
	});
	expect(log1.status()).toBe(400);
	const v = await view(page, buildId);
	expect(v.runs).toHaveLength(0);
	expect(ticked(v)).toBe(0);
	expect(v.plates.find((p) => p.number === PLATE)!.runs).toBe(PRINTS);
});
