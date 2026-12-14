import { expect, test } from './fixtures';
import { ownerWithBuild } from './helpers';
import { makeElegooSlicedThreeMf, makeProjectThreeMf } from '../src/lib/server/threemf/fixtures';

test('an uploaded sliced plate shows its own time next to its grams on the Print tab', async ({
	page
}) => {
	await ownerWithBuild(page, 'ptime');
	await page.getByRole('link', { name: 'Files', exact: true }).click();
	await page.getByTestId('plate-layout').selectOption({ label: 'Use my own sliced file…' });
	const panel = page.getByRole('region', { name: 'Upload a 3MF' });
	const file = makeElegooSlicedThreeMf([
		{
			name: 'HANDLE LEFT',
			prediction: 48774,
			weight: 419.55,
			objects: ['3DTMT_A1_HANDLE_LEFT_REV_A.STEP']
		},
		{
			name: 'HANDLE RIGHT',
			prediction: 48552,
			weight: 418.52,
			objects: ['3DTMT_A2_HANDLE_RIGHT_REV_A.STEP']
		}
	]);
	await panel.getByTestId('3mf-file').setInputFiles({
		name: 'all sliced.gcode.3mf',
		mimeType: 'model/3mf',
		buffer: Buffer.from(file)
	});
	await panel.getByTestId('outcome-plates').check();
	await panel.getByTestId('apply-upload').click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Plates organized from all sliced.gcode.3mf' })
	).toBeVisible();

	await page.getByRole('link', { name: 'Print', exact: true }).click();
	const plate = page.locator('section[id^="plate-"]', { hasText: 'HANDLE LEFT' }).first();
	await expect(plate.getByTestId('plate-grams')).toContainText('420 g');
	await expect(plate.getByTestId('plate-time')).toContainText('~14 h');

	// The slicer's seconds are the plate's time, and the build's total is their sum (48774 + 48552 s).
	await expect(page.getByTestId('plate-time').nth(1)).toContainText('~13 h');
	const dir = process.env.TIME_SHOTS;
	if (dir) {
		for (const [name, size] of [
			['print-1440', { width: 1440, height: 900 }],
			['print-390', { width: 390, height: 844 }]
		] as const) {
			await page.setViewportSize(size);
			await plate.scrollIntoViewIfNeeded();
			await page.screenshot({ path: `${dir}/${name}.png` });
		}
	}
});

test('the review says how much of the file the build will count', async ({ page }) => {
	await ownerWithBuild(page, 'pcover');
	await page.getByRole('link', { name: 'Files', exact: true }).click();
	await page.getByTestId('plate-layout').selectOption({ label: 'Use my own sliced file…' });
	const panel = page.getByRole('region', { name: 'Upload a 3MF' });
	const file = makeElegooSlicedThreeMf([
		{ prediction: 36000, weight: 400, objects: ['3DTMT_A1_HANDLE_LEFT_REV_A.STEP'] },
		{ prediction: 72000, weight: 500, objects: ['My own bracket v2'] }
	]);
	await panel.getByTestId('3mf-file').setInputFiles({
		name: 'all sliced.gcode.3mf',
		mimeType: 'model/3mf',
		buffer: Buffer.from(file)
	});
	await panel.getByTestId('outcome-plates').check();
	const note = panel.getByTestId('upload-coverage');
	await expect(note).toContainText('add up to 30 h; the build will count 1 plate and 10 h');
	await expect(note).toContainText('1 plate with no matched part (2, 20 h) will be skipped');
	await expect(panel.getByTestId('plate-not-used')).toHaveCount(1);
	const dir = process.env.TIME_SHOTS;
	if (dir) {
		for (const [name, size] of [
			['review-1440', { width: 1440, height: 900 }],
			['review-390', { width: 390, height: 844 }]
		] as const) {
			await page.setViewportSize(size);
			await note.scrollIntoViewIfNeeded();
			await page.screenshot({ path: `${dir}/${name}.png` });
		}
	}
	await panel.getByTestId('outcome-template').check();
	await expect(note).toHaveCount(0);
	await panel.getByTestId('outcome-plates').check();
	await panel.getByTestId('apply-upload').click();
	await expect(
		page.getByRole('status').filter({ hasText: '1 without mapped parts skipped' })
	).toContainText('(2, 20 h) was skipped');
});

test('an unsliced project as plates, then the sliced file as print template: the plate gets its time', async ({
	page
}) => {
	test.setTimeout(120_000);
	await ownerWithBuild(page, 'ptseq');
	await page.getByRole('link', { name: 'Files', exact: true }).click();
	const send = async (name: string, bytes: Uint8Array, outcome: 'plates' | 'template') => {
		await page.getByTestId('use-own-sliced').click();
		const dlg = page.getByRole('dialog', { name: 'Use my own sliced file' });
		await dlg.getByTestId('3mf-file').setInputFiles({
			name,
			mimeType: 'model/3mf',
			buffer: Buffer.from(bytes)
		});
		await dlg.getByTestId(`outcome-${outcome}`).check();
		await dlg.getByTestId('apply-upload').click();
		await expect(dlg).toHaveCount(0);
	};
	await send(
		'project.3mf',
		makeProjectThreeMf({
			plates: [{ name: 'HANDLE LEFT', objects: [{ name: '3DTMT A1 HANDLE LEFT REV A.STEP' }] }]
		}),
		'plates'
	);
	await send(
		'all sliced.gcode.3mf',
		makeElegooSlicedThreeMf([
			{
				name: 'HANDLE LEFT',
				prediction: 48774,
				weight: 419.55,
				objects: ['3DTMT_A1_HANDLE_LEFT_REV_A.STEP']
			}
		]),
		'template'
	);
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	const plate = page.locator('section[id^="plate-"]', { hasText: 'HANDLE LEFT' }).first();
	await expect(plate.getByTestId('plate-time')).toContainText('~14 h');
	// "Keep my plates" writes the file plate's own slicer time onto the matching plate: it reads as
	// slicer time, not as a learned per-part share.
	await expect(plate.getByTestId('plate-time')).toHaveAttribute('title', 'Time from slicer');
	await expect(plate.getByTestId('plate-time')).not.toContainText('from your slice');
	const dir = process.env.TIME_SHOTS;
	if (dir) {
		for (const [name, size] of [
			['fixed-1440', { width: 1440, height: 900 }],
			['fixed-390', { width: 390, height: 844 }]
		] as const) {
			await page.setViewportSize(size);
			await plate.scrollIntoViewIfNeeded();
			await page.screenshot({ path: `${dir}/${name}.png` });
		}
	}
});
