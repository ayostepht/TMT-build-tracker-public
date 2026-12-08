import { expect, test } from './fixtures';
import { keepPrintedVisible, ownerWithBuild, row } from './helpers';
import type { Page } from '@playwright/test';

/**
 * A part that is Printed shows all its pieces ticked ("16/16 pieces"), also when it was marked Printed
 * without a print log (the API call behind the status badge); put back to To print it goes back to what
 * the maker ticked by hand. Tires (16 pieces) and the harness (9) are the parts used.
 */

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });
const setStatus = async (page: Page, buildId: string, slug: string, status: string) => {
	const r = await page.request.post(`/api/builds/${buildId}/parts/${slug}/status`, {
		headers: origin(page),
		data: { status }
	});
	expect(r.ok(), await r.text()).toBe(true);
};
const tag = (page: Page, slug: string) => row(page, slug).getByTestId('part-pieces');
async function openPrint(page: Page, buildId: string) {
	await keepPrintedVisible(page, buildId);
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
}

test('Printed without a log ticks every piece, and To print takes them off again', async ({
	page
}) => {
	test.setTimeout(120_000);
	const { buildId } = await ownerWithBuild(page, 'prticks');
	// one piece ticked by hand first: it stays when the part goes back
	const hand = await page.request.patch(`/api/builds/${buildId}/parts/tires`, {
		headers: origin(page),
		data: { comp: { index: 2, on: true } }
	});
	expect(hand.ok(), await hand.text()).toBe(true);

	await setStatus(page, buildId, 'tires', 'Printed');
	await setStatus(page, buildId, 'harness', 'Printed');
	await openPrint(page, buildId);
	await expect(tag(page, 'tires')).toHaveText('16/16 pieces');
	await expect(tag(page, 'harness')).toHaveText('9/9 pieces');
	// Screenshots for a review: set SHOTS_DIR (not used in CI).
	const dir = process.env.SHOTS_DIR;
	if (dir) {
		for (const [name, size] of [
			['desktop', { width: 1440, height: 900 }],
			['phone', { width: 390, height: 844 }]
		] as const) {
			await page.setViewportSize(size);
			await row(page, 'tires').scrollIntoViewIfNeeded();
			await page.screenshot({ path: `${dir}/fix-ticks-${name}.png` });
		}
	}

	await setStatus(page, buildId, 'tires', 'To print');
	await openPrint(page, buildId);
	await expect(tag(page, 'tires')).toHaveText('1/16 pieces');
});
