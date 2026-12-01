import { expect, test } from './fixtures';
import { keepPrintedVisible, ownerWithBuild } from './helpers';
import { makeProjectThreeMf } from '../src/lib/server/threemf/fixtures';
import type { Page } from '@playwright/test';

/**
 * A sliced file's plate mapped to one of the build's custom parts: "Use these plates" writes it at its
 * file plate number (between the kit plates), "Keep my plates" updates the custom part's plate in place.
 * The 3MFs are built in code (no MakeGood data). Set SHOTS_DIR to save screenshots.
 */
test.use({ viewport: { width: 390, height: 844 } });

interface ViewJson {
	plates: {
		number: number;
		name: string;
		source: string;
		parts: string[];
		estSeconds: number | null;
		slicerGrams: number | null;
	}[];
	customPieces: { id: string; plates: number[]; parts: string[] }[];
}
const view = async (page: Page, buildId: string) =>
	(await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as ViewJson;

const shots = process.env.SHOTS_DIR;
const shot = async (page: Page, name: string, width: number, height = 900) => {
	if (!shots) return;
	const back = page.viewportSize() ?? { width: 390, height: 844 };
	await page.setViewportSize({ width, height });
	await page.waitForTimeout(300);
	await page.screenshot({ path: `${shots}/${name}-${width}.png`, fullPage: false });
	await page.setViewportSize(back);
};

const customFile = () =>
	makeProjectThreeMf({
		sliced: true,
		filamentTypes: ['PETG'],
		plates: [
			{
				name: 'CUP HOLDER BASE',
				prediction: 36000,
				weight: 200,
				filaments: { 1: 200 },
				objects: [{ name: 'Cup holder base' }]
			}
		]
	});

/** Kit plate, the custom part's plate (re-sliced: 2 h, 150 g), another kit plate. */
const midFile = () =>
	makeProjectThreeMf({
		sliced: true,
		filamentTypes: ['PETG'],
		plates: [
			{
				name: 'LEFT',
				prediction: 3600,
				weight: 20,
				filaments: { 1: 20 },
				objects: [{ name: '3DTMT A1 HANDLE LEFT REV A.STEP' }]
			},
			{
				name: 'CUP HOLDER V2',
				prediction: 7200,
				weight: 150,
				filaments: { 1: 150 },
				objects: [{ name: 'Cup holder base' }]
			},
			{
				name: 'RIGHT',
				prediction: 1800,
				weight: 15,
				filaments: { 1: 15 },
				objects: [{ name: '3DTMT A1 HANDLE RIGHT REV A.STEP' }]
			}
		]
	});

async function addCustomPart(page: Page, buildId: string) {
	await page.goto(`/builds/${buildId}/files`);
	await page.waitForLoadState('networkidle');
	await page.getByTestId('add-custom-part').click();
	const dlg = page.getByTestId('custom-dialog');
	await dlg.getByTestId('custom-3mf-file').setInputFiles({
		name: 'cup holder.3mf',
		mimeType: 'model/3mf',
		buffer: Buffer.from(customFile())
	});
	await dlg.getByTestId('custom-name').fill('Cup holder base');
	const selects = dlg.locator(
		'select[aria-label^="Build color for"], select[aria-label="Color of the part"]'
	);
	for (let i = 0; i < (await selects.count()); i++)
		if (!(await selects.nth(i).inputValue())) await selects.nth(i).selectOption({ index: 1 });
	await dlg.getByTestId('custom-add').click();
	await expect(dlg).toBeHidden();
}

async function openReview(page: Page, buildId: string) {
	await page.goto(`/builds/${buildId}/files`);
	await page.waitForLoadState('networkidle');
	await page.getByTestId('plate-layout').selectOption({ label: 'Use my own sliced file…' });
	const panel = page.getByRole('region', { name: 'Upload a 3MF' });
	await panel.getByTestId('3mf-file').setInputFiles({
		name: 'my chair.3mf',
		mimeType: 'model/3mf',
		buffer: Buffer.from(midFile())
	});
	await expect(panel.getByTestId('apply-upload')).toBeVisible();
	return panel;
}

test('a plate of my file goes to my custom part at its file number', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'custommap');
	await addCustomPart(page, buildId);
	const v0 = await view(page, buildId);
	const slug = v0.customPieces[0].parts[0];
	expect(v0.customPieces[0].plates[0]).toBeGreaterThan(3);

	const panel = await openReview(page, buildId);
	// the object named like the custom part is preselected on it, as a sure match
	const obj = panel.locator('li').filter({ has: page.getByLabel('Part for Cup holder base') });
	await expect(obj.locator('select')).toHaveValue(slug);
	await expect(obj).toContainText('Match');
	await expect(obj.locator('optgroup[label="Custom parts"] option')).toHaveText([
		'Cup holder base'
	]);
	await expect(panel.getByTestId('custom-plan')).toContainText(
		'Becomes plate 2 of your custom part Cup holder base'
	);
	// the review's dropdown as a list, for the screenshot
	await obj.locator('select').evaluate((el: HTMLSelectElement) => {
		el.size = 8;
		el.scrollTop = el.scrollHeight;
	});
	await obj.scrollIntoViewIfNeeded();
	await shot(page, 'review-dropdown', 390, 844);
	await shot(page, 'review-dropdown', 1440);
	await obj.locator('select').evaluate((el: HTMLSelectElement) => (el.size = 1));

	// a second plate on the same custom part is refused, with a sentence, until it is fixed
	const right = panel
		.locator('li')
		.filter({ has: page.getByLabel(/^Part for 3DTMT A1 HANDLE RIGHT/) });
	await right.locator('select').selectOption(slug);
	await expect(panel.getByTestId('custom-problem')).toContainText('already on plate 2');
	await expect(panel.getByTestId('apply-upload')).toBeDisabled();
	await right.locator('select').selectOption('handle-right');
	await expect(panel.getByTestId('custom-problem')).toHaveCount(0);
	await expect(panel.getByTestId('apply-upload')).toBeEnabled();

	await panel.getByTestId('apply-upload').click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Plates organized from my chair.3mf' })
	).toBeVisible();

	// plate 2 is the custom part's, between the kit plates 1 and 3, with the file's time and grams
	const v = await view(page, buildId);
	expect(v.plates.map((p) => p.number)).toEqual([1, 2, 3]);
	expect(v.plates[1]).toMatchObject({
		name: 'CUP HOLDER V2',
		source: `custom:${v0.customPieces[0].id}`,
		parts: [slug],
		estSeconds: 7200,
		slicerGrams: 150
	});
	expect(v.customPieces[0].plates).toEqual([2]);

	// the Print tab's "Group by" is in the toolbar of a wider screen
	await page.setViewportSize({ width: 1280, height: 900 });
	await keepPrintedVisible(page, buildId);
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	await page.getByLabel('Group by').selectOption('plate');
	const head = (n: number) =>
		page.locator('.group-head', { has: page.getByText(new RegExp(`^Plate ${n} ·`)) });
	await expect(head(1)).toBeVisible();
	await expect(head(2)).toContainText('CUP HOLDER V2');
	await expect(head(2)).toContainText('2.0 h');
	await expect(head(2)).toContainText('150 g');
	await expect(head(3)).toBeVisible();
	// document order: 1, 2, 3
	const order = await page
		.locator('.group-head h2')
		.evaluateAll((els) =>
			els.map((e) => /^Plate (\d+)/.exec(e.textContent ?? '')?.[1]).filter(Boolean)
		);
	expect(order).toEqual(['1', '2', '3']);
	await shot(page, 'print-tab', 390, 844);
	await shot(page, 'print-tab', 1440);
});

test("keep my plates: the custom part's plate learns time and grams in place", async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'custommap2');
	await addCustomPart(page, buildId);
	const v0 = await view(page, buildId);
	const n = v0.customPieces[0].plates[0];
	const panel = await openReview(page, buildId);
	await panel.getByTestId('outcome-template').check();
	await expect(panel.getByTestId('custom-plan')).toContainText('its number and name stay');
	await panel.getByTestId('apply-upload').click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Print template learned from my chair.3mf' })
	).toBeVisible();
	const v = await view(page, buildId);
	expect(v.plates.length).toBe(v0.plates.length);
	expect(v.plates.find((p) => p.number === n)).toMatchObject({
		name: 'Cup holder base',
		estSeconds: 7200,
		slicerGrams: 150
	});
});
