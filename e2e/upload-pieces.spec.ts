import { expect, test } from './fixtures';
import { ownerWithBuild } from './helpers';
import { makeProjectThreeMf } from '../src/lib/server/threemf/fixtures';
import type { Locator, Page } from '@playwright/test';

/**
 * Upload review, "Use these plates": a part with several pieces (the harness, 9) mapped on two file
 * plates needs its pieces assigned, one plate each. The picker is prefilled from the object names, the
 * apply button stays off until every piece is on exactly one plate, and the plates it creates carry
 * their own pieces. The 3MF is generated here (harness-like object names; no MakeGood or personal data).
 */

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
	await dlg.getByTestId('outcome-plates').check();
	return dlg;
}

const ticked = (picker: Locator) =>
	picker
		.locator('input:checked')
		.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).dataset.piece));

test('the picker is prefilled from the object names; a missing or doubled piece blocks apply', async ({
	page
}) => {
	test.setTimeout(120_000);
	const { buildId } = await ownerWithBuild(page, 'uppick');
	const dlg = await openReview(page, buildId);
	const pickers = dlg.getByTestId('upload-pieces');
	await expect(pickers).toHaveCount(2);
	await expect(pickers.first()).toHaveAttribute('data-slug', 'harness');
	await expect(dlg.getByTestId('pieces-blocked')).toHaveCount(0);
	await expect(dlg.getByTestId('apply-upload')).toBeEnabled();
	expect(await ticked(pickers.nth(0))).toEqual(['0', '1', '2', '3']);
	expect(await ticked(pickers.nth(1))).toEqual(['4', '5', '6', '7', '8']);

	// A piece on no plate blocks, naming it.
	await pickers.nth(1).locator('input[data-piece="8"]').uncheck();
	await expect(dlg.getByTestId('pieces-blocked')).toContainText('Footrest Strap ×3');
	await expect(dlg.getByTestId('apply-upload')).toBeDisabled();

	// A piece on both plates blocks too.
	await pickers.nth(0).locator('input[data-piece="4"]').check();
	await expect(dlg.getByTestId('pieces-blocked')).toContainText(
		'Harness Strap Medium is on plates 1 and 2'
	);
	await expect(dlg.getByTestId('apply-upload')).toBeDisabled();

	// Fixing both brings the button back.
	await pickers.nth(0).locator('input[data-piece="4"]').uncheck();
	await pickers.nth(1).locator('input[data-piece="4"]').check();
	await pickers.nth(1).locator('input[data-piece="8"]').check();
	await expect(dlg.getByTestId('pieces-blocked')).toHaveCount(0);
	await expect(dlg.getByTestId('apply-upload')).toBeEnabled();
});

test('applying records each plate its own pieces and keeps its own time', async ({ page }) => {
	test.setTimeout(120_000);
	const { buildId } = await ownerWithBuild(page, 'upapply');
	const dlg = await openReview(page, buildId);
	// Move the Harness Strap Long (piece 3) over to plate 2 before applying.
	const pickers = dlg.getByTestId('upload-pieces');
	await pickers.nth(0).locator('input[data-piece="3"]').uncheck();
	await pickers.nth(1).locator('input[data-piece="3"]').check();
	await expect(dlg.getByTestId('apply-upload')).toBeEnabled();
	await dlg.getByTestId('apply-upload').click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Plates organized from harness.3mf' })
	).toBeVisible();

	const view = await (await page.request.get(`/api/builds/${buildId}/view`)).json();
	const plate = (n: number) => view.plates.find((p: { number: number }) => p.number === n);
	expect(plate(1).partPieces).toEqual({ harness: [0, 1, 2] });
	expect(plate(2).partPieces).toEqual({ harness: [3, 4, 5, 6, 7, 8] });
	expect(plate(1).estSeconds).toBe(14400);
	expect(plate(2).estSeconds).toBe(10800);
});

test('mapping every object of one plate elsewhere removes the picker', async ({ page }) => {
	test.setTimeout(120_000);
	const { buildId } = await ownerWithBuild(page, 'upmap');
	const dlg = await openReview(page, buildId);
	await expect(dlg.getByTestId('upload-pieces')).toHaveCount(2);

	// Plate 2's objects go to "No match": the harness is on one plate only, so no picker, no block.
	for (const o of OBJECTS_2)
		await dlg.getByLabel(`Part for ${o.name}`).selectOption({ label: 'No match (skip)' });
	await expect(dlg.getByTestId('upload-pieces')).toHaveCount(0);
	await expect(dlg.getByTestId('pieces-blocked')).toHaveCount(0);
	await expect(dlg.getByTestId('apply-upload')).toBeEnabled();

	// One object back on the harness: both pickers return.
	await dlg
		.getByLabel(`Part for ${OBJECTS_2[0].name}`)
		.selectOption({ label: 'Harness and Straps' });
	await expect(dlg.getByTestId('upload-pieces')).toHaveCount(2);

	// "Keep my plates, only learn times and grams" creates no plates, so nothing to split.
	await dlg.getByTestId('outcome-template').check();
	await expect(dlg.getByTestId('upload-pieces')).toHaveCount(0);
	await expect(dlg.getByTestId('apply-upload')).toBeEnabled();
});

for (const width of [390, 360]) {
	test(`the picker fits a ${width}px phone`, async ({ page }) => {
		test.setTimeout(120_000);
		await page.setViewportSize({ width, height: 844 });
		const { buildId } = await ownerWithBuild(page, `upphone${width}`);
		const dlg = await openReview(page, buildId);
		const pickers = dlg.getByTestId('upload-pieces');
		await expect(pickers).toHaveCount(2);
		await pickers.first().scrollIntoViewIfNeeded();
		const overflow = () =>
			page.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth
			);
		expect(await overflow(), 'overflow with the picker').toBeLessThanOrEqual(0);

		// The blocked message fits too, and the boxes are tappable.
		await pickers.nth(1).locator('input[data-piece="8"]').uncheck();
		const blocked = dlg.getByTestId('pieces-blocked');
		await expect(blocked).toBeVisible();
		await blocked.scrollIntoViewIfNeeded();
		expect(await overflow(), 'overflow with the blocked message').toBeLessThanOrEqual(0);
		const box = await blocked.boundingBox();
		expect(box!.x + box!.width).toBeLessThanOrEqual(width);
		const opt = await pickers.first().locator('label.pp-opt').first().boundingBox();
		expect(opt!.height).toBeGreaterThanOrEqual(30);
		expect(opt!.x + opt!.width).toBeLessThanOrEqual(width);
	});
}
