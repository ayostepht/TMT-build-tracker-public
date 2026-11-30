import { expect, test } from './fixtures';
import { ownerWithBuild } from './helpers';
import { makeProjectThreeMf } from '../src/lib/server/threemf/fixtures';
import { syntheticGcode, withEntries } from '../src/lib/server/threemf/gcode-fixtures';

test.use({ viewport: { width: 390, height: 844 } });

test('switch to the H2D layout, then organize plates from an uploaded 3MF', async ({ page }) => {
	await ownerWithBuild(page, 'plates');
	await page.getByRole('link', { name: 'Files', exact: true }).click();
	await expect(page).toHaveURL(/\/files$/);

	const cards = page.locator('section.plate-card');
	const layout = page.getByTestId('plate-layout');
	await expect(page.getByTestId('layout-name')).toHaveText("MakeGood's Bambu X1 / P1 / A1 profile");
	await expect(cards).toHaveCount(24);

	// Built-in layout: 21 H plates plus the one-piece push handle plate (22); with the default variants the McMaster caster (8) and
	// smaller rim (20) plates have no active parts and are left out.
	await layout.selectOption({ label: 'Bambu H2D / H2S (22 plates)' });
	await expect(page.getByTestId('layout-name')).toHaveText("MakeGood's Bambu H2D / H2S profile");
	await expect(cards).toHaveCount(19);
	await expect(page.getByRole('region', { name: 'Plate 12' })).toContainText(
		'Print 4 times: 2 in the Accent color'
	);
	await expect(page.getByRole('region', { name: 'Plate 8' })).toHaveCount(0);

	// Upload a small synthetic sliced 3MF (generated here, no MakeGood data).
	const file = makeProjectThreeMf({
		sliced: true,
		app: 'ElegooSlicer-1.0.0',
		printerModel: 'Elegoo Centauri Carbon',
		printerSettingsId: 'Elegoo Centauri Carbon 0.4 nozzle',
		filamentTypes: ['PETG', 'TPU'],
		plates: [
			{
				name: 'HANDLES (PRINT X2)',
				prediction: 7200,
				weight: 150,
				filaments: { 1: 120, 2: 30 },
				objects: [
					{ name: '3DTMT A1 HANDLE LEFT REV A.STEP' },
					{ name: 'Mystery gadget', extruder: 2 }
				]
			}
		]
	});
	await layout.selectOption({ label: 'Use my own sliced file…' });
	const panel = page.getByRole('region', { name: 'Upload a 3MF' });
	await expect(panel).toBeVisible();
	await panel.getByTestId('3mf-file').setInputFiles({
		name: 'my chair.3mf',
		mimeType: 'model/3mf',
		buffer: Buffer.from(file)
	});

	// Review: the handle matches, the unknown object is highlighted until mapped by hand.
	await expect(panel.getByText('Elegoo Centauri Carbon')).toBeVisible();
	await expect(panel.getByText('Print 2 times')).toBeVisible();
	const handle = panel.locator('li', { hasText: '3DTMT A1 HANDLE LEFT' });
	await expect(handle.locator('select')).toHaveValue('handle-left');
	const mystery = panel.locator('li.unmatched', { hasText: 'Mystery gadget' });
	await expect(mystery).toBeVisible();
	await expect(panel.locator('img[alt="Plate 1 preview"]')).toBeVisible();
	await mystery.locator('select').selectOption('storage-left');
	await expect(panel.locator('li.unmatched')).toHaveCount(0);

	// The page stays within the phone viewport.
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth
	);
	expect(overflow).toBeLessThanOrEqual(0);

	await panel.getByTestId('apply-upload').click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Plates organized from my chair.3mf' })
	).toBeVisible();
	await expect(page.getByTestId('layout-name')).toHaveText('Your uploaded 3MF');
	await expect(cards).toHaveCount(1);
	const plate = page.getByRole('region', { name: 'Plate 1' });
	await expect(plate).toContainText('HANDLES (PRINT X2)');
	await expect(plate).toContainText('Print 2 times');
	await expect(plate).toContainText('~2.0 h per run');
	await expect(plate).toContainText('Primary PETG 120 g per run');
	await expect(plate).toContainText('Primary TPU 30 g per run');
	// The plate's grams sit beside its time: from the file until the maker types a number.
	await expect(plate.getByTestId('plate-grams')).toContainText('from file');
	const gramsIn = plate.getByLabel(/^Grams per run · from file/);
	await gramsIn.fill('140');
	await gramsIn.press('Enter');
	await expect(plate.getByTestId('plate-grams')).toContainText('140 g per run');
	await expect(plate.getByTestId('plate-grams')).toContainText('your entry');
	await expect(plate.getByTestId('grams-override')).toContainText('overrides file 150 g');
	await expect(plate.getByLabel(/^Grams per run · your entry/)).toBeVisible();
	const img = plate.locator('img.plate-thumb');
	await expect(img).toBeVisible();
	await expect
		.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
		.toBe(true);
});

test('a rim object stands for both rim pairs, with an override to a single part', async ({
	page
}) => {
	await ownerWithBuild(page, 'twins');
	await page.getByRole('link', { name: 'Files', exact: true }).click();
	await page.getByTestId('plate-layout').selectOption({ label: 'Use my own sliced file…' });
	const panel = page.getByRole('region', { name: 'Upload a 3MF' });
	const file = makeProjectThreeMf({
		sliced: true,
		filamentTypes: ['PETG'],
		plates: [
			{
				name: 'WHEEL RIM (PRINT X4)',
				prediction: 35000,
				weight: 66,
				filaments: { 1: 66 },
				objects: [{ name: '3DTMT O WHEEL RIM REV B.STEP' }]
			}
		]
	});
	await panel.getByTestId('3mf-file').setInputFiles({
		name: 'rims.3mf',
		mimeType: 'model/3mf',
		buffer: Buffer.from(file)
	});
	await panel.getByTestId('outcome-plates').check();
	const twin = panel.getByTestId('twin-plan');
	await expect(twin).toContainText('Wheel Rim');
	await expect(twin).toContainText(
		'Wheel Rims 1 and 4 (Accent) ×2 and Wheel Rims 2 and 3 (Primary) ×2'
	);
	await twin.getByTestId('twin-single').check();
	await expect(twin).toContainText('only');
	await twin.getByTestId('twin-single').uncheck();
	await expect(twin).toContainText('Wheel Rims 2 and 3 (Primary) ×2');
	await panel.getByTestId('apply-upload').click();
	const plate = page.getByRole('region', { name: 'Plate 1', exact: true });
	await expect(plate).toContainText('Wheel Rims 1 and 4');
	await expect(plate).toContainText('Wheel Rims 2 and 3');
});

// The e2e server runs with MAX_3MF_MB=4 (playwright.config.ts), so a 5 MB sliced file takes the slim path.
const slicedBig = () => {
	const base = makeProjectThreeMf({
		sliced: true,
		app: 'ElegooSlicer-1.0.0',
		printerModel: 'Elegoo Centauri Carbon',
		filamentTypes: ['PETG'],
		plates: [
			{
				name: 'HANDLES',
				prediction: 7200,
				weight: 150,
				filaments: { 1: 150 },
				objects: [{ name: '3DTMT A1 HANDLE LEFT REV A.STEP' }, { name: 'Mystery gadget' }]
			}
		]
	});
	const gcode = syntheticGcode({
		objects: ['3DTMT A1 HANDLE LEFT REV A.STEP', 'Mystery gadget'],
		layers: 4000,
		moves: 20
	});
	return withEntries(base, {
		'Metadata/plate_1.gcode': { data: new TextEncoder().encode(gcode), level: 0 }
	});
};

test('a sliced file over the server limit is read on this device and still gets measured numbers', async ({
	page
}) => {
	await ownerWithBuild(page, 'slim');
	await page.getByRole('link', { name: 'Files', exact: true }).click();
	await page.getByTestId('plate-layout').selectOption({ label: 'Use my own sliced file…' });
	const panel = page.getByRole('region', { name: 'Upload a 3MF' });
	const file = slicedBig();
	expect(file.length).toBeGreaterThan(4 * 1024 * 1024);
	const sent = page.waitForRequest(
		(r) => r.method() === 'POST' && r.url().includes('/plates/upload')
	);
	await panel.getByTestId('3mf-file').setInputFiles({
		name: 'big chair.gcode.3mf',
		mimeType: 'model/3mf',
		buffer: Buffer.from(file)
	});
	await expect(panel.getByText('Elegoo Centauri Carbon')).toBeVisible();
	// Only the small slim file went out, under the original name.
	const req = await sent;
	await req.response();
	expect((await req.sizes()).requestBodySize).toBeLessThan(200 * 1024);
	expect(decodeURIComponent(new URL(req.url()).searchParams.get('name')!)).toBe(
		'big chair.gcode.3mf'
	);
	await panel.getByTestId('outcome-template').check();
	await expect(panel.getByTestId('template-note')).toContainText(
		'measured from the G-code of 1 plate;'
	);
	await expect(
		panel.locator('li', { hasText: '3DTMT A1 HANDLE LEFT' }).locator('select')
	).toHaveValue('handle-left');
});

test('a file the browser cannot slim says so in a sentence and sends nothing', async ({ page }) => {
	await ownerWithBuild(page, 'noslim');
	await page.getByRole('link', { name: 'Files', exact: true }).click();
	await page.getByTestId('plate-layout').selectOption({ label: 'Use my own sliced file…' });
	const panel = page.getByRole('region', { name: 'Upload a 3MF' });
	let posted = false;
	page.on('request', (r) => {
		if (r.method() === 'POST' && r.url().includes('/plates/upload')) posted = true;
	});
	await panel.getByTestId('3mf-file').setInputFiles({
		name: 'broken.gcode.3mf',
		mimeType: 'model/3mf',
		buffer: Buffer.alloc(5 * 1024 * 1024, 7)
	});
	const alert = panel.getByRole('alert');
	await expect(alert).toContainText('over the 4 MB this site accepts');
	await expect(alert).toContainText('without G-code');
	expect(posted).toBe(false);
	await expect(panel.getByTestId('3mf-file')).toBeAttached(); // back at the picker
});

test('Use these plates is preselected; a started build shows the warning, the template choice hides it', async ({
	page
}) => {
	const shots = process.env.SHOTS_DIR;
	const shoot = async (name: string, focus = 'apply-upload') => {
		if (!shots) return;
		for (const [w, h] of [
			[390, 844],
			[1440, 900]
		]) {
			for (const scheme of ['light', 'dark'] as const) {
				await page.setViewportSize({ width: w, height: h });
				await page.emulateMedia({ colorScheme: scheme });
				await page.getByTestId(focus).scrollIntoViewIfNeeded();
				await page.screenshot({ path: `${shots}/${name}-${w}-${scheme}.png` });
			}
		}
		await page.setViewportSize({ width: 390, height: 844 });
		await page.emulateMedia({ colorScheme: 'light' });
	};
	const file = () =>
		makeProjectThreeMf({
			sliced: true,
			app: 'ElegooSlicer-1.0.0',
			printerModel: 'Elegoo Centauri Carbon',
			filamentTypes: ['PETG'],
			plates: [
				{
					name: 'HANDLES',
					prediction: 7200,
					weight: 150,
					filaments: { 1: 150 },
					objects: [{ name: '3DTMT A1 HANDLE LEFT REV A.STEP' }]
				}
			]
		});
	const open = async () => {
		await page.getByRole('link', { name: 'Files', exact: true }).click();
		await page.getByTestId('plate-layout').selectOption({ label: 'Use my own sliced file…' });
		const panel = page.getByRole('region', { name: 'Upload a 3MF' });
		await panel.getByTestId('3mf-file').setInputFiles({
			name: 'started.gcode.3mf',
			mimeType: 'model/3mf',
			buffer: Buffer.from(file())
		});
		await expect(panel.getByText('What should this file do?')).toBeVisible();
		return panel;
	};

	const { buildId } = await ownerWithBuild(page, 'defstart');
	// A fresh build: the plates are preselected, there is no warning.
	let panel = await open();
	await expect(panel.getByTestId('outcome-plates')).toBeChecked();
	await expect(panel.getByTestId('apply-upload')).toHaveText('Use these plates');
	await expect(panel.getByTestId('upload-started-warning')).toHaveCount(0);
	await shoot('fresh');

	// Start the build (a part is marked Printing): the warning shows while plates are replaced.
	const view = await (await page.request.get(`/api/builds/${buildId}/view`)).json();
	const slug = view.plates[0].parts[0] as string;
	const r = await page.request.post(`/api/builds/${buildId}/parts/${slug}/status`, {
		data: { status: 'Printing' }
	});
	expect(r.ok()).toBe(true);
	await page.reload();
	panel = await open();
	await expect(panel.getByTestId('outcome-plates')).toBeChecked();
	const warn = panel.getByTestId('upload-started-warning');
	await expect(warn).toBeVisible();
	await expect(warn).toHaveAttribute('role', 'alert');
	await expect(warn).toContainText('Printing has started on this build');
	await expect(warn).toContainText(
		"Using these plates replaces this build's plates and renumbers them"
	);
	await expect(warn).toContainText('Part statuses stay as they are');
	await expect(warn).toContainText('Keep my plates, only learn times and grams');
	await shoot('started', 'upload-started-warning');
	await panel.getByTestId('outcome-template').check();
	await expect(warn).toHaveCount(0);
	await panel.getByTestId('outcome-plates').check();
	await expect(warn).toBeVisible();
});
