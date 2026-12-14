import { expect, test } from './fixtures';
import { invite, joinViaInvite, openTip, ownerWithBuild, uniqueEmail, row, rows } from './helpers';
import { chooseStatus, openPartSheet, partBadge } from './status-helpers';

test('an editor change shows up on the owner page without a reload', async ({ page, browser }) => {
	const { chapterUrl, buildId } = await ownerWithBuild(page, 'live');
	const buildUrl = page.url();

	await page.goto(chapterUrl);
	const email = uniqueEmail('editor');
	const link = await invite(page, email, 'editor');
	const editor = await joinViaInvite(browser, link, 'Eddie Editor', email);

	await page.goto(`${buildUrl}/activity`);
	// Nothing printing yet: the "About this build" tip has no printing line. Keep it open to see it change.
	const header = page.getByTestId('header-details-list');
	await openTip(page, 'About this build');
	await expect(header).not.toContainText('printing');
	await expect(page.locator('.sync')).toContainText('Live');
	// Tag the page so a reload would be noticed.
	await page.evaluate(() => ((window as unknown as { __kept: boolean }).__kept = true));

	await editor.page.goto(`/builds/${buildId}/print`);
	const first = rows(editor.page).first();
	const slug = (await first.getAttribute('data-id')) as string;
	await chooseStatus(partBadge(await openPartSheet(editor.page, slug)), 'Printing');
	await expect(row(editor.page, slug)).toHaveAttribute('data-s', 'Printing');

	await expect(header).toContainText('1 printing');
	await expect(page.locator('.activity')).toContainText('Eddie Editor put');
	expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);

	await editor.context.close();
});
