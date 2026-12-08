import { withE2eDb } from './db';
import { expect, newClientContext, test } from './fixtures';
import {
	invite,
	joinViaInvite,
	keepPrintedVisible,
	ownerWithBuild,
	signUp,
	uniqueEmail
} from './helpers';
import { chooseExtra, chooseStatus } from './status-helpers';
import type { Locator, Page } from '@playwright/test';

/**
 * A part split over two plates tracks its pieces per plate: Harness and Straps (slug `harness`, 9
 * pieces) is on plate 18 of the tuned layout alone; each spec adds it to plate 17 in its own build and
 * assigns 4 pieces to plate 17 and 5 to plate 18. Logging one plate covers only that plate's pieces,
 * the other plate stays untouched, and the part is Printed only when the last piece is.
 */

const SLUG = 'harness';
const A = 17;
const B = 18;
const PIECES_A = [0, 1, 2, 3];
const PIECES_B = [4, 5, 6, 7, 8];
const N = 9;

interface ViewJson {
	plates: { number: number; parts: string[]; partPieces?: Record<string, number[]> }[];
	runs: { id: string; plateNumber: number | null; result: string; comps?: number[] | null }[];
	state: Record<string, { status: string; comps: Record<string, boolean> }>;
}

const view = async (page: Page, buildId: string) =>
	(await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as ViewJson;

const ticked = (v: ViewJson) =>
	Object.entries(v.state[SLUG].comps)
		.filter(([, on]) => on)
		.map(([i]) => Number(i))
		.sort((a, b) => a - b);

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });

/** Adds the harness to plate 17 of this build (its other parts stay), the way print-split-part does. */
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

/** Owner with a build whose harness sits on plates 17 and 18; pieces assigned through the API. */
async function splitBuild(page: Page, label: string, assign = true) {
	const { buildId, chapterUrl } = await ownerWithBuild(page, label);
	await putOnPlateA(buildId);
	if (assign) {
		const res = await page.request.post(`/api/builds/${buildId}/plates/pieces`, {
			headers: origin(page),
			data: { slug: SLUG, assignment: { [A]: PIECES_A, [B]: PIECES_B } }
		});
		expect(res.ok(), await res.text()).toBe(true);
	}
	return { buildId, chapterUrl };
}

/** Print tab grouped by plate, Printed parts visible; returns the harness row of each plate. */
async function openPrint(page: Page, buildId: string) {
	await keepPrintedVisible(page, buildId);
	await page.evaluate((id) => {
		const k = `tmt-ui:${id}`;
		const u = JSON.parse(localStorage.getItem(k) ?? '{}');
		u.group = 'plate';
		localStorage.setItem(k, JSON.stringify(u));
	}, buildId);
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	return { a: harnessRow(page, A), b: harnessRow(page, B) };
}

const harnessRow = (page: Page, plate: number) =>
	page
		.locator('.group')
		.filter({ has: page.locator('.group-head', { hasText: new RegExp(`Plate ${plate}(?!\\d)`) }) })
		.locator(`.row[data-id="${SLUG}"]`);

/** Success is preselected in the log sheet: save it. */
async function logSuccess(page: Page, row: Locator) {
	await chooseStatus(row.getByTestId('part-status'), 'Printed');
	const sheet = page.getByRole('dialog');
	await expect(sheet).toBeVisible();
	await expect(sheet.getByRole('button', { name: 'Success' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(sheet).toHaveCount(0);
}

test('the pieces sheet needs every piece on a plate, then each plate tracks its own', async ({
	page
}) => {
	test.setTimeout(120_000);
	const { buildId } = await splitBuild(page, 'ppsheet', false);
	const { b } = await openPrint(page, buildId);
	await expect(b).toBeVisible();

	// No assignment yet: the part reads as a whole on both plates (no per-plate pieces).
	await chooseExtra(b.getByTestId('part-status'), 'part-plate-pieces');
	const sheet = page.locator('dialog[data-testid="plate-pieces-sheet"][open]');
	await expect(sheet).toBeVisible();
	const picks = sheet.getByTestId('plate-pieces-select');
	await expect(picks).toHaveCount(N);
	const save = sheet.getByTestId('plate-pieces-save');
	await expect(sheet.getByTestId('plate-pieces-clear')).toHaveCount(0);
	// Nothing placed yet: Save is off from the start, and the sheet says why.
	await expect(save).toBeDisabled();
	await expect(sheet.getByTestId('plate-pieces-error')).toBeVisible();

	// All but the last piece placed: not savable, and the sheet says what is missing.
	for (let i = 0; i < N - 1; i++) await picks.nth(i).selectOption(String(i < 4 ? A : B));
	await expect(save).toBeDisabled();
	await expect(sheet.getByTestId('plate-pieces-error')).toBeVisible();
	await expect(save).toBeDisabled();
	await expect(sheet.getByTestId('plate-pieces-summary')).toContainText(`Plate ${A}: 4 of ${N}`);
	await expect(sheet.getByTestId('plate-pieces-summary')).toContainText(`Plate ${B}: 4 of ${N}`);

	// The last one placed: Save works.
	await picks.nth(N - 1).selectOption(String(B));
	await expect(save).toBeEnabled();
	await expect(sheet.getByTestId('plate-pieces-error')).toHaveCount(0);
	await save.click();
	await expect(sheet).toHaveCount(0);

	const v = await view(page, buildId);
	const pp = (n: number) => v.plates.find((p) => p.number === n)!.partPieces;
	expect(pp(A)).toEqual({ [SLUG]: PIECES_A });
	expect(pp(B)).toEqual({ [SLUG]: PIECES_B });
	await expect(harnessRow(page, A).getByTestId('part-pieces')).toHaveText(`0 of 4 pieces`);
	await expect(harnessRow(page, B).getByTestId('part-pieces')).toHaveText(`0 of 5 pieces`);
	// A split plate does not offer "Not printing this plate" nor a skip of the whole part's pieces.
	await harnessRow(page, A).getByTestId('part-status').click();
	await expect(page.getByTestId('status-menu').getByTestId('plate-skip')).toHaveCount(0);
	await page.keyboard.press('Escape');

	// Clearing puts the whole part back on every plate.
	await chooseExtra(harnessRow(page, B).getByTestId('part-status'), 'part-plate-pieces');
	await expect(sheet).toBeVisible();
	await sheet.getByTestId('plate-pieces-clear').click();
	await expect(sheet).toHaveCount(0);
	const cleared = await view(page, buildId);
	for (const n of [A, B])
		expect(cleared.plates.find((p) => p.number === n)!.partPieces?.[SLUG]).toBeUndefined();
});

test('logging one plate marks only its pieces; the last plate prints the part', async ({
	page
}) => {
	test.setTimeout(120_000);
	const { buildId } = await splitBuild(page, 'pplog');
	const { a, b } = await openPrint(page, buildId);
	await expect(a.getByTestId('part-pieces')).toHaveText('0 of 4 pieces');
	await expect(b.getByTestId('part-pieces')).toHaveText('0 of 5 pieces');

	// Plate 17 Success: its row is Printed with 4 of 4; plate 18 is untouched.
	await logSuccess(page, a);
	await expect(a).toHaveAttribute('data-s', 'Printed');
	await expect(a.getByTestId('part-pieces')).toHaveText('4 of 4 pieces');
	await expect(b).toHaveAttribute('data-s', 'To print');
	await expect(b.getByTestId('part-pieces')).toHaveText('0 of 5 pieces');
	let v = await view(page, buildId);
	expect(ticked(v)).toEqual(PIECES_A);
	expect(v.state[SLUG].status).not.toBe('Printed');
	expect(v.runs.filter((r) => r.plateNumber === A)).toHaveLength(1);
	expect(v.runs.filter((r) => r.plateNumber === B)).toHaveLength(0);

	// Plate 18 Success: the last pieces, so the part is Printed.
	await logSuccess(page, b);
	await expect(b).toHaveAttribute('data-s', 'Printed');
	await expect(b.getByTestId('part-pieces')).toHaveText('5 of 5 pieces');
	await expect(a).toHaveAttribute('data-s', 'Printed');
	v = await view(page, buildId);
	expect(ticked(v)).toEqual([...PIECES_A, ...PIECES_B]);
	expect(v.state[SLUG].status).toBe('Printed');
});

test("undo and delete of a plate log free only that plate's pieces", async ({ page }) => {
	test.setTimeout(120_000);
	const { buildId } = await splitBuild(page, 'ppundo');
	const { a, b } = await openPrint(page, buildId);

	// Log plate 17, then Undo from the toast: the pieces are free again, plate 18 never moved.
	await logSuccess(page, a);
	await expect(a).toHaveAttribute('data-s', 'Printed');
	await page.locator('.toasts').getByRole('button', { name: 'Undo' }).click();
	await expect(a).toHaveAttribute('data-s', 'To print');
	await expect(a.getByTestId('part-pieces')).toHaveText('0 of 4 pieces');
	expect(ticked(await view(page, buildId))).toEqual([]);

	// Log both plates, then delete plate 17's log: only its four pieces are freed.
	await logSuccess(page, a);
	await logSuccess(page, b);
	let v = await view(page, buildId);
	expect(v.state[SLUG].status).toBe('Printed');
	const runA = v.runs.find((r) => r.plateNumber === A)!;
	const del = await page.request.delete(`/api/builds/${buildId}/runs/${runA.id}`, {
		headers: origin(page)
	});
	expect(del.ok(), await del.text()).toBe(true);
	v = await view(page, buildId);
	expect(ticked(v)).toEqual(PIECES_B);
	expect(v.state[SLUG].status).not.toBe('Printed');
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(a).toHaveAttribute('data-s', 'To print');
	await expect(a.getByTestId('part-pieces')).toHaveText('0 of 4 pieces');
	await expect(b).toHaveAttribute('data-s', 'Printed');
	await expect(b.getByTestId('part-pieces')).toHaveText('5 of 5 pieces');
});

test('a viewer cannot change the assignment and has no sheet', async ({ page, browser }) => {
	test.setTimeout(120_000);
	const { buildId, chapterUrl } = await splitBuild(page, 'ppviewer');
	await page.goto(chapterUrl);
	const email = uniqueEmail('ppviewer');
	const link = await invite(page, email, 'viewer');
	const joiner = await joinViaInvite(browser, link, 'Vera Viewer', email);
	try {
		const vp = joiner.page;
		await vp.goto(`/builds/${buildId}/print`);
		await vp.waitForLoadState('networkidle');
		await expect(vp.locator(`.row[data-id="${SLUG}"]`).first()).toBeVisible();
		await expect(vp.getByTestId('part-plate-pieces')).toHaveCount(0);

		const swapped = await vp.request.post(`/api/builds/${buildId}/plates/pieces`, {
			headers: origin(vp),
			data: { slug: SLUG, assignment: { [A]: PIECES_B, [B]: PIECES_A } }
		});
		expect(swapped.status()).toBe(403);
		const cleared = await vp.request.post(`/api/builds/${buildId}/plates/pieces`, {
			headers: origin(vp),
			data: { slug: SLUG, assignment: null }
		});
		expect(cleared.status()).toBe(403);
		const v = await view(page, buildId);
		expect(v.plates.find((p) => p.number === A)!.partPieces).toEqual({ [SLUG]: PIECES_A });
		expect(v.plates.find((p) => p.number === B)!.partPieces).toEqual({ [SLUG]: PIECES_B });
	} finally {
		await joiner.context.close();
	}
});

test('a non-member gets 404 from the pieces route', async ({ page, browser }) => {
	test.setTimeout(120_000);
	const { buildId } = await splitBuild(page, 'ppoutsider');
	const context = await newClientContext(browser);
	try {
		const op = await context.newPage();
		await signUp(op, 'Otto Outsider', uniqueEmail('ppoutsider'));
		const res = await op.request.post(`/api/builds/${buildId}/plates/pieces`, {
			headers: origin(op),
			data: { slug: SLUG, assignment: null }
		});
		expect(res.status()).toBe(404);
		const v = await view(page, buildId);
		expect(v.plates.find((p) => p.number === A)!.partPieces).toEqual({ [SLUG]: PIECES_A });
	} finally {
		await context.close();
	}
});

test('"Not printing" names every plate a split part is on', async ({ page }) => {
	const { buildId } = await splitBuild(page, 'ppskip');
	const { b } = await openPrint(page, buildId);
	await chooseExtra(b.getByTestId('part-status'), 'part-skip');
	await page.getByTestId('not-printing').locator('summary').click();
	await expect(page.getByTestId('not-printing-row').filter({ hasText: 'Harness' })).toContainText(
		`Plates ${A} and ${B}`
	);
});
