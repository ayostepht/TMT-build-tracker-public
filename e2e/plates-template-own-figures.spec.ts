import { expect, test } from './fixtures';
import { ownerWithBuild } from './helpers';
import { makeProjectThreeMf } from '../src/lib/server/threemf/fixtures';

/**
 * One part (the harness straps) on two plates of an uploaded project. Learning the sliced file with
 * "Keep my plates" gives each plate the time and grams of its own file plate, not the part's learned
 * total shared out evenly. Files are generated here (no MakeGood or personal data).
 */

const HARNESS = [
	{ name: '3DTMT Harness Strap Long.step' },
	{ name: '3DTMT Harness Strap Short.step' }
];
const WING = [{ name: '3DTMT C1 WING LEFT REV B.step' }];

const project = (sliced: boolean) =>
	Buffer.from(
		makeProjectThreeMf({
			sliced,
			app: 'ElegooSlicer-1.0.0',
			printerModel: 'Elegoo Centauri Carbon',
			printerSettingsId: 'Elegoo Centauri Carbon 0.4 nozzle',
			filamentTypes: ['TPU'],
			plates: [
				{ name: 'H1', prediction: 14400, weight: 120, filaments: { 1: 120 }, objects: HARNESS },
				{ name: 'H2', prediction: 10800, weight: 67, filaments: { 1: 67 }, objects: HARNESS },
				{ name: 'W', prediction: 3600, weight: 50, filaments: { 1: 50 }, objects: WING }
			]
		})
	);

test('two plates with the same part take the time and grams of their own file plate', async ({
	page
}) => {
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 390, height: 844 });
	const { buildId } = await ownerWithBuild(page, 'ownfig');
	await page.getByRole('link', { name: 'Files', exact: true }).click();
	await expect(page).toHaveURL(/\/files$/);

	const dlg = page.getByRole('dialog', { name: 'Use my own sliced file' });
	const open = async (sliced: boolean) => {
		await page.getByTestId('use-own-sliced').click();
		await dlg.getByTestId('3mf-file').setInputFiles({
			name: sliced ? 'sliced.3mf' : 'project.3mf',
			mimeType: 'model/3mf',
			buffer: project(sliced)
		});
		await expect(dlg.getByText('What should this file do?')).toBeVisible();
		// both harness pieces on both plates go to the one Harness part
		for (const name of HARNESS.map((o) => o.name)) {
			const selects = dlg.getByLabel(`Part for ${name}`);
			await expect(selects).toHaveCount(2);
			for (const i of [0, 1]) await selects.nth(i).selectOption('harness');
		}
	};

	// 1. The unsliced project, "Use these plates": harness on plates 1 and 2, wing on 3.
	await open(false);
	await dlg.getByTestId('outcome-plates').check();
	// The harness has 9 pieces and sits on two plates: every piece must be on one of them before
	// "Use these plates" works. The names prefill the two straps on plate 1; the rest go to plate 2.
	const pickers = dlg.getByTestId('upload-pieces');
	await expect(pickers).toHaveCount(2);
	for (let i = 0; i < 9; i++) {
		const first = pickers.nth(0).locator(`input[data-piece="${i}"]`);
		if (!(await first.isChecked()))
			await pickers.nth(1).locator(`input[data-piece="${i}"]`).check();
	}
	await expect(dlg.getByTestId('pieces-blocked')).toHaveCount(0);
	await expect(dlg.getByTestId('apply-upload')).toBeEnabled();
	await dlg.getByTestId('apply-upload').click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Plates organized from project.3mf' })
	).toBeVisible();
	const cards = page.locator('section.plate-card');
	await expect(cards).toHaveCount(3);
	const plate = (n: number) => page.getByRole('region', { name: `Plate ${n}`, exact: true });
	await expect(plate(1)).toContainText('Harness');
	await expect(plate(2)).toContainText('Harness');
	// No figures of their own yet: the part's two plates do not show 4.0 h and 3.0 h.
	await expect(plate(1)).not.toContainText(/~4\.0 h/);
	await expect(plate(2)).not.toContainText(/~3\.0 h/);

	// 2. The sliced file, "Keep my plates, only learn times and grams".
	await open(true);
	await dlg.getByTestId('outcome-template').check();
	await dlg.getByTestId('apply-upload').click();
	const done = page
		.getByRole('status')
		.filter({ hasText: 'Print template learned from sliced.3mf' });
	await expect(done).toBeVisible();
	await expect(done).toContainText(
		'3 of your plates now show the time and grams of their own file plate.'
	);

	// Each plate shows its own file plate's figures.
	await expect(plate(1)).toContainText(/~4\.0 h/);
	await expect(plate(1).getByTestId('plate-grams')).toContainText('120 g');
	await expect(plate(2)).toContainText(/~3\.0 h/);
	await expect(plate(2).getByTestId('plate-grams')).toContainText('67 g');
	await expect(plate(3)).toContainText(/~1\.0 h/);
	await expect(plate(3).getByTestId('plate-grams')).toContainText('50 g');

	// Print tab grouped by plate: the part sits under both plate headings.
	await page.evaluate((id) => {
		const k = `tmt-ui:${id}`;
		const u = JSON.parse(localStorage.getItem(k) ?? '{}');
		u.group = 'plate';
		localStorage.setItem(k, JSON.stringify(u));
	}, buildId);
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	for (const n of [1, 2]) {
		const group = page.locator('.group').filter({
			has: page.locator('.group-head', { hasText: new RegExp(`Plate ${n}(?!\\d)`) })
		});
		await expect(group.locator('.row[data-id="harness"]')).toHaveCount(1);
	}
});
