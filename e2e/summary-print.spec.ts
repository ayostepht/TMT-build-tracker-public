import { expect, test } from './fixtures';
import { ownerWithBuild, shot } from './helpers';

/**
 * Build summary: the Print button works in a browser; in an iPhone Home Screen app (where printing does
 * nothing) it is replaced by a note and a copyable link.
 */

test('Summary: the Print button calls window.print in a normal browser', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'sum-print');
	await page.addInitScript(() => {
		(window as unknown as { __prints: number }).__prints = 0;
		window.print = () => {
			(window as unknown as { __prints: number }).__prints++;
		};
	});
	await page.goto(`/builds/${buildId}/summary`);
	await page.getByRole('button', { name: 'Print / Save as PDF' }).click();
	expect(await page.evaluate(() => (window as unknown as { __prints: number }).__prints)).toBe(1);
	await expect(page.getByTestId('summary-no-print')).toHaveCount(0);
});

test.describe('iPhone Home Screen app', () => {
	test.use({ viewport: { width: 390, height: 844 } });

	test('Summary: no Print button, a note with a copyable link, no horizontal overflow', async ({
		page,
		context
	}) => {
		const { buildId } = await ownerWithBuild(page, 'sum-noprint');
		await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
		await page.addInitScript(() => {
			Object.defineProperty(navigator, 'userAgent', {
				get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15'
			});
			Object.defineProperty(navigator, 'standalone', { get: () => true });
		});
		await page.goto(`/builds/${buildId}/summary`);
		const notice = page.getByTestId('summary-no-print');
		await expect(notice).toBeVisible();
		await expect(notice).toContainText(
			"Printing isn't available in the Home Screen app. Open this page in Safari to print it or save it as a PDF."
		);
		await expect(page.getByRole('button', { name: 'Print / Save as PDF' })).toHaveCount(0);
		const copy = page.getByRole('button', { name: 'Copy link' });
		await expect(copy).toBeVisible();
		await expect(notice.locator('input[readonly]')).toHaveValue(page.url());
		await shot(page, 'summary-print/summary-notice-390');
		await copy.click();
		await expect(notice.getByRole('button', { name: 'Copied' })).toBeVisible();
		const o = await page.evaluate(() => ({
			scroll: document.documentElement.scrollWidth,
			client: document.documentElement.clientWidth
		}));
		expect(o.scroll).toBeLessThanOrEqual(o.client);
	});
});
