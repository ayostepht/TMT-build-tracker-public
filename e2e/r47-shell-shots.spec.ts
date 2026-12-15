import { test } from './fixtures';
import { ownerWithBuild, shot, SHOTS_ON } from './helpers';

test.skip(!SHOTS_ON, 'set SHOTS_DIR to write screenshots');

const OUT = 'r47-shots-shell';

for (const [w, h] of [
	[390, 844],
	[1440, 900]
] as const) {
	test(`r47 shell shots ${w}`, async ({ page }) => {
		await page.setViewportSize({ width: w, height: h });
		const { buildId } = await ownerWithBuild(page, `r47s${w}`);
		for (const scheme of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme: scheme });
			await page.goto(`/builds/${buildId}`);
			await page.waitForLoadState('networkidle');
			await shot(page, `${OUT}/overview-${w}-${scheme}.png`, { fullPage: true });
			if (w === 390) {
				await page.getByTestId('filament-tile').first().getByRole('button').click();
				await shot(page, `${OUT}/overview-${w}-${scheme}-open.png`, { fullPage: true });
			}
		}
		await page.emulateMedia({ colorScheme: 'light' });
		await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
		await shot(page, `${OUT}/footer-build-${w}.png`);
		await page.goto('/builds');
		await page.waitForLoadState('networkidle');
		await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
		await shot(page, `${OUT}/footer-builds-${w}.png`);
	});
}
