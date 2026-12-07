import { expect, test } from './fixtures';
import { ownerWithBuild } from './helpers';
import { makeProjectThreeMf } from '../src/lib/server/threemf/fixtures';
import type { Locator, Page } from '@playwright/test';

/**
 * Upload review, "Keep my plates, only learn times and grams": a multi-piece part (the harness, 9
 * pieces) on two of the build's own uploaded plates that the file matches gets a "Pieces of ... on
 * this plate" picker, prefilled from the object names or the recorded split. Only a confirmed,
 * complete list is saved; the plates keep their numbers and Apply is never blocked by the picker.
 * The 3MF is generated here (harness-like object names; no MakeGood or personal data).
 */

const SLUG = 'harness';
const OBJECTS_1 = [
	{ name: 'TMT3D - HARNESS RIGHT' },
	{ name: 'TMT3D - HARNESS LEFT' },
	{ name: 'TMT3D - BUCKLE HOLDER.step', instances: 5 },
	{ name: '3DTMT - HARNESS STRAP LONG' }
];
const OBJECTS_2 = [
	{ name: '3DTMT - HARNESS STRAP MEDIUM' },
	{ name: '3DTMT - HARNESS STRAP SHORT' },
	{ name: '3DTMT - LAP STRAP' },
	{ name: '3DTMT - STORAGE STRAP' },
	{ name: '3DTMT - FOOTREST STRAP', instances: 3 }
];
const PIECES_1 = [0, 1, 2, 3];
const PIECES_2 = [4, 5, 6, 7, 8];

const harness3mf = () =>
	Buffer.from(
		makeProjectThreeMf({
			sliced: true,
			filamentTypes: ['TPU'],
			plates: [
				{
					name: 'HARNESS 1',
					prediction: 14400,
					weight: 120,
					filaments: { 1: 120 },
					objects: OBJECTS_1
				},
				{
					name: 'HARNESS 2',
					prediction: 10800,
					weight: 67,
					filaments: { 1: 67 },
					objects: OBJECTS_2
				}
			]
		})
	);

/** Files tab, own sliced file chosen: the upload dialog with the harness file, review showing. */
async function openReview(page: Page, buildId: string) {
	await page.goto(`/builds/${buildId}/files`);
	await page.waitForLoadState('networkidle');
	await page.getByTestId('use-own-sliced').click();
	const dlg = page.getByRole('dialog', { name: 'Use my own sliced file' });
	await dlg.getByTestId('3mf-file').setInputFiles({
		name: 'harness.3mf',
		mimeType: 'model/3mf',
		buffer: harness3mf()
	});
	await expect(dlg.getByText('What should this file do?')).toBeVisible();
	return dlg;
}

/** Build whose two uploaded plates both hold the harness, with no pieces recorded (older builds). */
async function buildWithUploadPlates(page: Page, label: string) {
	const { buildId } = await ownerWithBuild(page, label);
	const dlg = await openReview(page, buildId);
	await dlg.getByTestId('outcome-plates').check();
	await dlg.getByTestId('apply-upload').click();
	await expect(page.getByRole('status').filter({ hasText: 'Plates organized' })).toBeVisible();
	const res = await page.request.post(`/api/builds/${buildId}/plates/pieces`, {
		headers: { origin: new URL(page.url()).origin },
		data: { slug: SLUG, assignment: null }
	});
	expect(res.ok(), await res.text()).toBe(true);
	const v = await view(page, buildId);
	expect(v.plates.map((p) => p.number)).toEqual([1, 2]);
	expect(v.plates.map((p) => p.partPieces)).toEqual([{}, {}]);
	return buildId;
}

async function openKeep(page: Page, buildId: string) {
	const dlg = await openReview(page, buildId);
	await dlg.getByTestId('outcome-template').check();
	return dlg;
}

type PlateView = { number: number; partPieces: Record<string, number[]> };
async function view(page: Page, buildId: string) {
	const res = await page.request.get(`/api/builds/${buildId}/view`);
	expect(res.ok()).toBe(true);
	return (await res.json()) as { plates: PlateView[] };
}

const ticked = (picker: Locator) =>
	picker
		.locator('input:checked')
		.evaluateAll((els) => els.map((e) => Number((e as HTMLInputElement).dataset.piece)));

const pieces = (v: { plates: PlateView[] }) => v.plates.map((p) => p.partPieces[SLUG] ?? null);

test('confirming records the prefilled split; plates keep their numbers', async ({ page }) => {
	test.setTimeout(180_000);
	const buildId = await buildWithUploadPlates(page, 'kpconfirm');
	const dlg = await openKeep(page, buildId);

	const pickers = dlg.getByTestId('upload-pieces');
	await expect(pickers).toHaveCount(2);
	await expect(pickers.first()).toHaveAttribute('data-slug', SLUG);
	expect(await ticked(pickers.nth(0))).toEqual(PIECES_1);
	expect(await ticked(pickers.nth(1))).toEqual(PIECES_2);
	await expect(dlg.getByTestId('keep-pieces-hint').first()).toContainText(
		'Filled in from the object names'
	);
	const confirm = dlg.getByTestId('keep-pieces-confirm').first();
	await expect(confirm).toBeEnabled();
	await expect(confirm).not.toBeChecked();
	await expect(dlg.getByTestId('keep-pieces-incomplete')).toHaveCount(0);
	await expect(dlg.getByTestId('apply-upload')).toBeEnabled();

	await confirm.check();
	await dlg.getByTestId('apply-upload').click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Pieces recorded for 1 part' })
	).toBeVisible();

	const v = await view(page, buildId);
	expect(v.plates.map((p) => p.number)).toEqual([1, 2]);
	expect(pieces(v)).toEqual([PIECES_1, PIECES_2]);

	// Print tab grouped by plate: each plate's harness row counts only its own pieces.
	await page.evaluate((id) => {
		const k = `tmt-ui:${id}`;
		const u = JSON.parse(localStorage.getItem(k) ?? '{}');
		u.group = 'plate';
		localStorage.setItem(k, JSON.stringify(u));
	}, buildId);
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	const row = (n: number) =>
		page
			.locator('.group')
			.filter({ has: page.locator('.group-head', { hasText: new RegExp(`Plate ${n}(?!\\d)`) }) })
			.locator(`.row[data-id="${SLUG}"]`);
	await expect(row(1).getByTestId('part-pieces')).toHaveText('0 of 4 pieces');
	await expect(row(2).getByTestId('part-pieces')).toHaveText('0 of 5 pieces');
});

test('applying without confirming records nothing', async ({ page }) => {
	test.setTimeout(180_000);
	const buildId = await buildWithUploadPlates(page, 'kpskip');
	const dlg = await openKeep(page, buildId);
	await expect(dlg.getByTestId('upload-pieces')).toHaveCount(2);
	await expect(dlg.getByTestId('keep-pieces-confirm').first()).not.toBeChecked();
	await dlg.getByTestId('apply-upload').click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Print template learned' })
	).toBeVisible();
	await expect(page.getByRole('status').filter({ hasText: 'Pieces recorded' })).toHaveCount(0);

	const v = await view(page, buildId);
	expect(v.plates.map((p) => p.number)).toEqual([1, 2]);
	expect(v.plates.map((p) => p.partPieces)).toEqual([{}, {}]);
});

test('an incomplete list cannot be confirmed, yet Apply works and records nothing', async ({
	page
}) => {
	test.setTimeout(180_000);
	const buildId = await buildWithUploadPlates(page, 'kpincomplete');
	const dlg = await openKeep(page, buildId);
	const pickers = dlg.getByTestId('upload-pieces');
	await expect(pickers).toHaveCount(2);

	await pickers.nth(1).locator('input[data-piece="8"]').uncheck();
	await expect(dlg.getByTestId('keep-pieces-incomplete').first()).toBeVisible();
	await expect(dlg.getByTestId('keep-pieces-confirm').first()).toBeDisabled();
	await expect(dlg.getByTestId('apply-upload')).toBeEnabled();

	await dlg.getByTestId('apply-upload').click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Print template learned' })
	).toBeVisible();
	const v = await view(page, buildId);
	expect(v.plates.map((p) => p.partPieces)).toEqual([{}, {}]);
});

test('a recorded split is shown as current and confirming it unchanged keeps it', async ({
	page
}) => {
	test.setTimeout(240_000);
	const buildId = await buildWithUploadPlates(page, 'kpexisting');
	// Record a split that differs from the object names, so "shown as recorded" is not a coincidence.
	const res = await page.request.post(`/api/builds/${buildId}/plates/pieces`, {
		headers: { origin: new URL(page.url()).origin },
		data: { slug: SLUG, assignment: { 1: [0, 1, 2, 3, 4], 2: [5, 6, 7, 8] } }
	});
	expect(res.ok(), await res.text()).toBe(true);
	const before = pieces(await view(page, buildId));
	expect(before).toEqual([
		[0, 1, 2, 3, 4],
		[5, 6, 7, 8]
	]);

	const dlg = await openKeep(page, buildId);
	const pickers = dlg.getByTestId('upload-pieces');
	await expect(pickers).toHaveCount(2);
	await expect(dlg.getByTestId('keep-pieces-hint').first()).toContainText('Recorded now');
	expect(await ticked(pickers.nth(0))).toEqual([0, 1, 2, 3, 4]);
	expect(await ticked(pickers.nth(1))).toEqual([5, 6, 7, 8]);

	await dlg.getByTestId('keep-pieces-confirm').first().check();
	await dlg.getByTestId('apply-upload').click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Print template learned' })
	).toBeVisible();
	expect(pieces(await view(page, buildId))).toEqual(before);
});

test('a part marked Printed gets one sentence instead of a picker', async ({ page }) => {
	test.setTimeout(180_000);
	const buildId = await buildWithUploadPlates(page, 'kpprinted');
	const s = await page.request.post(`/api/builds/${buildId}/parts/${SLUG}/status`, {
		headers: { origin: new URL(page.url()).origin },
		data: { status: 'Printed' }
	});
	expect(s.ok(), await s.text()).toBe(true);

	const dlg = await openKeep(page, buildId);
	await expect(dlg.getByTestId('upload-pieces')).toHaveCount(0);
	const note = dlg.getByTestId('keep-pieces-note');
	await expect(note).toHaveCount(1);
	await expect(note).toContainText('Pieces on this plate');
	await expect(dlg.getByTestId('apply-upload')).toBeEnabled();
});

for (const width of [390, 360]) {
	test(`the keep-plates review fits a ${width}px phone`, async ({ page }) => {
		test.setTimeout(180_000);
		await page.setViewportSize({ width, height: 844 });
		const buildId = await buildWithUploadPlates(page, `kpphone${width}`);
		const dlg = await openKeep(page, buildId);
		const pickers = dlg.getByTestId('upload-pieces');
		await expect(pickers).toHaveCount(2);
		const overflow = () =>
			page.evaluate(() => ({
				doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
				dlg: (() => {
					const d = document.querySelector('[role="dialog"]') as HTMLElement | null;
					return d ? d.scrollWidth - d.clientWidth : 0;
				})()
			}));
		await pickers.first().scrollIntoViewIfNeeded();
		expect(await overflow(), 'overflow with the picker').toEqual({ doc: 0, dlg: 0 });

		await pickers.nth(1).locator('input[data-piece="8"]').uncheck();
		const incomplete = dlg.getByTestId('keep-pieces-incomplete').first();
		await expect(incomplete).toBeVisible();
		await incomplete.scrollIntoViewIfNeeded();
		expect(await overflow(), 'overflow with the incomplete line').toEqual({ doc: 0, dlg: 0 });
		const box = await incomplete.boundingBox();
		expect(box!.x + box!.width).toBeLessThanOrEqual(width);
	});
}
