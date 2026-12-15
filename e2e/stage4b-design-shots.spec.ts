import { test } from './fixtures';
import { ownerWithBuild, shot, SHOTS_ON } from './helpers';

// Visual guard for the Stage 4 wave 2 (design-studio-ui). Runs only with SHOTS_DIR set;
// pictures go to SHOTS_DIR/stage4b-design-studio-ui/<phase> (STAGE4_SHOTS=before|after picks the phase, default after).
const PHASE = process.env.STAGE4_SHOTS === 'before' ? 'before' : 'after';
const DIR = `stage4b-design-studio-ui/${PHASE}`;

test.skip(!SHOTS_ON, 'set SHOTS_DIR to write screenshots');

const SIZES = [
	{ w: 390, h: 844 },
	{ w: 1440, h: 900 }
];

test('stage 4b design-studio screenshots', async ({ page }) => {
	test.setTimeout(240_000);
	await page.setViewportSize({ width: 1440, height: 900 });
	const { buildId } = await ownerWithBuild(page, 's4b');
	for (const scheme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme: scheme });
		for (const { w, h } of SIZES) {
			await page.setViewportSize({ width: w, height: h });
			const snap = async (name: string) => {
				await page.waitForTimeout(350);
				await shot(page, `${DIR}/${name}-${w}-${scheme}.png`);
			};
			await page.goto(`/builds/${buildId}/design`);
			await page.waitForLoadState('networkidle');
			await snap('design');
			await page.getByRole('tab', { name: 'Parts' }).click();
			await snap('parts');
			await page.locator('[data-testid="part-row"][data-slug="wing-left"]').click();
			await snap('parts-sheet');
			await page.keyboard.press('Escape');
			await page.getByRole('tab', { name: 'Colors' }).click();
			await page
				.locator('li.slot[data-role="primary"]')
				.getByRole('button', { name: /^Change filament for/ })
				.first()
				.click();
			await page.getByTestId('swatch-picker').waitFor();
			await snap('picker');
			await page.getByTestId('swatch-picker').getByRole('button', { name: 'Done' }).click();
			await page.getByTestId('open-share').click();
			await page.getByTestId('share-dialog').waitFor();
			await snap('share-dialog');
			await page.keyboard.press('Escape');
			await page.getByTestId('open-apply').click();
			await page.getByTestId('apply-dialog').waitFor();
			await snap('apply-dialog');
			await page.keyboard.press('Escape');
			await page.goto('/account');
			await page.waitForLoadState('networkidle');
			await page.getByTestId('delete-account-open').click();
			await page.getByTestId('delete-account-dialog').waitFor();
			await snap('account-delete-dialog');
		}
	}
});
