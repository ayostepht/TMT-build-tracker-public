import { expect, test } from './fixtures';
import { ownerWithBuild, rows, shot, SHOTS_ON } from './helpers';
import { closeSheets, openSheetOf, partBadge } from './status-helpers';

// r47 tracking UI: touch sizes on the Print tab (coarse pointer) and landing / Print tab shots with
// and without a printer. Shots go to SHOTS_DIR/r47-shots-tracking (only with SHOTS_DIR set).
const DIR = 'r47-shots-tracking';

test.use({ hasTouch: true, isMobile: true });

test('print tab touch targets are >= 44px and the start pair reads clearly', async ({ page }) => {
	test.setTimeout(240_000);
	{
		await page.setViewportSize({ width: 390, height: 844 });
		const { buildId, chapterUrl } = await ownerWithBuild(page, 'r47');
		const slug = chapterUrl.split('/teams/')[1].split('/')[0];
		void slug;
		const org = (
			(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
				organizationId: string;
			}
		).organizationId;

		const shots = async (tag: string) => {
			// Picture work only; the viewport is 390 x 844 again afterwards, as it is before the call.
			if (!SHOTS_ON) return;
			for (const scheme of ['light', 'dark'] as const) {
				await page.emulateMedia({ colorScheme: scheme });
				for (const [w, h] of [
					[390, 844],
					[1440, 900]
				] as const) {
					await page.setViewportSize({ width: w, height: h });
					await page.goto(chapterUrl);
					await page.waitForLoadState('networkidle');
					await shot(page, `${DIR}/landing-${tag}-${w}-${scheme}.png`, { fullPage: true });
					await page.goto(`/builds/${buildId}/print`);
					await page.waitForLoadState('networkidle');
					await shot(page, `${DIR}/print-${tag}-${w}-${scheme}.png`, { fullPage: true });
				}
			}
			await page.setViewportSize({ width: 390, height: 844 });
		};

		await shots('noprinter');

		// Touch sizes (coarse pointer) on the Print tab at 390.
		await page.goto(`/builds/${buildId}/print`);
		await page.waitForLoadState('networkidle');
		const row = rows(page).first();
		const heights = async () => ({
			name: (await row.getByTestId('print-part-row').boundingBox())!.height,
			more: (await page.getByTestId('plate-more').first().boundingBox())!.height,
			status: await (async () => {
				const sheet = await openSheetOf(row);
				const h = (await partBadge(sheet).boundingBox())!.height;
				await closeSheets(page);
				return h;
			})(),
			// The header's "About this build" tip button: a 20 px dot whose hit area is a 44 px pseudo-element
			// on coarse pointers (InfoTip), so measure that, not the dot.
			details: await page
				.getByRole('button', { name: 'About this build', exact: true })
				.evaluate((el) => {
					const a = getComputedStyle(el, '::after');
					return Math.min(parseFloat(a.width) || 0, parseFloat(a.height) || 0);
				})
		});
		const h = await heights();
		console.log('TOUCH', JSON.stringify(h));
		for (const [k, v] of Object.entries(h)) expect(v, k).toBeGreaterThanOrEqual(44);

		const created = await page.request.post('/api/printers', {
			data: {
				organizationId: org,
				name: 'Shot CC1',
				kind: 'manual'
			}
		});
		expect(created.ok()).toBe(true);
		await page.goto(chapterUrl);
		await page.waitForLoadState('networkidle');
		const next = page.getByTestId('next-up-card').first();
		// r48: one status badge replaces the printer / plain start pair; the r48 spec covers the dialog.
		const badge = next.getByTestId('plate-status');
		await expect(badge).toHaveText(/To print/);
		expect((await badge.boundingBox())!.height).toBeGreaterThanOrEqual(44);
		await shots('printer');
	}
});
